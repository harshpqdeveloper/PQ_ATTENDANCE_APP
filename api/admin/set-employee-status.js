// POST /api/admin/set-employee-status
// Activates or deactivates an employee. Deactivated employees cannot log in
// (Auth ban) and cannot punch (checked again inside record_punch()).
import { postHandler, sendJson, HttpError } from '../_lib/http.js';
import { getAdminClient, revokeSessions } from '../_lib/supabaseAdmin.js';
import { requireAdmin } from '../_lib/auth.js';
import { requireUuid, optionalReason, dbError } from '../_lib/validation.js';
import { writeAudit } from '../_lib/audit.js';

const BAN_FOREVER = '876000h'; // ~100 years

export default postHandler(async ({ req, res, body }) => {
  const supabase = getAdminClient();
  const { admin } = await requireAdmin(req, supabase);

  const employeeId = requireUuid(body.employee_id, 'employee id');
  if (typeof body.is_active !== 'boolean') throw new HttpError(400, 'is_active must be true or false.');
  const isActive = body.is_active;

  const { data: current, error: fetchError } = await supabase
    .from('employees')
    .select('*')
    .eq('id', employeeId)
    .maybeSingle();
  if (fetchError) throw dbError(fetchError);
  if (!current) throw new HttpError(404, 'Employee not found.');

  if (current.user_id) {
    const { error } = await supabase.auth.admin.updateUserById(current.user_id, {
      ban_duration: isActive ? 'none' : BAN_FOREVER,
    });
    if (error) throw new HttpError(400, `Could not update the login: ${error.message}`);
    if (!isActive) await revokeSessions(supabase, current.user_id);
  }

  const { data: updated, error: updateError } = await supabase
    .from('employees')
    .update({ is_active: isActive })
    .eq('id', employeeId)
    .select()
    .single();
  if (updateError) throw dbError(updateError);

  await writeAudit(supabase, {
    admin,
    action: isActive ? 'activate' : 'deactivate',
    reason: optionalReason(body.reason, isActive ? 'Employee activated' : 'Employee deactivated'),
    employee: updated,
    oldData: { is_active: current.is_active },
    newData: { is_active: updated.is_active },
  });

  sendJson(res, 200, { employee: updated });
});
