/** Turns any thrown value (Supabase, fetch, geolocation, Error) into a readable message. */
export function errorMessage(err, fallback = 'Something went wrong. Please try again.') {
  if (!err) return fallback;
  if (typeof err === 'string') return err;

  const raw = String(err.message || err.error_description || err.error || '').trim();

  if (/failed to fetch|networkerror|load failed|network request failed/i.test(raw)) {
    return 'Network error. Check your internet connection and try again.';
  }
  if (/invalid login credentials/i.test(raw)) return 'Incorrect ID or password.';
  if (/user is banned/i.test(raw)) return 'This account has been deactivated. Please contact the administrator.';
  if (/email not confirmed/i.test(raw)) return 'This account is not activated yet. Please contact the administrator.';
  if (/rate limit|too many requests/i.test(raw)) return 'Too many attempts. Please wait a minute and try again.';
  if (/jwt expired|invalid jwt|refresh token/i.test(raw)) return 'Your session has expired. Please log in again.';
  if (/permission denied|row-level security/i.test(raw)) return 'You do not have permission to perform this action.';

  return raw || fallback;
}
