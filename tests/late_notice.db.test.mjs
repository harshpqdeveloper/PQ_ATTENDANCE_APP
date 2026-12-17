import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// One-time "all late punch-in allowances used" notice (20261220000000) on top
// of every earlier migration, in production order, with real data in place:
//   * only employees with 3 or more late DATES in the month get it — the same
//     count as the late punch-in control; fewer than 3, other months, 10:15
//     (on time) and pending late requests do not count,
//   * the exact text; one notice per employee (running again sends nothing),
//   * it is sent only during that month,
//   * employees see only their own notice; seen / acknowledged are recorded
//     once; nobody can write notices directly; administrators see delivery,
//   * attendance and every other table stay unchanged.
const mig = (name) => readFileSync(fileURLToPath(new URL(`../supabase/migrations/${name}.sql`, import.meta.url)), 'utf8');
const MIGRATION = '20261220000000_late_allowance_notice';
const db = new PGlite();

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label, extra !== undefined ? JSON.stringify(extra) : ''); }
};
const throws = async (fn, label, re) => {
  try { await fn(); ok(false, label, 'did not throw'); }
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
for (const name of [
  '20261127000000_pq_attendance', '20261203000000_device_binding', '20261204000000_gps_diagnostics',
  '20261208000000_task_management', '20261209000000_multi_office_desktop', '20261210000000_task_approval_workflow',
  '20261211000000_remove_device_registration', '20261212000000_radius_3km', '20261218000000_photo_attendance_requests',
  '20261219000000_late_punch_control',
]) await db.exec(mig(name));

const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EMP = Array.from({ length: 12 }, (_, i) => U(i + 1)); // E001 … E012 (EMP[0] = E001)
const ADMIN = U(90); // administrator without an employee record
const SELF = U(92);  // an administrator who is also an employee (E099)
await db.exec(`
  insert into auth.users select id, 'u' || n || '@x.local' from (values ${EMP.map((u, i) => `('${u}'::uuid, ${i + 1})`).join(',')}) v(id, n);
  insert into auth.users values ('${ADMIN}','admin@x.com'),('${SELF}','self@x.com');
  insert into public.employees (user_id, employee_code, full_name, is_active)
    select id, 'E' || lpad(n::text, 3, '0'), 'Employee ' || n, n <> 4
      from (values ${EMP.map((u, i) => `('${u}'::uuid, ${i + 1})`).join(',')}) v(id, n);
  insert into public.employees (user_id, employee_code, full_name, is_active) values ('${SELF}','E099','Self Admin',true);
  insert into public.admin_users (user_id, full_name, email) values ('${ADMIN}','Head Admin','admin@x.com'),('${SELF}','Self Admin','self@x.com');
  update public.office_settings set radius_m = 400, max_accuracy_m = 50, max_location_age_s = 120,
    work_start_time = '10:00', late_grace_minutes = 15, work_end_time = '19:00' where id = 1;
`);
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const empId = async (code) => (await one('select id from public.employees where employee_code = $1', [code])).id;
const as = async (uid, sql, params = [], role = 'authenticated') => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); select set_config('request.headers', '{"user-agent":"Mozilla/5.0 (Linux; Android 14) Chrome/131","x-forwarded-for":"203.0.113.7"}', false);`);
  await db.exec(`set role ${uid ? role : 'anon'}`);
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
};
const rpc1 = async (uid, sql, params = []) => (await as(uid, sql, params)).rows[0].r;

const TODAY = (await one(`select (now() at time zone 'Asia/Kolkata')::date::text d`)).d;
const MONTH = `${TODAY.slice(0, 7)}-01`;
const PREV_MONTH = (await one(`select (date_trunc('month', $1::date::timestamp) - interval '1 month')::date::text d`, [MONTH])).d;
const MONTH_NAME = (await one(`select to_char($1::date::timestamp, 'FMMonth') m`, [MONTH])).m;
const IN_DECEMBER_2026 = MONTH === '2026-12-01';
// Dates of this month other than today (for earlier punches).
const DATES = (await db.query(`select d::date::text d from generate_series($1::date, ($1::date + interval '1 month' - interval '1 day'), interval '1 day') d
  where d::date <> $2::date order by d`, [MONTH, TODAY])).rows.map((r) => r.d);
const PREV_DATES = (await db.query(`select d::date::text d from generate_series($1::date, ($1::date + interval '1 month' - interval '1 day'), interval '1 day') d order by d`, [PREV_MONTH])).rows.map((r) => r.d);
// Existing attendance: Punch In at the given IST time on each date (11:00 = late, 10:15:30 = on time).
const addDays = async (code, dates, time = '11:00') => {
  const id = await empId(code);
  for (const d of dates) {
    await db.query(`insert into public.attendance (employee_id, attendance_date, punch_in_at, punch_out_at, punch_in_source, punch_out_source)
      values ($1, $2::date, ($2::date + $3::time) at time zone 'Asia/Kolkata', ($2::date + time '19:00') at time zone 'Asia/Kolkata', 'gps', 'gps')`, [id, d, time]);
  }
};

// ── Existing data ──
console.log('Existing attendance before the migration');
await addDays('E001', DATES.slice(0, 4));                      // 4 late dates → notice
await addDays('E002', DATES.slice(0, 3));                      // 3 → notice
await addDays('E003', DATES.slice(0, 2));                      // 2 → none
await addDays('E004', DATES.slice(0, 3));                      // 3, inactive → notice (it is the rule)
await addDays('E005', PREV_DATES.slice(0, 3));                 // 3 last month …
await addDays('E005', DATES.slice(0, 1));                      // … + 1 this month → none
await addDays('E006', DATES.slice(0, 3));                      // 3 + a pending 4th late request → notice
await addDays('E007', DATES.slice(0, 3), '10:15:30');          // 10:15 = on time …
await addDays('E007', DATES.slice(3, 5));                      // … + 2 late → none
await addDays('E008', DATES.slice(0, 2));                      // 2 late …
await addDays('E008', DATES.slice(2, 3), '09:55');             // … + 1 on time → none
await addDays('E099', DATES.slice(0, 3));                      // administrator who is also an employee, 3 → notice
await addDays('E012', DATES.slice(0, 5), '09:50');             // always on time → none
await db.query(`insert into public.late_punch_requests (employee_id, user_id, employee_code, employee_name, attendance_date, requested_at,
    minutes_late, late_days_before, late_allowance, work_start_time, late_grace_minutes)
  select e.id, e.user_id, e.employee_code, e.full_name, $1::date, ($1::date + time '10:40') at time zone 'Asia/Kolkata', 40, 3, 3, '10:00', 15
    from public.employees e where e.employee_code = 'E006'`, [DATES[3]]);
const lateDays = async (code, month = MONTH) => (await one('select public.late_days_used($1, $2::date) n', [await empId(code), month])).n;
ok(await lateDays('E001') === 4 && await lateDays('E002') === 3 && await lateDays('E003') === 2, 'late dates this month: E001 4, E002 3, E003 2');
ok(await lateDays('E005') === 1 && await lateDays('E005', PREV_MONTH) === 3, 'E005: 3 late dates last month, 1 this month');
ok(await lateDays('E006') === 3, 'E006: 3 late dates (the pending 4th request is not attendance)');
ok(await lateDays('E007') === 2 && await lateDays('E008') === 2 && await lateDays('E012') === 0, 'E007 (10:15:30 = on time) 2, E008 2, E012 0');

const EXPECTED = ['E001', 'E002', 'E004', 'E006', 'E099'];
const snapshot = async () => ({
  attendance: (await one(`select coalesce(jsonb_agg(to_jsonb(a) order by a.id), '[]') j from public.attendance a`)).j,
  lateRequests: (await one(`select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]') j from public.late_punch_requests r`)).j,
  employees: (await one(`select coalesce(jsonb_agg(to_jsonb(e) order by e.id), '[]') j from public.employees e`)).j,
  settings: (await one('select to_jsonb(s) j from public.office_settings s')).j,
  audit: (await one(`select coalesce(jsonb_agg(to_jsonb(l) order by l.id), '[]') j from public.attendance_audit_logs l`)).j,
  photoRequests: (await one('select count(*)::int c from public.attendance_requests')).c,
  logs: (await one('select count(*)::int c from public.attendance_location_logs')).c,
});
const before = await snapshot();

// ── The migration (twice) ──
console.log(`\nMigration ${MIGRATION} (run twice) — this month is ${MONTH}${IN_DECEMBER_2026 ? ' (December 2026: the file sends now)' : ' (not December 2026: the file sends nothing)'}`);
const run1 = await db.exec(mig(MIGRATION));
const afterFirst = (await one('select count(*)::int c from public.employee_notices')).c;
ok(afterFirst === (IN_DECEMBER_2026 ? EXPECTED.length : 0),
  IN_DECEMBER_2026 ? `first run sent ${EXPECTED.length} notices` : 'first run sent nothing (only during December 2026)', afterFirst);
const run2 = await db.exec(mig(MIGRATION));
ok((await one('select count(*)::int c from public.employee_notices')).c === afterFirst, 'second run sent nothing new (no duplicates)');
const after = await snapshot();
for (const k of Object.keys(before)) ok(JSON.stringify(after[k]) === JSON.stringify(before[k]), `${k} unchanged by the migration`);

const result = run1.at(-1).rows;
ok(result.length === 13 && 'employee_id' in result[0] && 'late_days_december' in result[0] && 'notice' in result[0],
  'the file ends with the result: every employee, late days in December, notice', result.length);
if (IN_DECEMBER_2026) {
  const sent = result.filter((r) => r.notice.startsWith('Notice sent ')).map((r) => r.employee_id).sort();
  ok(JSON.stringify(sent) === JSON.stringify(EXPECTED), 'result: "Notice sent" exactly for the employees with 3+ late days', sent);
  ok(result.filter((r) => !EXPECTED.includes(r.employee_id)).every((r) => r.notice === 'No notice (fewer than 3 late days)'),
    'result: everyone else "No notice (fewer than 3 late days)"');
  ok(result.find((r) => r.employee_id === 'E001').late_days_december === 4, 'result: E001 shows 4 late days');
} else {
  ok(result.every((r) => r.notice === (r.late_days_december >= 3 ? 'NOT SENT — run this file during December 2026' : 'No notice (fewer than 3 late days)')),
    'result: nothing sent outside December 2026, and the result says so');
}
ok(JSON.stringify(run2.at(-1).rows) === JSON.stringify(result), 'second run shows the same result');

// ── Sending ──
console.log('\nWho gets the notice');
const sentNow = (await one('select public.send_late_allowance_notices($1::date) n', [MONTH])).n;
ok(sentNow === (IN_DECEMBER_2026 ? 0 : EXPECTED.length), `sending for this month: ${IN_DECEMBER_2026 ? '0 more (already sent by the file)' : `${EXPECTED.length} sent`}`, sentNow);
ok((await one('select public.send_late_allowance_notices($1::date) n', [MONTH])).n === 0, 'sending again: 0 (each employee has it once)');
const rows = (await db.query(`select e.employee_code, n.* from public.employee_notices n join public.employees e on e.id = n.employee_id
  where n.notice_month = $1::date order by e.employee_code`, [MONTH])).rows;
ok(JSON.stringify(rows.map((r) => r.employee_code)) === JSON.stringify(EXPECTED),
  'recipients: E001 (4), E002 (3), E004 (3, inactive), E006 (3 + pending request), E099 (3)', rows.map((r) => r.employee_code));
ok(!rows.some((r) => ['E003', 'E005', 'E007', 'E008', 'E012'].includes(r.employee_code)),
  'no notice for fewer than 3 late dates, last month\'s late dates, or 10:15 (on time)');
ok(rows.every((r) => r.kind === 'late_allowance_used' && r.title === 'Important Attendance Notice!' && !r.seen_at && !r.acknowledged_at),
  'each notice: kind, title, not yet seen / acknowledged');
ok(rows.find((r) => r.employee_code === 'E001').late_days_used === 4 && rows.filter((r) => r.employee_code !== 'E001').every((r) => r.late_days_used === 3),
  'late days when sent are stored (E001 4, others 3)');
const expectedMessage = (month) => [
  `You have already used all 3 permitted late punch-in allowances for ${month}.`,
  'Please ensure that you report to the office on time (before 10:15 AM).',
  'From your next late punch-in onwards, admin approval will be mandatory. Your attendance will not be recorded until the administrator approves your request.',
  'Please maintain punctuality to avoid attendance approval issues.',
].join('\n\n');
ok(rows.every((r) => r.message === expectedMessage(MONTH_NAME)), `message text for ${MONTH_NAME} (10:00 + 15 → before 10:15 AM)`, rows[0]?.message);

const USER_TEXT = `Important Attendance Notice!

You have already used all 3 permitted late punch-in allowances for December.

Please ensure that you report to the office on time (before 10:15 AM).

From your next late punch-in onwards, admin approval will be mandatory. Your attendance will not be recorded until the administrator approves your request.

Please maintain punctuality to avoid attendance approval issues.`;
const dec = await one(`select title, message from public.late_allowance_notice_text('2026-12-01')`);
ok(`${dec.title}\n\n${dec.message}` === USER_TEXT, 'December text is exactly the requested notice', `${dec.title}\n\n${dec.message}`);

console.log('\nOnly during that month');
const count = async () => (await one('select count(*)::int c from public.employee_notices')).c;
const total = await count();
ok((await one('select public.send_late_allowance_notices($1::date) n', [PREV_MONTH])).n === 0, 'last month: nothing sent (a new month starts at 0/3)');
ok((await one(`select public.send_late_allowance_notices('2026-12-01', '2027-01-02') n`)).n === 0, 'December notice in January: nothing sent');
ok((await one(`select public.send_late_allowance_notices('2026-11-01', '2026-12-17') n`)).n === 0, 'November notice in December: nothing sent');
ok((await one(`select public.send_late_allowance_notices(null) n`)).n === 0, 'no month: nothing sent');
ok(await count() === total, 'no notices added by these calls');

// ── Employee ──
console.log('\nEmployee dashboard');
const noticeOf = async (code) => (await one(`select n.id from public.employee_notices n join public.employees e on e.id = n.employee_id
  where e.employee_code = $1 and n.notice_month = $2::date`, [code, MONTH])).id;
const N1 = await noticeOf('E001');
const N2 = await noticeOf('E002');
let mine = await rpc1(EMP[0], 'select public.my_notices() r');
ok(Array.isArray(mine) && mine.length === 1 && mine[0].id === N1 && mine[0].title === 'Important Attendance Notice!'
  && mine[0].message === expectedMessage(MONTH_NAME) && mine[0].seen_at === null, 'E001 gets the notice (title, message, not yet seen)', mine);
ok(JSON.stringify(await rpc1(EMP[2], 'select public.my_notices() r')) === '[]', 'E003 (2 late dates) gets nothing');
ok(JSON.stringify(await rpc1(EMP[4], 'select public.my_notices() r')) === '[]', 'E005 (late last month) gets nothing');
ok(JSON.stringify(await rpc1(ADMIN, 'select public.my_notices() r')) === '[]', 'administrator without an employee record: nothing');
ok((await rpc1(SELF, 'select public.my_notices() r')).length === 1, 'administrator who is also an employee (E099, 3 late dates): gets it');
await throws(() => as(null, 'select public.my_notices()'), 'signed out: refused', /permission denied/);

const s1 = await rpc1(EMP[0], 'select public.mark_my_notice_seen($1::uuid) r', [N1]);
ok(s1.id === N1 && s1.seen_at && !s1.acknowledged_at, 'shown on the dashboard → seen time recorded (delivered)', s1);
await new Promise((r) => setTimeout(r, 20));
const s2 = await rpc1(EMP[0], 'select public.mark_my_notice_seen($1::uuid) r', [N1]);
ok(s2.seen_at === s1.seen_at, 'shown again → the first seen time is kept');
mine = await rpc1(EMP[0], 'select public.my_notices() r');
ok(mine.length === 1 && mine[0].seen_at, 'seen but not acknowledged → still shown');
await throws(() => as(EMP[1], 'select public.mark_my_notice_seen($1::uuid)', [N1]), 'E002 cannot mark E001\'s notice', /Notice not found/);
await throws(() => as(EMP[1], 'select public.acknowledge_my_notice($1::uuid)', [N1]), 'E002 cannot acknowledge E001\'s notice', /Notice not found/);
await throws(() => as(EMP[0], 'select public.acknowledge_my_notice($1::uuid)', [U(777)]), 'unknown notice → not found', /Notice not found/);
await throws(() => as(null, 'select public.mark_my_notice_seen($1::uuid)', [N1]), 'signed out: cannot mark seen', /permission denied/);

const a1 = await rpc1(EMP[0], 'select public.acknowledge_my_notice($1::uuid) r', [N1]);
ok(a1.acknowledged_at && a1.seen_at === s1.seen_at, '"I understand" → acknowledged time recorded, seen time kept', a1);
ok(JSON.stringify(await rpc1(EMP[0], 'select public.my_notices() r')) === '[]', 'acknowledged → no longer shown (also after refresh / re-login)');
const a2 = await rpc1(EMP[0], 'select public.acknowledge_my_notice($1::uuid) r', [N1]);
ok(a2.acknowledged_at === a1.acknowledged_at, 'acknowledging again changes nothing');
const b1 = await rpc1(EMP[1], 'select public.acknowledge_my_notice($1::uuid) r', [N2]);
ok(b1.acknowledged_at && b1.seen_at === b1.acknowledged_at, 'acknowledged without a separate "seen" → both recorded');
ok((await count()) === total, 'still one notice per employee');

console.log('\nNo direct writes; own rows only');
ok((await as(EMP[0], 'select employee_id from public.employee_notices')).rows.length === 1, 'E001 reads only their own notice from the table');
ok((await as(EMP[2], 'select employee_id from public.employee_notices')).rows.length === 0, 'E003 reads none');
ok((await as(ADMIN, 'select employee_id from public.employee_notices')).rows.length === EXPECTED.length, 'administrator reads all');
await throws(() => as(EMP[2], `insert into public.employee_notices (employee_id, kind, notice_month, title, message) values ($1, 'late_allowance_used', $2::date, 'x', 'y')`,
  [EMP[2], MONTH]), 'employee cannot create a notice', /permission denied/);
await throws(() => as(EMP[0], 'update public.employee_notices set acknowledged_at = null'), 'employee cannot change a notice', /permission denied/);
await throws(() => as(EMP[0], 'delete from public.employee_notices'), 'employee cannot delete a notice', /permission denied/);
await throws(() => as(null, 'select id from public.employee_notices'), 'signed out cannot read notices', /permission denied/);
await throws(() => as(EMP[2], 'select public.send_late_allowance_notices($1::date)', [MONTH]), 'employee cannot send notices', /permission denied/);
await throws(() => as(ADMIN, 'select public.send_late_allowance_notices($1::date)', [MONTH]), 'app administrator cannot send them either (SQL Editor only)', /permission denied/);
await throws(() => as(EMP[2], `select * from public.late_allowance_notice_text('2026-12-01')`), 'notice text function is internal', /permission denied/);
ok((await one(`select has_table_privilege('service_role', 'public.employee_notices', 'select') s`)).s, 'server key can read notices (delivery check)');
ok(!(await one(`select has_function_privilege('service_role', 'public.send_late_allowance_notices(date, date)', 'execute') s`)).s
  && !(await one(`select has_function_privilege('authenticated', 'public.send_late_allowance_notices(date, date)', 'execute') s`)).s
  && !(await one(`select has_function_privilege('anon', 'public.send_late_allowance_notices(date, date)', 'execute') s`)).s,
  'sending is not callable by anon / authenticated / server key');

console.log('\nA sent notice cannot be changed');
const ID1 = await empId('E001');
const ID3 = await empId('E003');
await throws(() => db.query(`update public.employee_notices set message = 'changed' where id = $1`, [N1]), 'text is fixed', /cannot be changed after it is sent/);
await throws(() => db.query(`update public.employee_notices set employee_id = $2 where id = $1`, [N1, ID3]), 'recipient is fixed', /cannot be changed after it is sent/);
await throws(() => db.query(`update public.employee_notices set seen_at = now() + interval '1 day' where id = $1`, [N1]), 'seen time is fixed once set', /delivery times/);
await throws(() => db.query(`update public.employee_notices set acknowledged_at = null where id = $1`, [N1]), 'acknowledged time is fixed once set', /delivery times/);
await throws(() => db.query(`insert into public.employee_notices (employee_id, kind, notice_month, title, message) values ($1, 'late_allowance_used', $2::date, 'x', 'y')`,
  [ID1, MONTH]), 'a second notice of the same kind and month is refused', /employee_notices_once/);
await throws(() => db.query(`insert into public.employee_notices (employee_id, kind, notice_month, title, message) values ($1, 'other', $2::date, 'x', 'y')`,
  [ID3, MONTH]), 'unknown kind refused', /employee_notices_kind/);
await throws(() => db.query(`insert into public.employee_notices (employee_id, kind, notice_month, title, message) values ($1, 'late_allowance_used', $2::date, 'x', 'y')`,
  [ID3, TODAY.slice(0, 8) + '15']), 'month must be the first day', /employee_notices_month/);

// ── Administrator ──
console.log('\nAdministrator: delivery');
const list = await rpc1(ADMIN, 'select public.admin_employee_notices() r');
ok(Array.isArray(list) && list.length === EXPECTED.length, 'administrator sees every notice', list?.length);
const e1 = list.find((r) => r.employee_code === 'E001');
ok(e1 && e1.employee_name === 'Employee 1' && e1.late_days_at_send === 4 && e1.late_days_now === 4 && e1.seen_at && e1.acknowledged_at,
  'E001: name, late days, seen and acknowledged', e1);
const e6 = list.find((r) => r.employee_code === 'E006');
ok(e6 && !e6.seen_at && !e6.acknowledged_at && e6.employee_active === true, 'E006: not opened yet');
ok(list.find((r) => r.employee_code === 'E004').employee_active === false, 'E004 is marked inactive');
ok((await rpc1(ADMIN, 'select public.admin_employee_notices($1::date) r', [MONTH])).length === EXPECTED.length
  && (await rpc1(ADMIN, 'select public.admin_employee_notices($1::date) r', [PREV_MONTH])).length === 0, 'filter by month');
await throws(() => as(EMP[0], 'select public.admin_employee_notices()'), 'employee cannot list notices', /Only administrators/);
await throws(() => as(null, 'select public.admin_employee_notices()'), 'signed out cannot list notices', /permission denied/);

// ── Nothing else changed; the late control still works ──
console.log('\nAttendance and the late control');
const end = await snapshot();
ok(JSON.stringify(end.attendance) === JSON.stringify(before.attendance), 'attendance unchanged by sending, seen and acknowledged');
ok(JSON.stringify(end.lateRequests) === JSON.stringify(before.lateRequests) && JSON.stringify(end.employees) === JSON.stringify(before.employees),
  'late requests and employees unchanged');
const { latitude: OLAT, longitude: OLNG } = await one('select latitude, longitude from public.office_settings where id = 1');
const minuteNow = (await one(`select extract(hour from (now() at time zone 'Asia/Kolkata'))::int * 60 + extract(minute from (now() at time zone 'Asia/Kolkata'))::int m`)).m;
if (minuteNow === 0) await new Promise((r) => setTimeout(r, 61000)); // 00:00 IST is not "after 00:00"
await db.exec(`update public.office_settings set work_start_time = '00:00', late_grace_minutes = 0, work_end_time = '23:59' where id = 1`);
const punchIn = async (uid) => rpc1(uid, 'select public.record_punch($1, $2, $3, $4, now()) r', ['in', OLAT + 0.0003, OLNG, 15]);
let r = await punchIn(EMP[2]);
ok(r.ok && r.code === 'SUCCESS' && r.late?.used === 3 && /Final Warning/.test(r.late?.warning ?? ''), 'E003 3rd late day: recorded with the final warning', r.code);
ok(await count() === total, 'no automatic notice for E003 (one-time notice only)');
r = await punchIn(EMP[0]);
ok(!r.ok && r.code === 'LATE_APPROVAL_REQUIRED', 'E001 (4 late dates): late punch-in still needs approval', r.code);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
