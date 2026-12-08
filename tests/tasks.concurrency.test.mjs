// Race-condition test for the 3-ongoing-task rule on a REAL PostgreSQL server
// (PGlite has a single connection, so it cannot run transactions in parallel).
//
// Starts a throwaway PostgreSQL 17 (embedded-postgres), installs every
// migration in production order and then:
//   * holds one approval open while a second approval for the same employee
//     runs, and checks that the second one waits and then goes to Line Up;
//   * fires many approvals for the same employee at the same moment;
//   * races two direct SQL updates (no functions) against the trigger;
//   * races a completion (which promotes from Line Up) against an approval.
//
// Not part of `npm test` (it downloads a ~100 MB PostgreSQL binary). Run with:
//   npm i --no-save embedded-postgres pg && npm run test:tasks:race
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dir = mkdtempSync(join(tmpdir(), 'pq-race-'));
const port = 55000 + Math.floor(Math.random() * 4000);
const server = new EmbeddedPostgres({ databaseDir: join(dir, 'data'), user: 'postgres', password: 'race-test', port, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
let pool;

try {
  await server.initialise();
  await server.start();
  await server.createDatabase('pqrace');
  pool = new Pool({ connectionString: `postgres://postgres:race-test@localhost:${port}/pqrace`, max: 30 });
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
    '20261208000000_task_management', '20261209000000_multi_office_desktop', '20261210000000_task_approval_workflow']) {
    await pool.query(read(`../supabase/migrations/${f}.sql`));
  }
  console.log('Migrations installed in production order');

  const ADMIN = 'a0000000-0000-4000-8000-000000000001';
  const users = Array.from({ length: 8 }, (_, i) => `e0000000-0000-4000-8000-00000000000${i + 1}`);
  await pool.query(`insert into auth.users values ('${ADMIN}', 'admin@x.com'), ${users.map((u, i) => `('${u}', 'e${i}@x.local')`).join(',')}`);
  await pool.query(`insert into public.admin_users (user_id, full_name, email) values ('${ADMIN}', 'Head Admin', 'admin@x.com')`);
  await pool.query(`insert into public.employees (user_id, employee_code, full_name) values ${users.map((u, i) => `('${u}', 'R00${i + 1}', 'Race Tester ${i + 1}')`).join(',')}`);
  const emp = {};
  for (const r of (await pool.query('select id, user_id from public.employees')).rows) emp[r.user_id] = r.id;
  const deadline = (await pool.query('select (public.task_today() + 7)::text d')).rows[0].d;

  // One transaction acting as a signed-in user (like a PostgREST request).
  const session = async (uid) => {
    const c = await pool.connect();
    await c.query('begin');
    await c.query("select set_config('request.jwt.claim.sub', $1, true)", [uid]);
    await c.query('set local role authenticated');
    return c;
  };
  const call = async (uid, fn, args) => {
    const c = await session(uid);
    try {
      const names = Object.keys(args);
      const r = (await c.query(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) r`, Object.values(args))).rows[0].r;
      await c.query('commit');
      return r;
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  };
  const submit = async (uid, title) => (await call(uid, 'task_create', { p_title: title, p_priority: 'medium' })).task;
  const ongoing = async (uid) => (await pool.query("select count(*)::int c from public.employee_tasks where employee_id = $1 and status = 'ongoing'", [emp[uid]])).rows[0].c;
  const statusOf = async (id) => (await pool.query('select status from public.employee_tasks where id = $1', [id])).rows[0].status;

  console.log('\n1. Second approval waits for the first one (employee already has 2 ongoing)');
  const U1 = users[0];
  for (let i = 1; i <= 2; i++) await call(ADMIN, 'task_admin_approve', { p_task_id: (await submit(U1, `Running ${i}`)).id, p_deadline: deadline });
  const X = await submit(U1, 'Approved first');
  const Y = await submit(U1, 'Approved at the same time');
  const t1 = await session(ADMIN);
  const r1 = (await t1.query('select public.task_admin_approve($1, $2::date) r', [X.id, deadline])).rows[0].r;
  ok(r1.code === 'APPROVED_ONGOING', 'first approval (not committed yet) → Ongoing', r1.code);
  let settled = false;
  const second = call(ADMIN, 'task_admin_approve', { p_task_id: Y.id, p_deadline: deadline }).finally(() => { settled = true; });
  await sleep(400);
  const waiting = (await pool.query("select count(*)::int c from pg_stat_activity where datname = 'pqrace' and wait_event_type = 'Lock' and query like '%task_admin_approve%'")).rows[0].c;
  ok(!settled && waiting === 1, 'second approval is waiting on the per-employee lock', { settled, waiting });
  await t1.query('commit');
  t1.release();
  const r2 = await second;
  ok(r2.code === 'APPROVED_LINEUP' && r2.ongoing_count === 3, 'after the first commits, the second sees 3 ongoing → Line Up', r2);
  ok(await ongoing(U1) === 3 && await statusOf(Y.id) === 'lineup', 'employee has exactly 3 ongoing');

  console.log('\n2. Many approvals at the same moment');
  for (const [i, uid] of users.slice(1, 6).entries()) {
    const tasks = [];
    for (let k = 1; k <= 8; k++) tasks.push(await submit(uid, `Burst ${k}`));
    const results = await Promise.all(tasks.map((t) => call(ADMIN, 'task_admin_approve', { p_task_id: t.id, p_deadline: deadline })));
    const codes = results.map((r) => r.code);
    const n = await ongoing(uid);
    ok(n === 3 && codes.filter((c) => c === 'APPROVED_ONGOING').length === 3 && codes.filter((c) => c === 'APPROVED_LINEUP').length === 5,
      `round ${i + 1}: 8 parallel approvals → 3 Ongoing + 5 Line Up`, { n, codes });
  }

  console.log('\n3. Direct SQL race against the trigger (no functions involved)');
  const U7 = users[6];
  for (let i = 1; i <= 2; i++) await call(ADMIN, 'task_admin_approve', { p_task_id: (await submit(U7, `Running ${i}`)).id, p_deadline: deadline });
  const l1 = await submit(U7, 'Queue 1'), l2 = await submit(U7, 'Queue 2');
  // Put both in Line Up first (fill the 3rd slot, approve two more, then free the slot by completing).
  const third = await submit(U7, 'Running 3');
  await call(ADMIN, 'task_admin_approve', { p_task_id: third.id, p_deadline: deadline });
  await call(ADMIN, 'task_admin_approve', { p_task_id: l1.id, p_deadline: deadline });
  await call(ADMIN, 'task_admin_approve', { p_task_id: l2.id, p_deadline: deadline });
  await pool.query('alter table public.employee_tasks disable trigger employee_tasks_guard');
  await pool.query("update public.employee_tasks set status = 'completed', completed_at = now(), duration_seconds = 0 where id = $1", [third.id]);
  await pool.query('alter table public.employee_tasks enable trigger employee_tasks_guard');
  ok(await ongoing(U7) === 2, 'setup: 2 ongoing, 2 in Line Up');
  const a = await pool.connect(); const b = await pool.connect();
  await a.query('begin'); await b.query('begin');
  await a.query("update public.employee_tasks set status = 'ongoing', started_at = now() where id = $1", [l1.id]);
  let bError = null;
  const bDone = b.query("update public.employee_tasks set status = 'ongoing', started_at = now() where id = $1", [l2.id]).catch((e) => { bError = e; });
  await sleep(300);
  await a.query('commit');
  await bDone;
  ok(bError && /at most 3 ongoing/.test(bError.message), 'the second parallel update is refused by the trigger', bError?.message);
  await b.query('rollback');
  a.release(); b.release();
  ok(await ongoing(U7) === 3, 'still exactly 3 ongoing');

  console.log('\n4. Completion (promotes from Line Up) racing an approval');
  const U8 = users[7];
  const run = [];
  for (let i = 1; i <= 3; i++) {
    const t = await submit(U8, `Running ${i}`);
    await call(ADMIN, 'task_admin_approve', { p_task_id: t.id, p_deadline: deadline });
    run.push(t);
  }
  const waitingTask = await submit(U8, 'Waiting in Line Up');
  await call(ADMIN, 'task_admin_approve', { p_task_id: waitingTask.id, p_deadline: deadline });
  const newcomer = await submit(U8, 'Approved during completion');
  const [done, approved] = await Promise.all([
    call(U8, 'task_complete', { p_task_id: run[0].id }),
    call(ADMIN, 'task_admin_approve', { p_task_id: newcomer.id, p_deadline: deadline }),
  ]);
  const n8 = await ongoing(U8);
  const lineup8 = (await pool.query("select count(*)::int c from public.employee_tasks where employee_id = $1 and status = 'lineup'", [emp[U8]])).rows[0].c;
  ok(done.code === 'COMPLETED' && approved.ok && n8 === 3 && lineup8 === 1, 'after both: exactly 3 ongoing and 1 in Line Up', { done: done.code, approved: approved.code, n8, lineup8 });

  const max = (await pool.query("select coalesce(max(c), 0)::int m from (select count(*) c from public.employee_tasks where status = 'ongoing' group by employee_id) x")).rows[0].m;
  ok(max === 3, 'no employee ever has more than 3 ongoing tasks', max);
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
