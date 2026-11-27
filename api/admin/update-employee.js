// POST /api/admin/update-employee
// Updates employee details. Changing the Employee ID also updates the login.
import { postHandler, sendJson, HttpError } from '../_lib/http.js';
import { getAdminClient, employeeEmailDomain } from '../_lib/supabaseAdmin.js';
import { requireAdmin } from '../_lib/auth.js';
import { validateEmployeeInput, requireUuid, optionalReason, dbError } from '../_lib/validation.js';
import { writeAudit } from '../_lib/audit.js';
import { employeeLoginEmail } from '../../shared/identity.js';

export default postHandler(async ({ req, res, body }) => {
  const supabase = getAdminClient();
  const { admin } = await requireAdmin(req, supabase);

  const employeeId = requireUuid(body.employee_id, 'employee id');
  const input = validateEmployeeInput(body);

  const { data: current, error: fetchError } = await supabase
    .from('employees')
    .select('*')
    .eq('id', employeeId)
    .maybeSingle();
  if (fetchError) throw dbError(fetchError);
  if (!current) throw new HttpError(404, 'Employee not found.');

  const codeChanged = input.employee_code !== current.employee_code;
  if (codeChanged) {
    const { data: clash, error: clashError } = await supabase
      .from('employees')
      .select('id')
      .eq('employee_code', input.employee_code)
      .neq('id', employeeId)
      .maybeSingle();
    if (clashError) throw dbError(clashError);
    if (clash) throw new HttpError(409, `Employee ID ${input.employee_code} is already in use.`);
  }

  const domain = employeeEmailDomain();
  if (codeChanged && current.user_id) {
    const { error: authError } = await supabase.auth.admin.updateUserById(current.user_id, {
      email: employeeLoginEmail(input.employee_code, domain),
      email_confirm: true,
      user_metadata: { employee_code: input.employee_code, full_name: input.full_name },
    });
    if (authError) throw new HttpError(400, `Could not update the login ID: ${authError.message}`);
  }

  const { data: updated, error: updateError } = await supabase
    .from('employees')
    .update(input)
    .eq('id', employeeId)
    .select()
    .single();

  if (updateError) {
    if (codeChanged && current.user_id) {
      // Restore the previous login so the employee is not locked out.
      await supabase.auth.admin
        .updateUserById(current.user_id, { email: employeeLoginEmail(current.employee_code, domain), email_confirm: true })
        .catch((e) => console.error('[api] rollback of login email failed:', e));
    }
    throw dbError(updateError);
  }

  await writeAudit(supabase, {
    admin,
    action: 'update',
    reason: optionalReason(body.reason, codeChanged ? `Employee ID changed from ${current.employee_code}` : 'Employee details updated'),
    employee: updated,
    oldData: current,
    newData: updated,
  });

  sendJson(res, 200, { employee: updated });
});
