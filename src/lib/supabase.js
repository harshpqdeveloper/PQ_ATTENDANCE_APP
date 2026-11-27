import { createClient } from '@supabase/supabase-js';
import { SUPABASE_KEY, SUPABASE_URL } from './config';

/** Refuse to run if someone pasted a service-role / secret key into the browser env. */
function looksLikeSecretKey(key) {
  if (!key) return false;
  if (key.startsWith('sb_secret_')) return true;
  const parts = key.split('.');
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload?.role === 'service_role';
  } catch {
    return false;
  }
}

function detectConfigError() {
  if (!SUPABASE_URL || !SUPABASE_KEY) return 'missing';
  if (looksLikeSecretKey(SUPABASE_KEY)) return 'secret-key';
  try {
    const u = new URL(SUPABASE_URL);
    if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return 'insecure-url';
  } catch {
    return 'bad-url';
  }
  return null;
}

export const configError = detectConfigError();

export const supabase = createClient(
  configError ? 'https://invalid.localhost' : SUPABASE_URL,
  configError ? 'invalid' : SUPABASE_KEY,
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storageKey: 'pq-attendance-auth',
    },
  },
);
