import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Runs every migration in production order + the Task Management migration in
// PGlite and verifies task life cycle, server-side timing, one-ongoing rule,
// history protection, access control, reporting, rollback, and that attendance
// punching keeps working.
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const base = read('../supabase/migrations/20261127000000_pq_attendance.sql');
const device = read('../supabase/migrations/20261203000000_device_binding.sql');
const diag = read('../supabase/migrations/20261204000000_gps_diagnostics.sql');
const tasks = read('../supabase/migrations/20261208000000_task_management.sql');
const rollback = read('../supabase/rollback/20261208000000_task_management_rollback.sql');
const db = new PGlite();

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label, extra !== undefined ? JSON.stringify(extra) : ''); }
};
const expectErr = async (label, fn, re) => {
  try { await fn(); ok(false, label, 'no error'); }
  catch (e) { ok(!re || re.test(e.message), label, e.message); }
};

await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid);
  create table auth.refresh_tokens (id bigserial primary key, user_id varchar(255), session_id uuid);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create publication supabase_realtime;
`);
await db.exec(base);
await db.exec(device);
await db.exec(diag);
console.log('Task migration run #1');
await db.exec(tasks);
console.log('Task migration run #2 (idempotency)');
await db.exec(tasks);

const EMP1 = '11111111-1111-1111-1111-111111111111';
const EMP2 = '22222222-2222-2222-2222-222222222222';
const EMP3 = '66666666-6666-6666-6666-666666666666';
const INACTIVE = '77777777-7777-7777-7777-777777777777';
const ADMIN = '33333333-3333-3333-3333-333333333333';
const STRANGER = '44444444-4444-4444-4444-444444444444';
const OLAT = 19.1232245, OLNG = 72.8764886;
await db.exec(`
  insert into auth.users values ('${EMP1}','e001@x.local'),('${EMP2}','e002@x.local'),('${EMP3}','e003@x.local'),
    ('${INACTIVE}','e009@x.local'),('${ADMIN}','admin@x.com'),('${STRANGER}','s@x.com');
  insert into public.employees (user_id, employee_code, full_name) values
    ('${EMP1}','E001','Asha Patil'),('${EMP2}','E002','Ravi Kumar'),('${EMP3}','E003','Meera Shah');
  insert into public.employees (user_id, employee_code, full_name, is_active) values ('${INACTIVE}','E009','Old Staff', false);
  insert into public.admin_users (user_id, full_name, email) values ('${ADMIN}','Head Admin','admin@x.com');
  update public.office_settings set radius_m = 300, max_accuracy_m = 50, max_location_age_s = 120 where id = 1;
`);
const empId = async (code) => (await db.query('select id from public.employees where employee_code = $1', [code])).rows[0].id;
const E1 = await empId('E001'), E2 = await empId('E002'), E3 = await empId('E003');

const as = async (uid, sql, params = []) => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
  await db.exec(uid === undefined ? 'set role anon' : 'set role authenticated');
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
};
const rpc = async (uid, fn, args) => {
  const names = Object.keys(args);
  const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`;
  return (await as(uid, sql, Object.values(args))).rows[0].r;
};
const create = (uid, title, description = null, start = false) => rpc(uid, 'task_create', { p_title: title, p_description: description, p_start: start });
const start = (uid, id) => rpc(uid, 'task_start', { p_task_id: id });
const complete = (uid, id) => rpc(uid, 'task_complete', { p_task_id: id });
const update = (uid, id, title, description = null) => rpc(uid, 'task_update', { p_task_id: id, p_title: title, p_description: description });
const remove = (uid, id) => rpc(uid, 'task_delete', { p_task_id: id });
const row = async (id) => (await db.query('select * from public.employee_tasks where id = $1', [id])).rows[0];
const secsAgo = (ts) => (Date.now() - new Date(ts).getTime()) / 1000;

console.log('\n1. Employee creates tasks');
let r = await create(EMP1, '  Prepare monthly stock report  ', '   ');
ok(r.ok && r.code === 'CREATED', 'create Lineup task', r);
const t1 = r.task;
ok(t1.status === 'lineup' && t1.started_at === null && t1.completed_at === null && t1.duration_seconds === null, 'Lineup: no start time, no timer');
ok(t1.title === 'Prepare monthly stock report' && t1.description === null, 'title trimmed, blank description stored as null', t1);
ok(t1.employee_id === E1, 'task linked to the calling employee (from the JWT)');
ok(Math.abs(secsAgo(t1.created_at)) < 5, 'creation time generated by the server', t1.created_at);
const t2 = (await create(EMP1, 'Call vendor', 'Confirm delivery date')).task;
const t3 = (await create(EMP1, 'Update price list')).task;
ok(t2 && t3 && t2.description === 'Confirm delivery date', 'multiple Lineup tasks allowed');

console.log('\n2. Validation');
ok((await create(EMP1, '')).code === 'TITLE_REQUIRED', 'empty title → TITLE_REQUIRED');
ok((await create(EMP1, '    ')).code === 'TITLE_REQUIRED', 'whitespace title → TITLE_REQUIRED');
ok((await create(EMP1, null)).code === 'TITLE_REQUIRED', 'null title → TITLE_REQUIRED');
ok((await create(EMP1, 'x'.repeat(151))).code === 'TITLE_TOO_LONG', '151-character title → TITLE_TOO_LONG');
ok((await create(EMP1, 'd', 'y'.repeat(2001))).code === 'DESCRIPTION_TOO_LONG', '2001-character description → DESCRIPTION_TOO_LONG');
const long = await create(EMP1, 'x'.repeat(150), 'y'.repeat(2000));
ok(long.ok, '150-character title + 2000-character description accepted');
await remove(EMP1, long.task.id);

console.log('\n3. Lineup → Ongoing');
r = await start(EMP1, t1.id);
ok(r.ok && r.code === 'STARTED' && r.task.status === 'ongoing', 'Start Task → ONGOING', r);
ok(Math.abs(secsAgo(r.task.started_at)) < 5, 'start time recorded by the server');
const startedAt = r.task.started_at;
r = await start(EMP1, t1.id);
ok(r.ok && r.code === 'ALREADY_STARTED' && (await row(t1.id)).started_at.toISOString() === new Date(startedAt).toISOString(),
  'starting again does not reset the timer (no duplicate timer)');

console.log('\n4. Only one Ongoing task per employee');
r = await start(EMP1, t2.id);
ok(!r.ok && r.code === 'ONGOING_EXISTS' && /Prepare monthly stock report/.test(r.message), 'second Start → ONGOING_EXISTS naming the current task', r);
ok((await row(t2.id)).status === 'lineup', 'other task stays Lineup');
r = await create(EMP1, 'Urgent fix', null, true);
ok(!r.ok && r.code === 'ONGOING_EXISTS', 'create-and-start while one is running → ONGOING_EXISTS');
ok((await db.query("select count(*)::int c from public.employee_tasks where employee_id = $1 and title = 'Urgent fix'", [E1])).rows[0].c === 0, 'rejected task is not created');
await expectErr('database index blocks a second ongoing task even for direct SQL', () =>
  db.query("insert into public.employee_tasks (employee_id, title, status, started_at) values ($1, 'dup', 'ongoing', now())", [E1]), /unique|duplicate/i);
const other = await create(EMP2, 'Ravi task', null, true);
ok(other.ok && other.task.status === 'ongoing', 'another employee can run their own task at the same time');

console.log('\n5. Ongoing → Completed');
ok((await complete(EMP1, t2.id)).code === 'TASK_NOT_STARTED', 'cannot complete a Lineup task');
r = await complete(EMP1, t1.id);
ok(r.ok && r.code === 'COMPLETED' && r.task.status === 'completed', 'Complete Task → COMPLETED', r);
const done = await row(t1.id);
const expected = Math.floor((done.completed_at - done.started_at) / 1000);
ok(done.completed_at >= done.started_at && done.duration_seconds === expected, 'total time = completion − start (server timestamps)', { d: done.duration_seconds, expected });
r = await complete(EMP1, t1.id);
ok(r.ok && r.code === 'ALREADY_COMPLETED' && (await row(t1.id)).completed_at.getTime() === done.completed_at.getTime(), 'completing twice changes nothing');
ok((await start(EMP1, t1.id)).code === 'TASK_COMPLETED', 'a completed task cannot be restarted');
ok((await start(EMP1, t2.id)).code === 'STARTED', 'after completing, the next task can start');

console.log('\n6. Timer survives refresh / logout (time comes from stored timestamps)');
// Ravi started 2h 05m 07s ago (e.g. then logged out); the timer kept running on the server.
const longRun = (await db.query(
  "insert into public.employee_tasks (employee_id, title, status, started_at, created_at) values ($1, 'Inventory audit', 'ongoing', now() - interval '2 hours 5 minutes 7 seconds', now() - interval '3 hours') returning id",
  [E3])).rows[0].id;
r = await complete(EMP3, longRun);
ok(r.ok && r.task.duration_seconds >= 7507 && r.task.duration_seconds <= 7510, 'duration 2h 05m 07s calculated on completion', r.task.duration_seconds);
const lineupWait = (await db.query(
  "insert into public.employee_tasks (employee_id, title, created_at) values ($1, 'Waited in lineup', now() - interval '5 hours') returning id", [E3])).rows[0].id;
await start(EMP3, lineupWait);
r = await complete(EMP3, lineupWait);
ok(r.task.duration_seconds < 5, 'time spent in Lineup is not counted as working time', r.task.duration_seconds);

console.log('\n7. Edit / delete rules');
r = await update(EMP1, t3.id, ' Update price list v2 ', 'New prices from supplier');
ok(r.ok && r.task.title === 'Update price list v2' && r.task.description === 'New prices from supplier', 'Lineup task can be edited');
ok((await update(EMP1, t3.id, '')).code === 'TITLE_REQUIRED', 'edit validates the title');
ok((await update(EMP1, t2.id, 'Renamed')).code === 'TASK_LOCKED', 'Ongoing task cannot be edited');
ok((await update(EMP1, t1.id, 'Renamed')).code === 'TASK_LOCKED', 'Completed task cannot be edited');
ok((await remove(EMP1, t1.id)).code === 'TASK_LOCKED' && await row(t1.id), 'Completed task cannot be deleted (history kept)');
ok((await remove(EMP1, t2.id)).code === 'TASK_LOCKED' && await row(t2.id), 'Ongoing task cannot be deleted');
r = await remove(EMP1, t3.id);
ok(r.ok && r.code === 'DELETED' && !(await row(t3.id)), 'Lineup task can be deleted');
ok((await remove(EMP1, t3.id)).code === 'TASK_NOT_FOUND', 'deleting again → TASK_NOT_FOUND');

console.log('\n8. History protection for every role (trigger)');
await expectErr('completed task cannot be deleted even with direct SQL', () => db.query('delete from public.employee_tasks where id = $1', [t1.id]), /permanent history/);
await expectErr('completed task cannot be modified even with direct SQL', () => db.query("update public.employee_tasks set duration_seconds = 1 where id = $1", [t1.id]), /cannot be changed/);
await expectErr('ongoing task start time cannot be moved', () => db.query("update public.employee_tasks set started_at = now() - interval '9 hours' where id = $1", [t2.id]), /keeps its start time/);
await expectErr('task owner cannot be changed', () => db.query('update public.employee_tasks set employee_id = $1 where id = $2', [E2, t2.id]), /owner/);
await expectErr('inconsistent state rejected (completed without start)', () =>
  db.query("insert into public.employee_tasks (employee_id, title, status, completed_at, duration_seconds) values ($1, 'bad', 'completed', now(), 5)", [E2]), /employee_tasks_state/);

console.log('\n9. Employees cannot touch other employees’ tasks');
const ravi = other.task;
ok((await start(EMP1, ravi.id)).code === 'TASK_NOT_FOUND', 'start another employee’s task → TASK_NOT_FOUND');
ok((await complete(EMP1, ravi.id)).code === 'TASK_NOT_FOUND', 'complete another employee’s task → TASK_NOT_FOUND');
ok((await update(EMP1, ravi.id, 'hacked')).code === 'TASK_NOT_FOUND', 'edit another employee’s task → TASK_NOT_FOUND');
ok((await remove(EMP1, ravi.id)).code === 'TASK_NOT_FOUND', 'delete another employee’s task → TASK_NOT_FOUND');
const raviRow = await row(ravi.id);
ok(raviRow.status === 'ongoing' && raviRow.title === 'Ravi task', 'their task is unchanged');

console.log('\n10. Who can read what (RLS)');
let rows = (await as(EMP1, 'select employee_id from public.employee_tasks')).rows;
ok(rows.length > 0 && rows.every((x) => x.employee_id === E1), 'employee sees only own tasks', rows.length);
rows = (await as(EMP1, 'select * from public.employee_tasks where employee_id = $1', [E2])).rows;
ok(rows.length === 0, 'employee querying another employee id gets nothing');
const allCount = (await db.query('select count(*)::int c from public.employee_tasks')).rows[0].c;
rows = (await as(ADMIN, 'select * from public.employee_tasks')).rows;
ok(rows.length === allCount && new Set(rows.map((x) => x.employee_id)).size === 3, 'admin sees every employee’s tasks', { got: rows.length, allCount });
ok((await as(STRANGER, 'select * from public.employee_tasks')).rows.length === 0, 'signed-in user without a profile sees nothing');
await expectErr('anonymous visitors cannot read tasks', () => as(undefined, 'select * from public.employee_tasks'), /permission denied/);

console.log('\n11. No direct writes (validation is always on the server)');
await expectErr('employee cannot INSERT directly', () => as(EMP1, "insert into public.employee_tasks (employee_id, title) values ($1, 'x')", [E1]), /permission denied/);
await expectErr('employee cannot INSERT a task for someone else', () => as(EMP1, "insert into public.employee_tasks (employee_id, title) values ($1, 'x')", [E2]), /permission denied/);
await expectErr('employee cannot UPDATE directly', () => as(EMP1, "update public.employee_tasks set title = 'x' where employee_id = $1", [E1]), /permission denied/);
await expectErr('employee cannot DELETE directly', () => as(EMP1, 'delete from public.employee_tasks where employee_id = $1', [E1]), /permission denied/);
await expectErr('admin cannot UPDATE directly either', () => as(ADMIN, "update public.employee_tasks set title = 'x'"), /permission denied/);
await expectErr('anon cannot call task functions', () => as(undefined, "select public.task_create('x')"), /permission denied/);
await expectErr('internal helper functions are not callable', () => as(EMP1, "select public.task_input_error('x', null)"), /permission denied/);
const sigs = (await db.query(`
  select p.proname, pg_get_function_identity_arguments(p.oid) args from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('task_create','task_start','task_complete','task_update','task_delete')`)).rows;
ok(sigs.length === 5 && sigs.every((s) => !/timestamp|employee_id/.test(s.args)), 'no function accepts a client timestamp or employee id', sigs);

console.log('\n12. Caller checks');
ok((await create(STRANGER, 'x')).code === 'NO_EMPLOYEE_PROFILE', 'user without employee profile → NO_EMPLOYEE_PROFILE');
ok((await create(ADMIN, 'x')).code === 'NO_EMPLOYEE_PROFILE', 'admin account cannot create employee tasks');
ok((await create(INACTIVE, 'x')).code === 'EMPLOYEE_INACTIVE', 'inactive employee → EMPLOYEE_INACTIVE');
ok((await create(null, 'x')).code === 'NOT_AUTHENTICATED', 'no user id in token → NOT_AUTHENTICATED');

console.log('\n13. Rate limit');
const bulk = [];
for (let i = 0; i < 30; i++) bulk.push(await create(EMP3, `Bulk ${i}`));
ok(bulk.every((b) => b.ok), '30 tasks in 10 minutes accepted');
ok((await create(EMP3, 'Bulk 30')).code === 'RATE_LIMITED', '31st task in 10 minutes → RATE_LIMITED');
await db.query("delete from public.employee_tasks where employee_id = $1 and title like 'Bulk %'", [E3]);

console.log('\n14. Reporting: task_overview (summary cards)');
// Yesterday's completed task for Asha (IST day boundaries are handled by the server).
await db.query(`insert into public.employee_tasks (employee_id, title, status, created_at, started_at, completed_at, duration_seconds)
  values ($1, 'Yesterday report', 'completed', now() - interval '1 day 2 hours', now() - interval '1 day 1 hour', now() - interval '1 day', 3600)`, [E1]);
const counts = (await db.query(`select count(*)::int total,
  count(*) filter (where status='lineup')::int lineup, count(*) filter (where status='ongoing')::int ongoing,
  count(*) filter (where status='completed')::int completed, coalesce(sum(duration_seconds),0)::int secs from public.employee_tasks`)).rows[0];
let ov = await rpc(ADMIN, 'task_overview', {});
ok(ov.total === counts.total && ov.lineup === counts.lineup && ov.ongoing === counts.ongoing && ov.completed === counts.completed,
  'admin overview counts every task by status', { ov, counts });
ok(Number(ov.completed_seconds) === counts.secs, 'completed time summed on the server', { got: ov.completed_seconds, want: counts.secs });
ok(Number(ov.ongoing_seconds) >= 0, 'live ongoing time included');
ov = await rpc(ADMIN, 'task_overview', { p_employee_id: E2 });
ok(ov.total === 1 && ov.ongoing === 1, 'filter by employee', ov);
ov = await rpc(ADMIN, 'task_overview', { p_search: 'REPORT' });
ok(ov.total === 2, 'title search is case-insensitive', ov);
ov = await rpc(ADMIN, 'task_overview', { p_search: '%' });
ok(ov.total === 0, 'search wildcards are escaped', ov);
const todayIst = (await db.query("select (now() at time zone 'Asia/Kolkata')::date::text d")).rows[0].d;
const yesterdayIst = (await db.query("select ((now() - interval '1 day') at time zone 'Asia/Kolkata')::date::text d")).rows[0].d;
ov = await rpc(ADMIN, 'task_overview', { p_employee_id: E1, p_date: yesterdayIst });
ok(ov.total === 1 && ov.completed === 1, 'filter by IST date (yesterday)', ov);
ov = await rpc(ADMIN, 'task_overview', { p_employee_id: E1, p_date: todayIst });
ok(ov.total === 2 && ov.ongoing === 1 && ov.completed === 1, 'filter by IST date (today: created / started / completed today)', ov);
ov = await rpc(EMP1, 'task_overview', { p_employee_id: E2 });
ok(ov.total === 0, 'employee cannot get another employee’s numbers (RLS)', ov);
ov = await rpc(EMP1, 'task_overview', {});
ok(ov.total === 3 && ov.completed === 2 && Number(ov.completed_seconds) === 3600 + Number(done.duration_seconds), 'employee overview counts only own tasks', ov);

console.log('\n15. Reporting: task_daily_summary (individual history)');
let days = (await as(ADMIN, 'select * from public.task_daily_summary($1, 30)', [E1])).rows;
ok(days.length === 2 && days[0].task_date.toISOString().slice(0, 10) === todayIst, 'one row per IST day, newest first', days.map((d) => d.task_date));
ok(days[1].completed === 1 && Number(days[1].completed_seconds) === 3600, 'daily completed time', days[1]);
ok(days[0].total === 2 && days[0].ongoing === 1 && days[0].completed === 1 && days[0].lineup === 0, 'daily status breakdown', days[0]);
days = (await as(ADMIN, 'select * from public.task_daily_summary($1, 1)', [E1])).rows;
ok(days.length === 1, 'day window respected (today only)');
ok((await as(EMP2, 'select * from public.task_daily_summary($1, 30)', [E1])).rows.length === 0, 'employee cannot read another employee’s daily history');

console.log('\n16. Realtime + attendance unaffected');
ok((await db.query("select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'employee_tasks'")).rows.length === 1, 'tasks published for live admin updates');
ok((await db.query("select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'attendance'")).rows.length === 1, 'attendance realtime unchanged');
const punch = (await as(EMP1, 'select public.record_punch($1, $2, $3, $4, now()) as r', ['in', OLAT + 0.0018, OLNG, 12])).rows[0].r;
ok(punch.ok && punch.code === 'SUCCESS', 'Punch In (200 m, inside 300 m) still works', punch);
const far = (await as(EMP2, 'select public.record_punch($1, $2, $3, $4, now()) as r', ['in', OLAT + 0.0045, OLNG, 12])).rows[0].r;
ok(!far.ok && far.code === 'OUTSIDE_RADIUS', 'geofence still rejects 500 m', far);
const out = (await as(EMP1, 'select public.record_punch($1, $2, $3, $4, now()) as r', ['out', OLAT + 0.0018, OLNG, 12])).rows[0].r;
ok(out.code !== undefined, 'Punch Out still handled by record_punch', out.code);
ok((await as(EMP1, 'select count(*)::int c from public.employee_tasks where status = $1', ['ongoing'])).rows[0].c === 1, 'punching does not touch tasks (timer keeps running)');

console.log('\n17. Rollback');
await db.exec(rollback);
ok((await db.query("select to_regclass('public.employee_tasks') t")).rows[0].t === null, 'rollback removes the task table');
ok((await db.query("select count(*)::int c from pg_proc where proname like 'task\\_%' or proname = 'tg_employee_tasks_guard'")).rows[0].c === 0, 'rollback removes task functions');
ok((await db.query('select count(*)::int c from public.attendance')).rows[0].c >= 1, 'attendance data untouched by rollback');
await db.exec(tasks);
ok((await create(EMP1, 'After reinstall')).ok, 'migration can be installed again after rollback');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
