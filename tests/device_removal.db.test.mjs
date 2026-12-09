import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Device registration removal (20261211000000) on top of every earlier migration,
// in production order, with real data in place:
//   * GPS geofencing works exactly as before and needs no device,
//   * attendance, logs, employees, settings, tasks and audit rows stay identical,
//   * device / desktop functions are gone, their history is kept but closed,
//   * the documented undo path works and the migration can be re-run.
const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const mig = (name) => read(`../supabase/migrations/${name}.sql`);
const removal = mig('20261211000000_remove_device_registration');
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
]) await db.exec(mig(name));

const U1 = '11111111-1111-1111-1111-111111111111'; // mobile employee, had a device
const U2 = '22222222-2222-2222-2222-222222222222'; // office-desktop employee
const U3 = '55555555-5555-5555-5555-555555555555';
const U4 = '66666666-6666-6666-6666-666666666666';
const ADMIN = '33333333-3333-3333-3333-333333333333';
await db.exec(`
  insert into auth.users values ('${U1}','e001@x.local'),('${U2}','e002@x.local'),('${U3}','e003@x.local'),('${U4}','e004@x.local'),('${ADMIN}','admin@x.com');
  insert into public.employees (user_id, employee_code, full_name) values
    ('${U1}','E001','Asha Patil'),('${U2}','E002','Ravi Kumar'),('${U3}','E003','Meera Shah'),('${U4}','E004','Kiran Rao');
  insert into public.admin_users (user_id, full_name, email) values ('${ADMIN}','Head Admin','admin@x.com');
  update public.office_settings set radius_m = 300, max_accuracy_m = 50, max_location_age_s = 120 where id = 1;
`);
const empId = async (code) => (await db.query('select id from public.employees where employee_code = $1', [code])).rows[0].id;
const E1 = await empId('E001'), E2 = await empId('E002');
const { latitude: OLAT, longitude: OLNG } = (await db.query('select latitude, longitude from public.office_settings where id = 1')).rows[0];

const as = async (uid, sql, params = []) => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); select set_config('request.headers', '{"user-agent":"TestUA/1.0","x-forwarded-for":"203.0.113.9"}', false);`);
  await db.exec(uid === undefined ? 'set role anon' : 'set role authenticated');
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
};
const rpc = async (uid, fn, args) => {
  const names = Object.keys(args);
  const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`;
  return (await as(uid, sql, Object.values(args))).rows[0].r;
};
// What the employee app sends; token only as pages from before the update did.
const punch = (uid, action, { dLat = 0.0003, acc = 15, ageS = 2, token } = {}) => rpc(uid, 'record_punch', {
  p_action: action,
  p_latitude: OLAT + dLat,
  p_longitude: OLNG,
  p_accuracy: acc,
  p_captured_at: new Date(Date.now() - ageS * 1000).toISOString(),
  ...(token !== undefined ? { p_device_token: token } : {}),
});
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const json = async (sql) => JSON.stringify((await db.query(sql)).rows[0].j);

// ── Before: device enforcement ON, one desktop-mode employee, history in place ─
console.log('\nBefore the removal');
await db.exec(`
  insert into public.employee_device_bindings (employee_id, credential_id, public_key, device_name, device_type, status)
  values ('${E1}', 'cred-e001', 'pk-e001', 'Pixel 8', 'Android phone', 'active');
`);
let r = await rpc(ADMIN, 'admin_device_approve_replacement', { p_employee_id: E1, p_reason: 'Lost phone, approved by HR' });
ok(r?.ok !== false, 'admin approved a device replacement (grant + audit row)', r);
await db.exec(`
  insert into public.offices (name, address) values ('Head Office', 'Mumbai');
  insert into public.office_networks (office_id, network, label) select id, '203.0.113.0/24', 'Fibre' from public.offices;
  update public.employees set attendance_mode = 'desktop', office_id = (select id from public.offices limit 1) where id = '${E2}';
  update public.office_settings set require_registered_device = true where id = 1;
  insert into public.attendance (employee_id, attendance_date, punch_in_at, punch_out_at, punch_in_latitude, punch_in_longitude, punch_in_accuracy_m, punch_in_distance_m, punch_in_source, punch_out_source)
  values ('${E1}', current_date - 3, now() - interval '3 days 9 hours', now() - interval '3 days', ${OLAT}, ${OLNG}, 12, 4, 'gps', 'gps');
  insert into public.attendance_location_logs (employee_id, user_id, action, latitude, longitude, accuracy_m, distance_m, server_time, accepted, result_code, device_binding_id)
  values ('${E1}', '${U1}', 'in', ${OLAT}, ${OLNG}, 12, 4, now() - interval '3 days 9 hours', true, 'SUCCESS', (select id from public.employee_device_bindings limit 1));
`);
await rpc(U1, 'task_create', { p_title: 'Monthly stock report', p_description: null });

r = await punch(U1, 'in');
ok(!r.ok && r.code === 'DEVICE_VERIFICATION_REQUIRED', 'enforcement was active: E001 blocked without a device', r.code);
r = await punch(U2, 'in');
ok(!r.ok && r.code === 'DESKTOP_MODE_REQUIRED', 'desktop-mode employee was refused GPS punches', r.code);

const CORE = ['employees', 'admin_users', 'attendance', 'attendance_location_logs', 'holidays', 'attendance_audit_logs', 'employee_tasks', 'employee_task_events', 'gps_diagnostics'];
const HISTORY = ['employee_device_bindings', 'device_registration_grants', 'offices', 'office_networks'];
const rowsOf = (t) => json(`select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text), '[]') j from public.${t} x`);
const columnsOf = (t) => json(`select coalesce(jsonb_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') order by column_name), '[]') j from information_schema.columns where table_schema = 'public' and table_name = '${t}'`);
const constraintsOf = (t) => json(`select coalesce(jsonb_agg(conname || ':' || pg_get_constraintdef(oid) order by conname), '[]') j from pg_constraint where conrelid = 'public.${t}'::regclass`);
const snapshot = async () => {
  const s = {};
  for (const t of [...CORE, ...HISTORY]) s[t] = { rows: await rowsOf(t), columns: await columnsOf(t), constraints: await constraintsOf(t) };
  s.settings = await json(`select to_jsonb(s) - 'require_registered_device' - 'updated_at' j from public.office_settings s`);
  s.settingsColumns = await json(`select jsonb_agg(column_name order by column_name) j from information_schema.columns where table_schema = 'public' and table_name = 'office_settings' and column_name <> 'require_registered_device'`);
  return s;
};
const before = await snapshot();
const counts = Object.fromEntries(await Promise.all([...CORE, ...HISTORY].map(async (t) => [t, (await one(`select count(*)::int c from public.${t}`)).c])));
ok(counts.attendance >= 1 && counts.attendance_location_logs >= 3 && counts.employee_tasks === 1 && counts.attendance_audit_logs >= 1, 'test data in place', counts);
ok(counts.employee_device_bindings === 1 && counts.device_registration_grants === 1 && counts.offices === 1 && counts.office_networks === 1, 'device + office history in place', counts);

// ── The removal ───────────────────────────────────────────────────────────────
console.log('\nRemoval migration run #1');
await db.exec(removal);
console.log('Removal migration run #2 (idempotency)');
await db.exec(removal);

console.log('\nData is untouched');
const after = await snapshot();
for (const t of CORE) {
  ok(after[t].rows === before[t].rows, `${t}: every row identical`);
  ok(after[t].columns === before[t].columns && after[t].constraints === before[t].constraints, `${t}: columns and constraints unchanged`);
}
for (const t of HISTORY) ok(after[t].rows === before[t].rows, `${t}: history rows kept`);
ok(after.settings === before.settings, 'office settings (location, radius, accuracy, hours) unchanged');
ok(after.settingsColumns === before.settingsColumns, 'office_settings lost only the "require registered device" switch');
const s = await one('select latitude, longitude, radius_m, max_accuracy_m, max_location_age_s from public.office_settings where id = 1');
ok(s.radius_m === 300 && s.max_accuracy_m === 50 && s.max_location_age_s === 120 && s.latitude === OLAT && s.longitude === OLNG, 'GPS settings values', s);

console.log('\nDevice registration is gone');
const objects = (await db.query(`
  select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and (p.proname like 'device\\_%' or p.proname like 'desktop\\_%' or p.proname like 'admin\\_device%'
      or p.proname in ('record_desktop_punch', 'parse_client_ip', 'is_non_public_network', 'is_security_rejection', 'admin_save_office',
        'admin_add_office_network', 'admin_set_office_network_active', 'admin_delete_office_network', 'admin_set_employee_office',
        'tg_employees_office_guard', 'tg_offices_stamp'))`)).rows.map((x) => x.proname);
ok(objects.length === 0, 'no device / desktop function left', objects);
const tables = (await db.query("select to_regclass('public.webauthn_challenges') a, to_regclass('public.device_punch_tokens') b")).rows[0];
ok(tables.a === null && tables.b === null, 'challenge and punch-token tables dropped');
const triggers = (await db.query("select tgname from pg_trigger where tgname in ('employees_office_guard', 'offices_stamp', 'office_networks_stamp')")).rows;
ok(triggers.length === 0, 'desktop triggers dropped', triggers);
const policies = (await db.query(`select policyname from pg_policies where schemaname = 'public' and tablename = any($1)`, [HISTORY])).rows;
ok(policies.length === 0, 'history tables have no policies', policies);
const rls = (await db.query('select relname, relrowsecurity from pg_class where relname = any($1)', [HISTORY])).rows;
ok(rls.length === 4 && rls.every((x) => x.relrowsecurity), 'history tables keep RLS on', rls);
for (const t of HISTORY) {
  await throws(() => as(U1, `select * from public.${t}`), `employee cannot read ${t}`, /permission denied/);
  await throws(() => as(ADMIN, `select * from public.${t}`), `admin app user cannot read ${t}`, /permission denied/);
  await throws(() => as(undefined, `select * from public.${t}`), `anonymous cannot read ${t}`, /permission denied/);
}
const fns = (await db.query("select pg_get_function_identity_arguments(p.oid) a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'record_punch'")).rows;
ok(fns.length === 1 && /p_device_token text/.test(fns[0].a), 'one record_punch (old token parameter accepted, ignored)', fns);
await throws(() => as(undefined, `select public.record_punch('in', 1, 1, 10, now())`), 'anonymous cannot call record_punch', /permission denied/);
const src = (await one("select prosrc from pg_proc where proname = 'record_punch'")).prosrc;
ok(!/device_punch_tokens|employee_device_bindings|require_registered_device|attendance_mode|DESKTOP_MODE_REQUIRED/.test(src), 'record_punch has no device or desktop check');

console.log('\nGPS punching without any device');
r = await punch(U1, 'in');
ok(r.ok && r.code === 'SUCCESS' && r.distance_m > 30 && r.distance_m < 36, 'E001 (enforcement was on, no device) punches in ~33 m away', r);
ok(!('device_verified' in r), 'response has no device field');
r = await punch(U2, 'in');
ok(r.ok && r.code === 'SUCCESS', 'former desktop-mode employee punches with GPS', r.code);
r = await punch(U3, 'in', { token: 'x'.repeat(43) });
ok(r.ok && r.code === 'SUCCESS', 'page from before the update (sends an old token) still punches', r.code);
r = await punch(U4, 'in', { dLat: 0.0045 });
ok(!r.ok && r.code === 'OUTSIDE_RADIUS' && r.distance_m > 450, 'outside the 300 m radius → blocked', r);
r = await punch(U4, 'in', { dLat: 0.0025 });
ok(r.ok && r.code === 'SUCCESS' && r.distance_m > 270 && r.distance_m < 300, '~278 m (inside 300 m) → allowed', r);
r = await punch(U4, 'out', { dLat: 0.0045 });
ok(!r.ok && r.code === 'PUNCH_OUT_TOO_SOON', 'punch out < 1 min still blocked first', r.code);
await db.exec(`update public.attendance set punch_in_at = now() - interval '9 hours' where employee_id in ('${E1}', '${E2}') and attendance_date = (now() at time zone 'Asia/Kolkata')::date`);
r = await punch(U2, 'out', { dLat: 0.0045 });
ok(!r.ok && r.code === 'OUTSIDE_RADIUS', 'punch out outside the radius → blocked', r.code);
r = await punch(U2, 'out', { acc: 80 });
ok(!r.ok && r.code === 'LOW_ACCURACY', 'punch out with ±80 m accuracy → blocked', r.code);
r = await punch(U2, 'out', { ageS: 600 });
ok(!r.ok && r.code === 'STALE_LOCATION', 'punch out with a 10-minute-old reading → blocked', r.code);
r = await punch(U2, 'out');
ok(r.ok && r.code === 'SUCCESS' && r.attendance?.punch_out_source === 'gps', 'punch out inside the radius → recorded (source gps)', r.code);
r = await punch(U1, 'out', { dLat: -0.0002 });
ok(r.ok && r.code === 'SUCCESS', 'E001 punch out inside the radius', r.code);
const logs = (await db.query("select result_code, flags, device_binding_id, method from public.attendance_location_logs where server_time > now() - interval '1 minute'")).rows;
ok(logs.length >= 10 && logs.every((l) => l.device_binding_id === null && l.method === 'gps'), 'new attempts logged as GPS, no device id', logs.length);
ok(logs.every((l) => !(l.flags ?? []).some((f) => /^DEVICE_/.test(f))), 'no device flags on new attempts');
const hist = await one(`select count(*)::int c from public.attendance where employee_id = '${E1}' and attendance_date = current_date - 3 and punch_out_at is not null`);
ok(hist.c === 1, 'historical attendance row still there after new punches', hist);

console.log('\nRe-running the base migration keeps the GPS-only version');
await db.exec(mig('20261127000000_pq_attendance'));
const again = (await db.query("select count(*)::int c from pg_proc where proname = 'record_punch'")).rows[0].c;
ok(again === 1, 'still exactly one record_punch', again);
ok(!/device_punch_tokens/.test((await one("select prosrc from pg_proc where proname = 'record_punch'")).prosrc), 'and it has no device check');

console.log('\nUndo path (README): device + desktop migrations again');
const historyBefore = await rowsOf('employee_device_bindings');
await db.exec(mig('20261203000000_device_binding'));
await db.exec(mig('20261209000000_multi_office_desktop'));
ok((await rowsOf('employee_device_bindings')) === historyBefore, 'device history comes back unchanged');
ok((await one("select count(*)::int c from pg_proc where proname = 'admin_device_approve_replacement'")).c === 1, 'device functions are back');
const back = (await as(ADMIN, 'select count(*)::int c from public.offices')).rows[0].c;
ok(back === 1, 'admins can read offices again', back);
await db.exec('update public.office_settings set require_registered_device = true where id = 1');
r = await punch(U3, 'out');
ok(!r.ok && r.code === 'DEVICE_VERIFICATION_REQUIRED', 'device enforcement works again after undo', r.code);

console.log('\nRemoving again after an undo');
await db.exec(removal);
r = await punch(U3, 'out');
ok(r.code !== 'DEVICE_VERIFICATION_REQUIRED' && !String(r.code).startsWith('DEVICE_'), 'device check gone again', r.code);
ok((await rowsOf('employee_device_bindings')) === historyBefore, 'history still intact');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
