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

/**
 * Verifies the caller's Supabase access token and that the caller is an
 * active employee. Returns { user, employee }.
 */
export async function requireEmployee(req, supabase) {
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Bearer\s+([A-Za-z0-9._~+/=-]+)$/);
  if (!match) throw new HttpError(401, 'Missing or malformed authorization token.');

  const { data, error } = await supabase.auth.getUser(match[1]);
  if (error || !data?.user) throw new HttpError(401, 'Your session has expired. Please log in again.');

  const { data: employee, error: empError } = await supabase
    .from('employees')
    .select('id, employee_code, full_name, is_active')
    .eq('user_id', data.user.id)
    .maybeSingle();
  if (empError) throw empError;
  if (!employee) throw new HttpError(403, 'No employee profile is linked to this account.');
  if (!employee.is_active) throw new HttpError(403, 'Your account is deactivated. Please contact your administrator.');

  return { user: data.user, employee };
}
