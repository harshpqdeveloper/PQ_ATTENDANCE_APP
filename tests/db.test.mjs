import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Runs the real migration in an in-memory PostgreSQL (PGlite) with stubs for
// Supabase's auth schema and roles, then verifies punches, RLS and auditing.
//   node tests/db.test.mjs                   → the base migration only
//   node tests/db.test.mjs --schema=current  → the same checks on every migration
//                                              in production order (current schema)
const read = (name) => readFileSync(fileURLToPath(new URL(`../supabase/migrations/${name}.sql`, import.meta.url)), 'utf8');
const schema = read('20261127000000_pq_attendance');
const CURRENT = process.argv.includes('--schema=current');
const CHAIN = [
  '20261127000000_pq_attendance', '20261203000000_device_binding', '20261204000000_gps_diagnostics',
  '20261208000000_task_management', '20261209000000_multi_office_desktop', '20261210000000_task_approval_workflow',
  '20261211000000_remove_device_registration', '20261212000000_radius_3km', '20261218000000_photo_attendance_requests',
  '20261219000000_late_punch_control', '20261220000000_late_allowance_notice',
];
const db = new PGlite();

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label, extra !== undefined ? JSON.stringify(extra) : ''); }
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

if (CURRENT) {
  for (const name of CHAIN) {
    console.log(`Migration ${name}`);
    await db.exec(read(name));
  }
  for (const name of CHAIN.slice(-2)) {
    console.log(`Migration ${name} run #2 (idempotency)`);
    await db.exec(read(name));
  }
} else {
  console.log('Schema run #1');
  await db.exec(schema);
  console.log('Schema run #2 (idempotency)');
  await db.exec(schema);
}

const EMP1 = '11111111-1111-1111-1111-111111111111';
const EMP2 = '22222222-2222-2222-2222-222222222222';
const ADMIN = '33333333-3333-3333-3333-333333333333';
await db.exec(`
  insert into auth.users values ('${EMP1}','e001@x.local'),('${EMP2}','e002@x.local'),('${ADMIN}','admin@x.com');
  insert into public.employees (user_id, employee_code, full_name) values ('${EMP1}','E001','Asha Patil'),('${EMP2}','E002','Ravi Shah');
  insert into public.admin_users (user_id, full_name, email) values ('${ADMIN}','Head Admin','admin@x.com');
  insert into auth.sessions (user_id) values ('${EMP1}');
  insert into auth.refresh_tokens (user_id) values ('${EMP1}');
`);

const OLAT = 19.1232245, OLNG = 72.8764886;
const as = async (uid, sql, params = []) => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); select set_config('request.headers', '{"user-agent":"TestUA/1.0","x-forwarded-for":"203.0.113.9, 10.0.0.1"}', false);`);
  if (uid) await db.exec('set role authenticated');
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
};
const punch = async (uid, action, lat, lng, acc, capturedSql = 'now()') => {
  const r = await as(uid, `select public.record_punch($1, $2, $3, $4, ${capturedSql}) as r`, [action, lat, lng, acc]);
  return r.rows[0].r;
};

console.log('\nEmployee punches');
let r = await punch(EMP1, 'in', OLAT + 0.0003, OLNG, 20);
ok(r.ok && r.code === 'SUCCESS', 'E001 punch in ~33 m from office', r);
ok(r.distance_m > 30 && r.distance_m < 36, 'server-computed distance ≈ 33 m', r.distance_m);
r = await punch(EMP1, 'in', OLAT, OLNG + 0.0001, 15);
ok(!r.ok && r.code === 'ALREADY_PUNCHED_IN', 'duplicate punch in rejected', r.code);
r = await punch(EMP1, 'out', OLAT, OLNG + 0.0001, 15);
ok(!r.ok && r.code === 'PUNCH_OUT_TOO_SOON', 'punch out < 1 min rejected', r.code);
r = await punch(EMP2, 'out', OLAT, OLNG + 0.0001, 15);
ok(!r.ok && r.code === 'NOT_PUNCHED_IN', 'punch out before punch in rejected', r.code);
r = await punch(EMP2, 'in', OLAT + 0.009, OLNG, 15);
ok(!r.ok && r.code === 'OUTSIDE_RADIUS' && r.distance_m > 900, 'punch in ~1 km away rejected', r);
r = await punch(EMP2, 'in', OLAT, OLNG + 0.0002, 80);
ok(!r.ok && r.code === 'LOW_ACCURACY', 'accuracy ±80 m rejected (threshold 50)', r.code);
r = await punch(EMP2, 'in', OLAT, OLNG + 0.0002, 10, `now() - interval '10 minutes'`);
ok(!r.ok && r.code === 'STALE_LOCATION', '10-minute-old reading rejected', r.code);
r = await punch(EMP2, 'in', OLAT, OLNG + 0.0002, 10, 'null');
ok(!r.ok && r.code === 'STALE_LOCATION', 'missing capture time rejected', r.code);
r = await punch(EMP2, 'in', 200, OLNG, 10);
ok(!r.ok && r.code === 'INVALID_COORDINATES', 'invalid latitude rejected', r.code);
r = await punch(EMP2, 'in', OLAT, OLNG, 0);
ok(!r.ok && r.code === 'INVALID_ACCURACY', 'zero accuracy rejected', r.code);
r = await punch(EMP2, 'in', OLAT, OLNG, 0.5);
ok(r.ok, 'exact office coords accepted but…', r.code);
let lg = await db.query(`select flags, ip_address, user_agent from public.attendance_location_logs where result_code='SUCCESS' and employee_id=(select id from public.employees where employee_code='E002')`);
ok(lg.rows[0].flags.includes('EXACT_OFFICE_COORDINATES') && lg.rows[0].flags.includes('UNREALISTIC_ACCURACY'), '…flagged as suspicious', lg.rows[0].flags);
ok(lg.rows[0].ip_address === '203.0.113.9' && lg.rows[0].user_agent === 'TestUA/1.0', 'IP + user agent logged from request headers', lg.rows[0]);
r = await punch(null, 'in', OLAT, OLNG, 10);
ok(!r.ok && r.code === 'NOT_AUTHENTICATED', 'unauthenticated call rejected', r.code);

// late flag & dates (since 20261219000000 the rule uses whole minutes: 10:15:59 is on time)
const IST_IN = CURRENT ? "date_trunc('minute', punch_in_at at time zone 'Asia/Kolkata')::time" : "(punch_in_at at time zone 'Asia/Kolkata')::time";
let a = await db.query(`select attendance_date, (now() at time zone 'Asia/Kolkata')::date as ist, punch_in_source, is_late, (${IST_IN} > '10:15') as after_grace from public.attendance a join public.employees e on e.id=a.employee_id where e.employee_code='E001'`);
ok(String(a.rows[0].attendance_date) === String(a.rows[0].ist), 'attendance_date is Asia/Kolkata date');
ok(a.rows[0].is_late === a.rows[0].after_grace, 'is_late matches 10:00 + 15 min grace rule', a.rows[0]);

console.log('\nPunch out after 2 hours');
await db.exec(`select set_config('app.change_source','punch',false); update public.attendance set punch_in_at = now() - interval '2 hours' where employee_id=(select id from public.employees where employee_code='E001'); select set_config('app.change_source','',false);`);
r = await punch(EMP1, 'out', OLAT - 0.0002, OLNG, 12);
ok(r.ok && r.attendance.work_minutes === 120, 'punch out OK, work_minutes = 120', r.attendance?.work_minutes);
r = await punch(EMP1, 'out', OLAT - 0.0002, OLNG, 12);
ok(!r.ok && r.code === 'ALREADY_PUNCHED_OUT', 'second punch out rejected', r.code);

console.log('\nRow Level Security');
let q = await as(EMP1, 'select count(*)::int c from public.attendance');
ok(q.rows[0].c === 1, 'employee sees only own attendance (1 row)', q.rows[0].c);
q = await as(EMP1, 'select count(*)::int c from public.employees');
ok(q.rows[0].c === 1, 'employee sees only own profile', q.rows[0].c);
q = await as(EMP1, 'select count(*)::int c from public.attendance_location_logs');
const own = (await db.query(`select count(*)::int c from public.attendance_location_logs where user_id='${EMP1}'`)).rows[0].c;
ok(q.rows[0].c === own, 'employee sees only own location logs', [q.rows[0].c, own]);
q = await as(EMP1, 'select count(*)::int c from public.attendance_audit_logs');
ok(q.rows[0].c === 0, 'employee cannot read audit logs');
q = await as(ADMIN, 'select count(*)::int c from public.attendance');
ok(q.rows[0].c === 2, 'admin sees all attendance', q.rows[0].c);
const expectErr = async (label, fn, re) => {
  try { await fn(); ok(false, label, 'no error'); }
  catch (e) { ok(!re || re.test(e.message), label, e.message); }
};
await expectErr('employee cannot INSERT attendance directly', () => as(EMP1, `insert into public.attendance (employee_id, attendance_date, punch_in_at) values ((select public.my_employee_id()), current_date - 1, now() - interval '1 day')`), /permission denied/);
await expectErr('employee cannot UPDATE attendance directly', () => as(EMP1, `update public.attendance set punch_in_at = now()`), /permission denied/);
await expectErr('admin cannot UPDATE attendance directly (must use audited RPC)', () => as(ADMIN, `update public.attendance set punch_in_at = now()`), /permission denied/);
await expectErr('employee cannot update office settings', async () => {
  const res = await as(EMP1, `update public.office_settings set radius_m = 2000 returning id`);
  if (res.rows.length === 0) throw new Error('blocked by RLS (0 rows)');
}, /RLS|permission/);
await expectErr('employee cannot call admin_save_attendance', () => as(EMP1, `select public.admin_save_attendance((select public.my_employee_id()), current_date, now() - interval '1 hour', null, 'trying to cheat')`), /Only administrators/);
await expectErr('anon cannot read employees', async () => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false); set role anon`);
  try { await db.query('select * from public.employees'); } finally { await db.exec('reset role'); }
}, /permission denied/);

console.log('\nAdmin corrections + audit');
const e2 = (await db.query(`select id from public.employees where employee_code='E002'`)).rows[0].id;
const e1 = (await db.query(`select id from public.employees where employee_code='E001'`)).rows[0].id;
await expectErr('reason shorter than 5 chars rejected', () => as(ADMIN, `select public.admin_save_attendance($1, (now() at time zone 'Asia/Kolkata')::date - 1, ((now() at time zone 'Asia/Kolkata')::date - 1 + time '10:05') at time zone 'Asia/Kolkata', null, 'no')`, [e1]), /at least 5/);
await expectErr('punch out before punch in rejected', () => as(ADMIN, `select public.admin_save_attendance($1, (now() at time zone 'Asia/Kolkata')::date - 1, ((now() at time zone 'Asia/Kolkata')::date - 1 + time '10:05') at time zone 'Asia/Kolkata', ((now() at time zone 'Asia/Kolkata')::date - 1 + time '09:05') at time zone 'Asia/Kolkata', 'Forgot to punch')`, [e1]), /after Punch In/);
await expectErr('future date rejected', () => as(ADMIN, `select public.admin_save_attendance($1, (now() at time zone 'Asia/Kolkata')::date + 1, now() + interval '1 day', null, 'Forgot to punch')`, [e1]), /future/);
await expectErr('punch in on a different day than attendance date rejected', () => as(ADMIN, `select public.admin_save_attendance($1, (now() at time zone 'Asia/Kolkata')::date - 2, ((now() at time zone 'Asia/Kolkata')::date - 1 + time '10:05') at time zone 'Asia/Kolkata', null, 'Forgot to punch')`, [e1]), /attendance date/);
q = await as(ADMIN, `select * from public.admin_save_attendance($1, (now() at time zone 'Asia/Kolkata')::date - 1, ((now() at time zone 'Asia/Kolkata')::date - 1 + time '10:40') at time zone 'Asia/Kolkata', ((now() at time zone 'Asia/Kolkata')::date - 1 + time '19:10') at time zone 'Asia/Kolkata', 'Mobile battery dead – verified by manager', 'Manual entry')`, [e1]);
ok(q.rows[0].work_minutes === 510 && q.rows[0].is_late === true && q.rows[0].punch_in_source === 'admin' && q.rows[0].is_corrected, 'missed day created: 8h30m, late, source=admin', q.rows[0]);
q = await as(ADMIN, `select * from public.admin_save_attendance($1, (now() at time zone 'Asia/Kolkata')::date - 1, ((now() at time zone 'Asia/Kolkata')::date - 1 + time '10:05') at time zone 'Asia/Kolkata', ((now() at time zone 'Asia/Kolkata')::date - 1 + time '19:10') at time zone 'Asia/Kolkata', 'Correct time per CCTV review', null)`, [e1]);
ok(q.rows[0].is_late === false && q.rows[0].work_minutes === 545, 'correction recalculates late flag and hours', q.rows[0]);
let au = await as(ADMIN, `select action, reason, changed_by, changed_by_name, source, old_data is not null as has_old from public.attendance_audit_logs where entity_type='attendance' order by id`);
ok(au.rows.length === 2 && au.rows[0].action === 'create' && au.rows[1].action === 'update' && au.rows[1].has_old, 'audit rows: create + update with old data', au.rows);
ok(au.rows.every(x => x.changed_by === ADMIN && x.changed_by_name === 'Head Admin' && x.source === 'admin'), 'audit rows record admin id/name/source');
ok(au.rows[1].reason === 'Correct time per CCTV review', 'audit stores the mandatory reason');
const attId = (await db.query(`select id from public.attendance where employee_id=$1 and attendance_date = (now() at time zone 'Asia/Kolkata')::date - 1`, [e1])).rows[0].id;
q = await as(ADMIN, `select public.admin_delete_attendance($1, 'Duplicate test entry') as d`, [attId]);
ok(q.rows[0].d === true, 'admin delete with reason');
au = await as(ADMIN, `select action, old_data->>'id' as oid from public.attendance_audit_logs where action='delete'`);
ok(au.rows.length === 1 && au.rows[0].oid === attId, 'delete audited with old data');
q = await as(ADMIN, `update public.office_settings set radius_m = 120 returning radius_m, updated_by`);
ok(q.rows[0].radius_m === 120 && q.rows[0].updated_by === ADMIN, 'admin can update office settings (stamped)', q.rows[0]);
q = await as(ADMIN, `insert into public.holidays (holiday_date, name) values ('2026-12-25', 'Christmas') returning created_by`);
ok(q.rows[0].created_by === ADMIN, 'admin can add holiday');
au = await db.query(`select entity_type, count(*)::int c from public.attendance_audit_logs group by 1 order by 1`);
ok(au.rows.find(x => x.entity_type === 'office_settings')?.c === 1 && au.rows.find(x => x.entity_type === 'holiday')?.c === 1, 'settings + holiday changes audited', au.rows);
const punchesAudited = (await db.query(`select count(*)::int c from public.attendance_audit_logs where source='punch'`)).rows[0].c;
ok(punchesAudited === 0, 'employee GPS punches are not mixed into admin audit');
await expectErr('audit log rows are immutable (UPDATE)', () => db.query(`update public.attendance_audit_logs set reason = 'tampered'`), /immutable/);
await expectErr('audit log rows are immutable (DELETE)', () => db.query(`delete from public.attendance_audit_logs`), /immutable/);
await expectErr('only one office_settings row allowed', () => db.query(`insert into public.office_settings (id, latitude, longitude) values (2, 1, 1)`), /singleton|check/);
await expectErr('employee code format enforced', () => db.query(`insert into public.employees (employee_code, full_name) values ('bad code!', 'X Y')`), /employees_code_format/);

console.log('\nService role');
await db.exec('set role service_role');
q = await db.query(`select public.revoke_user_sessions('${EMP1}') as ok`);
await db.exec('reset role');
const left = (await db.query(`select (select count(*) from auth.sessions)::int s, (select count(*) from auth.refresh_tokens)::int t`)).rows[0];
ok(q.rows[0].ok === true && left.s === 0 && left.t === 0, 'revoke_user_sessions clears sessions + refresh tokens', left);
await expectErr('authenticated users cannot call revoke_user_sessions', () => as(EMP1, `select public.revoke_user_sessions('${EMP2}')`), /permission denied/);

q = await as(EMP1, 'select public.get_server_context() as c');
ok(q.rows[0].c.timezone === 'Asia/Kolkata' && q.rows[0].c.today, 'get_server_context returns IST date', q.rows[0].c);

if (CURRENT) {
  console.log('\nRadius up to 3 km (20261212000000_radius_3km)');
  q = await as(ADMIN, `update public.office_settings set radius_m = 3000 returning radius_m`);
  ok(q.rows[0].radius_m === 3000, 'admin can set a 3000 m (3 km) radius', q.rows[0]);
  await expectErr('radius above 3000 m is rejected', () => as(ADMIN, `update public.office_settings set radius_m = 3001`), /office_settings_radius/);
  await expectErr('radius below 10 m is still rejected', () => as(ADMIN, `update public.office_settings set radius_m = 9`), /office_settings_radius/);
  const E3 = '44444444-4444-4444-4444-444444444444', E4 = '55555555-5555-5555-5555-555555555555';
  await db.exec(`
    insert into auth.users values ('${E3}','e003@x.local'),('${E4}','e004@x.local');
    insert into public.employees (user_id, employee_code, full_name) values ('${E3}','E003','Neha Rao'),('${E4}','E004','Amit Jain');
  `);
  r = await punch(E3, 'in', OLAT + 0.0225, OLNG, 20);
  ok(r.ok && r.code === 'SUCCESS' && r.radius_m === 3000 && r.distance_m > 2400 && r.distance_m < 2600, 'punch in ~2.5 km away succeeds with a 3 km radius', r);
  r = await punch(E4, 'in', OLAT + 0.029, OLNG, 20);
  ok(!r.ok && r.code === 'OUTSIDE_RADIUS' && r.distance_m > 3000, 'punch in ~3.2 km away is blocked (outside 3 km)', r);
  r = await punch(E4, 'in', OLAT + 0.0225, OLNG, 80);
  ok(!r.ok && r.code === 'LOW_ACCURACY', 'accuracy rule unchanged with a 3 km radius', r);
  q = await as(ADMIN, `update public.office_settings set radius_m = 120 returning radius_m`);
  ok(q.rows[0].radius_m === 120, 'radius can be lowered again', q.rows[0]);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
