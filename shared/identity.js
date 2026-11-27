// Shared by the browser app and the server API (/api). No secrets here.

export const EMPLOYEE_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{1,19}$/;
export const DEFAULT_EMPLOYEE_EMAIL_DOMAIN = 'pq-attendance.local';
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 72; // bcrypt limit used by Supabase Auth

export function normalizeEmployeeCode(value) {
  return String(value ?? '').trim().toUpperCase();
}

export function isValidEmployeeCode(value) {
  return EMPLOYEE_CODE_PATTERN.test(normalizeEmployeeCode(value));
}

/** Internal Supabase Auth login address for an Employee ID. */
export function employeeLoginEmail(code, domain) {
  const d = String(domain || DEFAULT_EMPLOYEE_EMAIL_DOMAIN).trim().toLowerCase().replace(/^@/, '');
  return `${normalizeEmployeeCode(code).toLowerCase()}@${d}`;
}

/** Returns an error message, or null when the password is acceptable. */
export function passwordProblem(password) {
  if (typeof password !== 'string' || password.length === 0) return 'Password is required.';
  if (password.length < PASSWORD_MIN_LENGTH) return `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_LENGTH) return `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`;
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return 'Password must contain at least one letter and one number.';
  if (/^\s|\s$/.test(password)) return 'Password cannot start or end with a space.';
  return null;
}

/** Cryptographically random password that always satisfies passwordProblem(). */
export function generatePassword(length = 12) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$%&*';
  const all = upper + lower + digits + symbols;
  // Unbiased random integer in [0, max) using rejection sampling.
  const randomInt = (max) => {
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / max) * max;
    do { globalThis.crypto.getRandomValues(buf); } while (buf[0] >= limit);
    return buf[0] % max;
  };
  const pick = (set) => set[randomInt(set.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < Math.max(length, PASSWORD_MIN_LENGTH)) chars.push(pick(all));
  // Fisher–Yates shuffle with crypto randomness
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
