// POST /api/admin/reset-password
// Sets a new password for an employee and signs them out everywhere.
// The password is never stored or logged by this application.
import { postHandler, sendJson, HttpError } from '../_lib/http.js';
import { getAdminClient, employeeEmailDomain, revokeSessions } from '../_lib/supabaseAdmin.js';
import { requireAdmin } from '../_lib/auth.js';
import { requireUuid, requirePassword, dbError } from '../_lib/validation.js';
import { writeAudit } from '../_lib/audit.js';
import { employeeLoginEmail } from '../../shared/identity.js';

export default postHandler(async ({ req, res, body }) => {
  const supabase = getAdminClient();
  const { admin } = await requireAdmin(req, supabase);

  const employeeId = requireUuid(body.employee_id, 'employee id');
  const password = requirePassword(body.password);

  const { data: employee, error: fetchError } = await supabase
    .from('employees')
    .select('*')
    .eq('id', employeeId)
    .maybeSingle();
  if (fetchError) throw dbError(fetchError);
  if (!employee) throw new HttpError(404, 'Employee not found.');

  let relinked = false;
  if (employee.user_id) {
    const { error } = await supabase.auth.admin.updateUserById(employee.user_id, { password });
    if (error) throw new HttpError(400, `Could not reset the password: ${error.message}`);
    await revokeSessions(supabase, employee.user_id);
  } else {
    // The login was removed from Supabase Auth: create a fresh one and link it.
    const { data: created, error } = await supabase.auth.admin.createUser({
      email: employeeLoginEmail(employee.employee_code, employeeEmailDomain()),
      password,
      email_confirm: true,
      user_metadata: { employee_code: employee.employee_code, full_name: employee.full_name },
      app_metadata: { role: 'employee' },
      ...(employee.is_active ? {} : { ban_duration: '876000h' }),
    });
    if (error) throw new HttpError(400, `Could not recreate the login: ${error.message}`);
    const { error: linkError } = await supabase.from('employees').update({ user_id: created.user.id }).eq('id', employeeId);
    if (linkError) {
      await supabase.auth.admin.deleteUser(created.user.id).catch(() => {});
      throw dbError(linkError);
    }
    relinked = true;
  }

  await writeAudit(supabase, {
    admin,
    action: 'password_reset',
    reason: relinked ? 'Login recreated and password set by administrator' : 'Password reset by administrator',
    employee,
  });

  sendJson(res, 200, { ok: true, login_id: employee.employee_code });
});
