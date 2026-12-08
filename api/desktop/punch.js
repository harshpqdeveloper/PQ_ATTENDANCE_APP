// POST /api/desktop/punch   { action: 'in' | 'out', response }
// Office-desktop punch. The server checks, in order:
//   1. the Supabase session → employee (active),
//   2. the WebAuthn assertion: signed by THIS employee's registered credential,
//      with user verification (Windows Hello PIN / fingerprint / face),
//      for a fresh single-use challenge issued by /api/device/punch-options,
//   3. record_desktop_punch(): desktop mode, assigned active office, registered
//      desktop device, the request's public IP (read here from the hosting
//      platform — never from the browser) belongs to THAT office's network,
//      then the normal attendance rules. Every attempt is logged.
// GPS is not used. Rejections return 200 with { ok: false, code, message }.
import { verifyAuthenticationResponse } from '@simplewebauthn/server';
import { postHandler, sendJson, HttpError } from '../_lib/http.js';
import { getAdminClient } from '../_lib/supabaseAdmin.js';
import { requireEmployee } from '../_lib/auth.js';
import { callRpc, selectOne } from '../_lib/db.js';
import { challengeFromResponse, requireAction, requireCredentialResponse, webauthnConfig } from '../_lib/webauthn.js';
import { clientIp } from '../_lib/clientIp.js';

export default postHandler(async ({ req, res, body }) => {
  const supabase = getAdminClient();
  const { user, employee } = await requireEmployee(req, supabase);
  const { rpID, origins } = webauthnConfig(req);
  const action = requireAction(body.action);
  const response = requireCredentialResponse(body.response);
  const challenge = challengeFromResponse(response);
  const ip = clientIp(req);
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 400);

  // Single use: consumed before verification, so a failed attempt cannot be retried.
  const consumed = await callRpc(supabase, 'device_consume_challenge', { p_challenge: challenge, p_user_id: user.id, p_purpose: 'punch' });
  if (!consumed || consumed.employee_id !== employee.id || !consumed.binding_id) {
    throw new HttpError(400, 'Device verification expired or was already used. Please try again.');
  }
  if (consumed.action !== action) throw new HttpError(400, 'Device verification does not match this punch. Please try again.');

  const binding = await selectOne(
    supabase.from('employee_device_bindings').select('id, employee_id, credential_id, public_key, sign_count, transports, status').eq('id', consumed.binding_id),
    'binding',
  );

  let failure = null;
  let newCounter = null;
  if (!binding || binding.employee_id !== employee.id) {
    failure = 'DEVICE_NOT_REGISTERED';
  } else if (response.id !== binding.credential_id || (response.rawId && response.rawId !== binding.credential_id)) {
    failure = 'DEVICE_MISMATCH'; // signed by some other credential
  } else {
    try {
      const verification = await verifyAuthenticationResponse({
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
      if (verification.verified) newCounter = verification.authenticationInfo.newCounter ?? 0;
      else failure = 'DEVICE_VERIFICATION_FAILED';
    } catch (err) {
      console.warn('[api] desktop assertion verification failed:', err?.message);
      failure = 'DEVICE_VERIFICATION_FAILED';
    }
  }

  const result = await callRpc(supabase, 'record_desktop_punch', {
    p_user_id: user.id,
    p_action: action,
    p_ip: ip,
    p_binding_id: failure ? null : binding.id,
    p_new_sign_count: newCounter,
    p_user_agent: userAgent,
    p_device_failure: failure,
  });
  sendJson(res, 200, result);
});
