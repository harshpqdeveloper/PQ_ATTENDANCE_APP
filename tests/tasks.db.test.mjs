import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Runs every migration in production order in PGlite, creates tasks with the
// previous Task Management version, upgrades to the approval workflow and then
// verifies: migration of existing tasks, Pending → approval with deadline →
// Ongoing (max 3) / Line Up, automatic promotion, deadlines and overdue,
// history, access control, reporting, rollback, and that attendance still works.
// (Parallel approvals on a real Postgres server: tests/tasks.concurrency.test.mjs)
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const mig = (name) => read(`../supabase/migrations/${name}.sql`);
const workflow = mig('20261210000000_task_approval_workflow');
const rollback = read('../supabase/rollback/20261210000000_task_approval_workflow_rollback.sql');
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
for (const f of ['20261127000000_pq_attendance', '20261203000000_device_binding', '20261204000000_gps_diagnostics', '20261208000000_task_management']) {
  await db.exec(mig(f));
}

const EMP1 = '11111111-1111-1111-1111-111111111111';
const EMP2 = '22222222-2222-2222-2222-222222222222';
const EMP3 = '66666666-6666-6666-6666-666666666666';
const EMP4 = '88888888-8888-8888-8888-888888888888';
const INACTIVE = '77777777-7777-7777-7777-777777777777';
const ADMIN = '33333333-3333-3333-3333-333333333333';
const STRANGER = '44444444-4444-4444-4444-444444444444';
const OLAT = 19.1232245, OLNG = 72.8764886;
await db.exec(`
  insert into auth.users values ('${EMP1}','e001@x.local'),('${EMP2}','e002@x.local'),('${EMP3}','e003@x.local'),
    ('${EMP4}','e004@x.local'),('${INACTIVE}','e009@x.local'),('${ADMIN}','admin@x.com'),('${STRANGER}','s@x.com');
  insert into public.employees (user_id, employee_code, full_name) values
    ('${EMP1}','E001','Asha Patil'),('${EMP2}','E002','Ravi Kumar'),('${EMP3}','E003','Meera Shah'),('${EMP4}','E004','Kiran Rao');
  insert into public.employees (user_id, employee_code, full_name) values ('${INACTIVE}','E009','Old Staff');
  insert into public.admin_users (user_id, full_name, email) values ('${ADMIN}','Head Admin','admin@x.com');
  update public.office_settings set radius_m = 300, max_accuracy_m = 50, max_location_age_s = 120 where id = 1;
`);
const empId = async (code) => (await db.query('select id from public.employees where employee_code = $1', [code])).rows[0].id;
const E1 = await empId('E001'), E2 = await empId('E002'), E3 = await empId('E003'), E4 = await empId('E004'), E9 = await empId('E009');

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
// Rows as JSON (dates stay 'YYYY-MM-DD' strings, timestamps ISO strings), like the API returns them.
const row = async (id) => (await db.query('select to_jsonb(t) j from public.employee_tasks t where id = $1', [id])).rows[0]?.j;
const ongoingCount = async (emp) => (await db.query("select count(*)::int c from public.employee_tasks where employee_id = $1 and status = 'ongoing'", [emp])).rows[0].c;
const events = async (id) => (await db.query('select to_jsonb(e) j from public.employee_task_events e where task_id = $1 order by id', [id])).rows.map((x) => x.j);

// ── Tasks created with the previous version (before the upgrade) ──────────────
const oldCreate = (uid, title, start = false) => rpc(uid, 'task_create', { p_title: title, p_description: null, p_start: start });
const legacyLineup = (await oldCreate(EMP1, 'Old lineup task')).task;
const legacyOngoing = (await oldCreate(EMP1, 'Old running task', true)).task;
const legacyDone = (await oldCreate(EMP3, 'Old finished task', true)).task;
await rpc(EMP3, 'task_complete', { p_task_id: legacyDone.id });

// Desktop attendance (already in production) comes before this upgrade.
await db.exec(mig('20261209000000_multi_office_desktop'));

console.log('Workflow migration run #1');
await db.exec(workflow);
console.log('Workflow migration run #2 (idempotency)');
await db.exec(workflow);
// Device registration was removed after this upgrade (production order).
await db.exec(mig('20261211000000_remove_device_registration'));

const todayKey = (await db.query('select public.task_today()::text d')).rows[0].d;
const plus = async (n) => (await db.query('select (public.task_today() + $1::int)::text d', [n])).rows[0].d;
const D3 = await plus(3), D5 = await plus(5), D10 = await plus(10);

// Employee + admin actions
const submit = (uid, title, priority = 'medium', description = null) => rpc(uid, 'task_create', { p_title: title, p_description: description, p_priority: priority });
const edit = (uid, id, title, priority = null, description = null) => rpc(uid, 'task_update', { p_task_id: id, p_title: title, p_description: description, p_priority: priority });
const withdraw = (uid, id) => rpc(uid, 'task_delete', { p_task_id: id });
const complete = (uid, id) => rpc(uid, 'task_complete', { p_task_id: id });
const approve = (uid, id, deadline, note = null, priority = null) => rpc(uid, 'task_admin_approve', { p_task_id: id, p_deadline: deadline, p_note: note, p_priority: priority });
const reject = (uid, id, reason = null) => rpc(uid, 'task_admin_reject', { p_task_id: id, p_reason: reason });
const adminUpdate = (uid, id, deadline = null, priority = null, reason = null) => rpc(uid, 'task_admin_update', { p_task_id: id, p_deadline: deadline, p_priority: priority, p_reason: reason });
const comment = (uid, id, note) => rpc(uid, 'task_admin_comment', { p_task_id: id, p_note: note });

console.log('\n0. Existing tasks migrated carefully');
let t = await row(legacyLineup.id);
ok(t.status === 'pending' && t.deadline === null && t.priority === 'medium', 'old Lineup task (never approved) → Pending approval', t.status);
t = await row(legacyOngoing.id);
ok(t.status === 'ongoing' && t.started_at && t.approved_at === null, 'old Ongoing task stays Ongoing with its start time');
t = await row(legacyDone.id);
ok(t.status === 'completed' && t.duration_seconds !== null, 'old Completed task unchanged');
ok((await db.query('select count(*)::int c from public.employee_tasks')).rows[0].c === 3, 'no task deleted');
let ev = await events(legacyLineup.id);
ok(ev.length === 1 && ev[0].event === 'migrated' && ev[0].from_status === 'lineup' && ev[0].to_status === 'pending', 'migration recorded once in history (not again on re-run)', ev.length);
ok((await db.query("select 1 from pg_indexes where indexname = 'employee_tasks_one_ongoing'")).rows.length === 0, 'old one-ongoing index removed');

console.log('\n1. Employee adds a task → Pending approval');
let r = await submit(EMP2, '  Prepare monthly stock report  ', 'high', '  Include all branches  ');
ok(r.ok && r.code === 'SUBMITTED', 'task submitted', r);
const A = r.task;
ok(A.status === 'pending' && A.deadline === null && A.started_at === null, 'status Pending, no deadline, not started');
ok(A.title === 'Prepare monthly stock report' && A.description === 'Include all branches' && A.priority === 'high', 'title / description trimmed, priority stored');
ok(A.employee_id === E2, 'task linked to the calling employee (from the JWT)');
ev = await events(A.id);
ok(ev.length === 1 && ev[0].event === 'submitted' && ev[0].actor_role === 'employee' && ev[0].actor_name === 'Ravi Kumar', 'submission recorded in history', ev[0]);
ok((await as(ADMIN, "select count(*)::int c from public.employee_tasks where status = 'pending'")).rows[0].c >= 1, 'admin sees the new task immediately');
ok((await db.query("select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'employee_tasks'")).rows.length === 1,
  'tasks are published for live admin notifications');
r = await rpc(EMP2, 'task_create', { p_title: 'Old page start', p_description: null, p_start: true });
ok(r.ok && r.task.status === 'pending', 'pages opened before the upgrade (p_start) still create Pending tasks');
await withdraw(EMP2, r.task.id);
ok((await rpc(EMP2, 'task_start', { p_task_id: A.id })).code === 'AUTO_START', 'old "Start task" button gets a clear message');

console.log('\n2. Admin approves with a deadline → Ongoing (1/3)');
ok((await approve(ADMIN, A.id, null)).code === 'DEADLINE_REQUIRED', 'approval without deadline → DEADLINE_REQUIRED');
ok((await approve(ADMIN, A.id, await plus(-1))).code === 'DEADLINE_IN_PAST', 'deadline in the past → DEADLINE_IN_PAST');
ok((await approve(ADMIN, A.id, await plus(800))).code === 'DEADLINE_TOO_FAR', 'deadline more than 2 years away → DEADLINE_TOO_FAR');
ok((await approve(ADMIN, A.id, D5, 'x'.repeat(1001))).code === 'NOTE_TOO_LONG', 'comment over 1000 characters rejected');
ok((await approve(ADMIN, A.id, D5, null, 'urgent')).code === 'INVALID_PRIORITY', 'unknown priority rejected');
ok((await row(A.id)).status === 'pending', 'failed approvals change nothing');
r = await approve(ADMIN, A.id, D5, '  Share the draft by Friday  ');
ok(r.ok && r.code === 'APPROVED_ONGOING' && r.ongoing_count === 1, 'approved → Ongoing, 1/3', r);
t = await row(A.id);
ok(t.status === 'ongoing' && t.deadline === D5 && t.started_at && t.approved_at && t.approved_by === ADMIN, 'deadline, approval time, approver and start time stored');
ok(t.admin_note === 'Share the draft by Friday', 'admin instructions stored on the task');
ev = await events(A.id);
ok(ev.at(-1).event === 'approved' && ev.at(-1).to_status === 'ongoing' && ev.at(-1).new_deadline === D5 && ev.at(-1).actor_name === 'Head Admin',
  'approval recorded with deadline and admin name', ev.at(-1));
ok((await approve(ADMIN, A.id, D5)).code === 'NOT_PENDING', 'approving twice → NOT_PENDING');

console.log('\n3. Two more approvals → Ongoing (3/3)');
const B = (await submit(EMP2, 'Call vendor')).task;
const C = (await submit(EMP2, 'Update price list', 'low')).task;
ok((await approve(ADMIN, B.id, D10)).ongoing_count === 2, 'second task → Ongoing 2/3');
r = await approve(ADMIN, C.id, D10);
ok(r.code === 'APPROVED_ONGOING' && r.ongoing_count === 3, 'third task → Ongoing 3/3', r);

console.log('\n4–5. A 4th task waits for approval, then goes to Line Up');
const D = (await submit(EMP2, 'Fourth task', 'medium')).task;
ok((await row(D.id)).status === 'pending', 'fourth task → Pending approval');
r = await approve(ADMIN, D.id, D10);
ok(r.ok && r.code === 'APPROVED_LINEUP' && r.ongoing_count === 3, 'approved with 3 ongoing → Line Up', r);
t = await row(D.id);
ok(t.status === 'lineup' && t.started_at === null && t.deadline === D10, 'Line Up task: deadline set, not started');
ok(await ongoingCount(E2) === 3, 'still exactly 3 ongoing');
const F = (await submit(EMP2, 'High priority task', 'high')).task;
const G = (await submit(EMP2, 'Medium, nearer deadline')).task;
const H = (await submit(EMP2, 'Low priority task', 'low')).task;
for (const [x, d] of [[F, D10], [G, D3], [H, D3]]) ok((await approve(ADMIN, x.id, d)).code === 'APPROVED_LINEUP', `"${x.title}" → Line Up`);
console.log('   (re-running the migration does not touch approved Line Up tasks)');
await db.exec(workflow);
ok((await row(D.id)).status === 'lineup' && (await row(F.id)).status === 'lineup', 'migration re-run keeps Line Up tasks as they are');

console.log('\n6. Completing an ongoing task promotes the next Line Up task automatically');
r = await complete(EMP2, A.id);
ok(r.ok && r.code === 'COMPLETED' && r.task.status === 'completed', 'task completed', r.code);
ok(r.promoted.length === 1 && r.promoted[0].id === F.id && r.promoted[0].status === 'ongoing', 'highest priority Line Up task moved to Ongoing', r.promoted.map((x) => x.title));
ok(await ongoingCount(E2) === 3, 'ongoing count back to 3/3');
ev = await events(F.id);
ok(ev.at(-1).event === 'started' && ev.at(-1).actor_role === 'system' && ev.at(-1).from_status === 'lineup', 'automatic promotion recorded in history');
r = await complete(EMP2, B.id);
ok(r.promoted[0]?.id === G.id, 'same priority: the nearer deadline goes first', r.promoted.map((x) => x.title));
r = await complete(EMP2, C.id);
ok(r.promoted[0]?.id === D.id, 'then medium priority approved earlier, before low priority', r.promoted.map((x) => x.title));
ok((await complete(EMP2, A.id)).code === 'ALREADY_COMPLETED', 'completing twice changes nothing');
ok((await complete(EMP2, H.id)).code === 'TASK_NOT_ONGOING', 'a Line Up task cannot be completed');
const P = (await submit(EMP2, 'Still pending')).task;
r = await complete(EMP2, P.id);
ok(!r.ok && /waiting for admin approval/.test(r.message), 'a Pending task cannot be completed', r.message);
const done = await row(A.id);
ok(done.duration_seconds === Math.floor((Date.parse(done.completed_at) - Date.parse(done.started_at)) / 1000), 'time taken = completion − start (server timestamps)');

console.log('\n7. Admin assigns / changes a deadline → the employee sees it');
let mine = (await as(EMP2, 'select deadline::text d from public.employee_tasks where id = $1', [D.id])).rows[0];
ok(mine.d === D10, 'employee reads the admin-assigned deadline', mine);
r = await adminUpdate(ADMIN, D.id, D3, null, 'Client moved the meeting');
ok(r.ok && r.code === 'UPDATED' && r.task.deadline === D3, 'admin changes the deadline', r);
ev = await events(D.id);
ok(ev.at(-1).event === 'deadline_changed' && ev.at(-1).old_deadline === D10 && ev.at(-1).new_deadline === D3 && ev.at(-1).note === 'Client moved the meeting',
  'deadline change recorded with old date, new date and reason', ev.at(-1));
r = await adminUpdate(ADMIN, H.id, null, 'high');
ok(r.ok && r.task.priority === 'high' && (await events(H.id)).at(-1).event === 'priority_changed', 'priority change recorded');
ok((await adminUpdate(ADMIN, D.id, D3)).code === 'UNCHANGED', 'same deadline again → UNCHANGED (no history noise)');
ok((await adminUpdate(ADMIN, D.id, await plus(-2))).code === 'DEADLINE_IN_PAST', 'cannot move a deadline into the past');
ok((await adminUpdate(ADMIN, P.id, D3)).code === 'NOT_EDITABLE', 'pending task gets its deadline at approval');
ok((await adminUpdate(ADMIN, A.id, D3)).code === 'NOT_EDITABLE', 'completed task deadline cannot be changed');
r = await comment(ADMIN, D.id, 'Please attach the invoice');
ok(r.ok && r.task.admin_note === 'Please attach the invoice' && (await events(D.id)).at(-1).event === 'comment', 'admin comment stored on the task and in history');
ok((await comment(ADMIN, D.id, '   ')).code === 'NOTE_REQUIRED', 'empty comment rejected');
ok((await comment(ADMIN, A.id, 'Great work')).ok && (await row(A.id)).admin_note === 'Great work', 'admin can comment on a completed task');

console.log('\n8. Employees cannot set or change deadlines');
const sigs = (await db.query(`
  select p.proname, pg_get_function_identity_arguments(p.oid) args
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('task_create', 'task_update', 'task_delete', 'task_complete', 'task_start')`)).rows;
ok(sigs.length === 5 && sigs.every((s) => !/deadline|date|timestamp|employee_id/.test(s.args)), 'no employee function accepts a deadline, date or employee id', sigs);
await expectErr('direct UPDATE of the deadline is denied', () => as(EMP2, 'update public.employee_tasks set deadline = $1 where id = $2', [D10, D.id]), /permission denied/);
for (const [fn, call] of [
  ['task_admin_update', () => adminUpdate(EMP2, D.id, D10)],
  ['task_admin_approve', () => approve(EMP2, P.id, D10)],
  ['task_admin_reject', () => reject(EMP2, P.id)],
  ['task_admin_comment', () => comment(EMP2, D.id, 'hi')],
]) ok((await call()).code === 'NOT_ADMIN', `employee calling ${fn} → NOT_ADMIN`);
ok((await edit(EMP2, D.id, 'Renamed')).code === 'TASK_LOCKED', 'approved task cannot be edited by the employee');
ok((await withdraw(EMP2, D.id)).code === 'TASK_LOCKED', 'approved task cannot be deleted by the employee');
ok((await row(D.id)).deadline === D3, 'deadline unchanged');
r = await edit(EMP2, P.id, ' Still pending v2 ', 'high', 'More detail');
ok(r.ok && r.task.title === 'Still pending v2' && r.task.priority === 'high' && r.task.description === 'More detail', 'pending task can be edited (title, description, priority)');
ok((await edit(EMP2, P.id, '')).code === 'TITLE_REQUIRED', 'edit validates the title');
const W = (await submit(EMP2, 'Withdraw me')).task;
r = await withdraw(EMP2, W.id);
ok(r.ok && !(await row(W.id)) && (await events(W.id)).length === 0, 'pending task can be withdrawn (with its history)');

console.log('\n9. Deadline passes → Overdue (task stays Ongoing)');
// The deadline of an ongoing task passed (set directly: the API never accepts past dates).
await db.query("update public.employee_tasks set deadline = public.task_today() - 2 where id = $1", [G.id]);
let stats = (await as(ADMIN, 'select * from public.task_employee_stats() where employee_id = $1', [E2])).rows[0];
ok(stats.overdue === 1 && stats.ongoing === 3, 'overdue counted while the task stays Ongoing', stats);
ok((await row(G.id)).status === 'ongoing', 'overdue task is not completed or moved automatically');
let ov = await rpc(ADMIN, 'task_overview', { p_employee_id: E2 });
ok(ov.overdue === 1, 'overview shows 1 overdue task', ov);
r = await complete(EMP2, G.id);
ok(r.ok && /2 day\(s\) after the deadline/.test((await events(G.id)).at(-1).note), 'late completion recorded in history', (await events(G.id)).at(-1).note);
stats = (await as(ADMIN, 'select * from public.task_employee_stats() where employee_id = $1', [E2])).rows[0];
ok(stats.overdue === 0 && stats.completed_late === 1 && stats.completed_on_time === 3, 'completed on time vs late', stats);
ok(r.promoted[0]?.id === H.id, 'next Line Up task promoted after the late completion');

console.log('\n10. Never more than 3 ongoing (database rule, any role)');
await approve(ADMIN, P.id, D10);
ok(await ongoingCount(E2) === 3 && (await row(P.id)).status === 'lineup', 'Line Up holds the extra task');
await expectErr('direct SQL cannot move a 4th task to Ongoing', () =>
  db.query("update public.employee_tasks set status = 'ongoing', started_at = now() where id = $1", [P.id]), /at most 3 ongoing/);
await expectErr('direct SQL cannot insert a 4th ongoing task', () =>
  db.query("insert into public.employee_tasks (employee_id, title, status, started_at) values ($1, 'x', 'ongoing', now())", [E2]), /at most 3 ongoing/);
ok(await ongoingCount(E2) === 3, 'still 3 ongoing');
// Five approvals in a row for a fresh employee.
const five = [];
for (let i = 1; i <= 5; i++) five.push((await submit(EMP4, `Burst ${i}`)).task);
const codes = [];
for (const x of five) codes.push((await approve(ADMIN, x.id, D10)).code);
ok(codes.filter((c) => c === 'APPROVED_ONGOING').length === 3 && codes.filter((c) => c === 'APPROVED_LINEUP').length === 2, '5 approvals → 3 Ongoing + 2 Line Up', codes);

console.log('\n11. Rejection');
const R = (await submit(EMP3, 'Buy a new printer')).task;
r = await reject(ADMIN, R.id, 'Not in this quarter’s budget');
ok(r.ok && r.code === 'REJECTED' && r.task.status === 'rejected' && r.task.rejected_by === ADMIN, 'admin rejects a pending task', r);
ok(r.task.admin_note === 'Not in this quarter’s budget', 'reason shown to the employee');
ok((await reject(ADMIN, R.id)).code === 'NOT_PENDING' && (await approve(ADMIN, R.id, D5)).code === 'NOT_PENDING', 'rejected task cannot be approved or rejected again');
ok((await complete(EMP3, R.id)).code === 'TASK_NOT_ONGOING', 'rejected task cannot be completed');
ok((await withdraw(EMP3, R.id)).code === 'TASK_LOCKED', 'rejected task stays as history');
await expectErr('rejected task cannot be changed with direct SQL', () => db.query("update public.employee_tasks set title = 'x' where id = $1", [R.id]), /cannot be changed/);
const inactiveTask = (await submit(EMP1, 'Before deactivation')).task;
await db.query('update public.employees set is_active = false where id = $1', [E1]);
ok((await approve(ADMIN, inactiveTask.id, D5)).code === 'EMPLOYEE_INACTIVE', 'task of an inactive employee cannot be approved');
ok((await reject(ADMIN, inactiveTask.id, 'Employee left')).ok, '…but can be rejected');
await db.query('update public.employees set is_active = true where id = $1', [E1]);

console.log('\n12. History protection (trigger, every role)');
await expectErr('completed task cannot be deleted', () => db.query('delete from public.employee_tasks where id = $1', [A.id]), /permanent history/);
await expectErr('ongoing task cannot be deleted', () => db.query('delete from public.employee_tasks where id = $1', [H.id]), /permanent history/);
await expectErr('completed task cannot be modified', () => db.query('update public.employee_tasks set duration_seconds = 1 where id = $1', [A.id]), /cannot be changed/);
await expectErr('ongoing task cannot go back to Line Up', () => db.query("update public.employee_tasks set status = 'lineup', started_at = null where id = $1", [H.id]), /start time|cannot move/);
await expectErr('start time cannot be moved', () => db.query("update public.employee_tasks set started_at = now() - interval '9 hours' where id = $1", [H.id]), /keeps its start time/);
await expectErr('task owner cannot be changed', () => db.query('update public.employee_tasks set employee_id = $1 where id = $2', [E3, H.id]), /owner/);
await expectErr('Line Up task without a deadline is rejected', () =>
  db.query("insert into public.employee_tasks (employee_id, title, status, approved_at) values ($1, 'bad', 'lineup', now())", [E3]), /employee_tasks_state/);

console.log('\n13. Who can read what (RLS)');
let rows = (await as(EMP2, 'select employee_id from public.employee_tasks')).rows;
ok(rows.length > 0 && rows.every((x) => x.employee_id === E2), 'employee sees only own tasks');
rows = (await as(EMP2, 'select * from public.employee_task_events')).rows;
ok(rows.length > 0 && rows.every((x) => x.employee_id === E2), 'employee sees only the history of own tasks');
ok((await as(EMP2, 'select * from public.employee_task_events where task_id = $1', [R.id])).rows.length === 0, 'employee cannot read another employee’s task history');
const allEvents = (await db.query('select count(*)::int c from public.employee_task_events')).rows[0].c;
ok((await as(ADMIN, 'select * from public.employee_task_events')).rows.length === allEvents, 'admin sees all task history');
ok((await as(STRANGER, 'select * from public.employee_task_events')).rows.length === 0, 'signed-in user without a profile sees no history');
await expectErr('anonymous visitors cannot read task history', () => as(undefined, 'select * from public.employee_task_events'), /permission denied/);
await expectErr('employees cannot write history directly', () => as(EMP2, "insert into public.employee_task_events (task_id, employee_id, event, actor_role) values ($1, $2, 'comment', 'admin')", [D.id, E2]), /permission denied/);
await expectErr('admin cannot UPDATE tasks directly either', () => as(ADMIN, "update public.employee_tasks set deadline = $1", [D10]), /permission denied/);
await expectErr('anon cannot call admin functions', () => as(undefined, 'select public.task_admin_approve($1, $2)', [P.id, D10]), /permission denied/);
await expectErr('internal helpers are not callable (fill slots)', () => as(EMP2, 'select public.task_fill_slots($1)', [E2]), /permission denied/);
await expectErr('internal helpers are not callable (lock)', () => as(ADMIN, 'select public.task_lock_employee($1)', [E2]), /permission denied/);
await expectErr('internal helpers are not callable (log)', () => as(EMP2, "select public.task_log(t, 'comment', 'admin') from public.employee_tasks t limit 1"), /permission denied/);

console.log('\n14. Caller checks + rate limit');
ok((await submit(STRANGER, 'x')).code === 'NO_EMPLOYEE_PROFILE', 'user without employee profile → NO_EMPLOYEE_PROFILE');
ok((await submit(ADMIN, 'x')).code === 'NO_EMPLOYEE_PROFILE', 'admin account cannot submit employee tasks');
ok((await submit(null, 'x')).code === 'NOT_AUTHENTICATED', 'no user id in token → NOT_AUTHENTICATED');
ok((await approve(null, P.id, D5)).code === 'NOT_AUTHENTICATED', 'admin function without session → NOT_AUTHENTICATED');
ok((await submit(EMP3, 'x'.repeat(151))).code === 'TITLE_TOO_LONG' && (await submit(EMP3, 'ok', 'urgent')).code === 'INVALID_PRIORITY', 'title length and priority validated');
await db.query('update public.employees set is_active = false where id = $1', [E9]);
ok((await submit(INACTIVE, 'x')).code === 'EMPLOYEE_INACTIVE', 'inactive employee → EMPLOYEE_INACTIVE');
const recent = (await db.query("select count(*)::int c from public.employee_tasks where employee_id = $1 and created_at > now() - interval '10 minutes'", [E3])).rows[0].c;
const bulk = [];
for (let i = recent; i < 30; i++) bulk.push(await submit(EMP3, `Bulk ${i}`));
ok(bulk.length > 0 && bulk.every((b) => b.ok), 'up to 30 tasks in 10 minutes accepted', { recent, made: bulk.length });
ok((await submit(EMP3, 'Bulk 30')).code === 'RATE_LIMITED', '31st task in 10 minutes → RATE_LIMITED');
await db.query("delete from public.employee_tasks where employee_id = $1 and title like 'Bulk %'", [E3]);

console.log('\n15. Reporting');
const counts = (await db.query(`select count(*)::int total,
  count(*) filter (where status='pending')::int pending, count(*) filter (where status='lineup')::int lineup,
  count(*) filter (where status='ongoing')::int ongoing, count(*) filter (where status='completed')::int completed,
  count(*) filter (where status='rejected')::int rejected from public.employee_tasks`)).rows[0];
ov = await rpc(ADMIN, 'task_overview', {});
ok(['total', 'pending', 'lineup', 'ongoing', 'completed', 'rejected'].every((k) => ov[k] === counts[k]), 'admin overview counts every status', { ov, counts });
ok(ov.completed_on_time === 3 && ov.completed_late === 1, 'overview: completed on time vs late', ov);
ov = await rpc(EMP2, 'task_overview', { p_employee_id: E3 });
ok(ov.total === 0, 'employee cannot get another employee’s numbers (RLS)');
stats = (await as(ADMIN, 'select * from public.task_employee_stats() order by employee_id')).rows;
ok(stats.find((s) => s.employee_id === E4)?.ongoing === 3 && stats.find((s) => s.employee_id === E4)?.lineup === 2, 'employee-wise ongoing count (3/3) and Line Up', stats.find((s) => s.employee_id === E4));
ok((await as(EMP2, 'select * from public.task_employee_stats()')).rows.every((s) => s.employee_id === E2), 'employee gets only own numbers');
const days = (await as(ADMIN, 'select * from public.task_daily_summary($1, 30)', [E2])).rows;
ok(days.length >= 1 && days[0].task_date.toISOString().slice(0, 10) === todayKey && days[0].completed === 4, 'daily history includes the new statuses', days[0]);

console.log('\n16. Attendance unaffected');
const punch = (await as(EMP2, 'select public.record_punch($1, $2, $3, $4, now()) as r', ['in', OLAT + 0.0018, OLNG, 12])).rows[0].r;
ok(punch.ok && punch.code === 'SUCCESS', 'Punch In inside the geofence still works', punch);
const far = (await as(EMP3, 'select public.record_punch($1, $2, $3, $4, now()) as r', ['in', OLAT + 0.0045, OLNG, 12])).rows[0].r;
ok(!far.ok && far.code === 'OUTSIDE_RADIUS', 'geofence still rejects 500 m', far);
ok(await ongoingCount(E2) === 3, 'punching does not touch tasks');

console.log('\n17. Rollback to the previous version');
const before = (await db.query('select count(*)::int c from public.employee_tasks')).rows[0].c;
const eventsBefore = (await db.query('select count(*)::int c from public.employee_task_events')).rows[0].c;
await db.exec(rollback);
ok((await db.query('select count(*)::int c from public.employee_tasks_backup_20261210')).rows[0].c === before, 'every task saved in the backup table');
ok((await db.query('select count(*)::int c from public.employee_task_events_backup_20261210')).rows[0].c === eventsBefore, 'every history entry saved in the backup table');
await expectErr('backup tables are not readable from the browser', () => as(ADMIN, 'select * from public.employee_tasks_backup_20261210'), /permission denied/);
ok((await db.query("select to_regclass('public.employee_task_events') t")).rows[0].t === null, 'history table removed');
const statuses = (await db.query('select distinct status from public.employee_tasks order by 1')).rows.map((x) => x.status).join();
ok(statuses === 'completed,lineup,ongoing', 'only the old statuses remain', statuses);
ok((await db.query("select max(c)::int m from (select count(*) c from public.employee_tasks where status = 'ongoing' group by employee_id) x")).rows[0].m === 1, 'one ongoing task per employee again');
ok((await row(R.id)) === undefined, 'rejected task removed from the list (kept in backup)');
ok((await row(A.id)).status === 'completed', 'completed tasks unchanged');
r = await oldCreate(EMP3, 'After rollback');
ok(r.ok && r.task.status === 'lineup', 'old flow works: create Lineup task');
ok((await rpc(EMP3, 'task_start', { p_task_id: r.task.id })).code === 'STARTED', 'old flow works: Start task');
ok((await rpc(EMP3, 'task_complete', { p_task_id: r.task.id })).code === 'COMPLETED', 'old flow works: Complete task');
await db.exec(rollback);
ok(true, 'rollback can be run twice');
await db.exec(workflow);
ok((await submit(EMP3, 'After reinstall')).code === 'SUBMITTED', 'upgrade can be installed again after rollback');
ok((await db.query("select count(*)::int c from public.employee_tasks where status = 'lineup'")).rows[0].c === 0, 'reinstall moves unapproved Lineup tasks to Pending again');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
