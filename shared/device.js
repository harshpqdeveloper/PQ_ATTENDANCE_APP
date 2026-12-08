// Shared by the browser app and the server API. Describes a device from its
// user agent for display only — it is NEVER used as proof of device identity.

export function describeDevice(userAgent = '') {
  const ua = String(userAgent);
  let type = 'Device';
  if (/iPhone/i.test(ua)) type = 'iPhone';
  else if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && /Mobile/i.test(ua))) type = 'iPad';
  else if (/Android/i.test(ua)) type = /Mobile/i.test(ua) ? 'Android phone' : 'Android tablet';
  else if (/Windows/i.test(ua)) type = 'Windows PC';
  else if (/Macintosh|Mac OS X/i.test(ua)) type = 'Mac';
  else if (/CrOS/i.test(ua)) type = 'Chromebook';
  else if (/Linux/i.test(ua)) type = 'Linux PC';

  let browser = 'Browser';
  if (/Edg\//.test(ua)) browser = 'Edge';
  else if (/SamsungBrowser/.test(ua)) browser = 'Samsung Internet';
  else if (/OPR\//.test(ua)) browser = 'Opera';
  else if (/Firefox\/|FxiOS/.test(ua)) browser = 'Firefox';
  else if (/CriOS|Chrome\//.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua)) browser = 'Safari';

  return { type, browser, name: `${type} · ${browser}` };
}

/** Friendly messages for device registration / verification result codes. */
export const DEVICE_MESSAGES = {
  ALREADY_REGISTERED: 'A device is already registered for your account. Ask your administrator to approve a replacement.',
  DEVICE_BLOCKED: 'Your registered device is blocked. Please contact your administrator.',
  APPROVAL_REQUIRED: 'Registering a new device needs administrator approval. Please contact your administrator.',
  EMPLOYEE_INACTIVE: 'Your account is deactivated. Please contact your administrator.',
  NO_EMPLOYEE: 'No employee profile is linked to this account.',
  CREDENTIAL_IN_USE: 'This passkey is already registered to another account.',
  DEVICE_NOT_REGISTERED: 'No device is registered for your account yet. Register this device first.',
  DEVICE_NOT_ACTIVE: 'Your registered device is blocked or revoked. Please contact your administrator.',
  INVALID_ACTION: 'Invalid punch action.',
  // Desktop attendance (office Windows desktop) registration
  SYNCED_PASSKEY_NOT_ALLOWED: 'This passkey would sync to other devices (for example Google Password Manager), so it cannot identify one office desktop. Register again and, when asked where to save the passkey, choose “Windows Hello” / “This Windows device”.',
  DESKTOP_DEVICE_REQUIRED: 'Desktop attendance must be registered from your office Windows desktop, not from a phone or tablet.',
  DESKTOP_AUTHENTICATOR_REQUIRED: 'Use this desktop’s own Windows Hello (PIN, fingerprint or face) — not a phone or a security key.',
};
