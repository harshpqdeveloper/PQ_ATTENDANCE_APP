// Shared by the browser app and the server API: desktop (office network)
// attendance codes and messages. The server's message (with office names) is
// shown when available; these are fallbacks.

export const DESKTOP_MESSAGES = {
  READY: 'Registered desktop and office network verified.',
  NO_EMPLOYEE: 'No employee profile is linked to this account. Please contact your administrator.',
  EMPLOYEE_INACTIVE: 'Your account is deactivated. Please contact your administrator.',
  NOT_DESKTOP_MODE: 'Your account uses mobile GPS attendance. Punch from your registered phone.',
  NO_OFFICE_ASSIGNED: 'You are not assigned to an office yet. Please contact your administrator.',
  OFFICE_INACTIVE: 'Your assigned office is inactive. Please contact your administrator.',
  OFFICE_NETWORK_NOT_CONFIGURED: 'Your office network is not configured yet. Please contact your administrator.',
  DEVICE_NOT_REGISTERED: 'Your device is not registered. Please contact your administrator.',
  DEVICE_NOT_ACTIVE: 'Your registered device is blocked or revoked. Please contact your administrator.',
  DEVICE_NOT_DESKTOP: 'Your registered device is not an office desktop. Please contact your administrator.',
  DEVICE_MISMATCH: 'This is not the desktop registered for your account. Please contact your administrator.',
  DEVICE_VERIFICATION_FAILED: 'This device could not be verified as your registered office desktop. Please try again or contact your administrator.',
  NETWORK_UNVERIFIED: 'Your network could not be verified. Please try again or contact your administrator.',
  UNAUTHORIZED_NETWORK: 'You are connected to an unauthorized office network.',
  NETWORK_INACTIVE: 'This office network is disabled. Please contact your administrator.',
  WRONG_OFFICE: 'Your current network belongs to a different office.',
};

/** Rejections counted as unauthorized punch attempts (mirrors is_security_rejection() in SQL). */
export const SECURITY_REJECTION_CODES = [
  'UNAUTHORIZED_NETWORK', 'WRONG_OFFICE', 'NETWORK_INACTIVE', 'NETWORK_UNVERIFIED',
  'DEVICE_NOT_REGISTERED', 'DEVICE_NOT_ACTIVE', 'DEVICE_NOT_DESKTOP', 'DEVICE_MISMATCH',
  'DEVICE_VERIFICATION_FAILED', 'DEVICE_VERIFICATION_REQUIRED', 'DESKTOP_MODE_REQUIRED',
];

/** Codes caused by the network the request came from (a retry may succeed on the office network). */
export const NETWORK_CODES = ['NETWORK_UNVERIFIED', 'UNAUTHORIZED_NETWORK', 'NETWORK_INACTIVE', 'WRONG_OFFICE'];

/** "203.0.113.10/32" → "203.0.113.10"; networks keep their prefix. */
export function formatNetwork(cidr) {
  const s = String(cidr ?? '');
  return s.replace(/\/32$/, s.includes(':') ? '/32' : '').replace(/\/128$/, '');
}

/**
 * What to suggest as the office network for a detected address: an IPv4
 * address as-is; for IPv6 the /64 prefix (the interface part of IPv6
 * addresses changes regularly, the office prefix does not).
 */
export function suggestedNetwork(ip) {
  const s = String(ip ?? '').trim().toLowerCase();
  if (!s.includes(':')) return s;
  if (s.includes('.')) return s; // IPv4-embedded forms: leave as-is
  const [head, tail = ''] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = s.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return s;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}
