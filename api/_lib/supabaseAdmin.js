// Server-only Supabase client using the service-role (secret) key.
// This file is only ever executed inside Vercel functions / the local dev server.
import { createClient } from '@supabase/supabase-js';
import { HttpError } from './http.js';
import { DEFAULT_EMPLOYEE_EMAIL_DOMAIN } from '../../shared/identity.js';

let cached = null;

export function getAdminClient() {
  if (cached) return cached;
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) {
    throw new HttpError(500, 'Server is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
  }
  cached = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  return cached;
}

export function employeeEmailDomain() {
  return process.env.VITE_EMPLOYEE_EMAIL_DOMAIN || process.env.EMPLOYEE_EMAIL_DOMAIN || DEFAULT_EMPLOYEE_EMAIL_DOMAIN;
}

/** Find an Auth user by email (small organisations: a few pages at most). */
export async function findAuthUserByEmail(supabase, email) {
  const target = email.toLowerCase();
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const found = data.users.find((u) => (u.email || '').toLowerCase() === target);
    if (found) return found;
    if (data.users.length < 1000) return null;
  }
  return null;
}

/** Best-effort revocation of all refresh tokens / sessions of a user. */
export async function revokeSessions(supabase, userId) {
  try {
    const { error } = await supabase.rpc('revoke_user_sessions', { p_user_id: userId });
    if (error) console.warn('[api] revoke_user_sessions failed:', error.message);
  } catch (err) {
    console.warn('[api] revoke_user_sessions failed:', err);
  }
}
