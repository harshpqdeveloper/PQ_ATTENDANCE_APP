import { supabase } from './supabase';

/**
 * Calls a server-side endpoint (/api/...). The caller's Supabase access
 * token is sent so the server can verify who is calling; the service-role key
 * exists only on the server.
 */
async function apiRequest(method, path, payload) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Your session has expired. Please log in again.');
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: {
        ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${session.access_token}`,
      },
      ...(method === 'POST' ? { body: JSON.stringify(payload ?? {}) } : {}),
      cache: 'no-store',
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
    const err = new Error(body.error || `Request failed (${res.status}).`);
    err.status = res.status;
    throw err;
  }
  return body;
}

/** POSTs JSON to a server-side endpoint (/api/...). */
export const apiPost = (path, payload) => apiRequest('POST', path, payload);

/** GETs a server-side endpoint (/api/...). */
export const apiGet = (path) => apiRequest('GET', path);

/** Server-side admin endpoint (/api/admin/*). */
export const adminApi = (endpoint, payload) => apiPost(`admin/${endpoint}`, payload);
