/**
 * Writes an immutable audit entry for an admin change made through the API.
 * Passwords are never included.
 */
export async function writeAudit(supabase, { admin, action, reason, employee, oldData = null, newData = null }) {
  const { error } = await supabase.from('attendance_audit_logs').insert({
    entity_type: 'employee',
    entity_id: employee?.id ?? null,
    employee_id: employee?.id ?? null,
    action,
    reason,
    old_data: oldData,
    new_data: newData,
    changed_by: admin.user_id,
    changed_by_name: admin.full_name,
    source: 'admin_api',
  });
  if (error) {
    // The primary change already succeeded; surface the problem in server logs.
    console.error('[api] failed to write audit log:', error);
  }
}
