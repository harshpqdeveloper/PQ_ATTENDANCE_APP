#!/usr/bin/env node
// Creates (or promotes) a PQ ATTENDANCE administrator.
//
//   npm run create-admin -- --email admin@company.com --name "Admin Name"
//
// Reads SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the environment or
// from .env.local / .env. The password is asked interactively (not echoed)
// so it never lands in your shell history.
import { createClient } from '@supabase/supabase-js';
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { passwordProblem } from '../shared/identity.js';

function loadEnvFile(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
loadEnvFile('.env.local');
loadEnvFile('.env');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let muted = false;
    // Once the prompt is printed, suppress all echo (including line redraws).
    rl._writeToOutput = (s) => { if (!muted) rl.output.write(s); };
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
    muted = hidden;
  });
}

const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
if (!url || !key) {
  console.error('✖ SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (in .env.local or the environment).');
  process.exit(1);
}

const email = (arg('email') || (await ask('Admin email: '))).trim().toLowerCase();
const fullName = (arg('name') || (await ask('Admin full name: '))).trim();
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error('✖ A valid email is required.');
  process.exit(1);
}
if (fullName.length < 2) {
  console.error('✖ Full name is required.');
  process.exit(1);
}

const supabase = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });

async function findUser(target) {
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const u = data.users.find((x) => (x.email || '').toLowerCase() === target);
    if (u) return u;
    if (data.users.length < 1000) return null;
  }
  return null;
}

let user = await findUser(email);
if (user) {
  console.log(`• Auth user ${email} already exists — promoting to administrator.`);
  const change = (await ask('Set a new password for this user? (y/N): ')).trim().toLowerCase() === 'y';
  if (change) {
    const password = await ask('New password: ', { hidden: true });
    const problem = passwordProblem(password);
    if (problem) { console.error(`✖ ${problem}`); process.exit(1); }
    const { error } = await supabase.auth.admin.updateUserById(user.id, { password, ban_duration: 'none' });
    if (error) { console.error(`✖ ${error.message}`); process.exit(1); }
  }
} else {
  const password = await ask('Password (min 8 chars, letters + numbers): ', { hidden: true });
  const problem = passwordProblem(password);
  if (problem) { console.error(`✖ ${problem}`); process.exit(1); }
  const confirm = await ask('Confirm password: ', { hidden: true });
  if (confirm !== password) { console.error('✖ Passwords do not match.'); process.exit(1); }
  const { data, error } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
    app_metadata: { role: 'admin' },
  });
  if (error) { console.error(`✖ ${error.message}`); process.exit(1); }
  user = data.user;
  console.log(`• Created auth user ${email}`);
}

const { error: upsertError } = await supabase
  .from('admin_users')
  .upsert({ user_id: user.id, full_name: fullName, email, is_active: true }, { onConflict: 'user_id' });
if (upsertError) {
  console.error(`✖ Could not save admin_users row: ${upsertError.message}`);
  console.error('  Did you run supabase/migrations/*.sql in the SQL Editor first?');
  process.exit(1);
}

console.log(`✔ ${fullName} <${email}> is now a PQ ATTENDANCE administrator.`);
console.log('  Sign in at /admin/login');
process.exit(0);
