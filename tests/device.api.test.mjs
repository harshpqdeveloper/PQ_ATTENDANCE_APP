// Exercises the real /api/device/* handlers with a software authenticator
// (real ES256 signatures) against a mock Supabase. The SQL rules themselves are
// covered by device.db.test.mjs; this test covers WebAuthn verification.
import http from 'node:http';
import { Readable } from 'node:stream';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SoftAuthenticator } from './helpers/softAuthenticator.mjs';

const PROJECT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const RP_ID = 'pq-attendance.example';
const ORIGIN = `https://${RP_ID}`;
const users = { 'tok-a': 'aaaaaaaa-0000-4000-8000-000000000001', 'tok-b': 'bbbbbbbb-0000-4000-8000-000000000002' };
const employees = [
  { id: 'e0000000-0000-4000-8000-00000000000a', user_id: users['tok-a'], employee_code: 'PQ001', full_name: 'Asha Patil', is_active: true },
  { id: 'e0000000-0000-4000-8000-00000000000b', user_id: users['tok-b'], employee_code: 'PQ002', full_name: 'Ravi Shah', is_active: true },
];
const [EA, EB] = employees;
const db = { bindings: [], challenges: [], tokens: [], grants: [] };

// ── JS emulation of the device SQL functions ───────────────────────────────
const rpcs = {
  device_registration_status: ({ p_employee_id }) => {
    const mine = db.bindings.filter((b) => b.employee_id === p_employee_id);
    if (mine.some((b) => b.status === 'active')) return { allowed: false, code: 'ALREADY_REGISTERED' };
    if (mine.some((b) => b.status === 'blocked')) return { allowed: false, code: 'DEVICE_BLOCKED' };
    if (!mine.length) return { allowed: true, code: 'FIRST_REGISTRATION' };
    const g = db.grants.find((x) => x.employee_id === p_employee_id && !x.used_at);
    return g ? { allowed: true, code: 'APPROVED_REPLACEMENT', grant_id: g.id } : { allowed: false, code: 'APPROVAL_REQUIRED' };
  },
  device_create_challenge: (a) => {
    db.challenges.push({ ...a, challenge: a.p_challenge, user_id: a.p_user_id, employee_id: a.p_employee_id, purpose: a.p_purpose, binding_id: a.p_binding_id, action: a.p_action, expires: Date.now() + a.p_ttl_seconds * 1000, used: false });
    return true;
  },
  device_consume_challenge: ({ p_challenge, p_user_id, p_purpose }) => {
    const c = db.challenges.find((x) => x.challenge === p_challenge && x.user_id === p_user_id && x.purpose === p_purpose && !x.used && x.expires > Date.now());
    if (!c) return null;
    c.used = true;
    return { employee_id: c.employee_id, binding_id: c.binding_id, action: c.action };
  },
  device_register_binding: (a) => {
    const st = rpcs.device_registration_status({ p_employee_id: a.p_employee_id });
    if (!st.allowed) return { ok: false, code: st.code };
    if (db.bindings.some((b) => b.credential_id === a.p_credential_id)) return { ok: false, code: 'CREDENTIAL_IN_USE' };
    const row = { id: randomUUID(), employee_id: a.p_employee_id, credential_id: a.p_credential_id, public_key: a.p_public_key, sign_count: a.p_sign_count, transports: a.p_transports, device_name: a.p_device_name, device_type: a.p_device_type, backup_eligible: a.p_backup_eligible, status: 'active' };
    db.bindings.push(row);
    return { ok: true, code: 'REGISTERED', binding: { id: row.id, device_name: row.device_name, device_type: row.device_type, backup_eligible: row.backup_eligible } };
  },
  device_issue_punch_token: (a) => {
    const b = db.bindings.find((x) => x.id === a.p_binding_id);
    if (!b || b.employee_id !== a.p_employee_id) return { ok: false, code: 'DEVICE_NOT_REGISTERED' };
    if (b.status !== 'active') return { ok: false, code: 'DEVICE_NOT_ACTIVE' };
    b.sign_count = Math.max(b.sign_count, a.p_new_sign_count);
    db.tokens.push({ hash: a.p_token_hash, binding_id: b.id, action: a.p_action });
    return { ok: true, expires_in: 120 };
  },
};

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
  const url = new URL(req.url, 'http://x');
  const send = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (url.pathname === '/auth/v1/user') {
    const uid = users[(req.headers.authorization || '').replace('Bearer ', '')];
    return uid ? send(200, { id: uid, aud: 'authenticated', role: 'authenticated', email: 'x@y.z' }) : send(401, { msg: 'invalid JWT' });
  }
  if (url.pathname.startsWith('/rest/v1/rpc/')) {
    const fn = rpcs[url.pathname.slice(13)];
    return fn ? send(200, fn(body)) : send(404, { code: 'PGRST202', message: 'Could not find the function in the schema cache' }); // as PostgREST does before a migration is installed
  }
  const table = { '/rest/v1/employees': employees, '/rest/v1/employee_device_bindings': db.bindings }[url.pathname];
  if (table && req.method === 'GET') {
    let rows = table;
    for (const [k, v] of url.searchParams) {
      const m = v.match(/^eq\.(.*)$/);
      if (m && k !== 'select') rows = rows.filter((r) => String(r[k]) === m[1]);
    }
    return send(200, rows);
  }
  send(404, { message: `unmocked ${req.method} ${url.pathname}` });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
process.env.SUPABASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test-key';
process.env.WEBAUTHN_RP_ID = RP_ID;
process.env.WEBAUTHN_ORIGINS = ORIGIN;

const handlers = {};
for (const n of ['register-options', 'register-verify', 'punch-options', 'punch-verify']) {
  handlers[n] = (await import(pathToFileURL(`${PROJECT}/api/device/${n}.js`).href)).default;
}
async function call(name, body, token = 'tok-a') {
  const req = Readable.from([Buffer.from(JSON.stringify(body ?? {}))]);
  req.method = 'POST';
  req.headers = { 'content-type': 'application/json', host: RP_ID, 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131 Mobile', ...(token ? { authorization: `Bearer ${token}` } : {}) };
  const res = { statusCode: 200, body: '', setHeader() {}, end(b) { this.body = b ?? ''; } };
  await handlers[name](req, res);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}

let pass = 0, fail = 0;
const ok = (c, label, extra) => { if (c) { pass++; console.log('PASS', label); } else { fail++; console.log('FAIL', label, JSON.stringify(extra)); } };

const devA = new SoftAuthenticator();
const devOther = new SoftAuthenticator();

// ── Registration ───────────────────────────────────────────────────────────
let r = await call('register-options', {}, null);
ok(r.status === 401, 'no session → 401');
r = await call('register-options', {});
const regOpts = r.body.options;
ok(r.status === 200 && regOpts.rp.id === RP_ID && regOpts.authenticatorSelection.userVerification === 'required' && regOpts.authenticatorSelection.authenticatorAttachment === 'platform', 'registration options: RP ID, platform authenticator, user verification required', r.body);
r = await call('register-verify', { response: devA.register(regOpts, { origin: 'https://evil.example' }) });
ok(r.status === 400, 'registration from a wrong origin rejected', r.body);
r = await call('register-verify', { response: devA.register(regOpts, { origin: ORIGIN }) });
ok(r.status === 400 && /expired|already used/.test(r.body.error), 'same registration challenge cannot be reused', r.body);
const regOpts2 = (await call('register-options', {})).body.options;
r = await call('register-verify', { response: devA.register(regOpts2, { origin: ORIGIN, uv: false }) });
ok(r.status === 400, 'registration without user verification (no fingerprint/PIN) rejected', r.body);
const regOpts3 = (await call('register-options', {})).body.options;
r = await call('register-verify', { response: devA.register(regOpts3, { origin: ORIGIN, rpID: 'other-site.example' }) });
ok(r.status === 400, 'registration for a different RP ID rejected', r.body);
const regOpts4 = (await call('register-options', {})).body.options;
r = await call('register-verify', { response: devA.register(regOpts4, { origin: ORIGIN }), deviceName: 'Asha’s Pixel' });
ok(r.status === 201 && r.body.binding.device_name === 'Asha’s Pixel' && r.body.binding.backup_eligible === true, 'Employee A registers Device A (synced-passkey flag recorded)', r.body);
const stored = db.bindings[0];
ok(stored.credential_id === devA.id && stored.public_key.length > 50 && !JSON.stringify(stored).includes('PRIVATE'), 'only credential ID + public key stored', stored.credential_id);
ok(stored.device_type === 'Android phone', 'device type described from user agent (display only)', stored.device_type);
r = await call('register-options', {});
ok(r.status === 409, 'second registration for Employee A refused', r.body);

// ── Punch verification ─────────────────────────────────────────────────────
const sha = (t) => createHash('sha256').update(t).digest('hex');
r = await call('punch-options', { action: 'sideways' });
ok(r.status === 400, 'invalid action rejected');
let opts = (await call('punch-options', { action: 'in' })).body.options;
ok(opts.allowCredentials?.length === 1 && opts.allowCredentials[0].id === devA.id && opts.userVerification === 'required', 'assertion options only allow the registered credential');
r = await call('punch-verify', { action: 'in', response: devA.assert(opts, { origin: ORIGIN }) });
ok(r.status === 200 && r.body.token?.length >= 40, 'Employee A on registered device: verified, token issued', r.body);
ok(db.tokens.some((t) => t.hash === sha(r.body.token) && t.action === 'in'), 'only the token hash is stored');
r = await call('punch-verify', { action: 'in', response: devA.assert(opts, { origin: ORIGIN }) });
ok(r.status === 400, 'replayed challenge blocked', r.body);

opts = (await call('punch-options', { action: 'in' })).body.options;
r = await call('punch-verify', { action: 'in', response: devA.assert(opts, { origin: ORIGIN, tamper: true }) });
ok(r.status === 403, 'invalid WebAuthn signature blocked', r.body);

opts = (await call('punch-options', { action: 'in' })).body.options;
r = await call('punch-verify', { action: 'in', response: devOther.assert(opts, { origin: ORIGIN }) });
ok(r.status === 403, 'Employee A on a different (unregistered) device blocked', r.body);

opts = (await call('punch-options', { action: 'out' })).body.options;
r = await call('punch-verify', { action: 'in', response: devA.assert(opts, { origin: ORIGIN }) });
ok(r.status === 400, 'challenge issued for Punch Out cannot verify Punch In', r.body);

opts = (await call('punch-options', { action: 'in' })).body.options;
r = await call('punch-verify', { action: 'in', response: devA.assert(opts, { origin: ORIGIN, uv: false }) });
ok(r.status === 403, 'assertion without user verification blocked', r.body);

opts = (await call('punch-options', { action: 'in' })).body.options;
r = await call('punch-verify', { action: 'in', response: devA.assert(opts, { origin: 'https://phish.example' }) });
ok(r.status === 403, 'assertion from a phishing origin blocked', r.body);

opts = (await call('punch-options', { action: 'in' })).body.options;
r = await call('punch-verify', { action: 'in', response: devA.assert(opts, { origin: ORIGIN, counter: 1 }) });
ok(r.status === 403, 'signature counter going backwards (cloned authenticator) blocked', r.body);

// Employee B tries to use Employee A's credential
r = await call('punch-options', { action: 'in' }, 'tok-b');
ok(r.status === 409, 'Employee B without a device cannot get a punch challenge', r.body);
opts = (await call('punch-options', { action: 'in' })).body.options; // challenge belongs to A
r = await call('punch-verify', { action: 'in', response: devA.assert(opts, { origin: ORIGIN }) }, 'tok-b');
ok(r.status === 400, "Employee B cannot use Employee A's credential or challenge", r.body);
const regB = (await call('register-options', {}, 'tok-b')).body.options;
r = await call('register-verify', { response: devA.register(regB, { origin: ORIGIN }) }, 'tok-b');
ok(r.status === 409, "Employee B cannot register Employee A's credential", r.body);

// Revocation is immediate
db.bindings[0].status = 'revoked';
r = await call('punch-options', { action: 'in' });
ok(r.status === 409, 'Admin revokes Device A: no new challenges');
db.bindings[0].status = 'active';
opts = (await call('punch-options', { action: 'in' })).body.options;
db.bindings[0].status = 'revoked';
r = await call('punch-verify', { action: 'in', response: devA.assert(opts, { origin: ORIGIN }) });
ok(r.status === 403, 'revoked between challenge and verify: blocked', r.body);

server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
