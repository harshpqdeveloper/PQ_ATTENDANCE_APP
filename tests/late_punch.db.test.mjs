import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Monthly late punch-in control (20261219000000) on top of every earlier
// migration, in production order, with real data in place:
//   * 10:15 is on time, 10:16 is late (whole minutes, IST),
//   * late dates 1–3 of a month are recorded with the 1st / 2nd / final warning,
//   * the 4th and every later late date creates a PENDING request, no attendance,
//   * repeated attempts, refresh / re-login and direct API calls cannot bypass it,
//   * approve records the punch at the original time; reject records nothing,
//   * a new month starts at 0 and earlier months stay in the history,
//   * GPS geofencing, photo requests and existing data keep working.
// The shift times are changed in office_settings to make "now" late or on time.
const mig = (name) => readFileSync(fileURLToPath(new URL(`../supabase/migrations/${name}.sql`, import.meta.url)), 'utf8');
const MIGRATION = '20261219000000_late_punch_control';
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
]) await db.exec(mig(name));

const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EMP = Array.from({ length: 12 }, (_, i) => U(i + 1)); // E001 … E012 (EMP[0] = E001)
const ADMIN = U(90);
const ADMIN2 = U(91);
const SELF = U(92); // an administrator who is also an employee (E099)
await db.exec(`
  insert into auth.users select id, 'u' || n || '@x.local' from (values ${EMP.map((u, i) => `('${u}'::uuid, ${i + 1})`).join(',')}) v(id, n);
  insert into auth.users values ('${ADMIN}','admin@x.com'),('${ADMIN2}','admin2@x.com'),('${SELF}','self@x.com');
  insert into public.employees (user_id, employee_code, full_name, is_active)
    select id, 'E' || lpad(n::text, 3, '0'), 'Employee ' || n, n <> 4
      from (values ${EMP.map((u, i) => `('${u}'::uuid, ${i + 1})`).join(',')}) v(id, n);
  insert into public.employees (user_id, employee_code, full_name, is_active) values ('${SELF}','E099','Self Admin',true);
  insert into public.admin_users (user_id, full_name, email) values
    ('${ADMIN}','Head Admin','admin@x.com'),('${ADMIN2}','Second Admin','admin2@x.com'),('${SELF}','Self Admin','self@x.com');
  update public.office_settings set radius_m = 400, max_accuracy_m = 50, max_location_age_s = 120 where id = 1;
`);
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const { latitude: OLAT, longitude: OLNG } = await one('select latitude, longitude from public.office_settings where id = 1');
const empId = async (code) => (await one('select id from public.employees where employee_code = $1', [code])).id;

const as = async (uid, sql, params = [], role = 'authenticated') => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); select set_config('request.headers', '{"user-agent":"Mozilla/5.0 (Linux; Android 14) Chrome/131","x-forwarded-for":"203.0.113.7"}', false);`);
  await db.exec(`set role ${uid ? role : 'anon'}`);
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
};
const punch = async (uid, action, { lat = OLAT + 0.0003, lng = OLNG, acc = 15, at = 'now()' } = {}) =>
  (await as(uid, `select public.record_punch($1, $2, $3, $4, ${at}) as r`, [action, lat, lng, acc])).rows[0].r;
const decide = async (uid, id, approve, reason = null) =>
  (await as(uid, 'select public.admin_decide_late_request($1::uuid, $2::boolean, $3::text) as r', [id, approve, reason])).rows[0].r;
const summary = async (uid, month = null) =>
  (await as(uid, `select public.my_late_punch_summary(${month ? `'${month}'::date` : 'null'}) as r`)).rows[0].r;
const jpeg = (size = 4000) => {
  const b = Buffer.alloc(size, 0x11);
  b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xe0; b[4] = 0x00; b[5] = 0x10;
  b.write('JFIF\0', 6, 'latin1');
  b[size - 2] = 0xff; b[size - 1] = 0xd9;
  return b.toString('base64');
};
const photo = async (uid, action) => (await as(uid, `select public.submit_attendance_request(
    p_action => $1, p_photo_base64 => $2, p_captured_at => now(), p_failure_reason => 'APPROXIMATE_LOCATION',
    p_failure_detail => 'approximate', p_face_check => '{"status":"ok","faces":1}'::jsonb) as r`, [action, jpeg()])).rows[0].r;
const todayAtt = (code) => one(`select a.* from public.attendance a join public.employees e on e.id = a.employee_id
  where e.employee_code = $1 and a.attendance_date = (now() at time zone 'Asia/Kolkata')::date`, [code]);
const requestsOf = async (code) => (await db.query(`select r.* from public.late_punch_requests r join public.employees e on e.id = r.employee_id
  where e.employee_code = $1 order by r.requested_at`, [code])).rows;

const TODAY = (await one(`select (now() at time zone 'Asia/Kolkata')::date::text d`)).d;
const MONTH = `${TODAY.slice(0, 7)}-01`;
const PREV_MONTH = (await one(`select (date_trunc('month', $1::date::timestamp) - interval '1 month')::date::text d`, [MONTH])).d;
// Other dates of this month (never today), for earlier late days.
const OTHER_DATES = (await db.query(`select d::date::text d from generate_series($1::date, ($1::date + interval '1 month' - interval '1 day'), interval '1 day') d
  where d::date <> $2::date order by d`, [MONTH, TODAY])).rows.map((r) => r.d);

// Shift rules that make "now" late / on time (end must be after start).
const LATE_RULE = async () => {
  const m = (await one(`select extract(hour from (now() at time zone 'Asia/Kolkata'))::int * 60 + extract(minute from (now() at time zone 'Asia/Kolkata'))::int m`)).m;
  if (m === 0) await new Promise((r) => setTimeout(r, 61000)); // 00:00 IST is not "after 00:00"
  await db.exec(`update public.office_settings set work_start_time = '00:00', late_grace_minutes = 0, work_end_time = '23:59' where id = 1`);
};
const ONTIME_RULE = () => db.exec(`update public.office_settings set work_start_time = '23:00', late_grace_minutes = 59, work_end_time = '23:30' where id = 1`);
const NORMAL_RULE = () => db.exec(`update public.office_settings set work_start_time = '10:00', late_grace_minutes = 15, work_end_time = '19:00' where id = 1`);
// Earlier late days (punch in 11:00 IST on those dates), written as existing attendance.
const addLateDays = async (code, dates) => {
  const id = await empId(code);
  for (const d of dates) {
    await db.query(`insert into public.attendance (employee_id, attendance_date, punch_in_at, punch_out_at, punch_in_source, punch_out_source)
      values ($1, $2::date, ($2::date + time '11:00') at time zone 'Asia/Kolkata', ($2::date + time '19:00') at time zone 'Asia/Kolkata', 'gps', 'gps')`, [id, d]);
  }
};

// ── Existing data before the migration ──
console.log('Existing data before the migration');
await NORMAL_RULE();
let r = await punch(EMP[11], 'in');
ok(r.ok && r.code === 'SUCCESS', 'E012 GPS punch in (before the update)', r.code);
await addLateDays('E011', OTHER_DATES.slice(0, 2));
const snapshot = async () => ({
  attendance: (await one('select coalesce(jsonb_agg(to_jsonb(a) order by a.id), \'[]\') j from public.attendance a')).j,
  logs: (await one('select count(*)::int c from public.attendance_location_logs')).c,
  audit: (await one('select coalesce(jsonb_agg(to_jsonb(l) order by l.id), \'[]\') j from public.attendance_audit_logs l')).j,
  employees: (await one('select coalesce(jsonb_agg(to_jsonb(e) order by e.id), \'[]\') j from public.employees e')).j,
  settings: (await one('select to_jsonb(s) j from public.office_settings s')).j,
  photoRequests: (await one('select count(*)::int c from public.attendance_requests')).c,
});
const before = await snapshot();

console.log(`\nMigration ${MIGRATION} (run twice)`);
await db.exec(mig(MIGRATION));
await db.exec(mig(MIGRATION));
const after = await snapshot();
ok(JSON.stringify(after.attendance) === JSON.stringify(before.attendance), 'attendance rows unchanged (late flags not recalculated)');
ok(after.logs === before.logs, 'location logs unchanged');
ok(JSON.stringify(after.audit) === JSON.stringify(before.audit), 'audit log unchanged');
ok(JSON.stringify(after.employees) === JSON.stringify(before.employees), 'employees unchanged');
ok(JSON.stringify(after.settings) === JSON.stringify(before.settings), 'office settings (radius 400 m, 10:00 + 15) unchanged');
ok(after.photoRequests === before.photoRequests, 'photo requests unchanged');
ok((await one(`select count(*)::int c from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'late_punch_requests'`)).c === 1,
  'late_punch_requests is in the realtime publication');

// ── 1–3: the 10:15 boundary (whole minutes, IST) ──
console.log('\nBoundary: 10:00 reporting time + 15 min grace');
const lateAt = async (t) => (await one(`select public.is_late_punch_in(($1::date + $2::time) at time zone 'Asia/Kolkata', '10:00', 15) l,
  public.punch_in_minutes_late(($1::date + $2::time) at time zone 'Asia/Kolkata', '10:00') m`, [TODAY, t]));
let b = await lateAt('10:10');
ok(b.l === false && b.m === 10, '10:10 → on time (10 min after reporting time)', b);
b = await lateAt('10:15:00');
ok(b.l === false, 'exactly 10:15:00 → on time', b);
b = await lateAt('10:15:59');
ok(b.l === false, '10:15:59 → on time (the clock still shows 10:15)', b);
b = await lateAt('10:16:00');
ok(b.l === true && b.m === 16, '10:16:00 → late (first late minute), 16 min late', b);
b = await lateAt('09:30');
ok(b.l === false && b.m === 0, '09:30 → on time, 0 min late', b);
b = await one(`select public.is_late_punch_in(($1::date + time '10:20') at time zone 'Asia/Kolkata', '22:00', 240) l`, [TODAY]);
ok(b.l === false, 'reporting time + grace past midnight never marks a morning punch late', b);
// The attendance trigger uses the same rule.
await db.exec(`insert into public.attendance (employee_id, attendance_date, punch_in_at, punch_in_source)
  values ((select id from public.employees where employee_code = 'E010'), '${OTHER_DATES[0]}', ('${OTHER_DATES[0]}'::date + time '10:15:30') at time zone 'Asia/Kolkata', 'admin'),
         ((select id from public.employees where employee_code = 'E010'), '${OTHER_DATES[1]}', ('${OTHER_DATES[1]}'::date + time '10:16:00') at time zone 'Asia/Kolkata', 'admin')`);
const e10 = (await db.query(`select attendance_date::text d, is_late from public.attendance a join public.employees e on e.id = a.employee_id where e.employee_code = 'E010' order by 1`)).rows;
ok(e10[0].is_late === false && e10[1].is_late === true, 'attendance late flag: 10:15:30 on time, 10:16 late', e10);
await db.exec(`delete from public.attendance a using public.employees e where e.id = a.employee_id and e.employee_code = 'E010'`);

// ── On time: recorded as before, no warning ──
console.log('\nOn-time Punch In (existing behaviour)');
await ONTIME_RULE();
r = await punch(EMP[9], 'in');
ok(r.ok && r.code === 'SUCCESS' && r.message === 'Punch In recorded successfully.' && r.late === null, 'on time → SUCCESS, normal message, no late info', r);
ok((await todayAtt('E010')).is_late === false, 'on-time attendance not late');
ok((await summary(EMP[9])).used === 0, 'on-time punch does not use the allowance');

// ── 4: late days 1–3 are recorded with the warnings ──
console.log('\nLate days 1–3 (recorded with warnings)');
await LATE_RULE();
r = await punch(EMP[0], 'in');
ok(r.ok && r.code === 'SUCCESS' && r.late?.used === 1 && r.late?.allowance === 3, '1st late day → recorded, 1/3', r.late);
ok(r.late.warning === 'You are late today. Please ensure that you report to the office on time. You have 3 late allowances available per month.', '1st warning text', r.late.warning);
ok(r.message.startsWith('Punch In recorded (late).'), 'message says the punch was recorded (late)');
ok((await todayAtt('E001')).is_late === true, 'attendance marked late');

await addLateDays('E002', OTHER_DATES.slice(0, 1));
r = await punch(EMP[1], 'in');
ok(r.ok && r.late?.used === 2, '2nd late day → recorded, 2/3', r.late);
ok(r.late.warning === 'You have already used 2 out of 3 permitted late days this month. Only 1 late allowance remains.', '2nd warning text', r.late.warning);

await addLateDays('E003', OTHER_DATES.slice(0, 2));
r = await punch(EMP[2], 'in');
ok(r.ok && r.late?.used === 3, '3rd late day → recorded, 3/3', r.late);
ok(r.late.warning === 'Final Warning: You have used all 3 permitted late allowances for this month. Any further late arrival will require admin approval before your attendance is recorded.', 'final warning text', r.late.warning);
let s = await summary(EMP[2]);
ok(s.used === 3 && s.remaining === 0 && s.approval_required === true && s.allowance === 3, 'summary at 3/3: remaining 0, next late needs approval', s);

// ── 5: the 4th late date needs approval ──
console.log('\n4th late day (approval required)');
await addLateDays('E005', OTHER_DATES.slice(0, 3));
const logsBefore = (await one('select count(*)::int c from public.attendance_location_logs')).c;
r = await punch(EMP[4], 'in');
ok(!r.ok && r.code === 'LATE_APPROVAL_REQUIRED', '4th late day → LATE_APPROVAL_REQUIRED', r.code);
ok(r.message === 'Late Punch-in Approval Required!\n\nYou have already used all 3 permitted late allowances this month.\n\nYour late punch-in request has been sent to the administrator. Your attendance will only be recorded after approval.', 'exact approval-required message', r.message);
ok(r.attendance === null && !(await todayAtt('E005')), 'NO attendance recorded');
let reqs = await requestsOf('E005');
ok(reqs.length === 1 && reqs[0].status === 'pending' && reqs[0].late_days_before === 3 && reqs[0].late_allowance === 3, 'one PENDING request, 3 late days before it', reqs[0]);
ok((await one('select late_month::text m from public.late_punch_requests where id = $1', [reqs[0].id])).m === MONTH, 'request stores its year / month (late_month)', MONTH);
ok(reqs[0].latitude != null && reqs[0].distance_m <= 400 && reqs[0].minutes_late > 0, 'request keeps the verified GPS evidence and minutes late', reqs[0]);
ok(r.late_request?.id === reqs[0].id && r.late?.used === 3, 'response carries the request and 3/3');
const log = await one(`select * from public.attendance_location_logs order by server_time desc, id desc limit 1`);
ok((await one('select count(*)::int c from public.attendance_location_logs')).c === logsBefore + 1 && log.result_code === 'LATE_APPROVAL_REQUIRED' && log.accepted === false,
  'attempt logged as LATE_APPROVAL_REQUIRED (not accepted)', log.result_code);
ok((await one(`select count(*)::int c from public.attendance_audit_logs where entity_type = 'late_punch_request'`)).c === 0, 'creating a request is not an admin change (no audit row)');

// ── 6–8: repeated attempts / refresh / re-login ──
console.log('\nRepeated attempts, refresh, re-login');
for (let i = 0; i < 3; i++) {
  r = await punch(EMP[4], 'in');
  ok(!r.ok && r.code === 'LATE_APPROVAL_PENDING', `attempt ${i + 2} same date → LATE_APPROVAL_PENDING`, r.code);
}
ok((await requestsOf('E005')).length === 1, 'still ONE request for the date');
ok(!(await todayAtt('E005')), 'still no attendance');
r = await punch(EMP[0], 'in');
ok(r.code === 'ALREADY_PUNCHED_IN', 'late day 1 employee: second Punch In → ALREADY_PUNCHED_IN');
ok((await summary(EMP[0])).used === 1, 'same date counted once (1/3)');
s = await summary(EMP[4]);
ok(s.used === 3 && s.pending === 1 && s.requests.length === 1 && s.requests[0].status === 'pending', 'new session / refresh: 3/3 and the pending request come from the server', s);
r = await punch(EMP[4], 'in', { at: `now() - interval '20 seconds'` });
ok(r.code === 'LATE_APPROVAL_PENDING', 're-login (new call) still pending — not bypassable', r.code);
r = await photo(EMP[4], 'in');
ok(!r.ok && r.code === 'LATE_APPROVAL_PENDING', 'photo (GPS-failed) Punch In while pending → refused', r.code);
ok((await one(`select count(*)::int c from public.attendance_requests a join public.employees e on e.id = a.employee_id where e.employee_code = 'E005'`)).c === 0, 'no photo request created');

// ── Punch Out while pending ──
console.log('\nPunch Out while the late punch-in is pending');
r = await punch(EMP[4], 'out');
ok(!r.ok && r.code === 'PUNCH_OUT_TOO_SOON', 'Punch Out < 1 min after the request → PUNCH_OUT_TOO_SOON', r.code);
await db.exec(`alter table public.late_punch_requests disable trigger late_punch_requests_guard;
  update public.late_punch_requests set requested_at = requested_at - interval '125 minutes' where employee_code = 'E005';
  alter table public.late_punch_requests enable trigger late_punch_requests_guard;`);
r = await punch(EMP[4], 'out', { lat: OLAT + 0.02 });
ok(!r.ok && r.code === 'OUTSIDE_RADIUS', 'Punch Out still needs the geofence', r.code);
r = await punch(EMP[4], 'out');
ok(!r.ok && r.code === 'LATE_PUNCH_OUT_SAVED', 'Punch Out inside the office → LATE_PUNCH_OUT_SAVED', r.code);
reqs = await requestsOf('E005');
ok(reqs[0].punch_out_at && reqs[0].punch_out_latitude != null && !(await todayAtt('E005')), 'kept on the request; still no attendance', reqs[0].punch_out_at);
r = await punch(EMP[4], 'out');
ok(r.code === 'ALREADY_PUNCHED_OUT', 'second Punch Out → ALREADY_PUNCHED_OUT', r.code);
r = await photo(EMP[4], 'out');
ok(r.code === 'ALREADY_PUNCHED_OUT', 'photo Punch Out after a saved one → ALREADY_PUNCHED_OUT', r.code);

// ── 14: direct API bypass ──
console.log('\nDirect API / database bypass attempts');
const reqId = reqs[0].id;
await throws(() => as(EMP[4], `insert into public.late_punch_requests (employee_id, user_id, employee_code, employee_name, attendance_date, minutes_late, late_days_before, late_allowance, work_start_time, late_grace_minutes)
  values ((select public.my_employee_id()), auth.uid(), 'E005', 'x', current_date + 1, 1, 0, 3, '10:00', 15)`), 'employee cannot insert a request directly', /permission denied/);
await throws(() => as(EMP[4], `update public.late_punch_requests set status = 'approved', decided_at = now() where id = '${reqId}'`), 'employee cannot approve by UPDATE', /permission denied/);
await throws(() => as(EMP[4], `delete from public.late_punch_requests where id = '${reqId}'`), 'employee cannot delete the request', /permission denied/);
await throws(() => decide(EMP[4], reqId, true), 'employee cannot call admin_decide_late_request', /Only administrators/);
await throws(() => as(EMP[4], `select public.late_days_used(public.my_employee_id(), current_date)`), 'employee cannot call the internal counter', /permission denied/);
await throws(() => as(EMP[4], `insert into public.attendance (employee_id, attendance_date, punch_in_at) values (public.my_employee_id(), '${TODAY}', now())`), 'employee cannot insert attendance', /row-level security|permission denied/);
await as(EMP[2], `update public.attendance set is_late = false, punch_in_at = punch_in_at - interval '3 hours' where employee_id = public.my_employee_id()`).catch(() => {});
ok((await summary(EMP[2])).used === 3, 'employee cannot clear late flags / move punch times (still 3/3)');
await as(EMP[2], `update public.office_settings set late_grace_minutes = 240 where id = 1`).catch(() => {});
ok((await one('select late_grace_minutes g from public.office_settings')).g === 0, 'employee cannot change the grace / reporting time');
await throws(() => as(ADMIN, `update public.late_punch_requests set status = 'approved', decided_at = now() where id = '${reqId}'`), 'even an admin cannot approve by direct UPDATE (function only)', /permission denied/);
await throws(() => as(null, 'select public.my_late_punch_summary()'), 'anon cannot read a summary', /permission denied/);
await throws(() => as(null, `select public.admin_decide_late_request('${reqId}', true)`), 'anon cannot decide', /permission denied/);
ok((await as(EMP[0], 'select count(*)::int c from public.late_punch_requests')).rows[0].c === 0, 'employees cannot see other employees’ requests (RLS)');
ok((await as(EMP[4], 'select count(*)::int c from public.late_punch_requests')).rows[0].c === 1, 'employee sees own request');
ok((await as(EMP[0], 'select count(*)::int c from public.late_punch_days')).rows[0].c === 1, 'late history view: own rows only');
await throws(() => as(EMP[4], `select public.admin_late_punch_requests('pending')`), 'employee cannot list requests', /Only administrators/);
// Captured time from the phone never becomes the punch time.
await addLateDays('E006', OTHER_DATES.slice(0, 3));
r = await punch(EMP[5], 'in', { at: `(current_date + time '09:00') at time zone 'Asia/Kolkata'` });
ok(!r.ok && r.code === 'STALE_LOCATION' && (await requestsOf('E006')).length === 0, 'old device time (09:00) is refused, not used as punch time', r.code);
// Outside the geofence / weak GPS: no request at all (the punch is simply refused, as before).
r = await punch(EMP[5], 'in', { lat: OLAT + 0.02 });
ok(!r.ok && r.code === 'OUTSIDE_RADIUS' && (await requestsOf('E006')).length === 0, 'outside the office → OUTSIDE_RADIUS, no request', r.code);
r = await punch(EMP[5], 'in', { acc: 900 });
ok(!r.ok && r.code === 'LOW_ACCURACY' && (await requestsOf('E006')).length === 0, 'weak GPS → LOW_ACCURACY, no request', r.code);
// Database guard (even for the service role / owner).
await throws(() => db.query(`update public.late_punch_requests set requested_at = now() - interval '9 hours' where id = '${reqId}'`), 'requested time cannot be edited', /cannot be changed/);
await throws(() => db.query(`insert into public.late_punch_requests (employee_id, user_id, employee_code, employee_name, attendance_date, minutes_late, late_days_before, late_allowance, work_start_time, late_grace_minutes)
  select employee_id, user_id, employee_code, employee_name, attendance_date, 1, 3, 3, '10:00', 15 from public.late_punch_requests where id = '${reqId}'`), 'a second request for the same date is impossible (unique)', /unique|duplicate/);

// ── 9: approve ──
console.log('\nApprove');
const pending = (await requestsOf('E005'))[0];
let d = await decide(ADMIN, pending.id, true, 'Traffic jam, informed in advance');
ok(d.status === 'approved' && d.decided_by === ADMIN && d.decided_by_name === 'Head Admin' && d.decided_at, 'approved by Head Admin', d);
let att = await todayAtt('E005');
ok(att && new Date(att.punch_in_at).getTime() === new Date(pending.requested_at).getTime(), 'attendance Punch In = ORIGINAL request time', { att: att?.punch_in_at, req: pending.requested_at });
ok(new Date(d.decided_at) > new Date(pending.requested_at), 'approval time stored separately (decided_at)');
ok(att.is_late === true && att.punch_in_source === 'gps' && att.punch_in_latitude != null, 'late, source gps, GPS evidence kept');
ok(att.punch_out_at && new Date(att.punch_out_at).getTime() === new Date(pending.punch_out_at).getTime() && att.work_minutes >= 2, 'saved Punch Out added, hours computed', att.work_minutes);
ok(d.attendance_id === att.id && d.late_days_used === 4, 'request linked to attendance; counter now 4 late days', d);
s = await summary(EMP[4]);
ok(s.used === 4 && s.remaining === 0 && s.days.length === 4 && s.days.filter((x) => x.approved).length === 1 && s.requests[0].status === 'approved', 'employee summary: 4 late days, 1 approved', s);
const audit = (await db.query(`select entity_type, action, reason, changed_by_name from public.attendance_audit_logs where employee_id = $1 and attendance_date = $2 order by id`, [await empId('E005'), TODAY])).rows;
ok(audit.some((a) => a.entity_type === 'attendance' && a.action === 'create' && /Late punch-in approved \(late day 4/.test(a.reason)), 'attendance creation audited with the late reason', audit);
ok(audit.some((a) => a.entity_type === 'late_punch_request' && a.action === 'approve' && a.changed_by_name === 'Head Admin'), 'approval audited', audit);
await throws(() => decide(ADMIN2, pending.id, true), 'second approval refused', /already approved/);
await throws(() => decide(ADMIN, pending.id, false), 'reject after approval refused', /already approved/);
await throws(() => db.query(`update public.late_punch_requests set status = 'rejected' where id = '${pending.id}'`), 'decided request cannot be changed even directly', /already approved/);
r = await punch(EMP[4], 'in');
ok(r.code === 'ALREADY_PUNCHED_IN', 'after approval: Punch In again → ALREADY_PUNCHED_IN', r.code);
// The administrator later deletes that attendance: the decision stays, no new punch / request.
await as(ADMIN, 'select public.admin_delete_attendance($1::uuid, $2)', [att.id, 'Entered for the wrong day']);
const afterDel = (await requestsOf('E005'))[0];
ok(afterDel.status === 'approved' && afterDel.attendance_id === null, 'attendance deleted by admin: request stays approved, link cleared');
r = await punch(EMP[4], 'in');
ok(!r.ok && r.code === 'LATE_REQUEST_DECIDED' && (await requestsOf('E005')).length === 1 && !(await todayAtt('E005')), 'Punch In again → LATE_REQUEST_DECIDED (no second request, no attendance)', r.code);
await throws(() => as(null, 'select public.is_late_punch_in(now(), \'10:00\', 15)'), 'anon cannot call the rule functions', /permission denied/);

// ── 10: reject ──
console.log('\nReject');
await addLateDays('E007', OTHER_DATES.slice(0, 3));
r = await punch(EMP[6], 'in');
ok(r.code === 'LATE_APPROVAL_REQUIRED', 'E007 4th late day → request', r.code);
const rej = (await requestsOf('E007'))[0];
d = await decide(ADMIN2, rej.id, false, 'Repeated late arrival');
ok(d.status === 'rejected' && d.decided_by === ADMIN2 && d.decided_at && d.decision_reason === 'Repeated late arrival' && d.attendance_id === null, 'rejected: time, admin and reason stored', d);
ok(!(await todayAtt('E007')), 'NO attendance after rejection');
ok((await summary(EMP[6])).used === 3, 'rejected day does not add a late day');
r = await punch(EMP[6], 'in');
ok(!r.ok && r.code === 'LATE_REQUEST_REJECTED' && /Repeated late arrival/.test(r.message), 'Punch In again → LATE_REQUEST_REJECTED with the reason', r.message);
ok((await requestsOf('E007')).length === 1, 'no new request after rejection');
r = await photo(EMP[6], 'in');
ok(!r.ok && r.code === 'LATE_REQUEST_REJECTED', 'photo Punch In cannot bypass the rejection', r.code);
r = await punch(EMP[6], 'out');
ok(!r.ok && r.code === 'LATE_REQUEST_REJECTED', 'Punch Out after rejection → LATE_REQUEST_REJECTED', r.code);
ok((await db.query(`select 1 from public.attendance_audit_logs where entity_type = 'late_punch_request' and action = 'reject' and entity_id = $1`, [rej.id])).rows.length === 1, 'rejection audited');
await throws(() => decide(ADMIN, rej.id, true), 'cannot approve after rejection', /already rejected/);

// ── Self-approval ──
console.log('\nAdministrator who is also an employee');
await addLateDays('E099', OTHER_DATES.slice(0, 3));
r = await punch(SELF, 'in');
ok(r.code === 'LATE_APPROVAL_REQUIRED', 'admin-employee late 4th day → request', r.code);
const own = (await requestsOf('E099'))[0];
await throws(() => decide(SELF, own.id, true), 'cannot approve own request', /your own/);
await throws(() => decide(SELF, own.id, false), 'cannot reject own request', /your own/);
d = await decide(ADMIN, own.id, true);
ok(d.status === 'approved', 'another administrator can approve it');

// ── Approve refused when attendance already exists for the date ──
await addLateDays('E008', OTHER_DATES.slice(0, 3));
r = await punch(EMP[7], 'in');
const e8 = (await requestsOf('E008'))[0];
await db.exec(`insert into public.attendance (employee_id, attendance_date, punch_in_at, punch_in_source) values ('${await empId('E008')}', '${TODAY}', now() - interval '1 hour', 'admin')`);
await throws(() => decide(ADMIN, e8.id, true), 'approve refused when the date already has attendance', /already has attendance/);
ok((await requestsOf('E008'))[0].status === 'pending', 'request stays pending after the refused approval');
d = await decide(ADMIN, e8.id, false, 'Added manually');
ok(d.status === 'rejected', 'can still be rejected');

// ── 11–12: a new month starts at 0; earlier months stay ──
console.log('\nNew month / history');
const prevDates = (await db.query(`select d::date::text d from generate_series($1::date, $1::date + interval '4 days', interval '1 day') d`, [PREV_MONTH])).rows.map((x) => x.d);
await addLateDays('E009', prevDates);
s = await summary(EMP[8], PREV_MONTH);
ok(s.used === 5 && s.days.length === 5 && s.is_current_month === false, 'previous month: 5 late days kept in history', { used: s.used, month: s.month });
s = await summary(EMP[8]);
ok(s.used === 0 && s.remaining === 3 && s.is_current_month === true, 'current month starts at 0/3', s);
r = await punch(EMP[8], 'in');
ok(r.ok && r.code === 'SUCCESS' && r.late.used === 1 && /You are late today/.test(r.late.warning), 'late this month after 5 late days last month → 1st warning, recorded', r.late);
ok((await one(`select count(*)::int c from public.attendance a join public.employees e on e.id = a.employee_id where e.employee_code = 'E009' and a.attendance_date < $1::date`, [MONTH])).c === 5,
  'previous month attendance rows untouched');
const hist = (await as(EMP[8], 'select late_year, late_month, count(*)::int c from public.late_punch_days group by 1, 2 order by 1, 2')).rows;
ok(hist.length === 2 && hist.reduce((n, h) => n + h.c, 0) === 6, 'late history grouped by year / month', hist);

// ── Photo requests carry lateness for the reviewer ──
console.log('\nGPS-failed photo requests');
await addLateDays('E003', []); // E003 is at 3/3 and punched in already
await addLateDays('E011', [OTHER_DATES[2]]); // E011: 3 late days (2 before the migration + 1)
r = await photo(EMP[10], 'in');
ok(r.ok && r.request.late_minutes > 0 && r.request.late_days_before === 3, 'late photo Punch In records minutes late and 3/3 used', r.request);
await ONTIME_RULE();
r = await photo(EMP[9], 'out');
ok(r.ok && r.request.late_minutes === null, 'photo Punch Out: no lateness', r.code);
await LATE_RULE();
// Photo Punch Out is allowed while the late Punch In is pending.
await addLateDays('E002', []); // no-op
await db.exec(`insert into auth.users values ('${U(13)}','u13@x.local'); insert into public.employees (user_id, employee_code, full_name, is_active) values ('${U(13)}','E013','Employee 13',true);`);
await addLateDays('E013', OTHER_DATES.slice(0, 3));
r = await punch(U(13), 'in');
ok(r.code === 'LATE_APPROVAL_REQUIRED', 'E013 4th late day → request', r.code);
r = await photo(U(13), 'out');
ok(r.ok && r.code === 'REQUEST_SENT', 'photo Punch Out accepted while the late Punch In is pending', r.code);
r = await photo(EMP[1], 'out');
ok(r.ok, 'photo Punch Out for a normal attendance still works');

// ── Admin list ──
console.log('\nAdmin list');
const list = (await as(ADMIN, `select public.admin_late_punch_requests('all', $1::date) as r`, [TODAY])).rows[0].r;
ok(list.rows.length === 5 && list.counts.pending === 1 && list.counts.approved === 2 && list.counts.rejected === 2, 'all requests this month with counts', list.counts);
const row5 = list.rows.find((x) => x.employee_code === 'E005');
ok(row5.late_days_used === 3 && row5.employee_name === 'Employee 5' && row5.office_name && row5.requested_at, 'row: employee, office, time, late days used NOW (3: the approved day was deleted by the admin)', row5.late_days_used);
const pend = (await as(ADMIN, `select public.admin_late_punch_requests('pending') as r`)).rows[0].r;
ok(pend.rows.length === 1 && pend.rows[0].employee_code === 'E013', 'pending filter');
const prev = (await as(ADMIN, `select public.admin_late_punch_requests('all', $1::date) as r`, [PREV_MONTH])).rows[0].r;
ok(prev.rows.length === 0 && prev.counts.pending === 0, 'month filter');
await throws(() => as(ADMIN, `select public.admin_late_punch_requests('bogus')`), 'invalid status refused', /Invalid status/);

// ── Existing behaviour ──
console.log('\nExisting behaviour unchanged');
await NORMAL_RULE();
await db.exec(`update public.attendance set punch_in_at = punch_in_at - interval '5 minutes' where employee_id = '${await empId('E012')}' and attendance_date = '${TODAY}'`);
r = await punch(EMP[11], 'out');
ok(r.ok && r.code === 'SUCCESS' && r.message === 'Punch Out recorded successfully.', 'Punch Out of a pre-migration punch works', r.code);
r = await punch(EMP[3], 'in');
ok(!r.ok && r.code === 'EMPLOYEE_INACTIVE', 'inactive employee still refused', r.code);
r = await punch(EMP[0], 'out');
ok(r.code === 'PUNCH_OUT_TOO_SOON' || r.code === 'SUCCESS', 'normal Punch Out path unchanged', r.code);
const pr = (await as(ADMIN, `select public.admin_decide_attendance_request($1::uuid, true, null) as r`, [(await one(`select id from public.attendance_requests where employee_code = 'E011'`)).id])).rows[0].r;
ok(pr.status === 'approved' && (await todayAtt('E011')).punch_in_source === 'photo', 'photo request approval still works');

// ── Re-run keeps everything ──
const counts = async () => (await one(`select (select count(*) from public.late_punch_requests)::int r, (select count(*) from public.attendance)::int a, (select count(*) from public.attendance_audit_logs)::int l`));
const c1 = await counts();
await db.exec(mig(MIGRATION));
const c2 = await counts();
ok(JSON.stringify(c1) === JSON.stringify(c2), 're-running the migration keeps requests, attendance and audit', { c1, c2 });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
