// POST /api/device/register-verify
// Verifies the WebAuthn registration response and binds the credential to the employee.
import { verifyRegistrationResponse } from '@simplewebauthn/server';
import { postHandler, sendJson, HttpError } from '../_lib/http.js';
import { getAdminClient } from '../_lib/supabaseAdmin.js';
import { requireEmployee } from '../_lib/auth.js';
import { callRpc, callRpcWithOptional } from '../_lib/db.js';
import { challengeFromResponse, requireCredentialResponse, webauthnConfig } from '../_lib/webauthn.js';
import { clientIp } from '../_lib/clientIp.js';
import { DEVICE_MESSAGES, describeDevice } from '../../shared/device.js';

export default postHandler(async ({ req, res, body }) => {
  const supabase = getAdminClient();
  const { user, employee } = await requireEmployee(req, supabase);
  const { rpID, origins } = webauthnConfig(req);

  const response = requireCredentialResponse(body.response);
  const challenge = challengeFromResponse(response);

  // Single use: consumed before verification, so a failed attempt cannot be retried.
  const consumed = await callRpc(supabase, 'device_consume_challenge', { p_challenge: challenge, p_user_id: user.id, p_purpose: 'register' });
  if (!consumed || consumed.employee_id !== employee.id) {
    throw new HttpError(400, 'Registration request expired or was already used. Please try again.');
  }

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: origins,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
  } catch (err) {
    console.warn('[api] registration verification failed:', err?.message);
    throw new HttpError(400, 'Device verification failed. Please try again.');
  }
  if (!verification.verified) throw new HttpError(400, 'Device verification failed. Please try again.');

  const info = verification.registrationInfo;
  const ua = String(req.headers['user-agent'] || '').slice(0, 400);
  const described = describeDevice(ua);
  const requestedName = typeof body.deviceName === 'string' ? body.deviceName.trim().replace(/\s+/g, ' ').slice(0, 80) : '';

  const result = await callRpcWithOptional(supabase, 'device_register_binding', {
    p_employee_id: employee.id,
    p_credential_id: info.credential.id,
    p_public_key: Buffer.from(info.credential.publicKey).toString('base64url'),
    p_sign_count: info.credential.counter ?? 0,
    p_transports: info.credential.transports ?? response.response?.transports ?? [],
    p_device_name: requestedName || described.name,
    p_device_type: described.type,
    p_authenticator_attachment: typeof response.authenticatorAttachment === 'string' ? response.authenticatorAttachment : null,
    p_backup_eligible: info.credentialDeviceType === 'multiDevice',
    p_backed_up: Boolean(info.credentialBackedUp),
    p_aaguid: info.aaguid ?? null,
    p_user_agent: ua,
    // Server-observed public IP: desktop-mode registrations must come from the office network.
    p_client_ip: clientIp(req),
  }, ['p_client_ip']);
  if (!result?.ok) throw new HttpError(409, result?.message || DEVICE_MESSAGES[result?.code] || 'Device could not be registered.');

  sendJson(res, 201, { binding: result.binding });
});
