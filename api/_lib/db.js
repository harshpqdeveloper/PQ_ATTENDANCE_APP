import { HttpError } from './http.js';

/** Calls a database function with the service-role client; failures become a generic 500. */
export async function callRpc(supabase, fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    console.error(`[api] rpc ${fn} failed:`, error);
    throw new HttpError(500, 'Database error.');
  }
  return data;
}

export async function selectOne(query, label) {
  const { data, error } = await query.maybeSingle();
  if (error) {
    console.error(`[api] select ${label} failed:`, error);
    throw new HttpError(500, 'Database error.');
  }
  return data;
}
