// POST /api/device/punch-options   { action: 'in' | 'out' }
// Creates a single-use assertion challenge bound to the employee's active device.
import { generateAuthenticationOptions } from '@simplewebauthn/server';
import { postHandler, sendJson, HttpError } from '../_lib/http.js';
import { getAdminClient } from '../_lib/supabaseAdmin.js';
import { requireEmployee } from '../_lib/auth.js';
import { callRpc, selectOne } from '../_lib/db.js';
import { requireAction, webauthnConfig } from '../_lib/webauthn.js';
import { DEVICE_MESSAGES } from '../../shared/device.js';

export default postHandler(async ({ req, res, body }) => {
  const supabase = getAdminClient();
  const { user, employee } = await requireEmployee(req, supabase);
  const { rpID } = webauthnConfig(req);
  const action = requireAction(body.action);

  const binding = await selectOne(
    supabase.from('employee_device_bindings').select('id, credential_id, transports').eq('employee_id', employee.id).eq('status', 'active'),
    'active binding',
  );
  if (!binding) throw new HttpError(409, DEVICE_MESSAGES.DEVICE_NOT_REGISTERED);

  const options = await generateAuthenticationOptions({
    rpID,
    allowCredentials: [{ id: binding.credential_id, transports: binding.transports ?? [] }],
    userVerification: 'required',
    timeout: 120000,
  });

  const created = await callRpc(supabase, 'device_create_challenge', {
    p_user_id: user.id,
    p_employee_id: employee.id,
    p_purpose: 'punch',
    p_challenge: options.challenge,
    p_binding_id: binding.id,
    p_action: action,
    p_ttl_seconds: 180,
  });
  if (!created) throw new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.');

  sendJson(res, 200, { options });
});
