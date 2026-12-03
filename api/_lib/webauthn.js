// WebAuthn relying-party configuration and helpers (server only).
import { HttpError } from './http.js';

/**
 * RP ID and allowed origins.
 * Production: WEBAUTHN_RP_ID (e.g. pq-attendance.vercel.app) and
 * WEBAUTHN_ORIGINS (comma-separated, e.g. https://pq-attendance.vercel.app) are required.
 * Local dev / previews fall back to the request host.
 */
export function webauthnConfig(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  const hostname = host.replace(/:\d+$/, '');
  const isProduction = process.env.VERCEL_ENV === 'production';

  const rpID = (process.env.WEBAUTHN_RP_ID || '').trim().toLowerCase() || (isProduction ? '' : hostname);
  if (!rpID) throw new HttpError(500, 'Device verification is not configured: set WEBAUTHN_RP_ID and WEBAUTHN_ORIGINS.');

  const origins = (process.env.WEBAUTHN_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (!origins.length) {
    if (isProduction) throw new HttpError(500, 'Device verification is not configured: set WEBAUTHN_ORIGINS.');
    origins.push(hostname === 'localhost' || hostname === '127.0.0.1' ? `http://${host}` : `https://${host}`);
  }
  return { rpID, rpName: 'Positive Quadrant Technologies', origins };
}

/** Reads the challenge the browser signed, from clientDataJSON (verified again by the library). */
export function challengeFromResponse(response) {
  try {
    const json = JSON.parse(Buffer.from(String(response?.response?.clientDataJSON ?? ''), 'base64url').toString('utf8'));
    if (typeof json.challenge === 'string' && /^[A-Za-z0-9_-]{16,256}$/.test(json.challenge)) return json.challenge;
  } catch {
    /* fall through */
  }
  throw new HttpError(400, 'Invalid device response.');
}

export function requireCredentialResponse(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || typeof value.response !== 'object' || value.type !== 'public-key') {
    throw new HttpError(400, 'Invalid device response.');
  }
  if (JSON.stringify(value).length > 32 * 1024) throw new HttpError(413, 'Device response too large.');
  return value;
}

export function requireAction(value) {
  if (value !== 'in' && value !== 'out') throw new HttpError(400, 'Invalid punch action.');
  return value;
}
