/**
 * Photo attendance request: the fallback when a punch cannot be verified by GPS.
 *
 * The employee takes a live photo with the front camera; it is sent to the
 * server as a PENDING request (submit_attendance_request) and attendance is
 * written only if an administrator approves it. A photo never proves, on its
 * own, that someone was at the office: the GPS evidence available at that
 * moment is sent with it and the administrator decides.
 *
 * Pure helpers only (no React, no browser APIs) so they can be unit tested.
 */

export const GPS_FAILURE_MESSAGE = 'GPS verification failed. Please capture a live photo with your office surroundings visible.';
export const PENDING_IN_MESSAGE = 'Your Punch In is still waiting for administrator approval. Please capture a live photo with your office surroundings visible.';
export const TOO_CLOSE_MESSAGE = 'Please move your phone slightly away so your surroundings are visible.';

/** Why GPS verification failed (stored with the request; shown to the administrator). */
export const FAILURE_REASONS = {
  LOCATION_PERMISSION_DENIED: 'Location permission denied',
  LOCATION_UNAVAILABLE: 'Location unavailable (Location / GPS off)',
  GPS_TIMEOUT: 'No GPS signal (timed out)',
  LOCATION_UNSUPPORTED: 'Location not supported by this browser',
  LOCATION_ERROR: 'Location error',
  APPROXIMATE_LOCATION: 'Approximate location only',
  WEAK_GPS: 'GPS accuracy too low',
  OLD_LOCATION: 'Only an old location reading',
  NO_LOCATION: 'No location reading',
  SERVER_LOW_ACCURACY: 'Server: GPS accuracy too low',
  SERVER_STALE_LOCATION: 'Server: location reading too old',
  SERVER_INVALID_LOCATION: 'Server: invalid location reading',
  PUNCH_IN_PENDING: 'Punch In still waiting for approval',
};

export const failureReasonLabel = (code) => FAILURE_REASONS[code] ?? String(code ?? '').replace(/_/g, ' ').toLowerCase();

/** Location errors (GeoError codes) that mean "GPS could not be detected". */
const GEO_ERROR_REASONS = {
  PERMISSION_DENIED: 'LOCATION_PERMISSION_DENIED',
  POSITION_UNAVAILABLE: 'LOCATION_UNAVAILABLE',
  TIMEOUT: 'GPS_TIMEOUT',
  UNSUPPORTED: 'LOCATION_UNSUPPORTED',
  INSECURE: 'LOCATION_UNSUPPORTED',
  UNKNOWN: 'LOCATION_ERROR',
};
export const fallbackReasonForGeoError = (code) => GEO_ERROR_REASONS[code] ?? null;

/** The phone's own reading check (readingVerdict) failed: accuracy or freshness not enough. */
const READING_REASONS = {
  APPROXIMATE: 'APPROXIMATE_LOCATION',
  WEAK_GPS: 'WEAK_GPS',
  OLD_READING: 'OLD_LOCATION',
  NO_READING: 'NO_LOCATION',
};
export const fallbackReasonForReading = (code) => READING_REASONS[code] ?? null;

/**
 * record_punch refused the reading because the geofence check could not be
 * completed reliably. OUTSIDE_RADIUS is NOT a GPS failure: an accurate reading
 * outside the office is a real answer, so it never opens the photo fallback.
 */
const SERVER_REASONS = {
  LOW_ACCURACY: 'SERVER_LOW_ACCURACY',
  STALE_LOCATION: 'SERVER_STALE_LOCATION',
  INVALID_COORDINATES: 'SERVER_INVALID_LOCATION',
  INVALID_ACCURACY: 'SERVER_INVALID_LOCATION',
};
export const fallbackReasonForServer = (code) => SERVER_REASONS[code] ?? null;

/**
 * Best GPS evidence available when verification failed: the punch's chosen
 * reading, else the most accurate reading collected before an error, else the
 * live tracking position. Null when the phone gave no location at all.
 */
export function gpsEvidence({ verified = null, error = null, position = null } = {}) {
  const fromSnapshot = (s) => (s && Number.isFinite(s.latitude) && Number.isFinite(s.longitude)
    ? { latitude: s.latitude, longitude: s.longitude, accuracy: Number.isFinite(s.accuracy) ? s.accuracy : null, timestamp: s.timestamp ?? null }
    : null);
  if (verified?.chosen) return fromSnapshot(verified.chosen);
  const readings = Array.isArray(error?.readings) ? error.readings : [];
  if (readings.length) {
    const best = [...readings].sort((a, b) => (a.accuracy ?? Infinity) - (b.accuracy ?? Infinity))[0];
    const e = fromSnapshot(best);
    if (e) return e;
  }
  if (position?.coords) {
    return fromSnapshot({ ...position.coords, timestamp: position.timestamp });
  }
  return null;
}

// ── Face framing (guidance only; the administrator judges the photo) ─────────
/** Face taller / wider than this share of the frame = too close to see the surroundings. */
export const FACE_MAX_HEIGHT_RATIO = 0.45;
export const FACE_MAX_WIDTH_RATIO = 0.55;

/**
 * faces: [{ box: { x, y, width, height }, score }] in frame pixels.
 * status: none | too_close | ok   (several faces: the largest decides)
 */
export function faceFraming(faces, frameWidth, frameHeight) {
  const list = Array.isArray(faces) ? faces.filter((f) => f?.box?.width > 0 && f?.box?.height > 0) : [];
  if (!list.length || !(frameWidth > 0) || !(frameHeight > 0)) return { status: 'none', faces: 0 };
  const largest = list.reduce((a, b) => (b.box.width * b.box.height > a.box.width * a.box.height ? b : a));
  const heightRatio = largest.box.height / frameHeight;
  const widthRatio = largest.box.width / frameWidth;
  const tooClose = heightRatio > FACE_MAX_HEIGHT_RATIO || widthRatio > FACE_MAX_WIDTH_RATIO;
  return {
    status: tooClose ? 'too_close' : 'ok',
    faces: list.length,
    heightRatio: Math.round(heightRatio * 100) / 100,
    widthRatio: Math.round(widthRatio * 100) / 100,
    score: Math.round((largest.score ?? 0) * 100) / 100,
  };
}

/** Mean brightness (0–255) of RGBA pixel data; a covered / dark camera is close to 0. */
export function meanBrightness(data, step = 16) {
  if (!data?.length) return 0;
  let sum = 0;
  let n = 0;
  for (let i = 0; i + 2 < data.length; i += 4 * step) {
    sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    n++;
  }
  return n ? sum / n : 0;
}
export const MIN_BRIGHTNESS = 18;

/** "data:image/jpeg;base64,AAAA" → "AAAA" (null when it is not a JPEG data URL). */
export function jpegBase64(dataUrl) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? ''));
  return m ? m[1] : null;
}
/** Decoded size in bytes of a base64 string. */
export const base64Bytes = (b64) => (b64 ? Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0) : 0);
/** Server limits (attendance_request_photos): keep in step with the migration. */
export const PHOTO_MIN_BYTES = 2000;
export const PHOTO_MAX_BYTES = 1500000;

// ── Request status ──────────────────────────────────────────────────────────
export const REQUEST_STATUS = {
  pending: { label: 'Pending Approval', tone: 'amber' },
  approved: { label: 'Approved', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'red' },
};
export const requestStatus = (status) => REQUEST_STATUS[status] ?? { label: String(status ?? '—'), tone: 'slate' };
export const actionLabel = (action) => (action === 'out' ? 'Punch Out' : 'Punch In');

/** Server's re-check of the GPS evidence sent with a request. */
export const GPS_CHECK = {
  NONE: { label: 'No location', tone: 'red', hint: 'The phone gave no location at all.' },
  APPROXIMATE: { label: 'Approximate only', tone: 'red', hint: 'Approximate (±1 km or worse): cannot tell where the phone was.' },
  LOW_ACCURACY: { label: 'Weak GPS', tone: 'amber', hint: 'Accuracy worse than the office limit.' },
  STALE: { label: 'Old reading', tone: 'amber', hint: 'The reading was older than the allowed age.' },
  INSIDE: { label: 'Inside office radius', tone: 'green', hint: 'Reading was inside the office radius.' },
  OUTSIDE: { label: 'Outside office radius', tone: 'red', hint: 'Reading was outside the office radius.' },
};
export const gpsCheck = (code) => GPS_CHECK[code] ?? { label: String(code ?? '—'), tone: 'slate', hint: '' };

/**
 * Today's photo requests as they affect the punch button.
 *  awaitingIn:  no Punch In recorded yet, a Punch In request is pending
 *  awaitingOut: no Punch Out recorded yet, a Punch Out request is pending
 */
export function photoRequestState(record, requests, dateKey) {
  const today = (requests ?? []).filter((r) => r.attendance_date === dateKey);
  const pendingIn = today.find((r) => r.action === 'in' && r.status === 'pending') ?? null;
  const pendingOut = today.find((r) => r.action === 'out' && r.status === 'pending') ?? null;
  return {
    pendingIn,
    pendingOut,
    awaitingIn: !record?.punch_in_at && Boolean(pendingIn),
    awaitingOut: !record?.punch_out_at && Boolean(pendingOut),
  };
}
