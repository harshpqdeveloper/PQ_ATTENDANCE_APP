// Race-condition test for the monthly late punch-in control on a REAL
// PostgreSQL server (PGlite has a single connection, so it cannot run
// transactions in parallel).
//
// Starts a throwaway PostgreSQL 17 (embedded-postgres), installs every
// migration in production order and then fires, at the same moment:
//   * many late Punch Ins of an employee who has used the 3 late days
//     → exactly ONE pending request, no attendance;
//   * many late Punch Ins of an employee at 2/3 → exactly ONE attendance row;
//   * GPS Punch In + photo Punch In together → never both a late request and a
//     photo request for the same Punch In;
//   * many approvals / rejections of the same request → exactly one decision,
//     exactly one attendance row;
//   * an approval while the employee punches again → no duplicate.
//
// Not part of `npm test` (it downloads a ~100 MB PostgreSQL binary). Run with:
//   npm i --no-save embedded-postgres pg && npm run test:late:race
// or point PQ_PG_MODULES at a folder whose node_modules has both packages.
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

async function load(name) {
  try {
    if (process.env.PQ_PG_MODULES) {
      const req = createRequire(join(process.env.PQ_PG_MODULES, 'package.json'));
      return await import(pathToFileURL(req.resolve(name)).href);
    }
    return await import(name);
  } catch {
    return null;
  }
}
const pgMod = await load('pg');
const epMod = await load('embedded-postgres');
if (!pgMod || !epMod) {
  console.log('SKIPPED: install the test-only packages first: npm i --no-save embedded-postgres pg');
  process.exit(0);
}
const { Pool } = pgMod.default ?? pgMod;
const EmbeddedPostgres = epMod.default;

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label, extra !== undefined ? JSON.stringify(extra) : ''); }
};
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

const dir = mkdtempSync(join(tmpdir(), 'pq-late-race-'));
const port = 55000 + Math.floor(Math.random() * 4000);
const server = new EmbeddedPostgres({ databaseDir: join(dir, 'data'), user: 'postgres', password: 'race-test', port, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
let pool;

try {
  await server.initialise();
  await server.start();
  await server.createDatabase('pqrace');
  pool = new Pool({ connectionString: `postgres://postgres:race-test@localhost:${port}/pqrace`, max: 40 });
  const version = (await pool.query('show server_version')).rows[0].server_version;
  console.log(`PostgreSQL ${version} on port ${port}`);

  await pool.query(`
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
  for (const f of ['20261127000000_pq_attendance', '20261203000000_device_binding', '20261204000000_gps_diagnostics',
    '20261208000000_task_management', '20261209000000_multi_office_desktop', '20261210000000_task_approval_workflow',
    '20261211000000_remove_device_registration', '20261212000000_radius_3km', '20261218000000_photo_attendance_requests',
    '20261219000000_late_punch_control']) {
    await pool.query(read(`../supabase/migrations/${f}.sql`));
  }
  console.log('Migrations installed in production order');

  const ADMINS = ['a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002'];
  const users = Array.from({ length: 6 }, (_, i) => `e0000000-0000-4000-8000-00000000000${i + 1}`);
  await pool.query(`insert into auth.users values ${[...ADMINS, ...users].map((u, i) => `('${u}', 'u${i}@x.local')`).join(',')}`);
  await pool.query(`insert into public.admin_users (user_id, full_name, email) values ('${ADMINS[0]}', 'Admin One', 'a1@x.com'), ('${ADMINS[1]}', 'Admin Two', 'a2@x.com')`);
  await pool.query(`insert into public.employees (user_id, employee_code, full_name) values ${users.map((u, i) => `('${u}', 'L00${i + 1}', 'Late Tester ${i + 1}')`).join(',')}`);
  // Every punch "now" is late: reporting time 00:00, no grace.
  await pool.query(`update public.office_settings set work_start_time = '00:00', late_grace_minutes = 0, work_end_time = '23:59', radius_m = 400, max_accuracy_m = 50, max_location_age_s = 120 where id = 1`);
  const { latitude: OLAT, longitude: OLNG } = (await pool.query('select latitude, longitude from public.office_settings where id = 1')).rows[0];
  const emp = {};
  for (const r of (await pool.query('select id, user_id from public.employees')).rows) emp[r.user_id] = r.id;
  const { today, month } = (await pool.query(`select (now() at time zone 'Asia/Kolkata')::date::text as today, date_trunc('month', (now() at time zone 'Asia/Kolkata')::date::timestamp)::date::text as month`)).rows[0];
  const others = (await pool.query(`select d::date::text d from generate_series($1::date, $1::date + interval '6 days', interval '1 day') d where d::date <> $2::date`, [month, today])).rows.map((x) => x.d);
  const lateDays = async (uid, n) => {
    for (const d of others.slice(0, n)) {
      await pool.query(`insert into public.attendance (employee_id, attendance_date, punch_in_at, punch_in_source) values ($1, $2::date, ($2::date + time '11:00') at time zone 'Asia/Kolkata', 'gps')`, [emp[uid], d]);
    }
  };

  // One transaction acting as a signed-in user (like a PostgREST request).
  const call = async (uid, sql, params = []) => {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('request.jwt.claim.sub', $1, true)", [uid]);
      await c.query('set local role authenticated');
      const r = (await c.query(sql, params)).rows[0]?.r;
      await c.query('commit');
      return r;
    } catch (e) {
      await c.query('rollback').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  };
  const punch = (uid, action = 'in') => call(uid, 'select public.record_punch($1, $2, $3, 15, now()) r', [action, OLAT + 0.0003, OLNG]);
  const jpeg = () => {
    const b = Buffer.alloc(4000, 0x11);
    b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xe0; b[4] = 0x00; b[5] = 0x10; b.write('JFIF\0', 6, 'latin1');
    return b.toString('base64');
  };
  const photo = (uid) => call(uid, `select public.submit_attendance_request(p_action => 'in', p_photo_base64 => $1, p_captured_at => now(),
    p_failure_reason => 'APPROXIMATE_LOCATION') r`, [jpeg()]);
  const decide = (admin, id, approve) => call(admin, 'select public.admin_decide_late_request($1::uuid, $2::boolean, null) r', [id, approve]);
  const count = async (sql, params) => (await pool.query(sql, params)).rows[0].c;
  const settle = (list) => Promise.allSettled(list);

  console.log('\n1. 25 simultaneous late Punch Ins at 3/3 used');
  const [A, B, C, D] = users;
  await lateDays(A, 3);
  let res = await settle(Array.from({ length: 25 }, () => punch(A)));
  let codes = res.map((x) => x.value?.code ?? x.reason?.message);
  ok(codes.filter((c) => c === 'LATE_APPROVAL_REQUIRED').length === 1, 'exactly one LATE_APPROVAL_REQUIRED', codes);
  ok(codes.every((c) => ['LATE_APPROVAL_REQUIRED', 'LATE_APPROVAL_PENDING', 'TOO_MANY_ATTEMPTS'].includes(c)), 'all others: pending / rate-limited, no errors', [...new Set(codes)]);
  ok(await count('select count(*)::int c from public.late_punch_requests where employee_id = $1', [emp[A]]) === 1, 'exactly ONE request row');
  ok(await count('select count(*)::int c from public.attendance where employee_id = $1 and attendance_date = $2', [emp[A], today]) === 0, 'NO attendance for today');

  console.log('\n2. 20 simultaneous late Punch Ins at 2/3 used');
  await lateDays(B, 2);
  res = await settle(Array.from({ length: 20 }, () => punch(B)));
  codes = res.map((x) => x.value?.code ?? x.reason?.message);
  ok(codes.filter((c) => c === 'SUCCESS').length === 1, 'exactly one SUCCESS (3rd late day)', codes);
  ok(await count('select count(*)::int c from public.attendance where employee_id = $1 and attendance_date = $2', [emp[B], today]) === 1, 'exactly ONE attendance row');
  ok(await count('select count(*)::int c from public.late_punch_requests where employee_id = $1', [emp[B]]) === 0, 'no request (it was the 3rd late day)');
  ok(await count(`select public.late_days_used($1, current_date) c`, [emp[B]]) === 3, 'counter 3/3, not more');

  console.log('\n3. GPS Punch In and photo Punch In at the same time (3/3 used)');
  await lateDays(C, 3);
  res = await settle([punch(C), photo(C), punch(C), photo(C)]);
  codes = res.map((x) => x.value?.code ?? x.reason?.message);
  const lateReq = await count('select count(*)::int c from public.late_punch_requests where employee_id = $1', [emp[C]]);
  const photoReq = await count(`select count(*)::int c from public.attendance_requests where employee_id = $1 and action = 'in'`, [emp[C]]);
  ok(lateReq + photoReq >= 1 && lateReq <= 1 && photoReq <= 1, 'at most one request of each kind', { lateReq, photoReq, codes });
  ok(codes.every((c) => ['LATE_APPROVAL_REQUIRED', 'LATE_APPROVAL_PENDING', 'REQUEST_SENT', 'DUPLICATE_REQUEST'].includes(c)), 'every call ends cleanly (no deadlock / error)', codes);
  ok(await count('select count(*)::int c from public.attendance where employee_id = $1 and attendance_date = $2', [emp[C], today]) === 0, 'NO attendance');

  console.log('\n4. 12 simultaneous approvals / rejections of one request');
  const reqA = (await pool.query('select id from public.late_punch_requests where employee_id = $1', [emp[A]])).rows[0].id;
  res = await settle(Array.from({ length: 12 }, (_, i) => decide(ADMINS[i % 2], reqA, i % 3 !== 0)));
  const okCount = res.filter((x) => x.status === 'fulfilled').length;
  const errs = res.filter((x) => x.status === 'rejected').map((x) => x.reason.message);
  ok(okCount === 1, 'exactly one decision succeeds', { okCount, errs: [...new Set(errs)] });
  ok(errs.every((m) => /already (approved|rejected)/.test(m)), 'the others: "already approved / rejected"', [...new Set(errs)]);
  const status = (await pool.query('select status from public.late_punch_requests where id = $1', [reqA])).rows[0].status;
  const attA = await count('select count(*)::int c from public.attendance where employee_id = $1 and attendance_date = $2', [emp[A], today]);
  ok((status === 'approved' && attA === 1) || (status === 'rejected' && attA === 0), 'attendance matches the single decision', { status, attA });
  ok(await count(`select count(*)::int c from public.attendance_audit_logs where entity_type = 'late_punch_request' and entity_id = $1`, [reqA]) === 1, 'one audit row for the decision');

  console.log('\n5. Approval while the employee punches again');
  await lateDays(D, 3);
  await punch(D);
  const reqD = (await pool.query('select id from public.late_punch_requests where employee_id = $1', [emp[D]])).rows[0].id;
  res = await settle([decide(ADMINS[0], reqD, true), punch(D), punch(D), punch(D)]);
  codes = res.map((x) => x.value?.code ?? x.value?.status ?? x.reason?.message);
  ok(await count('select count(*)::int c from public.attendance where employee_id = $1 and attendance_date = $2', [emp[D], today]) === 1, 'exactly ONE attendance row', codes);
  ok(await count('select count(*)::int c from public.late_punch_requests where employee_id = $1', [emp[D]]) === 1, 'still ONE request', codes);
  ok(codes.every((c) => ['approved', 'LATE_APPROVAL_PENDING', 'ALREADY_PUNCHED_IN'].includes(c)), 'punches see pending or already punched in', codes);

  const dupAtt = await count('select count(*)::int c from (select 1 from public.attendance group by employee_id, attendance_date having count(*) > 1) x');
  const dupReq = await count('select count(*)::int c from (select 1 from public.late_punch_requests group by employee_id, attendance_date having count(*) > 1) x');
  ok(dupAtt === 0 && dupReq === 0, 'no duplicate attendance or request anywhere', { dupAtt, dupReq });
} catch (e) {
  fail++;
  console.log('  FAIL unexpected error:', e.message);
} finally {
  await pool?.end().catch(() => {});
  await server.stop().catch(() => {});
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
