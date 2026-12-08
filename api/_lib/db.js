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

const isMissingFunction = (error) => error?.code === 'PGRST202' || error?.code === '42883';

/**
 * Like callRpc, but returns null when the database function does not exist
 * yet (migration not installed), so the existing behaviour continues.
 */
export async function callOptionalRpc(supabase, fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    if (isMissingFunction(error)) return null;
    console.error(`[api] rpc ${fn} failed:`, error);
    throw new HttpError(500, 'Database error.');
  }
  return data;
}

/**
 * Calls fn with args; if the installed database function does not accept the
 * newer optional parameters yet, retries once without them.
 */
export async function callRpcWithOptional(supabase, fn, args, optionalKeys) {
  const { data, error } = await supabase.rpc(fn, args);
  if (!error) return data;
  if (isMissingFunction(error) && optionalKeys.some((k) => k in args)) {
    const fallback = Object.fromEntries(Object.entries(args).filter(([k]) => !optionalKeys.includes(k)));
    return callRpc(supabase, fn, fallback);
  }
  console.error(`[api] rpc ${fn} failed:`, error);
  throw new HttpError(500, 'Database error.');
}
