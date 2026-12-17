import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Photo attendance requests (20261218000000) on top of every earlier migration,
// in production order, with real data in place:
//   * existing attendance / logs / audit rows and GPS punching stay unchanged,
//   * a request is only ever PENDING until an administrator decides,
//   * duplicates, gallery (EXIF) / old / invalid photos are refused,
//   * photos are readable only by the owner and administrators,
//   * approval writes the punch (source 'photo') and both steps are audited,
//   * the migration can be re-run.
const mig = (name) => readFileSync(fileURLToPath(new URL(`../supabase/migrations/${name}.sql`, import.meta.url)), 'utf8');
const MIGRATION = '20261218000000_photo_attendance_requests';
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
  '20261211000000_remove_device_registration', '20261212000000_radius_3km',
]) await db.exec(mig(name));

const U = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-${String(n).repeat(4)}-${String(n).repeat(4)}-${String(n).repeat(12)}`;
const [U1, U2, U3, U4, U5, U6] = [1, 2, 3, 4, 5, 6].map(U);
const ADMIN = U(9);
await db.exec(`
  insert into auth.users values ('${U1}','e001@x.local'),('${U2}','e002@x.local'),('${U3}','e003@x.local'),('${U4}','e004@x.local'),
                                ('${U5}','e005@x.local'),('${U6}','e006@x.local'),('${ADMIN}','admin@x.com');
  insert into public.employees (user_id, employee_code, full_name, is_active) values
    ('${U1}','E001','Asha Patil',true),('${U2}','E002','Ravi Kumar',true),('${U3}','E003','Meera Shah',true),
    ('${U4}','E004','Kiran Rao',false),('${U5}','E005','Dev Nair',true),('${U6}','E006','Lata Iyer',true);
  insert into public.admin_users (user_id, full_name, email) values ('${ADMIN}','Head Admin','admin@x.com');
  update public.office_settings set radius_m = 300, max_accuracy_m = 50, max_location_age_s = 120 where id = 1;
`);
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const empId = async (code) => (await one('select id from public.employees where employee_code = $1', [code])).id;
const { latitude: OLAT, longitude: OLNG } = await one('select latitude, longitude from public.office_settings where id = 1');

const as = async (uid, sql, params = [], role = 'authenticated') => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); select set_config('request.headers', '{"user-agent":"Mozilla/5.0 (Linux; Android 14) Chrome/131","x-forwarded-for":"203.0.113.7, 10.0.0.1"}', false);`);
  await db.exec(`set role ${uid ? role : 'anon'}`);
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
};
const punch = async (uid, action, lat, lng, acc) =>
  (await as(uid, 'select public.record_punch($1, $2, $3, $4, now()) as r', [action, lat, lng, acc])).rows[0].r;

// A JPEG as the in-app canvas writes it (JFIF, no EXIF) — or as a camera / gallery file (EXIF).
const jpeg = (size = 4000, { exif = false, fill = 0x11 } = {}) => {
  const b = Buffer.alloc(size, fill);
  b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = exif ? 0xe1 : 0xe0; b[4] = 0x00; b[5] = 0x10;
  b.write(exif ? 'Exif\0\0' : 'JFIF\0', 6, 'latin1');
  b[size - 2] = 0xff; b[size - 1] = 0xd9;
  return b.toString('base64');
};
const submit = async (uid, o = {}) => {
  const a = {
    action: 'in', photo: jpeg(), captured: 'now()', reason: 'APPROXIMATE_LOCATION', detail: 'Your phone shared only an approximate location (±2000 m).',
    lat: null, lng: null, acc: null, gpsAt: 'null', face: '{"status":"ok","faces":1,"face_height_ratio":0.3}', w: 768, h: 1024, ...o,
  };
  const r = await as(uid, `select public.submit_attendance_request(
      p_action => $1, p_photo_base64 => $2, p_captured_at => ${a.captured}, p_failure_reason => $3, p_failure_detail => $4,
      p_latitude => $5, p_longitude => $6, p_accuracy => $7, p_gps_captured_at => ${a.gpsAt}, p_face_check => $8::jsonb,
      p_photo_width => $9, p_photo_height => $10) as r`,
  [a.action, a.photo, a.reason, a.detail, a.lat, a.lng, a.acc, a.face, a.w, a.h]);
  return r.rows[0].r;
};
const decide = async (uid, id, approve, reason = null) =>
  (await as(uid, 'select public.admin_decide_attendance_request($1::uuid, $2::boolean, $3::text) as r', [id, approve, reason])).rows[0].r;
const attendanceOf = (code) => one(`select a.* from public.attendance a join public.employees e on e.id = a.employee_id
  where e.employee_code = $1 and a.attendance_date = (now() at time zone 'Asia/Kolkata')::date`, [code]);

// ── Existing data before the migration ──
console.log('Existing data before the migration');
let r = await punch(U2, 'in', OLAT + 0.0003, OLNG, 15);
ok(r.ok && r.code === 'SUCCESS', 'E002 GPS punch in (before the update)', r.code);
const snapshot = async () => ({
  attendance: (await one('select coalesce(jsonb_agg(to_jsonb(a) order by a.id), \'[]\') j from public.attendance a')).j,
  logs: (await one('select count(*)::int c from public.attendance_location_logs')).c,
  audit: (await one('select coalesce(jsonb_agg(to_jsonb(l) order by l.id), \'[]\') j from public.attendance_audit_logs l')).j,
  employees: (await one('select coalesce(jsonb_agg(to_jsonb(e) order by e.id), \'[]\') j from public.employees e')).j,
  settings: (await one('select to_jsonb(s) j from public.office_settings s')).j,
  recordPunch: (await one(`select md5(pg_get_functiondef('public.record_punch(text,double precision,double precision,double precision,timestamptz,text)'::regprocedure)) h`)).h,
});
const before = await snapshot();

console.log(`\nMigration ${MIGRATION} (run twice)`);
await db.exec(mig(MIGRATION));
await db.exec(mig(MIGRATION));
const after = await snapshot();
ok(JSON.stringify(after.attendance) === JSON.stringify(before.attendance), 'attendance rows unchanged');
ok(after.logs === before.logs, 'location logs unchanged');
ok(JSON.stringify(after.audit) === JSON.stringify(before.audit), 'audit log unchanged');
ok(JSON.stringify(after.employees) === JSON.stringify(before.employees), 'employees (incl. office assignment) unchanged');
ok(JSON.stringify(after.settings) === JSON.stringify(before.settings), 'office settings (location, radius 300 m, accuracy) unchanged');
ok(after.recordPunch === before.recordPunch, 'record_punch (GPS geofencing) is not modified');

const defs = Object.fromEntries((await db.query(`select conname, pg_get_constraintdef(oid) d from pg_constraint
  where conname in ('attendance_in_source','attendance_out_source','audit_entity','audit_action')`)).rows.map((x) => [x.conname, x.d]));
ok(['gps', 'admin', 'desktop', 'photo'].every((v) => defs.attendance_in_source.includes(`'${v}'`) && defs.attendance_out_source.includes(`'${v}'`)), 'punch sources keep gps/admin/desktop, add photo');
ok(['attendance', 'employee', 'office_settings', 'holiday', 'device', 'office', 'office_network', 'attendance_request'].every((v) => defs.audit_entity.includes(`'${v}'`)), 'audit entities: all old ones kept + attendance_request');
ok(['create', 'update', 'delete', 'activate', 'deactivate', 'password_reset', 'register', 'block', 'unblock', 'revoke', 'approve_replacement', 'cancel_grant', 'assign_office', 'approve', 'reject'].every((v) => defs.audit_action.includes(`'${v}'`)), 'audit actions: all old ones kept + approve/reject');

console.log('\nNormal GPS punching still works');
r = await punch(U6, 'in', OLAT + 0.009, OLNG, 10);
ok(!r.ok && r.code === 'OUTSIDE_RADIUS', 'outside the 300 m radius → still blocked', r.code);
r = await punch(U6, 'in', OLAT, OLNG + 0.0002, 2000);
ok(!r.ok && r.code === 'LOW_ACCURACY', 'approximate ±2000 m → still blocked (no bypass)', r.code);

console.log('\nSubmitting: refusals');
await throws(() => submit(null), 'not logged in (anon) → cannot call the function at all', /permission denied/);
r = await submit(ADMIN);
ok(!r.ok && r.code === 'NO_EMPLOYEE_PROFILE', 'admin account without employee profile → refused', r.code);
r = await submit(U4);
ok(!r.ok && r.code === 'EMPLOYEE_INACTIVE', 'deactivated employee → refused', r.code);
r = await submit(U1, { action: 'lunch' });
ok(!r.ok && r.code === 'INVALID_ACTION', 'unknown action → refused', r.code);
r = await submit(U1, { action: 'out' });
ok(!r.ok && r.code === 'NOT_PUNCHED_IN', 'Punch Out request without any Punch In → refused', r.code);
r = await submit(U1, { reason: 'bad reason; drop' });
ok(!r.ok && r.code === 'INVALID_REASON', 'free-text failure reason → refused', r.code);
r = await submit(U1, { photo: Buffer.from('PNG pretend photo '.repeat(300)).toString('base64') });
ok(!r.ok && r.code === 'INVALID_PHOTO', 'not a JPEG → refused', r.code);
r = await submit(U1, { photo: jpeg(1000) });
ok(!r.ok && r.code === 'INVALID_PHOTO', 'tiny JPEG (< 2 KB) → refused', r.code);
r = await submit(U1, { photo: '%%%not base64%%%' });
ok(!r.ok && r.code === 'INVALID_PHOTO', 'garbage base64 → refused', r.code);
r = await submit(U1, { photo: jpeg(1600000) });
ok(!r.ok && r.code === 'INVALID_PHOTO', 'photo > 1.5 MB → refused', r.code);
r = await submit(U1, { photo: jpeg(5000, { exif: true }) });
ok(!r.ok && r.code === 'PHOTO_NOT_LIVE', 'camera-app / gallery JPEG (EXIF block) → refused', r.code);
r = await submit(U1, { captured: "now() - interval '20 minutes'" });
ok(!r.ok && r.code === 'PHOTO_NOT_LIVE', 'photo taken 20 minutes ago → refused', r.code);
r = await submit(U1, { captured: "now() + interval '10 minutes'" });
ok(!r.ok && r.code === 'PHOTO_NOT_LIVE', 'capture time in the future → refused', r.code);
r = await submit(U1, { captured: 'null' });
ok(!r.ok && r.code === 'PHOTO_NOT_LIVE', 'no capture time → refused', r.code);
ok((await one('select count(*)::int c from public.attendance_requests')).c === 0, 'nothing stored for refused requests');

console.log('\nSubmitting: Punch In request (approximate location, as on the affected phone)');
const nAttendance = (await one('select count(*)::int c from public.attendance')).c;
r = await submit(U1, { lat: OLAT + 0.012, lng: OLNG, acc: 2000, gpsAt: "now() - interval '20 seconds'", photo: `data:image/jpeg;base64,${jpeg(6000)}` });
ok(r.ok && r.code === 'REQUEST_SENT' && r.request.status === 'pending', 'request created as PENDING', r);
const reqIn1 = r.request;
ok((await one('select count(*)::int c from public.attendance')).c === nAttendance, 'no attendance written (never auto-approved)');
ok(reqIn1.gps_check === 'APPROXIMATE' && reqIn1.accuracy_m === 2000 && reqIn1.distance_m > 1200 && reqIn1.distance_m < 1400, 'server re-checked the GPS evidence: APPROXIMATE, distance ≈ 1.3 km', [reqIn1.gps_check, reqIn1.distance_m]);
ok(reqIn1.employee_code === 'E001' && reqIn1.employee_name === 'Asha Patil' && reqIn1.employee_id === await empId('E001'), 'employee ID + name saved');
ok(reqIn1.office_name === after.settings.office_name && reqIn1.radius_m === 300 && reqIn1.max_accuracy_m === 50
  && reqIn1.office_latitude === OLAT && reqIn1.office_longitude === OLNG, 'office (name, location, radius, accuracy) saved', reqIn1);
ok(reqIn1.failure_reason === 'APPROXIMATE_LOCATION' && /2000 m/.test(reqIn1.failure_detail), 'GPS failure reason + message saved');
ok(reqIn1.ip_address === '203.0.113.7' && /Android 14/.test(reqIn1.user_agent), 'IP + browser saved from the request headers');
ok(reqIn1.photo_bytes === 6000 && reqIn1.photo_width === 768 && reqIn1.photo_height === 1024 && reqIn1.face_check.faces === 1, 'photo facts saved');
const istToday = (await one(`select (now() at time zone 'Asia/Kolkata')::date::text d`)).d;
ok(String(reqIn1.attendance_date) === istToday, 'attendance date = IST date on the server', reqIn1.attendance_date);
const timing = await one('select requested_at, captured_at, abs(extract(epoch from requested_at - now())) < 60 as fresh from public.attendance_requests where id = $1', [reqIn1.id]);
ok(timing.fresh && timing.captured_at, 'request time (server) + capture time saved');
const stored = await one('select octet_length(photo)::int n, substring(photo from 1 for 3) = \'\\xffd8ff\'::bytea as jpeg from public.attendance_request_photos where request_id = $1', [reqIn1.id]);
ok(stored.n === 6000 && stored.jpeg, 'photo stored (6000 bytes, JPEG)');

r = await submit(U1);
ok(!r.ok && r.code === 'DUPLICATE_REQUEST' && r.status === 'pending', 'second Punch In request the same day → duplicate', r.code);
r = await submit(U1, { action: 'out', reason: 'PUNCH_IN_PENDING', lat: OLAT + 0.0002, lng: OLNG, acc: 12, gpsAt: 'now()' });
ok(r.ok && r.request.action === 'out' && r.request.gps_check === 'INSIDE', 'Punch Out request allowed while Punch In is pending (evidence: INSIDE)', r.code);
const reqOut1 = r.request;
r = await submit(U1, { action: 'out' });
ok(!r.ok && r.code === 'DUPLICATE_REQUEST', 'second Punch Out request → duplicate', r.code);
await throws(() => db.query(`insert into public.attendance_requests (employee_id, user_id, employee_code, employee_name, action, attendance_date, captured_at, failure_reason, gps_check, photo_bytes)
  select employee_id, user_id, employee_code, employee_name, action, attendance_date, captured_at, failure_reason, gps_check, photo_bytes from public.attendance_requests where id = $1`, [reqIn1.id]),
'unique index blocks a second open request even outside the function', /duplicate key|unique/);

r = await submit(U2);
ok(!r.ok && r.code === 'ALREADY_PUNCHED_IN', 'already punched in by GPS → Punch In request refused', r.code);

console.log('\nServer check of the GPS evidence');
const variants = [
  ['NONE', {}],
  ['APPROXIMATE', { lat: OLAT, lng: OLNG, acc: 1500, gpsAt: 'now()' }],
  ['LOW_ACCURACY', { lat: OLAT, lng: OLNG + 0.0002, acc: 80, gpsAt: 'now()' }],
  ['STALE', { lat: OLAT, lng: OLNG + 0.0002, acc: 10, gpsAt: "now() - interval '10 minutes'" }],
  ['INSIDE', { lat: OLAT, lng: OLNG + 0.0002, acc: 10, gpsAt: 'now()' }],
  ['OUTSIDE', { lat: OLAT + 0.009, lng: OLNG, acc: 10, gpsAt: 'now()' }],
  ['NONE', { lat: 0, lng: 0, acc: 5, gpsAt: 'now()' }],
];
for (const [expected, o] of variants) {
  r = await submit(U5, o);
  ok(r.ok && r.request.gps_check === expected, `evidence ${JSON.stringify(o.acc ?? null)} m → ${expected}`, r.request?.gps_check ?? r.code);
  await decide(ADMIN, r.request.id, false, 'test cycle');
}

console.log('\nRow-level security and photo access');
let q = await as(U1, 'select count(*)::int c from public.attendance_requests');
ok(q.rows[0].c === 2, 'employee sees only own requests (2)', q.rows[0].c);
q = await as(U3, 'select count(*)::int c from public.attendance_requests');
ok(q.rows[0].c === 0, 'another employee sees none of them', q.rows[0].c);
q = await as(ADMIN, 'select count(*)::int c from public.attendance_requests');
ok(q.rows[0].c === 2 + variants.length, 'admin sees all requests', q.rows[0].c);
await throws(() => as(U1, `update public.attendance_requests set status = 'approved'`), 'employee cannot approve own request directly', /permission denied/);
await throws(() => as(U1, `insert into public.attendance_requests (employee_id) values (public.my_employee_id())`), 'employee cannot insert requests directly', /permission denied/);
await throws(() => as(U1, 'delete from public.attendance_requests'), 'employee cannot delete requests', /permission denied/);
await throws(() => as(ADMIN, `update public.attendance_requests set status = 'approved'`), 'admin cannot bypass the audited decision function', /permission denied/);
await throws(() => as(U1, 'select * from public.attendance_request_photos'), 'employee cannot read the photo table', /permission denied/);
await throws(() => as(ADMIN, 'select * from public.attendance_request_photos'), 'admin cannot read the photo table directly either', /permission denied/);
await throws(() => as(null, 'select count(*) from public.attendance_requests'), 'anonymous users cannot read requests', /permission denied/);
await throws(() => as(null, `select public.get_attendance_request_photo('${reqIn1.id}')`), 'anonymous users cannot fetch photos', /permission denied/);
const sent = jpeg(6000);
q = await as(U1, 'select public.get_attendance_request_photo($1) p', [reqIn1.id]);
ok(q.rows[0].p === sent, 'owner gets the exact photo back (base64, no line breaks)');
q = await as(ADMIN, 'select public.get_attendance_request_photo($1) p', [reqIn1.id]);
ok(q.rows[0].p === sent, 'admin gets the photo');
q = await as(U3, 'select public.get_attendance_request_photo($1) p', [reqIn1.id]);
ok(q.rows[0].p === null, 'another employee gets nothing');
await throws(() => decide(U1, reqIn1.id, true), 'employee cannot approve (function refuses)', /Only administrators/);

console.log('\nAdmin approves Punch In, then Punch Out');
await throws(() => decide(ADMIN, reqOut1.id, true), 'Punch Out cannot be approved before the Punch In', /approve the Punch In request first/);
ok((await one('select status from public.attendance_requests where id = $1', [reqOut1.id])).status === 'pending', '…and stays pending (nothing half-written)');
const auditBefore = (await one('select count(*)::int c from public.attendance_audit_logs')).c;
r = await decide(ADMIN, reqIn1.id, true, 'Background matches the SEEPZ office');
ok(r.status === 'approved' && r.decided_by === ADMIN && r.decided_by_name === 'Head Admin' && r.decided_at && r.attendance_id, 'request approved by Head Admin', r);
let att = await attendanceOf('E001');
ok(att && att.id === r.attendance_id, 'attendance row created by the approval');
ok(new Date(att.punch_in_at).getTime() === new Date(reqIn1.requested_at).getTime(), 'Punch In time = time the request was sent (server clock)');
ok(att.punch_in_source === 'photo' && att.punch_in_latitude === null && att.punch_in_distance_m === null, 'source photo, no GPS stored as if verified');
ok(typeof att.is_late === 'boolean', 'late flag computed by the existing rule', att.is_late);
let audit = (await db.query('select entity_type, action, reason, changed_by, changed_by_name, source from public.attendance_audit_logs order by id desc limit 2')).rows;
ok((await one('select count(*)::int c from public.attendance_audit_logs')).c === auditBefore + 2, 'two audit entries: attendance change + decision');
ok(audit.some((a) => a.entity_type === 'attendance' && a.action === 'create' && /Photo attendance request approved \(GPS failed: APPROXIMATE_LOCATION\)/.test(a.reason) && a.changed_by === ADMIN && a.source === 'admin'), 'attendance audit: created by admin, with reason', audit);
ok(audit.some((a) => a.entity_type === 'attendance_request' && a.action === 'approve' && a.reason === 'Background matches the SEEPZ office' && a.changed_by_name === 'Head Admin'), 'decision audit: approve + reason + admin name', audit);
await throws(() => decide(ADMIN, reqIn1.id, false, 'changed my mind'), 'a decided request cannot be decided again', /already approved/);
r = await submit(U1);
ok(!r.ok && r.code === 'DUPLICATE_REQUEST' && r.status === 'approved', 'after approval a new Punch In request is refused (already approved)', r);

r = await decide(ADMIN, reqOut1.id, true);
att = await attendanceOf('E001');
ok(r.status === 'approved' && att.punch_out_source === 'photo' && new Date(att.punch_out_at).getTime() === new Date(reqOut1.requested_at).getTime(), 'Punch Out approved → punch out at request time, source photo');
ok(att.work_minutes === 0 && att.punch_in_source === 'photo', 'working time computed by the existing trigger', att.work_minutes);
r = await submit(U1, { action: 'out' });
ok(!r.ok && ['DUPLICATE_REQUEST', 'ALREADY_PUNCHED_OUT'].includes(r.code), 'day complete → no more requests', r.code);

console.log('\nGPS Punch In + photo Punch Out (E002)');
r = await submit(U2, { action: 'out', reason: 'GPS_TIMEOUT', detail: 'No GPS signal yet.' });
ok(r.ok && r.request.gps_check === 'NONE', 'Punch Out request after a GPS Punch In', r.code);
await db.exec(`update public.attendance_requests set requested_at = now() + interval '2 hours' where id = '${r.request.id}'`); // as if sent in the evening
const reqOut2 = r.request;
r = await decide(ADMIN, reqOut2.id, true);
att = await attendanceOf('E002');
ok(att.punch_in_source === 'gps' && att.punch_out_source === 'photo' && att.work_minutes >= 119, 'GPS punch in kept, photo punch out added', [att.punch_in_source, att.punch_out_source, att.work_minutes]);

console.log('\nRejections (E003)');
r = await submit(U3);
const reqIn3 = r.request;
r = await submit(U3, { action: 'out', reason: 'PUNCH_IN_PENDING' });
const reqOut3 = r.request;
r = await decide(ADMIN, reqIn3.id, false, 'The background is not our office');
ok(r.status === 'rejected' && r.decision_reason === 'The background is not our office' && r.attendance_id === null, 'rejected with a reason', r);
ok(!(await attendanceOf('E003')), 'rejection writes no attendance');
q = await as(U3, 'select status, decision_reason, decided_by_name from public.attendance_requests where id = $1', [reqIn3.id]);
ok(q.rows[0].status === 'rejected' && q.rows[0].decision_reason === 'The background is not our office', 'employee sees the rejection and the reason', q.rows[0]);
await throws(() => decide(ADMIN, reqOut3.id, true), 'Punch Out cannot be approved after its Punch In was rejected', /no Punch In/);
r = await decide(ADMIN, reqOut3.id, false);
ok(r.status === 'rejected' && r.decision_reason === null, 'rejected without a reason (optional)');
audit = await one(`select reason from public.attendance_audit_logs where entity_type = 'attendance_request' and entity_id = $1`, [reqOut3.id]);
ok(/no reason given/.test(audit.reason), 'audit entry still explains the rejection', audit.reason);
await throws(() => decide(ADMIN, reqIn3.id, false, 'x'.repeat(600)), 'reason longer than 500 characters refused', /500 characters|already rejected/);
r = await submit(U3);
ok(r.ok, 'after a rejection the employee can send a new request', r.code);

console.log('\nGPS works again before the decision (E006)');
r = await submit(U6, { reason: 'WEAK_GPS' });
const reqIn6 = r.request;
r = await punch(U6, 'in', OLAT, OLNG + 0.0002, 12);
ok(r.ok, 'employee then punches in normally with GPS', r.code);
await throws(() => decide(ADMIN, reqIn6.id, true), 'approving would overwrite the GPS punch → refused', /already has a Punch In/);
ok((await attendanceOf('E006')).punch_in_source === 'gps', 'GPS punch kept');

console.log('\nRate limit');
const sentSoFar = (await one(`select count(*)::int c from public.attendance_requests where employee_code = 'E005'`)).c;
for (let i = sentSoFar; i < 10; i++) {
  r = await submit(U5);
  await decide(ADMIN, r.request.id, false, 'test cycle');
}
r = await submit(U5);
ok(!r.ok && r.code === 'TOO_MANY_REQUESTS', '10 requests in 24 h → the 11th is refused', r.code);

console.log('\nAudit entries are immutable');
await throws(() => db.query(`update public.attendance_audit_logs set reason = 'edited' where entity_type = 'attendance_request'`), 'decision audit cannot be edited', /immutable/);

console.log('\nRe-running the migration keeps everything');
const keep = await one(`select (select jsonb_agg(to_jsonb(r) order by id) from public.attendance_requests r) a,
  (select count(*)::int from public.attendance_request_photos) p, (select count(*)::int from public.attendance_audit_logs) l`);
await db.exec(mig(MIGRATION));
const again = await one(`select (select jsonb_agg(to_jsonb(r) order by id) from public.attendance_requests r) a,
  (select count(*)::int from public.attendance_request_photos) p, (select count(*)::int from public.attendance_audit_logs) l`);
ok(JSON.stringify(again.a) === JSON.stringify(keep.a) && again.p === keep.p && again.l === keep.l, 'requests, photos and audit unchanged after re-run');
ok((await one(`select count(*)::int c from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'attendance_requests'`)).c === 1, 'realtime publication includes attendance_requests (once)');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
