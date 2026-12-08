// POST /api/device/register-options
// Starts registration of THIS device (platform authenticator: fingerprint,
// Face ID, Windows Hello, Touch ID or device PIN) for the signed-in employee.
import { generateRegistrationOptions } from '@simplewebauthn/server';
import { postHandler, sendJson, HttpError } from '../_lib/http.js';
import { getAdminClient } from '../_lib/supabaseAdmin.js';
import { requireEmployee } from '../_lib/auth.js';
import { callOptionalRpc, callRpc } from '../_lib/db.js';
import { webauthnConfig } from '../_lib/webauthn.js';
import { clientIp } from '../_lib/clientIp.js';
import { DEVICE_MESSAGES } from '../../shared/device.js';

export default postHandler(async ({ req, res }) => {
  const supabase = getAdminClient();
  const { user, employee } = await requireEmployee(req, supabase);
  const { rpID, rpName } = webauthnConfig(req);

  const status = await callRpc(supabase, 'device_registration_status', { p_employee_id: employee.id });
  if (!status?.allowed) {
    throw new HttpError(409, DEVICE_MESSAGES[status?.code] ?? 'Device registration is not allowed.');
  }

  // Desktop-attendance employees register only from their office network
  // (re-checked atomically when the credential is saved). null = not installed.
  const desktop = await callOptionalRpc(supabase, 'desktop_registration_check', { p_employee_id: employee.id, p_ip: clientIp(req) });
  if (desktop && !desktop.ok) {
    throw new HttpError(409, desktop.message || 'Register your office desktop while connected to the office network.');
  }

  const { data: existing, error } = await supabase
    .from('employee_device_bindings')
    .select('credential_id, transports')
    .eq('employee_id', employee.id);
  if (error) throw new HttpError(500, 'Database error.');

  const options = await generateRegistrationOptions({
    rpName,
    rpID,
    userID: new TextEncoder().encode(employee.id),
    userName: employee.employee_code,
    userDisplayName: employee.full_name,
    attestationType: 'none',
    timeout: 120000,
    supportedAlgorithmIDs: [-7, -257],
    // Office desktops: ask the browser for this computer's own authenticator (Windows Hello).
    ...(desktop?.desktop ? { preferredAuthenticatorType: 'localDevice' } : {}),
    excludeCredentials: (existing ?? []).map((b) => ({ id: b.credential_id, transports: b.transports ?? [] })),
    authenticatorSelection: {
      authenticatorAttachment: 'platform',
      residentKey: 'preferred',
      userVerification: 'required',
    },
  });

  const created = await callRpc(supabase, 'device_create_challenge', {
    p_user_id: user.id,
    p_employee_id: employee.id,
    p_purpose: 'register',
    p_challenge: options.challenge,
    p_binding_id: null,
    p_action: null,
    p_ttl_seconds: 300,
  });
  if (!created) throw new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.');

  sendJson(res, 200, { options });
});
