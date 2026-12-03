// POST /api/device/punch-verify   { action, response }
// Verifies the device signature and returns a single-use, 2-minute token that
// record_punch() requires (when enforcement is on) before saving attendance.
import { createHash, randomBytes } from 'node:crypto';
import { verifyAuthenticationResponse } from '@simplewebauthn/server';
import { postHandler, sendJson, HttpError } from '../_lib/http.js';
import { getAdminClient } from '../_lib/supabaseAdmin.js';
import { requireEmployee } from '../_lib/auth.js';
import { callRpc, selectOne } from '../_lib/db.js';
import { challengeFromResponse, requireAction, requireCredentialResponse, webauthnConfig } from '../_lib/webauthn.js';
import { DEVICE_MESSAGES } from '../../shared/device.js';

export default postHandler(async ({ req, res, body }) => {
  const supabase = getAdminClient();
  const { user, employee } = await requireEmployee(req, supabase);
  const { rpID, origins } = webauthnConfig(req);
  const action = requireAction(body.action);
  const response = requireCredentialResponse(body.response);
  const challenge = challengeFromResponse(response);

  const consumed = await callRpc(supabase, 'device_consume_challenge', { p_challenge: challenge, p_user_id: user.id, p_purpose: 'punch' });
  if (!consumed || consumed.employee_id !== employee.id || !consumed.binding_id) {
    throw new HttpError(400, 'Device verification expired or was already used. Please try again.');
  }
  if (consumed.action !== action) throw new HttpError(400, 'Device verification does not match this punch. Please try again.');

  const binding = await selectOne(
    supabase.from('employee_device_bindings').select('id, employee_id, credential_id, public_key, sign_count, transports, status').eq('id', consumed.binding_id),
    'binding',
  );
  if (!binding || binding.employee_id !== employee.id) throw new HttpError(403, DEVICE_MESSAGES.DEVICE_NOT_REGISTERED);
  if (binding.status !== 'active') throw new HttpError(403, DEVICE_MESSAGES.DEVICE_NOT_ACTIVE);
  // Credential ownership: the signing credential must be this employee's registered one.
  if (response.id !== binding.credential_id || (response.rawId && response.rawId !== binding.credential_id)) {
    throw new HttpError(403, 'This device is not the one registered for your account.');
  }

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: origins,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: binding.credential_id,
        publicKey: new Uint8Array(Buffer.from(binding.public_key, 'base64url')),
        counter: Number(binding.sign_count) || 0,
        transports: binding.transports ?? [],
      },
    });
  } catch (err) {
    console.warn('[api] assertion verification failed:', err?.message);
    throw new HttpError(403, 'Device verification failed. Please try again.');
  }
  if (!verification.verified) throw new HttpError(403, 'Device verification failed. Please try again.');

  const token = randomBytes(32).toString('base64url');
  const issued = await callRpc(supabase, 'device_issue_punch_token', {
    p_employee_id: employee.id,
    p_binding_id: binding.id,
    p_action: action,
    p_token_hash: createHash('sha256').update(token, 'utf8').digest('hex'),
    p_new_sign_count: verification.authenticationInfo.newCounter ?? 0,
  });
  if (!issued?.ok) throw new HttpError(403, DEVICE_MESSAGES[issued?.code] ?? 'Device verification failed.');

  sendJson(res, 200, { token, expires_in: issued.expires_in ?? 120 });
});
