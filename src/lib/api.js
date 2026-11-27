import { supabase } from './supabase';

/**
 * Calls a server-side admin endpoint (/api/admin/*). The caller's Supabase
 * access token is sent so the server can verify admin rights; the
 * service-role key exists only on the server.
 */
export async function adminApi(endpoint, payload) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Your session has expired. Please log in again.');

  let res;
  try {
    res = await fetch(`/api/admin/${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify(payload ?? {}),
    });
  } catch {
    throw new Error('Network error. Check your internet connection and try again.');
  }

  let body = {};
  try {
    body = await res.json();
  } catch {
    /* non-JSON response */
  }
  if (!res.ok) {
    if (res.status === 404) throw new Error('Server API not found. Make sure the app is running with its /api functions (npm run dev or Vercel).');
    throw new Error(body.error || `Request failed (${res.status}).`);
  }
  return body;
}
