import { HttpError } from './http.js';

/**
 * Verifies the caller's Supabase access token and that the caller is an
 * active administrator. Returns { user, admin }.
 */
export async function requireAdmin(req, supabase) {
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Bearer\s+([A-Za-z0-9._~+/=-]+)$/);
  if (!match) throw new HttpError(401, 'Missing or malformed authorization token.');

  const { data, error } = await supabase.auth.getUser(match[1]);
  if (error || !data?.user) throw new HttpError(401, 'Your session has expired. Please log in again.');

  const { data: admin, error: adminError } = await supabase
    .from('admin_users')
    .select('user_id, full_name, email, is_active')
    .eq('user_id', data.user.id)
    .maybeSingle();
  if (adminError) throw adminError;
  if (!admin || !admin.is_active) throw new HttpError(403, 'Administrator access is required.');

  return { user: data.user, admin };
}

