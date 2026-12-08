// End-to-end test of multi-office desktop attendance:
// real /api handlers + real WebAuthn signatures (software authenticator) +
// the real SQL (all migrations in PGlite, reached through a mini PostgREST).
// Covers office/IP management, assignment, desktop registration, the punch
// validation order, IP-spoofing resistance, GPS for mobile staff, the admin
// overview, access control, and rollback.
import http from 'node:http';
import { Readable } from 'node:stream';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { SoftAuthenticator } from './helpers/softAuthenticator.mjs';

const PROJECT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const RP_ID = 'pq-attendance.example';
const ORIGIN = `https://${RP_ID}`;
const WIN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0';
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label, extra !== undefined ? JSON.stringify(extra) : ''); }
};
const expectErr = async (label, fn, re) => {
  try { await fn(); ok(false, label, 'no error'); }
  catch (e) { ok(!re || re.test(e.message), label, e.message); }
};

// ── Database ───────────────────────────────────────────────────────────────
const db = new PGlite();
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
// Earlier migrations in timestamp order, or (PQ_MIGRATION_ORDER=late-device) with the device-binding
// migration installed after GPS diagnostics + tasks, as happened on the production project.
const EARLIER = process.env.PQ_MIGRATION_ORDER === 'late-device'
  ? ['20261127000000_pq_attendance', '20261204000000_gps_diagnostics', '20261208000000_task_management', '20261203000000_device_binding']
  : ['20261127000000_pq_attendance', '20261203000000_device_binding', '20261204000000_gps_diagnostics', '20261208000000_task_management'];
console.log(`Earlier migrations: ${EARLIER.join(' → ')}`);
for (const f of EARLIER) {
  await db.exec(read(`../supabase/migrations/${f}.sql`));
}

const U = {
  admin: '0a000000-0000-4000-8000-000000000001',
  e1: '0e000000-0000-4000-8000-000000000001', // desktop, Mumbai HQ
  e2: '0e000000-0000-4000-8000-000000000002', // desktop, Pune Branch
  e3: '0e000000-0000-4000-8000-000000000003', // mobile (GPS)
  e4: '0e000000-0000-4000-8000-000000000004', // desktop, Mumbai HQ, never registers a device
  e5: '0e000000-0000-4000-8000-000000000005', // mobile → switched to desktop later
};
const TOKENS = { 'tok-admin': U.admin, 'tok-1': U.e1, 'tok-2': U.e2, 'tok-3': U.e3, 'tok-4': U.e4, 'tok-5': U.e5 };
const OLAT = 19.1232245, OLNG = 72.8764886;
await db.exec(`
  insert into auth.users values ('${U.admin}','admin@x.com'),('${U.e1}','e1@x.local'),('${U.e2}','e2@x.local'),
    ('${U.e3}','e3@x.local'),('${U.e4}','e4@x.local'),('${U.e5}','e5@x.local');
  insert into public.employees (user_id, employee_code, full_name) values
    ('${U.e1}','E101','Asha Patil'),('${U.e2}','E102','Ravi Kumar'),('${U.e3}','E103','Meera Shah'),
    ('${U.e4}','E104','Kiran Rao'),('${U.e5}','E105','Sunil Das');
  insert into public.admin_users (user_id, full_name, email) values ('${U.admin}','Head Admin','admin@x.com');
  update public.office_settings set radius_m = 300, max_accuracy_m = 50, max_location_age_s = 120 where id = 1;
`);
const empId = async (code) => (await db.query('select id from public.employees where employee_code = $1', [code])).rows[0].id;
const E = { e1: await empId('E101'), e2: await empId('E102'), e3: await empId('E103'), e4: await empId('E104'), e5: await empId('E105') };

// A pre-existing GPS attendance record must survive the migration untouched.
await db.exec(`
  select set_config('app.change_source', 'punch', false);
  insert into public.attendance (employee_id, attendance_date, punch_in_at, punch_out_at, punch_in_latitude, punch_in_longitude,
    punch_in_accuracy_m, punch_in_distance_m, punch_in_source, punch_out_source)
  values ('${E.e3}', '2026-11-30', '2026-11-30 04:00:00+00', '2026-11-30 13:00:00+00', ${OLAT}, ${OLNG}, 12, 4.5, 'gps', 'gps');
  select set_config('app.change_source', '', false);
`);
const before = (await db.query(`select * from public.attendance where employee_id = $1`, [E.e3])).rows[0];

console.log('Desktop migration run #1');
await db.exec(read('../supabase/migrations/20261209000000_multi_office_desktop.sql'));
console.log('Desktop migration run #2 (idempotency)');
await db.exec(read('../supabase/migrations/20261209000000_multi_office_desktop.sql'));

const after = (await db.query(`select * from public.attendance where employee_id = $1`, [E.e3])).rows[0];
ok(after.punch_in_source === 'gps' && after.punch_in_latitude === OLAT && after.work_minutes === before.work_minutes
   && after.punch_in_office_id === null && String(after.updated_at) === String(before.updated_at),
   'existing attendance record unchanged by the migration');
ok((await db.query(`select attendance_mode, office_id from public.employees`)).rows.every((r) => r.attendance_mode === 'mobile' && r.office_id === null),
   'every employee starts in mobile (GPS) mode with no office');

// ── SQL helpers ────────────────────────────────────────────────────────────
let lock = Promise.resolve();
const exclusive = (fn) => { const run = lock.then(fn, fn); lock = run.catch(() => {}); return run; };
const as = (uid, sql, params = []) => exclusive(async () => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid === 'service' ? '' : uid ?? ''}', false);`);
  await db.exec(uid === undefined ? 'set role anon' : uid === 'service' ? 'set role service_role' : 'set role authenticated');
  try { return await db.query(sql, params); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
});
const rpc = async (uid, fn, args) => {
  const names = Object.keys(args);
  const sql = `select to_jsonb(public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')})) as r`; // JSON, as PostgREST returns it
  return (await as(uid, sql, Object.values(args))).rows[0].r;
};
const q = async (sql, params = []) => (await exclusive(() => db.query(sql, params))).rows;
// Challenges are rate limited (10 / 5 min) and so are punch attempts: age them between steps.
const relax = () => exclusive(() => db.exec(`
  update public.webauthn_challenges set created_at = created_at - interval '10 minutes';
  update public.attendance_location_logs set server_time = server_time - interval '10 minutes' where server_time > now() - interval '6 minutes';
`));

// ── Mini PostgREST over PGlite (service role) ─────────────────────────────
const fnArgs = async (fn) => q(`select proargnames as names, string_to_array(oidvectortypes(proargtypes), ', ') as types
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`, [fn]);
const json = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? Number(x) : x));
const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
  const url = new URL(req.url, 'http://x');
  const send = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(json(o)); };
  try {
    if (url.pathname === '/auth/v1/user') {
      const uid = TOKENS[(req.headers.authorization || '').replace('Bearer ', '')];
      return uid ? send(200, { id: uid, aud: 'authenticated', role: 'authenticated' }) : send(401, { msg: 'invalid JWT' });
    }
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const fn = url.pathname.slice(13);
      const names = Object.keys(body);
      const f = (await fnArgs(fn)).find((c) => names.every((n) => (c.names ?? []).includes(n)));
      if (!f) return send(404, { code: 'PGRST202', message: `Could not find the function public.${fn}` });
      const params = [];
      const parts = names.map((n, i) => {
        const type = f.types[f.names.indexOf(n)];
        const v = body[n];
        if (type.endsWith('[]')) {
          params.push(v == null ? null : JSON.stringify(v));
          return `${n} => (select coalesce(array_agg(x), '{}') from jsonb_array_elements_text($${i + 1}::jsonb) x)::${type}`;
        }
        params.push(v == null ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
        return `${n} => $${i + 1}::${type}`;
      });
      const r = await as('service', `select to_jsonb(public.${fn}(${parts.join(', ')})) as r`, params);
      return send(200, r.rows[0].r);
    }
    const table = url.pathname.match(/^\/rest\/v1\/([a-z_]+)$/)?.[1];
    if (table && req.method === 'GET') {
      const where = [], params = [];
      for (const [k, v] of url.searchParams) {
        const m = v.match(/^eq\.(.*)$/);
        if (m && /^[a-z_]+$/.test(k)) { params.push(m[1]); where.push(`${k}::text = $${params.length}`); }
      }
      const r = await as('service', `select * from public.${table}${where.length ? ` where ${where.join(' and ')}` : ''}`, params);
      return send(200, r.rows);
    }
    send(404, { message: `unmocked ${req.method} ${url.pathname}` });
  } catch (e) {
    send(400, { code: e.code ?? 'P0001', message: e.message });
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
process.env.SUPABASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test-key';
process.env.WEBAUTHN_RP_ID = RP_ID;
process.env.WEBAUTHN_ORIGINS = ORIGIN;
process.env.VERCEL = '1'; // emulate Vercel: the edge sets the client-IP headers
delete process.env.VERCEL_ENV;
delete process.env.DEV_SIMULATED_CLIENT_IP;

// ── API client ─────────────────────────────────────────────────────────────
const handlers = {};
for (const r of ['device/register-options', 'device/register-verify', 'device/punch-options', 'device/punch-verify', 'desktop/status', 'desktop/punch']) {
  handlers[r] = (await import(pathToFileURL(`${PROJECT}/api/${r}.js`).href)).default;
}
/** ip = the address our infrastructure observed (Vercel edge header, or the TCP peer when not on Vercel). */
async function call(route, { body, token, ip, method = 'POST', headers = {}, ua = WIN_UA, query = '' } = {}) {
  const req = Readable.from(method === 'POST' ? [Buffer.from(JSON.stringify(body ?? {}))] : []);
  req.method = method;
  req.url = `/api/${route}${query}`;
  const vercel = Boolean(process.env.VERCEL);
  req.headers = {
    host: RP_ID, 'user-agent': ua,
    ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(ip && vercel ? { 'x-vercel-forwarded-for': ip, 'x-real-ip': ip, 'x-forwarded-for': ip } : {}),
    ...headers,
  };
  req.socket = { remoteAddress: !vercel && ip ? ip : '127.0.0.1' };
  const res = { statusCode: 200, body: '', setHeader() {}, end(b) { this.body = b ?? ''; } };
  await handlers[route](req, res);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function registerDevice(token, dev, { ip, ua = WIN_UA } = {}) {
  const o = await call('device/register-options', { token, ip, ua });
  if (o.status !== 200) return o;
  return call('device/register-verify', { token, ip, ua, body: { response: dev.register(o.body.options, { origin: ORIGIN }) } });
}
async function desktopPunch(token, dev, action, { ip, tamper = false, extraBody = {}, headers = {} } = {}) {
  const o = await call('device/punch-options', { token, ip, body: { action } });
  if (o.status !== 200) return o;
  return call('desktop/punch', { token, ip, headers, body: { action, response: dev.assert(o.body.options, { origin: ORIGIN, tamper }), ...extraBody } });
}
const status = (token, ip, query = '') => call('desktop/status', { token, ip, method: 'GET', query });
const lastLog = async (emp) => (await q(`select * from public.attendance_location_logs where employee_id = $1 order by id desc limit 1`, [emp]))[0];
const todayRow = async (emp) => (await q(`select * from public.attendance where employee_id = $1 and attendance_date = (now() at time zone 'Asia/Kolkata')::date`, [emp]))[0];

const IP = {
  hq: '203.0.113.10', hqOld: '203.0.113.20', pune: '198.51.100.3', nashik: '192.0.2.50',
  blrV6: '2001:db8:1234:5:abcd::7', home: '93.184.216.34',
};

// ═══ Office management ═════════════════════════════════════════════════════
console.log('\nOffice management');
await expectErr('employee cannot create an office', () => rpc(U.e1, 'admin_save_office', { p_office_id: null, p_name: 'Fake', p_address: null, p_is_active: true }), /Only administrators/);
const mk = (name, address) => rpc(U.admin, 'admin_save_office', { p_office_id: null, p_name: name, p_address: address, p_is_active: true });
const O = {
  hq: (await mk('Mumbai HQ', 'SEEPZ, Andheri East, Mumbai')).id,
  pune: (await mk('Pune Branch', 'Hinjewadi, Pune')).id,
  nashik: (await mk('Nashik Office', null)).id,
  blr: (await mk('  Bengaluru   Office ', 'Whitefield')).id,
};
ok((await q(`select count(*)::int c from public.offices where is_active`))[0].c === 4, '4 offices created');
ok((await q(`select name from public.offices where id = $1`, [O.blr]))[0].name === 'Bengaluru Office', 'office name whitespace normalised');
await expectErr('duplicate office name refused (case-insensitive)', () => mk('mumbai hq', null), /already exists/);
await expectErr('office name too short refused', () => mk('X', null), /2–80/);

const addNet = (office, network, label = null, uid = U.admin) => rpc(uid, 'admin_add_office_network', { p_office_id: office, p_network: network, p_label: label });
const nHq = await addNet(O.hq, IP.hq, 'Jio fibre static IP');
ok(nHq.network === '203.0.113.10/32', 'single IP stored as /32', nHq.network);
const nHqOld = await addNet(O.hq, IP.hqOld, 'Old ISP');
const nPune = await addNet(O.pune, '198.51.100.7/29');
ok(nPune.network === '198.51.100.0/29', 'network normalised to its base address', nPune.network);
await addNet(O.nashik, IP.nashik);
const nBlr = await addNet(O.blr, '2001:db8:1234::/48', 'IPv6 prefix');
ok(nBlr.network === '2001:db8:1234::/48', 'IPv6 office prefix accepted', nBlr.network);
await expectErr('private IP refused as office IP', () => addNet(O.hq, '192.168.1.10'), /private, local or reserved/);
await expectErr('CGNAT address refused', () => addNet(O.hq, '100.64.12.1'), /private, local or reserved/);
await expectErr('loopback refused', () => addNet(O.hq, '127.0.0.1'), /private, local or reserved/);
await expectErr('IPv6 link-local refused', () => addNet(O.hq, 'fe80::1'), /private, local or reserved/);
await expectErr('too-large IPv4 network refused', () => addNet(O.hq, '203.0.0.0/16'), /too large/);
await expectErr('garbage refused', () => addNet(O.hq, 'my office wifi'), /valid public IP/);
await expectErr('IP already used by another office refused (no overlaps)', () => addNet(O.pune, IP.hq), /Mumbai HQ/);
await expectErr('IP inside another office network refused', () => addNet(O.nashik, '198.51.100.5'), /Pune Branch/);
await expectErr('employee cannot add office IPs', () => addNet(O.hq, '203.0.113.99', null, U.e1), /Only administrators/);
await rpc(U.admin, 'admin_set_office_network_active', { p_network_id: nHqOld.id, p_is_active: false });
const tmp = await addNet(O.nashik, '203.0.113.77');
ok(await rpc(U.admin, 'admin_delete_office_network', { p_network_id: tmp.id }) === true, 'admin removes an office IP');
const audits = await q(`select entity_type, action from public.attendance_audit_logs where entity_type in ('office','office_network')`);
ok(audits.filter((a) => a.entity_type === 'office' && a.action === 'create').length === 4
   && audits.some((a) => a.entity_type === 'office_network' && a.action === 'deactivate')
   && audits.some((a) => a.entity_type === 'office_network' && a.action === 'delete'), 'office + IP changes audited', audits.length);

// ═══ Employee office assignment ════════════════════════════════════════════
console.log('\nEmployee office assignment');
const assign = (emp, office, mode, uid = U.admin) => rpc(uid, 'admin_set_employee_office', { p_employee_id: emp, p_office_id: office, p_attendance_mode: mode, p_reason: null });
await expectErr('desktop mode without an office refused', () => assign(E.e1, null, 'desktop'), /needs an assigned office/);
await expectErr('employee cannot change office assignment (RPC)', () => assign(E.e1, O.pune, 'desktop', U.e1), /Only administrators/);
await assign(E.e1, O.hq, 'desktop');
await assign(E.e2, O.pune, 'desktop');
await assign(E.e4, O.hq, 'desktop');
await assign(E.e3, O.hq, 'mobile');
await expectErr('employee cannot update own office directly (no table write access)',
  () => as(U.e1, `update public.employees set office_id = '${O.pune}' where user_id = '${U.e1}'`), /permission denied/);
await expectErr('even the service-role API cannot change an office assignment outside the admin function',
  () => as('service', `update public.employees set office_id = '${O.pune}' where id = '${E.e1}'`), /only be changed by an administrator/);
ok((await q(`select count(*)::int c from public.attendance_audit_logs where action = 'assign_office'`))[0].c === 4, 'office assignments audited');

console.log('\nAccess control (RLS)');
ok((await as(U.e1, `select * from public.office_networks`)).rows.length === 0, 'employee cannot read any office IP configuration');
const visible = (await as(U.e1, `select id, name from public.offices`)).rows;
ok(visible.length === 1 && visible[0].id === O.hq, 'employee sees only their own office (name/address)', visible);
ok((await as(U.admin, `select * from public.office_networks`)).rows.length === 5, 'admin sees all office networks');
await expectErr('employee cannot call the server-only punch function', () => as(U.e1, `select public.record_desktop_punch('${U.e1}', 'in', '${IP.hq}', null)`), /permission denied/);
await expectErr('employee cannot call the server-only status function', () => as(U.e1, `select public.desktop_status('${U.e1}', '${IP.hq}')`), /permission denied/);
await expectErr('anonymous cannot read offices', () => as(undefined, `select * from public.offices`), /permission denied/);
await expectErr('employee cannot read the admin overview', () => rpc(U.e1, 'admin_device_network_overview', { p_date: null }), /Only administrators/);

// ═══ Status endpoint ═══════════════════════════════════════════════════════
console.log('\nStatus endpoint');
let r = await status(null, IP.hq);
ok(r.status === 200 && r.body.ip === IP.hq && Object.keys(r.body).sort().join() === 'ip,source', 'anonymous: only the caller\'s own IP, no office data', r.body);
r = await status('tok-1', IP.hq);
ok(r.body.code === 'DEVICE_NOT_REGISTERED' && r.body.network.state === 'ok' && r.body.device.can_register === true && r.body.office.name === 'Mumbai HQ',
   'employee status: on office network, desktop not registered yet', r.body);
ok(!JSON.stringify(r.body).includes('198.51.100') && !JSON.stringify(r.body).includes('/32'), 'employee status contains no office IP configuration');
r = await status('tok-admin', IP.pune, '?scope=admin');
ok(r.body.role === 'admin' && r.body.office?.name === 'Pune Branch' && r.body.ip === IP.pune, 'admin "detect my IP": IP maps to Pune Branch', r.body);
r = await status('tok-1', IP.hq, '?scope=admin');
ok(r.status === 403, 'employee cannot use the admin IP lookup', r.body);
r = await status('tok-admin', IP.blrV6, '?scope=admin');
ok(r.body.office?.name === 'Bengaluru Office', 'IPv6 address inside the office /48 matches', r.body);

// ═══ Desktop registration ══════════════════════════════════════════════════
console.log('\nDesktop registration (Windows Hello, office network only)');
const desk1 = new SoftAuthenticator({ backupEligible: false });
const desk2 = new SoftAuthenticator({ backupEligible: false });
const synced = new SoftAuthenticator({ backupEligible: true });
r = await registerDevice('tok-1', desk1, { ip: IP.home });
ok(r.status === 409 && /office network/.test(r.body.error), 'registration from home refused', r.body);
r = await registerDevice('tok-1', desk1, { ip: IP.pune });
ok(r.status === 409 && /assigned to Mumbai HQ but your current network belongs to Pune Branch/.test(r.body.error), 'registration from another office refused', r.body);
r = await registerDevice('tok-1', synced, { ip: IP.hq });
ok(r.status === 409 && /sync/.test(r.body.error), 'synced passkey (e.g. Google Password Manager) refused for a desktop', r.body);
r = await registerDevice('tok-1', desk1, { ip: IP.hq, ua: PHONE_UA });
ok(r.status === 409 && /not from a phone/.test(r.body.error), 'phone registration refused for desktop attendance', r.body);
await relax();
r = await registerDevice('tok-1', desk1, { ip: IP.hq });
ok(r.status === 201 && r.body.binding.device_class === 'desktop', 'office desktop registered from the office network', r.body);
const b1 = (await q(`select * from public.employee_device_bindings where employee_id = $1 and status = 'active'`, [E.e1]))[0];
ok(b1.registered_ip === IP.hq && b1.registered_office_id === O.hq && b1.backup_eligible === false && b1.device_type === 'Windows PC',
   'binding records registration IP, office and non-synced key', { ip: b1.registered_ip, type: b1.device_type });
r = await registerDevice('tok-2', desk2, { ip: IP.pune });
ok(r.status === 201, 'Pune employee registers their desktop at Pune', r.body);
r = await status('tok-1', IP.hq);
ok(r.body.ok === true && r.body.code === 'READY' && r.body.device.name === 'Windows PC · Edge', 'status: ready to punch', r.body);

// ═══ Spec tests 1–8 ════════════════════════════════════════════════════════
console.log('\nTest 1 — correct employee + registered desktop + correct office IP');
r = await desktopPunch('tok-1', desk1, 'in', { ip: IP.hq });
ok(r.status === 200 && r.body.ok === true && r.body.code === 'SUCCESS' && r.body.verified_office?.name === 'Mumbai HQ', 'Punch In accepted', r.body);
let att = await todayRow(E.e1);
ok(att.punch_in_source === 'desktop' && att.punch_in_office_id === O.hq && att.punch_in_ip === IP.hq && att.punch_in_device_id === b1.id,
   'attendance stores source, verified office, public IP and device', att);
ok(att.punch_in_latitude === null && att.punch_in_longitude === null && att.punch_in_accuracy_m === null, 'no GPS coordinates stored or invented');
let log = await lastLog(E.e1);
ok(log.accepted && log.method === 'desktop' && log.ip_address === IP.hq && log.assigned_office_id === O.hq && log.verified_office_id === O.hq
   && log.device_binding_id === b1.id && log.result_code === 'SUCCESS' && log.user_agent.includes('Windows'), 'attempt log: employee, offices, device, IP, result', log);

console.log('\nTest 2 — duplicate punch');
r = await desktopPunch('tok-1', desk1, 'in', { ip: IP.hq });
ok(r.body.ok === false && r.body.code === 'ALREADY_PUNCHED_IN', 'second Punch In rejected', r.body);
r = await desktopPunch('tok-1', desk1, 'out', { ip: IP.hq });
ok(r.body.ok === false && r.body.code === 'PUNCH_OUT_TOO_SOON', 'Punch Out within 1 minute rejected', r.body);

console.log('\nTest 3 — assigned to Office 1, connected to Office 2');
await relax();
r = await desktopPunch('tok-1', desk1, 'out', { ip: IP.pune });
ok(r.body.ok === false && r.body.code === 'WRONG_OFFICE'
   && r.body.message === 'You are assigned to Mumbai HQ but your current network belongs to Pune Branch.', 'wrong office network rejected with a clear message', r.body);
log = await lastLog(E.e1);
ok(!log.accepted && log.assigned_office_id === O.hq && log.verified_office_id === O.pune && log.ip_address === IP.pune, 'rejection logged with assigned + detected office');

console.log('\nTest 4 — unauthorized network');
r = await desktopPunch('tok-1', desk1, 'out', { ip: IP.home });
ok(r.body.ok === false && r.body.code === 'UNAUTHORIZED_NETWORK' && /unauthorized office network/.test(r.body.message), 'home / mobile-hotspot network rejected', r.body);
r = await desktopPunch('tok-1', desk1, 'out', { ip: IP.nashik });
ok(r.body.code === 'WRONG_OFFICE' && /Nashik Office/.test(r.body.message), 'another office\'s network rejected', r.body);

console.log('\nTest 5 — inactive network / inactive office');
r = await desktopPunch('tok-1', desk1, 'out', { ip: IP.hqOld });
ok(r.body.ok === false && r.body.code === 'NETWORK_INACTIVE', 'disabled office IP rejected', r.body);
await rpc(U.admin, 'admin_save_office', { p_office_id: O.pune, p_name: 'Pune Branch', p_address: 'Hinjewadi, Pune', p_is_active: false });
r = await desktopPunch('tok-2', desk2, 'in', { ip: IP.pune });
ok(r.body.ok === false && r.body.code === 'OFFICE_INACTIVE', 'employee of a deactivated office rejected', r.body);
await relax();
await rpc(U.admin, 'admin_save_office', { p_office_id: O.pune, p_name: 'Pune Branch', p_address: 'Hinjewadi, Pune', p_is_active: true });

console.log('\nTest 6 — unregistered desktop / forged device');
r = await call('device/punch-options', { token: 'tok-4', ip: IP.hq, body: { action: 'in' } });
ok(r.status === 409 && /No device is registered/.test(r.body.error), 'desktop-mode employee without a registered device cannot start a punch', r.body);
r = await status('tok-4', IP.hq);
ok(r.body.code === 'DEVICE_NOT_REGISTERED' && /Your device is not registered/.test(r.body.message), 'status explains: device not registered', r.body);
const strangerPc = new SoftAuthenticator({ backupEligible: false });
r = await desktopPunch('tok-1', strangerPc, 'out', { ip: IP.hq });
ok(r.body.ok === false && r.body.code === 'DEVICE_MISMATCH', 'another (unregistered) PC on the office network rejected', r.body);
r = await desktopPunch('tok-1', desk1, 'out', { ip: IP.hq, tamper: true });
ok(r.body.ok === false && r.body.code === 'DEVICE_VERIFICATION_FAILED', 'forged Windows Hello signature rejected', r.body);
log = await lastLog(E.e1);
ok(!log.accepted && log.device_binding_id === null && log.result_code === 'DEVICE_VERIFICATION_FAILED', 'failed device verification logged without a device id');
r = await call('desktop/punch', { token: 'tok-2', ip: IP.pune, body: { action: 'in', response: desk1.assert({ challenge: 'A'.repeat(43), rpId: RP_ID }, { origin: ORIGIN }) } });
ok(r.status === 400, 'assertion for a challenge never issued (replay / forged) rejected', r.body);

console.log('\nTest 7 — GPS: mobile staff unchanged, desktop staff cannot bypass with GPS');
const gps = (uid, action, lat = OLAT + 0.0003, lng = OLNG) => rpc(uid, 'record_punch', { p_action: action, p_latitude: lat, p_longitude: lng, p_accuracy: 12, p_captured_at: new Date().toISOString(), p_device_token: null });
r = await gps(U.e3, 'in');
ok(r.ok === true && r.code === 'SUCCESS' && r.distance_m > 0, 'mobile employee: GPS geofence punch works as before', r);
r = await gps(U.e3, 'in', OLAT + 0.05);
ok(r.code === 'ALREADY_PUNCHED_IN', 'mobile rules unchanged (duplicate)', r.code);
r = await gps(U.e2, 'in');
ok(r.ok === false && r.code === 'DESKTOP_MODE_REQUIRED', 'desktop employee: perfect GPS reading still cannot punch (no network bypass)', r);
r = await gps(U.e2, 'in', 12.97, 77.59);
ok(r.code === 'DESKTOP_MODE_REQUIRED', 'desktop employee: far-away / approximate GPS never approves a punch', r.code);

console.log('\nTest 8 — IP spoofing');
await relax();
r = await desktopPunch('tok-2', desk2, 'in', { ip: IP.home, extraBody: { ip: IP.pune, client_ip: IP.pune }, headers: { 'x-client-ip': IP.pune } });
ok(r.body.ok === false && r.body.code === 'UNAUTHORIZED_NETWORK', 'office IP sent by frontend code (body / custom header) ignored', r.body);
r = await desktopPunch('tok-2', desk2, 'in', { ip: IP.home, headers: { 'x-forwarded-for': `${IP.pune}, ${IP.home}`, 'x-vercel-forwarded-for': `${IP.pune}, ${IP.home}` } });
ok(r.body.code === 'UNAUTHORIZED_NETWORK' && r.body.ip === IP.home, 'forged X-Forwarded-For prefix ignored: the address the edge appended is used', r.body);
process.env.VERCEL = ''; // not on Vercel: forwarding headers are never trusted
r = await desktopPunch('tok-2', desk2, 'in', { ip: IP.home, headers: { 'x-forwarded-for': IP.pune, 'x-real-ip': IP.pune, 'x-vercel-forwarded-for': IP.pune } });
ok(r.body.code === 'UNAUTHORIZED_NETWORK' && r.body.ip === IP.home, 'without a trusted proxy, X-Forwarded-For / X-Real-IP are ignored (TCP peer used)', r.body);
process.env.DEV_SIMULATED_CLIENT_IP = IP.pune;
r = await status('tok-2', IP.home);
ok(r.body.ip === IP.pune && r.body.ok === true, 'local development: DEV_SIMULATED_CLIENT_IP simulates an office IP', r.body);
process.env.VERCEL = '1';
r = await status('tok-2', IP.home);
ok(r.body.ip === IP.home && r.body.code === 'UNAUTHORIZED_NETWORK', 'DEV_SIMULATED_CLIENT_IP is ignored on Vercel', r.body);
delete process.env.DEV_SIMULATED_CLIENT_IP;
r = await desktopPunch('tok-2', desk2, 'in', { ip: IP.pune });
ok(r.body.ok === true && r.body.verified_office?.name === 'Pune Branch', 'Pune employee punches in at Pune', r.body);

console.log('\nPunch Out + device lifecycle');
await q(`update public.attendance set punch_in_at = punch_in_at - interval '3 hours' where employee_id = $1`, [E.e1]);
r = await desktopPunch('tok-1', desk1, 'out', { ip: IP.hq });
att = await todayRow(E.e1);
ok(r.body.ok === true && att.punch_out_source === 'desktop' && att.punch_out_ip === IP.hq && att.punch_out_office_id === O.hq && att.work_minutes >= 179,
   'Punch Out accepted; work minutes computed', { code: r.body.code, mins: att.work_minutes });
ok(Number(b1.sign_count) < Number((await q(`select sign_count from public.employee_device_bindings where id = $1`, [b1.id]))[0].sign_count), 'signature counter advanced (clone detection)');

// Mobile device + switch to desktop → must register the office desktop
const phone5 = new SoftAuthenticator({ backupEligible: true });
r = await registerDevice('tok-5', phone5, { ip: IP.home, ua: PHONE_UA });
ok(r.status === 201 && r.body.binding.device_class === 'mobile', 'mobile employee registers a phone anywhere (unchanged rules)', r.body);
await assign(E.e5, O.hq, 'desktop');
r = await status('tok-5', IP.hq);
ok(r.body.code === 'DEVICE_NOT_DESKTOP', 'switched to desktop mode: registered phone is not accepted as the office desktop', r.body);
r = await desktopPunch('tok-5', phone5, 'in', { ip: IP.hq });
ok(r.body.ok === false && r.body.code === 'DEVICE_NOT_DESKTOP', 'phone on office Wi-Fi cannot punch for a desktop-mode employee', r.body);
await rpc(U.admin, 'admin_device_approve_replacement', { p_employee_id: E.e5, p_reason: 'Moved to office desktop attendance' });
const desk5 = new SoftAuthenticator({ backupEligible: false });
await relax();
r = await registerDevice('tok-5', desk5, { ip: IP.hq });
ok(r.status === 201 && r.body.binding.device_class === 'desktop', 'after admin approval the office desktop is registered', r.body);
r = await desktopPunch('tok-5', desk5, 'in', { ip: IP.hq });
ok(r.body.ok === true, 'and punches in from the office network', r.body);
await rpc(U.admin, 'admin_device_set_status', { p_binding_id: b1.id, p_status: 'blocked', p_reason: 'Lost laptop' });
r = await status('tok-1', IP.hq);
ok(r.body.code === 'DEVICE_NOT_ACTIVE', 'blocked desktop: status explains, punches impossible', r.body);
await rpc(U.admin, 'admin_device_set_status', { p_binding_id: b1.id, p_status: 'active', p_reason: 'Found it' });

// ═══ Admin overview ════════════════════════════════════════════════════════
console.log('\nAdmin Device & Network overview');
const ov = await rpc(U.admin, 'admin_device_network_overview', { p_date: null });
ok(ov.summary.total_employees === 5 && ov.summary.active_offices === 4 && ov.summary.registered_devices === 3 && ov.summary.desktop_devices === 3,
   'summary: employees, offices, registered devices', ov.summary);
ok(ov.summary.employees_present === 4, 'summary: employees present today', ov.summary.employees_present);
ok(ov.summary.unauthorized_attempts >= 8, 'summary: unauthorized punch attempts today', ov.summary.unauthorized_attempts);
const hq = ov.offices.find((o) => o.id === O.hq);
ok(hq.assigned === 4 && hq.present === 3 && hq.absent === 1 && hq.networks_active === 1 && hq.networks.length === 2 && hq.last_verified_at,
   'office-wise: assigned / present / absent / IP config / last verified', hq);
const e1row = ov.employees.find((e) => e.id === E.e1);
ok(e1row.last_verified_ip === IP.hq && e1row.device.device_class === 'desktop' && e1row.office_id === O.hq && e1row.last_punch_at,
   'employee row: office, device, last punch, last verified IP', e1row);
ok(ov.attempts.some((a) => a.result_code === 'WRONG_OFFICE' && a.employee_code === 'E101' && a.ip_address === IP.pune), 'recent unauthorized attempts listed', ov.attempts.length);

// ═══ Rollback ══════════════════════════════════════════════════════════════
console.log('\nRollback');
await db.exec(read('../supabase/rollback/20261209000000_multi_office_desktop_rollback.sql'));
ok((await q(`select to_regclass('public.offices') t`))[0].t === null, 'office tables removed');
ok((await q(`select count(*)::int c from public.attendance where punch_in_source = 'desktop'`))[0].c === 3, 'desktop attendance history kept');
r = await gps(U.e1, 'in');
ok(r.code === 'ALREADY_PUNCHED_IN', 'record_punch keeps working after rollback (former desktop employee treated as mobile)', r);
r = await gps(U.e4, 'in');
ok(r.ok === true, 'former desktop-mode employee can punch with GPS after rollback', r);
ok((await q(`select pronargs from pg_proc where proname = 'device_register_binding'`)).map((x) => x.pronargs).join() === '12', 'original device registration function restored');
await db.exec(read('../supabase/migrations/20261209000000_multi_office_desktop.sql'));
ok((await q(`select to_regclass('public.offices') t`))[0].t !== null, 'migration re-installs cleanly after rollback');

// ═══ Pure helpers ══════════════════════════════════════════════════════════
console.log('\nIP helpers');
const { normalizeIp } = await import(pathToFileURL(`${PROJECT}/api/_lib/clientIp.js`).href);
const { formatNetwork, suggestedNetwork } = await import(pathToFileURL(`${PROJECT}/shared/desktop.js`).href);
ok(normalizeIp(' 203.0.113.10 ') === '203.0.113.10' && normalizeIp('203.0.113.10:51234') === '203.0.113.10', 'IPv4 (with port) normalised');
ok(normalizeIp('::ffff:203.0.113.10') === '203.0.113.10' && normalizeIp('[2001:DB8::1]:443') === '2001:db8::1', 'IPv4-mapped and bracketed IPv6 normalised');
ok(normalizeIp('fe80::1%eth0') === 'fe80::1' && normalizeIp('unknown') === null && normalizeIp('') === null && normalizeIp('1.2.3.4.5') === null, 'zone ids stripped, garbage rejected');
ok(formatNetwork('203.0.113.10/32') === '203.0.113.10' && formatNetwork('198.51.100.0/29') === '198.51.100.0/29'
   && formatNetwork('2001:db8::1/128') === '2001:db8::1' && formatNetwork('2001:db8:1234::/48') === '2001:db8:1234::/48', 'single IPs shown without /32 or /128');
ok(suggestedNetwork('203.0.113.10') === '203.0.113.10' && suggestedNetwork('2001:db8:1234:5:abcd::7') === '2001:db8:1234:5::/64'
   && suggestedNetwork('2401:4900:1c1a:0:1::9') === '2401:4900:1c1a:0::/64', 'IPv6 office prefix (/64) suggested from a detected address');

server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
