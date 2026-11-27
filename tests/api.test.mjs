// Exercises the real /api/admin/* handlers against a mock Supabase (Auth admin + PostgREST).
import http from 'node:http';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJECT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const EMPUSER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const db = {
  authUsers: [{ id: ADMIN, email: 'admin@company.com' }, { id: EMPUSER, email: 'pq001@pq-attendance.local' }],
  admin_users: [{ user_id: ADMIN, full_name: 'Head Admin', email: 'admin@company.com', is_active: true }],
  employees: [{ id: 'e1e1e1e1-0000-4000-8000-000000000001', user_id: EMPUSER, employee_code: 'PQ001', full_name: 'Asha Patil', is_active: true }],
  attendance_audit_logs: [],
};
const calls = [];

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString();
  const body = raw ? JSON.parse(raw) : null;
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  calls.push(`${req.method} ${p}`);
  const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
  const wantsObject = (req.headers.accept || '').includes('vnd.pgrst.object');
  const user = (u) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, app_metadata: u.app_metadata ?? {}, user_metadata: u.user_metadata ?? {}, banned_until: u.banned_until ?? null });

  if (p === '/auth/v1/user') {
    const tok = (req.headers.authorization || '').replace('Bearer ', '');
    if (tok === 'admin-token') return send(200, user(db.authUsers[0]));
    if (tok === 'emp-token') return send(200, user(db.authUsers[1]));
    return send(401, { code: 401, msg: 'invalid JWT' });
  }
  if (p === '/auth/v1/admin/users' && req.method === 'POST') {
    if (db.authUsers.some((u) => u.email === body.email)) return send(422, { code: 422, error_code: 'email_exists', msg: 'A user with this email address has already been registered' });
    const u = { id: `cccccccc-cccc-4ccc-8ccc-${String(db.authUsers.length).padStart(12, '0')}`, ...body };
    db.authUsers.push(u);
    return send(200, user(u));
  }
  if (p === '/auth/v1/admin/users' && req.method === 'GET') return send(200, { users: db.authUsers.map(user), aud: 'authenticated' });
  const m = p.match(/^\/auth\/v1\/admin\/users\/(.+)$/);
  if (m) {
    const u = db.authUsers.find((x) => x.id === m[1]);
    if (!u) return send(404, { msg: 'User not found' });
    if (req.method === 'PUT') { Object.assign(u, body, body.ban_duration && body.ban_duration !== 'none' ? { banned_until: '2126-01-01' } : body.ban_duration === 'none' ? { banned_until: null } : {}); return send(200, user(u)); }
    if (req.method === 'DELETE') { db.authUsers = db.authUsers.filter((x) => x !== u); return send(200, {}); }
  }
  if (p === '/rest/v1/rpc/revoke_user_sessions') return send(200, true);
  const t = p.match(/^\/rest\/v1\/(\w+)$/);
  if (t) {
    const table = db[t[1]];
    let rows = table;
    for (const [k, v] of url.searchParams) {
      const f = v.match(/^(eq|neq)\.(.*)$/);
      if (!f || ['select'].includes(k)) continue;
      rows = rows.filter((r) => (f[1] === 'eq' ? String(r[k]) === f[2] : String(r[k]) !== f[2]));
    }
    if (req.method === 'GET') return wantsObject ? (rows.length === 1 ? send(200, rows[0]) : send(406, { message: 'not single' })) : send(200, rows);
    if (req.method === 'POST') {
      const items = (Array.isArray(body) ? body : [body]).map((b) => ({ id: b.id ?? crypto.randomUUID(), ...b }));
      if (t[1] === 'employees' && items.some((i) => table.some((r) => r.employee_code === i.employee_code))) return send(409, { code: '23505', message: 'duplicate key' });
      table.push(...items);
      return wantsObject ? send(201, items[0]) : send(201, items);
    }
    if (req.method === 'PATCH') { rows.forEach((r) => Object.assign(r, body)); return wantsObject ? send(200, rows[0]) : send(200, rows); }
  }
  return send(404, { message: `unmocked ${req.method} ${p}` });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
process.env.SUPABASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test-key';
process.env.VITE_EMPLOYEE_EMAIL_DOMAIN = 'pq-attendance.local';

const load = async (name) => (await import(pathToFileURL(`${PROJECT}/api/admin/${name}.js`).href)).default;
async function call(name, { method = 'POST', token = 'admin-token', body = {}, contentType = 'application/json' } = {}) {
  const handler = await load(name);
  const req = Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);
  req.method = method;
  req.headers = { 'content-type': contentType, ...(token ? { authorization: `Bearer ${token}` } : {}) };
  const res = { statusCode: 200, headers: {}, body: '', setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body = b ?? ''; }, headersSent: false };
  await handler(req, res);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null, headers: res.headers };
}

let pass = 0, fail = 0;
const ok = (c, label, extra) => { if (c) { pass++; console.log('PASS', label); } else { fail++; console.log('FAIL', label, JSON.stringify(extra)); } };

let r = await call('create-employee', { method: 'GET' });
ok(r.status === 405, 'GET → 405');
r = await call('create-employee', { contentType: 'text/plain' });
ok(r.status === 415, 'non-JSON content type → 415');
r = await call('create-employee', { token: null, body: {} });
ok(r.status === 401, 'no token → 401', r);
r = await call('create-employee', { token: 'garbage', body: {} });
ok(r.status === 401, 'invalid token → 401', r);
r = await call('create-employee', { token: 'emp-token', body: { employee_code: 'PQ009', full_name: 'X Y', password: 'Abcdef12' } });
ok(r.status === 403, 'employee (non-admin) token → 403', r);
r = await call('create-employee', { body: '{bad json' });
ok(r.status === 400 && /JSON/.test(r.body.error), 'malformed JSON → 400', r);
r = await call('create-employee', { body: { employee_code: 'bad code!', full_name: 'Neha Desai', password: 'Abcdef12' } });
ok(r.status === 400 && /Employee ID/.test(r.body.error), 'invalid employee code → 400', r.body);
r = await call('create-employee', { body: { employee_code: 'PQ007', full_name: 'Neha Desai', password: 'short' } });
ok(r.status === 400 && /at least 8/.test(r.body.error), 'weak password → 400', r.body);
r = await call('create-employee', { body: { employee_code: 'PQ001', full_name: 'Dup', password: 'Abcdef12' } });
ok(r.status === 409, 'duplicate Employee ID → 409', r.body);

r = await call('create-employee', { body: { employee_code: ' pq007 ', full_name: '  Neha   Desai ', email: 'NEHA@Example.com', phone: '+91 98200 11111', department: 'Design', password: 'Abcdef12' } });
const created = db.authUsers.find((u) => u.email === 'pq007@pq-attendance.local');
ok(r.status === 201 && r.body.employee.employee_code === 'PQ007' && r.body.employee.full_name === 'Neha Desai' && r.body.employee.email === 'neha@example.com', 'create-employee → 201 with normalised fields', r.body);
ok(created && created.password === 'Abcdef12' && created.email_confirm === true && r.body.employee.user_id === created.id, 'auth login created as pq007@pq-attendance.local and linked');
const audit1 = db.attendance_audit_logs.at(-1);
ok(audit1?.action === 'create' && audit1.changed_by === ADMIN && audit1.changed_by_name === 'Head Admin' && !JSON.stringify(audit1).includes('Abcdef12'), 'audit entry written without password', audit1);

const emp = r.body.employee;
r = await call('reset-password', { body: { employee_id: emp.id, password: 'NewPass99' } });
ok(r.status === 200 && created.password === 'NewPass99', 'reset-password updates auth password', r);
ok(calls.includes('POST /rest/v1/rpc/revoke_user_sessions'), 'reset-password revokes sessions');
ok(db.attendance_audit_logs.at(-1).action === 'password_reset' && !JSON.stringify(db.attendance_audit_logs.at(-1)).includes('NewPass99'), 'password reset audited without password');
r = await call('reset-password', { body: { employee_id: 'not-a-uuid', password: 'NewPass99' } });
ok(r.status === 400, 'reset-password invalid id → 400');

r = await call('set-employee-status', { body: { employee_id: emp.id, is_active: false, reason: 'Resigned 30 Nov' } });
ok(r.status === 200 && r.body.employee.is_active === false && created.ban_duration === '876000h', 'deactivate → banned + inactive', { s: r.status, b: created.ban_duration });
ok(db.attendance_audit_logs.at(-1).action === 'deactivate' && db.attendance_audit_logs.at(-1).reason === 'Resigned 30 Nov', 'deactivation audited with reason');
r = await call('set-employee-status', { body: { employee_id: emp.id, is_active: true } });
ok(r.status === 200 && r.body.employee.is_active === true && created.ban_duration === 'none', 'activate → unbanned');
r = await call('set-employee-status', { body: { employee_id: emp.id, is_active: 'yes' } });
ok(r.status === 400, 'non-boolean is_active → 400');

r = await call('update-employee', { body: { employee_id: emp.id, employee_code: 'PQ001', full_name: 'Neha Desai' } });
ok(r.status === 409, 'update to an Employee ID already in use → 409', r.body);
r = await call('update-employee', { body: { employee_id: emp.id, employee_code: 'PQ010', full_name: 'Neha D. Desai', department: 'CAD' } });
ok(r.status === 200 && r.body.employee.employee_code === 'PQ010' && created.email === 'pq010@pq-attendance.local', 'Employee ID change also updates login email', { status: r.status, email: created.email });
const audit2 = db.attendance_audit_logs.at(-1);
ok(audit2.action === 'update' && audit2.old_data.employee_code === 'PQ007' && audit2.new_data.employee_code === 'PQ010', 'update audited with old/new data');

// Orphan recovery: auth user exists without an employee row
db.authUsers.push({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', email: 'pq020@pq-attendance.local' });
r = await call('create-employee', { body: { employee_code: 'PQ020', full_name: 'Orphan Fix', password: 'Abcdef12' } });
ok(r.status === 201 && r.body.employee.user_id === 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'orphaned login is re-linked instead of failing', r.body);

delete process.env.SUPABASE_SERVICE_ROLE_KEY;
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
