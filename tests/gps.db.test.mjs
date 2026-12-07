import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Runs the base schema + the GPS diagnostics migration in PGlite and verifies
// who can write/read diagnostics, server-side distance and the safety limits.
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const base = read('../supabase/migrations/20261127000000_pq_attendance.sql');
const diag = read('../supabase/migrations/20261204000000_gps_diagnostics.sql');
const rollback = read('../supabase/rollback/20261204000000_gps_diagnostics_rollback.sql');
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
console.log('Diagnostics migration run #1');
await db.exec(diag);
console.log('Diagnostics migration run #2 (idempotency)');
await db.exec(diag);

const EMP1 = '11111111-1111-1111-1111-111111111111';
const ADMIN = '33333333-3333-3333-3333-333333333333';
const STRANGER = '44444444-4444-4444-4444-444444444444';
const OLAT = 19.1232245, OLNG = 72.8764886;
// Field-test employees for the geofence scenarios (50 / 200 / 299 / 301 / 1000 m).
const FIELD = [50, 200, 299, 301, 1000].map((d, i) => ({ d, uid: `5555555${i}-5555-5555-5555-555555555555`, code: `F${d}` }));

/** Exact point `d` metres from the office on bearing `deg` (spherical destination formula). */
function offset(d, deg = 0) {
  const R = 6371008.8, δ = d / R, θ = (deg * Math.PI) / 180;
  const φ1 = (OLAT * Math.PI) / 180, λ1 = (OLNG * Math.PI) / 180;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return { lat: (φ2 * 180) / Math.PI, lng: (λ2 * 180) / Math.PI };
}
await db.exec(`
  insert into auth.users values ('${EMP1}','e001@x.local'),('${ADMIN}','admin@x.com'),('${STRANGER}','s@x.com');
  insert into public.employees (user_id, employee_code, full_name) values ('${EMP1}','E001','Asha Patil');
  insert into public.admin_users (user_id, full_name, email) values ('${ADMIN}','Head Admin','admin@x.com');
  update public.office_settings set radius_m = 300, max_accuracy_m = 50, max_location_age_s = 120 where id = 1;
`);
for (const f of FIELD) {
  await db.query('insert into auth.users values ($1, $2)', [f.uid, `${f.code}@x.local`]);
  await db.query('insert into public.employees (user_id, employee_code, full_name) values ($1, $2, $3)', [f.uid, f.code, `Field ${f.d}`]);
}

const as = async (uid, sql, params = []) => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); select set_config('request.headers', '{"user-agent":"TestUA/1.0","x-forwarded-for":"203.0.113.9, 10.0.0.1"}', false);`);
  await db.exec(uid ? 'set role authenticated' : 'set role anon');
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
};
const log = async (uid, payload) => (await as(uid, 'select public.log_gps_diagnostics($1::jsonb) as r', [JSON.stringify(payload)])).rows[0].r;
const nowIso = () => new Date().toISOString();

console.log('\nEmployee logs a reading');
// Production case: Android "approximate location" — ±2000 m, 1.34 km away, 5 minutes old.
let r = await log(EMP1, {
  action: 'in', result_code: 'LOW_ACCURACY',
  latitude: OLAT + 0.012, longitude: OLNG, accuracy_m: 2000,
  captured_at: new Date(Date.now() - 300_000).toISOString(),
  reading_count: 3, fresh_count: 0, good_count: 0, approximate: true, cached: true, unstable: false, spread_m: 0,
  quality: 'approximate', elapsed_ms: 15000, permission: 'granted', platform: 'Chrome on Android', os: 'android', browser: 'chrome',
  client_distance_m: 5, // a lying client value must not be used
  readings: [{ lat: OLAT + 0.012, lng: OLNG, acc: 2000, age_ms: 300000, src: 'watch' }],
  client: { language: 'en-IN' },
});
ok(r.ok === true, 'employee can log diagnostics', r);
ok(r.geofence_check === 'APPROXIMATE', 'server flags ±2000 m reading as APPROXIMATE', r.geofence_check);
ok(r.distance_m > 1300 && r.distance_m < 1360, 'server computes distance itself (≈1334 m), ignoring client_distance_m', r.distance_m);

let row = (await db.query('select * from public.gps_diagnostics order by id desc limit 1')).rows[0];
ok(row.employee_id && row.user_id === EMP1, 'row linked to the calling employee');
ok(row.client_distance_m === 5 && row.distance_m > 1300, 'client distance kept only for comparison');
ok(row.reading_age_s > 290 && row.reading_age_s < 320, 'server computes reading age (~300 s)', row.reading_age_s);
ok(row.office_latitude === OLAT && row.radius_m === 300, 'office snapshot stored (radius 300 m)', { lat: row.office_latitude, r: row.radius_m });
ok(row.user_agent === 'TestUA/1.0' && row.ip_address === '203.0.113.9', 'user agent + IP taken from request headers', { ua: row.user_agent, ip: row.ip_address });
ok(Array.isArray(row.readings) && row.readings.length === 1 && row.approximate === true && row.cached === true, 'readings + flags stored');

console.log('\nServer geofence verdicts');
const at = (dLat, acc, ageS = 2) => log(EMP1, { action: 'in', latitude: OLAT + dLat, longitude: OLNG, accuracy_m: acc, captured_at: new Date(Date.now() - ageS * 1000).toISOString() });
ok((await at(0.0018, 12)).geofence_check === 'INSIDE', '~200 m, ±12 m → INSIDE');
ok((await at(0.0045, 12)).geofence_check === 'OUTSIDE', '~500 m, ±12 m → OUTSIDE');
ok((await at(0.0018, 80)).geofence_check === 'LOW_ACCURACY', '±80 m → LOW_ACCURACY (limit 50)');
ok((await at(0.0018, 12, 600)).geofence_check === 'STALE', '10-minute-old reading → STALE');
ok((await log(EMP1, { action: 'in', latitude: OLAT, accuracy_m: 10, captured_at: nowIso() })).geofence_check === 'NO_READING', 'latitude without longitude → NO_READING');
ok((await log(EMP1, { action: 'in', latitude: 0, longitude: 0, accuracy_m: 10, captured_at: nowIso() })).geofence_check === 'NO_READING', '0,0 (null island) → NO_READING');
ok((await log(EMP1, { action: 'in', latitude: 95, longitude: OLNG, accuracy_m: 10, captured_at: nowIso() })).geofence_check === 'NO_READING', 'out-of-range latitude → NO_READING');
ok((await log(EMP1, { action: 'in', result_code: 'CLIENT_PERMISSION_DENIED', permission: 'denied', error: { code: 'PERMISSION_DENIED' } })).geofence_check === 'NO_READING', 'client error without reading is logged');

console.log('\nMalformed input never raises');
r = await log(EMP1, { latitude: 'abc', longitude: [1], accuracy_m: { x: 1 }, captured_at: 'yesterday-ish', reading_count: -1e20, elapsed_ms: 1e20, result_code: "x'; drop table", action: 'hack', permission: 7, readings: 'no' });
ok(r.ok === true && r.geofence_check === 'NO_READING', 'garbage payload stored safely', r);
row = (await db.query('select * from public.gps_diagnostics order by id desc limit 1')).rows[0];
ok(row.reading_count === 0 && row.elapsed_ms === 600000 && row.result_code === null && row.action === null && row.permission === null && row.readings === null && row.captured_at === null,
  'bad values clamped / dropped', { rc: row.reading_count, el: row.elapsed_ms, code: row.result_code, a: row.action });
r = await log(EMP1, { readings: Array.from({ length: 41 }, () => ({ lat: 1 })) });
row = (await db.query('select readings from public.gps_diagnostics order by id desc limit 1')).rows[0];
ok(r.ok && row.readings === null, 'more than 40 readings are not stored');
r = (await as(EMP1, `select public.log_gps_diagnostics('[1,2]'::jsonb) as r`)).rows[0].r;
ok(!r.ok && r.code === 'INVALID_PAYLOAD', 'non-object payload rejected', r);
r = await log(EMP1, { client: { pad: 'x'.repeat(40000) } });
ok(!r.ok && r.code === 'INVALID_PAYLOAD', 'payload over 32 KB rejected', r);

console.log('\nAccess control');
r = await log(STRANGER, { latitude: OLAT, longitude: OLNG, accuracy_m: 10 });
ok(!r.ok && r.code === 'NO_EMPLOYEE_PROFILE', 'non-employee cannot log', r);
await expectErr('anon cannot call log_gps_diagnostics', () => as(null, `select public.log_gps_diagnostics('{}'::jsonb)`), /permission denied/);
let q = await as(EMP1, 'select count(*)::int c from public.gps_diagnostics');
ok(q.rows[0].c === 0, 'employee cannot read diagnostics (not even their own)', q.rows[0]);
q = await as(ADMIN, 'select count(*)::int c from public.gps_diagnostics');
const total = (await db.query('select count(*)::int c from public.gps_diagnostics')).rows[0].c;
ok(q.rows[0].c === total && total > 0, 'admin reads all diagnostics', { admin: q.rows[0].c, total });
await expectErr('employee cannot INSERT directly', () => as(EMP1, `insert into public.gps_diagnostics (user_id, latitude) values ('${EMP1}', 1)`), /permission denied/);
await expectErr('admin cannot UPDATE diagnostics', () => as(ADMIN, `update public.gps_diagnostics set distance_m = 1`), /permission denied/);
await expectErr('admin cannot DELETE diagnostics', () => as(ADMIN, `delete from public.gps_diagnostics`), /permission denied/);
await expectErr('anon cannot read diagnostics', () => as(null, 'select * from public.gps_diagnostics'), /permission denied/);
await expectErr('helper functions not callable by clients', () => as(EMP1, `select public.gps_diag_num('{"a":1}'::jsonb, 'a')`), /permission denied/);
await db.exec(`update public.admin_users set is_active = false where user_id = '${ADMIN}'`);
q = await as(ADMIN, 'select count(*)::int c from public.gps_diagnostics');
ok(q.rows[0].c === 0, 'deactivated admin sees nothing', q.rows[0]);
await db.exec(`update public.admin_users set is_active = true where user_id = '${ADMIN}'`);

console.log('\nPunch logic untouched');
const far = (await as(EMP1, 'select public.record_punch($1, $2, $3, $4, now()) as r', ['in', OLAT + 0.012, OLNG, 2000])).rows[0].r;
ok(!far.ok && far.code === 'LOW_ACCURACY', 'record_punch still rejects ±2000 m readings', far);
const punch = (await as(EMP1, 'select public.record_punch($1, $2, $3, $4, now()) as r', ['in', OLAT + 0.0018, OLNG, 12])).rows[0].r;
ok(punch.ok && punch.code === 'SUCCESS', 'record_punch still works (200 m inside 300 m)', punch);

console.log('\nServer-side geofence (backend validates independently)');
const punchAt = async (uid, action, p, acc) =>
  (await as(uid, 'select public.record_punch($1, $2, $3, $4, now()) as r', [action, p.lat, p.lng, acc])).rows[0].r;
for (const f of FIELD) {
  const r = await punchAt(f.uid, 'in', offset(f.d, 135), 9.7);
  const inside = f.d <= 300;
  ok(r.ok === inside && r.code === (inside ? 'SUCCESS' : 'OUTSIDE_RADIUS') && Math.abs(r.distance_m - f.d) <= 0.1,
    `${f.d} m from office → ${inside ? 'Punch In allowed' : 'blocked (OUTSIDE_RADIUS)'}`, { code: r.code, distance: r.distance_m });
}
{
  const f = FIELD[0];
  const att = (await db.query('select a.* from public.attendance a join public.employees e on e.id = a.employee_id where e.employee_code = $1', [f.code])).rows[0];
  const p = offset(f.d, 135);
  ok(att && att.punch_in_latitude === p.lat && att.punch_in_longitude === p.lng && att.punch_in_accuracy_m === 9.7
    && Math.abs(att.punch_in_distance_m - 50) <= 0.1 && att.punch_in_at && att.employee_id,
    'stores latitude, longitude, accuracy, distance, timestamp and employee ID');
  const dup = await punchAt(f.uid, 'in', p, 9.7);
  ok(!dup.ok && dup.code === 'ALREADY_PUNCHED_IN', 'duplicate Punch In prevented');
}
{
  // A hand-crafted request: rounded coordinates inside the zone.
  const f = FIELD[3]; // was rejected at 301 m, so no punch today yet
  const r = await punchAt(f.uid, 'in', { lat: 19.12322, lng: 72.87648 }, 10);
  const lg = (await db.query('select flags from public.attendance_location_logs order by id desc limit 1')).rows[0];
  ok(r.ok && lg.flags.includes('LOW_PRECISION_COORDINATES'), 'rounded (hand-typed) coordinates are flagged for admin review', { ok: r.ok, flags: lg.flags });
  const r2 = await punchAt(FIELD[4].uid, 'in', offset(1000, 10), 9);
  const lg2 = (await db.query('select flags from public.attendance_location_logs order by id desc limit 1')).rows[0];
  ok(!r2.ok && !lg2.flags.includes('LOW_PRECISION_COORDINATES'), 'genuine full-precision GPS readings are not flagged', lg2.flags);
}
{
  const r = await log(EMP1, {
    action: 'in', latitude: 19.12322, longitude: 72.87648, accuracy_m: 5, captured_at: nowIso(),
    flags: ['identical_readings', 'exact_office_coordinates', 'Bad Flag!', 'identical_readings'],
  });
  const row = (await db.query('select flags from public.gps_diagnostics where id = $1', [r.id])).rows[0];
  ok(JSON.stringify(row.flags) === JSON.stringify(['exact_office_coordinates', 'identical_readings', 'low_precision_coordinates']),
    'diagnostics keep valid client flags (deduplicated) + add the server-side flag', row.flags);
  const r2 = await log(EMP1, { action: 'in', flags: Array.from({ length: 11 }, (_, i) => `f_${'x'.repeat(i)}`) });
  const row2 = (await db.query('select flags from public.gps_diagnostics where id = $1', [r2.id])).rows[0];
  ok(r2.ok && row2.flags.length === 0, 'more than 10 client flags are ignored');
}

console.log('\nRetention + rate limit');
await db.exec(`insert into public.gps_diagnostics (user_id, server_time) values ('${EMP1}', now() - interval '31 days')`);
await log(EMP1, { action: 'in' });
q = await db.query(`select count(*)::int c from public.gps_diagnostics where server_time < now() - interval '30 days'`);
ok(q.rows[0].c === 0, 'rows older than 30 days are pruned');
let limited = null;
for (let i = 0; i < 70 && !limited; i++) {
  const x = await log(EMP1, { action: 'in' });
  if (!x.ok) limited = x;
}
ok(limited?.code === 'RATE_LIMITED', 'more than 60 logs in 10 minutes rate-limited', limited);

const attendanceCount = (await db.query('select count(*)::int c from public.attendance')).rows[0].c;
console.log('\nRollback');
await db.exec(rollback);
q = await db.query(`select to_regclass('public.gps_diagnostics') t, to_regprocedure('public.log_gps_diagnostics(jsonb)') f,
  (select count(*)::int from pg_trigger where tgname = 'location_logs_precision_flag') trg`);
ok(q.rows[0].t === null && q.rows[0].f === null && q.rows[0].trg === 0, 'rollback removes table, functions and trigger');
q = await db.query('select count(*)::int c from public.attendance');
ok(q.rows[0].c === attendanceCount && attendanceCount > 0, 'rollback leaves attendance intact', { before: attendanceCount, after: q.rows[0].c });
const after = await punchAt(FIELD[1].uid, 'out', offset(200, 10), 9);
ok(after.code === 'PUNCH_OUT_TOO_SOON' || after.ok, 'record_punch still works after rollback', after.code);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
