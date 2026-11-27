// POST /api/admin/create-employee
// Creates a Supabase Auth login (Employee ID + password) and the employee profile.
import { postHandler, sendJson, HttpError } from '../_lib/http.js';
import { getAdminClient, employeeEmailDomain, findAuthUserByEmail } from '../_lib/supabaseAdmin.js';
import { requireAdmin } from '../_lib/auth.js';
import { validateEmployeeInput, requirePassword, dbError } from '../_lib/validation.js';
import { writeAudit } from '../_lib/audit.js';
import { employeeLoginEmail } from '../../shared/identity.js';

export default postHandler(async ({ req, res, body }) => {
  const supabase = getAdminClient();
  const { admin } = await requireAdmin(req, supabase);

  const input = validateEmployeeInput(body);
  const password = requirePassword(body.password);

  const { data: existing, error: existingError } = await supabase
    .from('employees')
    .select('id')
    .eq('employee_code', input.employee_code)
    .maybeSingle();
  if (existingError) throw dbError(existingError);
  if (existing) throw new HttpError(409, `Employee ID ${input.employee_code} already exists.`);

  const loginEmail = employeeLoginEmail(input.employee_code, employeeEmailDomain());
  let authUserId;
  let createdNewAuthUser = false;

  const { data: created, error: createError } = await supabase.auth.admin.createUser({
    email: loginEmail,
    password,
    email_confirm: true,
    user_metadata: { employee_code: input.employee_code, full_name: input.full_name },
    app_metadata: { role: 'employee' },
  });

  if (createError) {
    const alreadyExists = createError.code === 'email_exists' || /already (been )?registered|already exists/i.test(createError.message);
    if (!alreadyExists) {
      console.error('[api] createUser failed:', createError);
      throw new HttpError(400, `Could not create the login: ${createError.message}. If Supabase rejects the address, set VITE_EMPLOYEE_EMAIL_DOMAIN to your company domain.`);
    }
    // Recover an orphaned login (e.g. an earlier attempt failed half-way).
    const orphan = await findAuthUserByEmail(supabase, loginEmail);
    if (!orphan) throw new HttpError(409, 'A login for this Employee ID already exists.');
    const { data: linked } = await supabase.from('employees').select('id').eq('user_id', orphan.id).maybeSingle();
    if (linked) throw new HttpError(409, 'A login for this Employee ID already exists.');
    const { error: updError } = await supabase.auth.admin.updateUserById(orphan.id, {
      password,
      ban_duration: 'none',
      user_metadata: { employee_code: input.employee_code, full_name: input.full_name },
      app_metadata: { role: 'employee' },
    });
    if (updError) throw new HttpError(400, `Could not prepare the login: ${updError.message}`);
    authUserId = orphan.id;
  } else {
    authUserId = created.user.id;
    createdNewAuthUser = true;
  }

  const { data: employee, error: insertError } = await supabase
    .from('employees')
    .insert({ ...input, user_id: authUserId, is_active: true })
    .select()
    .single();

  if (insertError) {
    if (createdNewAuthUser) {
      await supabase.auth.admin.deleteUser(authUserId).catch((e) => console.error('[api] rollback deleteUser failed:', e));
    }
    throw dbError(insertError);
  }

  await writeAudit(supabase, {
    admin,
    action: 'create',
    reason: 'Employee created',
    employee,
    newData: employee,
  });

  sendJson(res, 201, { employee, login_id: employee.employee_code });
});
