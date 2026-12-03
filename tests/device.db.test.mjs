// Device-binding database tests: runs both migrations in in-memory PostgreSQL
// (PGlite) with Supabase auth stubs and checks every device rule.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const MAIN = readFileSync(fileURLToPath(new URL('../supabase/migrations/20261127000000_pq_attendance.sql', import.meta.url)), 'utf8');
const DEVICE = readFileSync(fileURLToPath(new URL('../supabase/migrations/20261203000000_device_binding.sql', import.meta.url)), 'utf8');

const db = new PGlite();
let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label, extra !== undefined ? JSON.stringify(extra) : ''); }
};
const expectErr = async (label, fn, re) => {
  try { await fn(); ok(false, label, 'no error'); } catch (e) { ok(!re || re.test(e.message), label, e.message); }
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

const E1 = '11111111-1111-1111-1111-111111111111';
const E2 = '22222222-2222-2222-2222-222222222222';
const ADMIN = '33333333-3333-3333-3333-333333333333';
const OLAT = 19.1232245, OLNG = 72.8764886;

console.log('Upgrade path: existing data survives the device migration');
await db.exec(MAIN);
await db.exec(`
  insert into auth.users values ('${E1}','e1@x.local'),('${E2}','e2@x.local'),('${ADMIN}','admin@x.com');
  insert into public.employees (user_id, employee_code, full_name) values ('${E1}','PQ001','Asha Patil'),('${E2}','PQ002','Ravi Shah');
  insert into public.admin_users (user_id, full_name, email) values ('${ADMIN}','Head Admin','admin@x.com');
  select set_config('app.change_source','punch',false);
  insert into public.attendance (employee_id, attendance_date, punch_in_at, punch_out_at, punch_in_source, punch_out_source)
  select id, date '2026-11-20', timestamptz '2026-11-20 09:40+05:30', timestamptz '2026-11-20 18:30+05:30', 'gps', 'gps' from public.employees where employee_code = 'PQ001';
  select set_config('app.change_source','',false);
`);
const before = (await db.query(`select to_jsonb(a) - 'updated_at' as j from public.attendance a order by id`)).rows;
const auditBefore = (await db.query(`select count(*)::int c from public.attendance_audit_logs`)).rows[0].c;
await db.exec(DEVICE);
const after = (await db.query(`select to_jsonb(a) - 'updated_at' as j from public.attendance a order by id`)).rows;
ok(JSON.stringify(before) === JSON.stringify(after), 'historical attendance rows unchanged by migration');
ok((await db.query(`select count(*)::int c from public.attendance_audit_logs`)).rows[0].c === auditBefore, 'migration writes no audit/attendance changes');
ok((await db.query(`select count(*)::int c from public.employee_device_bindings`)).rows[0].c === 0, 'no employee is auto-bound to a device');
ok((await db.query(`select require_registered_device from public.office_settings`)).rows[0].require_registered_device === false, 'enforcement is OFF after migration');

console.log('\nRe-running both files is safe and never restores the old punch function');
await db.exec(MAIN);
await db.exec(DEVICE);
await db.exec(MAIN); // main again after device: guard must drop the 5-arg overload
const sigs = (await db.query(`select p.pronargs from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='record_punch'`)).rows.map((r) => r.pronargs);
ok(sigs.length === 1 && sigs[0] === 6, 'only record_punch(…, p_device_token) exists', sigs);

const emp = async (code) => (await db.query(`select id from public.employees where employee_code=$1`, [code])).rows[0].id;
const P1 = await emp('PQ001');
const P2 = await emp('PQ002');

const as = async (uid, sql, params = []) => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); select set_config('request.headers', '{"user-agent":"TestUA"}', false);`);
  if (uid) await db.exec('set role authenticated');
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
};
const svc = async (sql, params = []) => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); set role service_role`);
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
};
const punch = async (uid, action, token = null) => (await as(uid,
  `select public.record_punch($1, $2, $3, $4, now(), $5) as r`, [action, OLAT + 0.0002, OLNG, 15, token])).rows[0].r;
const sha = (t) => createHash('sha256').update(t).digest('hex');
const register = async (employeeId, credId) => (await svc(
  `select public.device_register_binding($1, $2, 'pubkey-b64', 0, '{internal}', 'Pixel 8 · Chrome', 'Android phone', 'platform', true, true, 'aaguid', 'UA') as r`,
  [employeeId, credId])).rows[0].r;
const issue = async (employeeId, bindingId, action, token) => (await svc(
  `select public.device_issue_punch_token($1, $2, $3, $4, 0) as r`, [employeeId, bindingId, action, sha(token)])).rows[0].r;
const tok = (n) => `token-${n}-${'x'.repeat(40)}`;

console.log('\nEnforcement OFF: existing punching works exactly as before');
let r = await punch(E2, 'in');
ok(r.ok && r.code === 'SUCCESS' && r.device_verified === false, 'punch without device token accepted while enforcement is off', r.code);
r = await punch(E2, 'in', 'not-a-real-token-but-long-enough-xx');
ok(!r.ok && r.code === 'ALREADY_PUNCHED_IN', 'invalid token with enforcement off: no block, normal rules apply', r.code);
const flagged = (await db.query(`select flags from public.attendance_location_logs order by id desc limit 1`)).rows[0].flags;
ok(flagged.includes('DEVICE_TOKEN_INVALID'), 'invalid token is flagged in the location log', flagged);

console.log('\nRegistration rules');
ok((await svc(`select public.device_registration_status($1) as s`, [P1])).rows[0].s.code === 'FIRST_REGISTRATION', 'Employee A may register a first device');
r = await register(P1, 'cred-A');
ok(r.ok && r.binding.device_name === 'Pixel 8 · Chrome', 'Employee A registers Device A', r);
const B1 = r.binding.id;
r = await register(P1, 'cred-A2');
ok(!r.ok && r.code === 'ALREADY_REGISTERED', 'second device for Employee A is refused (no silent re-registration)', r.code);
r = await register(P2, 'cred-A');
ok(!r.ok && r.code === 'CREDENTIAL_IN_USE', "Employee B cannot take Employee A's credential", r.code);
await expectErr('database itself blocks two active devices for one employee', () => db.query(
  `insert into public.employee_device_bindings (employee_id, credential_id, public_key) values ($1, 'cred-race', 'k')`, [P1]), /device_bindings_one_active|duplicate/);
await expectErr('database itself blocks one credential on two employees', () => db.query(
  `insert into public.employee_device_bindings (employee_id, credential_id, public_key) values ($1, 'cred-A', 'k')`, [P2]), /device_bindings_credential_unique|duplicate/);
const regAudit = (await db.query(`select action, reason from public.attendance_audit_logs where entity_type='device' and action='register'`)).rows;
ok(regAudit.length === 1 && regAudit[0].reason === 'First device registration', 'registration audited');

console.log('\nChallenges: single use, expiry, ownership, rate limit');
ok((await svc(`select public.device_create_challenge($1,$2,'punch','chal-1',$3,'in') as r`, [E1, P1, B1])).rows[0].r === true, 'challenge created');
let c = (await svc(`select public.device_consume_challenge('chal-1', $1, 'punch') as r`, [E1])).rows[0].r;
ok(c && c.binding_id === B1 && c.action === 'in', 'challenge consumed once (returns binding + action)');
c = (await svc(`select public.device_consume_challenge('chal-1', $1, 'punch') as r`, [E1])).rows[0].r;
ok(c === null, 'replayed challenge rejected');
await svc(`select public.device_create_challenge($1,$2,'punch','chal-2',$3,'in')`, [E1, P1, B1]);
ok((await svc(`select public.device_consume_challenge('chal-2', $1, 'punch') as r`, [E2])).rows[0].r === null, "another user's challenge rejected");
ok((await svc(`select public.device_consume_challenge('chal-2', $1, 'register') as r`, [E1])).rows[0].r === null, 'challenge for a different purpose rejected');
await db.query(`update public.webauthn_challenges set expires_at = now() - interval '1 second' where challenge = 'chal-2'`);
ok((await svc(`select public.device_consume_challenge('chal-2', $1, 'punch') as r`, [E1])).rows[0].r === null, 'expired challenge rejected');
let created = 0;
for (let i = 0; i < 12; i++) if ((await svc(`select public.device_create_challenge($1,$2,'punch',$3,null,'in') as r`, [E2, P2, `rl-${i}`])).rows[0].r) created++;
ok(created === 10, `challenge creation rate-limited (10 per 5 min, got ${created})`);

console.log('\nEnforcement ON');
await as(ADMIN, `update public.office_settings set require_registered_device = true`);
r = await punch(E1, 'in');
ok(!r.ok && r.code === 'DEVICE_VERIFICATION_REQUIRED', 'direct API punch without device verification blocked', r.code);
r = await punch(E1, 'in', 'forged-token-forged-token-forged-tok');
ok(!r.ok && r.code === 'DEVICE_TOKEN_INVALID', 'forged token blocked', r.code);
ok((await issue(P1, B1, 'in', tok(1))).ok, 'token issued after verified assertion');
r = await punch(E2, 'out', tok(1));
ok(!r.ok && ['DEVICE_TOKEN_INVALID'].includes(r.code), "Employee B cannot use Employee A's device token", r.code);
r = await punch(E1, 'out', tok(1));
ok(!r.ok && r.code === 'DEVICE_TOKEN_INVALID', 'token for Punch In cannot be used for Punch Out', r.code);
r = await punch(E1, 'in', tok(1));
ok(r.ok && r.device_verified === true, 'Employee A on registered device: punch accepted', r.code);
ok((await db.query(`select device_binding_id from public.attendance_location_logs order by id desc limit 1`)).rows[0].device_binding_id === B1, 'log records which device verified the punch');
r = await punch(E1, 'in', tok(1));
ok(!r.ok && r.code === 'DEVICE_TOKEN_INVALID', 'replayed token blocked', r.code);
await issue(P1, B1, 'out', tok(2));
await db.query(`update public.device_punch_tokens set expires_at = now() - interval '1 second' where token_hash = $1`, [sha(tok(2))]);
await db.exec(`select set_config('app.change_source','punch',false); update public.attendance set punch_in_at = now() - interval '3 hours' where employee_id = '${P1}' and attendance_date = (now() at time zone 'Asia/Kolkata')::date; select set_config('app.change_source','',false);`);
r = await punch(E1, 'out', tok(2));
ok(!r.ok && r.code === 'DEVICE_TOKEN_INVALID', 'expired token blocked', r.code);
r = await punch(E2, 'out');
ok(!r.ok && r.code === 'DEVICE_VERIFICATION_REQUIRED', 'employee without a registered device is blocked when enforced', r.code);

console.log('\nAdmin: block / revoke / replacement');
await issue(P1, B1, 'out', tok(3));
await as(ADMIN, `select * from public.admin_device_set_status($1, 'blocked', 'Lost phone reported')`, [B1]);
r = await punch(E1, 'out', tok(3));
ok(!r.ok && r.code === 'DEVICE_TOKEN_INVALID', 'token issued before block stops working immediately', r.code);
ok(!(await issue(P1, B1, 'out', tok(4))).ok, 'blocked device cannot obtain new tokens');
ok((await svc(`select public.device_registration_status($1) as s`, [P1])).rows[0].s.code === 'DEVICE_BLOCKED', 'blocked employee cannot register another device');
await as(ADMIN, `select * from public.admin_device_set_status($1, 'active', 'Phone found again')`, [B1]);
ok((await issue(P1, B1, 'out', tok(5))).ok, 'unblocked device works again');
await as(ADMIN, `select * from public.admin_device_set_status($1, 'revoked', 'Device compromised')`, [B1]);
r = await punch(E1, 'out', tok(5));
ok(!r.ok, 'Admin revokes Device A: immediately blocked', r.code);
ok((await svc(`select public.device_registration_status($1) as s`, [P1])).rows[0].s.code === 'APPROVAL_REQUIRED', 'after revoke (e.g. cleared cookies / new phone) no automatic re-registration');
await expectErr('revoked device cannot be re-activated', () => as(ADMIN, `select * from public.admin_device_set_status($1, 'active', 'try again please')`, [B1]), /revoked/);
await expectErr('employee cannot call admin device functions', () => as(E1, `select * from public.admin_device_approve_replacement($1, 'I changed my phone')`, [P1]), /Only administrators/);
await expectErr('admin replacement needs a reason', () => as(ADMIN, `select * from public.admin_device_approve_replacement($1, 'no')`, [P1]), /at least 5/);
const grant = (await as(ADMIN, `select * from public.admin_device_approve_replacement($1, 'Employee changed mobile phone')`, [P1])).rows[0];
ok(grant && grant.employee_id === P1 && new Date(grant.expires_at) > new Date(), 'admin approves replacement (72 h registration window)');
r = await register(P1, 'cred-A-new');
ok(r.ok, 'Employee A registers the new phone after approval', r.code);
const newB = r.binding.id;
ok((await db.query(`select approved_by, status from public.employee_device_bindings where id=$1`, [newB])).rows[0].approved_by === ADMIN, 'new binding records the approving admin');
ok((await db.query(`select used_at is not null as used from public.device_registration_grants where id=$1`, [grant.id])).rows[0].used, 'approval is single-use');
r = await register(P1, 'cred-A-third');
ok(!r.ok && r.code === 'ALREADY_REGISTERED', 'approval cannot be reused for a third device', r.code);
await as(ADMIN, `select * from public.admin_device_approve_replacement($1, 'Second replacement test')`, [P1]);
ok((await db.query(`select status from public.employee_device_bindings where id=$1`, [newB])).rows[0].status === 'replaced', 'approving a replacement immediately retires the current device');
const devAudit = (await db.query(`select action from public.attendance_audit_logs where entity_type='device' order by id`)).rows.map((x) => x.action);
ok(['register', 'block', 'unblock', 'revoke', 'approve_replacement'].every((a) => devAudit.includes(a)), 'all device actions audited', devAudit);

console.log('\nRow Level Security');
ok((await as(E1, `select count(*)::int c from public.employee_device_bindings`)).rows[0].c === 2, 'employee sees only their own devices');
ok((await as(E2, `select count(*)::int c from public.employee_device_bindings`)).rows[0].c === 0, "employee cannot see another employee's devices");
await expectErr('employee cannot read challenges', () => as(E1, `select * from public.webauthn_challenges`), /permission denied/);
await expectErr('employee cannot read punch tokens', () => as(E1, `select * from public.device_punch_tokens`), /permission denied/);
await expectErr('employee cannot insert a binding directly', () => as(E1, `insert into public.employee_device_bindings (employee_id, credential_id, public_key) values ((select public.my_employee_id()), 'x', 'y')`), /permission denied/);
await expectErr('employee cannot mint tokens', () => as(E1, `select public.device_issue_punch_token($1, $2, 'in', 'h', 0)`, [P1, newB]), /permission denied/);
await expectErr('employee cannot register via the server function', () => as(E1, `select public.device_register_binding($1,'c','k',0,'{}','n','t','platform',false,false,'a','u')`, [P1]), /permission denied/);
await expectErr('employee cannot change the enforcement switch', async () => {
  const res = await as(E1, `update public.office_settings set require_registered_device = false returning id`);
  if (!res.rows.length) throw new Error('blocked by RLS');
}, /RLS|permission/);
ok((await as(ADMIN, `select count(*)::int c from public.employee_device_bindings`)).rows[0].c === 2, 'admin sees all devices');

console.log('\nReports unchanged');
const hist = (await db.query(`select work_minutes, is_late from public.attendance where attendance_date = '2026-11-20'`)).rows[0];
ok(hist.work_minutes === 530 && hist.is_late === false, 'historical working minutes / late flag intact', hist);

console.log('\nRollback');
const ROLLBACK = readFileSync(fileURLToPath(new URL('../supabase/rollback/20261203000000_device_binding_rollback.sql', import.meta.url)), 'utf8');
const devicesBefore = (await db.query(`select count(*)::int c from public.employee_device_bindings`)).rows[0].c;
await db.exec(ROLLBACK);
const sigsAfter = (await db.query(`select p.pronargs from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='record_punch'`)).rows.map((x) => x.pronargs);
ok(sigsAfter.length === 1 && sigsAfter[0] === 5, 'rollback restores the original 5-argument record_punch', sigsAfter);
ok((await db.query(`select require_registered_device from public.office_settings`)).rows[0].require_registered_device === false, 'rollback switches enforcement off');
ok((await db.query(`select count(*)::int c from public.employee_device_bindings`)).rows[0].c === devicesBefore, 'rollback keeps device history');
await db.exec(`select set_config('app.change_source','punch',false); delete from public.attendance where employee_id = '${P2}' and attendance_date = (now() at time zone 'Asia/Kolkata')::date; select set_config('app.change_source','',false);`);
r = (await as(E2, `select public.record_punch('in', $1, $2, 15, now()) as r`, [OLAT + 0.0002, OLNG])).rows[0].r;
ok(r.ok, 'after rollback, punching works without device verification', r.code);
await db.exec(DEVICE);
ok((await db.query(`select p.pronargs from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='record_punch'`)).rows.map((x) => x.pronargs).join() === '6', 're-applying the device migration after a rollback works');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
