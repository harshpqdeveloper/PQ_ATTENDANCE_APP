// Registered-device (WebAuthn / passkey) helpers for the employee app.
// The private key never leaves the device; the server verifies signatures.
import { browserSupportsWebAuthn, platformAuthenticatorIsAvailable, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { apiPost } from './api';
import { describeDevice } from '../../shared/device.js';

export { describeDevice };

/** Checks what this browser/device can do. */
export async function deviceSupport({ desktop = false } = {}) {
  if (typeof window === 'undefined' || !window.isSecureContext) {
    return { ok: false, reason: 'Device verification needs a secure (https://) connection.' };
  }
  if (!browserSupportsWebAuthn()) {
    return { ok: false, reason: 'This browser does not support passkeys. Use a recent Chrome, Safari or Edge.' };
  }
  let platform = false;
  try {
    platform = await platformAuthenticatorIsAvailable();
  } catch {
    platform = false;
  }
  if (!platform && desktop) {
    return {
      ok: false,
      reason: 'Windows Hello is not set up on this computer. Open Settings → Accounts → Sign-in options, set up a Windows Hello PIN (or fingerprint / face), then try again in Microsoft Edge or Google Chrome.',
    };
  }
  if (!platform) {
    return {
      ok: false,
      reason: 'This device has no fingerprint, face or screen-lock verification available to the browser. Set up a screen lock (PIN, fingerprint or Face ID) and try again.',
    };
  }
  return { ok: true };
}

/** Turns WebAuthn / API errors into a clear message. Never falls back silently. */
export function deviceErrorMessage(err, mode = 'verify') {
  const name = err?.name || '';
  const code = err?.code || '';
  if (name === 'NotAllowedError' || code === 'ERROR_CEREMONY_ABORTED' || name === 'AbortError') {
    return mode === 'register'
      ? 'Registration was cancelled or timed out. Tap Register again and confirm with your fingerprint, face or device PIN.'
      : 'Verification was cancelled or timed out. Try again and confirm with your fingerprint, face or device PIN.';
  }
  if (name === 'InvalidStateError' || code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') {
    return 'This device already holds a passkey for your account. Ask your administrator if you need to register again.';
  }
  if (name === 'SecurityError' || name === 'NotSupportedError' || code === 'ERROR_INVALID_DOMAIN' || code === 'ERROR_INVALID_RP_ID') {
    return 'This browser cannot use device verification on this address. Open the official https:// link in Chrome, Safari or Edge.';
  }
  return err?.message || 'Device verification failed. Please try again.';
}

// ── Registration ───────────────────────────────────────────────────────────
export async function fetchRegistrationOptions() {
  const { options } = await apiPost('device/register-options');
  return options;
}

/** Must run directly from a tap (Safari requires a user gesture). */
export async function completeRegistration(options, deviceName) {
  const response = await startRegistration({ optionsJSON: options });
  const { binding } = await apiPost('device/register-verify', { response, deviceName });
  return binding;
}

// ── Punch verification ─────────────────────────────────────────────────────
export async function fetchPunchOptions(action) {
  const { options } = await apiPost('device/punch-options', { action });
  return { action, options, fetchedAt: Date.now() };
}

/** Prompts fingerprint / face / PIN and exchanges the signature for a 2-minute punch token. */
export async function verifyPunch(prepared) {
  const response = await startAuthentication({ optionsJSON: prepared.options });
  const { token } = await apiPost('device/punch-verify', { action: prepared.action, response });
  return token;
}

/** Prepared options are usable for 2 minutes (server challenge lives 3). */
export const PREPARED_MAX_AGE_MS = 120000;
