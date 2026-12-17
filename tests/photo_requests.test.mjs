// Photo attendance fallback: when the camera opens, what is sent, how a face
// is judged "too close", and how pending requests affect the punch button.
//   node tests/photo_requests.test.mjs
import { GeoError } from '../src/lib/geo.js';
import {
  actionLabel, base64Bytes, faceFraming, failureReasonLabel, fallbackReasonForGeoError, fallbackReasonForReading,
  fallbackReasonForServer, FAILURE_REASONS, GPS_FAILURE_MESSAGE, gpsCheck, gpsEvidence, jpegBase64, meanBrightness,
  MIN_BRIGHTNESS, photoRequestState, requestStatus, TOO_CLOSE_MESSAGE,
} from '../src/lib/photoAttendance.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label, extra !== undefined ? JSON.stringify(extra) : ''); }
};

console.log('Exact texts required by the specification');
ok(GPS_FAILURE_MESSAGE === 'GPS verification failed. Please capture a live photo with your office surroundings visible.', 'GPS failure message');
ok(TOO_CLOSE_MESSAGE === 'Please move your phone slightly away so your surroundings are visible.', 'too-close message');
ok(requestStatus('pending').label === 'Pending Approval' && requestStatus('approved').label === 'Approved' && requestStatus('rejected').label === 'Rejected', 'status labels Pending Approval / Approved / Rejected');

console.log('\nWhen the camera opens (GPS failure) — and when it must not');
for (const code of ['PERMISSION_DENIED', 'POSITION_UNAVAILABLE', 'TIMEOUT', 'UNSUPPORTED', 'INSECURE', 'UNKNOWN']) {
  ok(Boolean(fallbackReasonForGeoError(new GeoError(code, 'x').code)), `location error ${code} → camera`);
}
for (const code of ['APPROXIMATE', 'WEAK_GPS', 'OLD_READING', 'NO_READING']) {
  ok(Boolean(fallbackReasonForReading(code)), `reading check ${code} → camera`);
}
for (const code of ['LOW_ACCURACY', 'STALE_LOCATION', 'INVALID_COORDINATES', 'INVALID_ACCURACY']) {
  ok(Boolean(fallbackReasonForServer(code)), `server ${code} → camera`);
}
for (const code of ['OUTSIDE_RADIUS', 'SUCCESS', 'ALREADY_PUNCHED_IN', 'ALREADY_PUNCHED_OUT', 'NOT_PUNCHED_IN', 'PUNCH_OUT_TOO_SOON', 'TOO_MANY_ATTEMPTS', 'EMPLOYEE_INACTIVE', 'NOT_AUTHENTICATED', undefined]) {
  ok(fallbackReasonForServer(code) === null, `server ${code ?? '(network error)'} → no camera`);
}
ok(fallbackReasonForGeoError(undefined) === null && fallbackReasonForGeoError('PGRST202') === null, 'non-location errors → no camera');
const allReasons = [
  ...['PERMISSION_DENIED', 'POSITION_UNAVAILABLE', 'TIMEOUT', 'UNSUPPORTED', 'UNKNOWN'].map(fallbackReasonForGeoError),
  ...['APPROXIMATE', 'WEAK_GPS', 'OLD_READING', 'NO_READING'].map(fallbackReasonForReading),
  ...['LOW_ACCURACY', 'STALE_LOCATION', 'INVALID_COORDINATES'].map(fallbackReasonForServer), 'PUNCH_IN_PENDING',
];
ok(allReasons.every((c) => /^[A-Z_]{2,40}$/.test(c) && FAILURE_REASONS[c]), 'every reason code is accepted by the server check and has a label', allReasons);
ok(failureReasonLabel('APPROXIMATE_LOCATION') === 'Approximate location only' && failureReasonLabel('SOMETHING_NEW') === 'something new', 'reason labels (with fallback)');

console.log('\nGPS evidence sent with the request');
const snap = (accuracy, extra = {}) => ({ latitude: 19.12, longitude: 72.87, accuracy, timestamp: 1700000000000, ...extra });
let ev = gpsEvidence({ verified: { chosen: snap(2000) } });
ok(ev.accuracy === 2000 && ev.latitude === 19.12 && ev.timestamp === 1700000000000, 'approximate punch reading is sent as it was (±2000 m)');
ev = gpsEvidence({ error: { readings: [snap(900), snap(60), snap(300)] } });
ok(ev.accuracy === 60, 'after a timeout: the most accurate reading collected', ev);
ev = gpsEvidence({ error: { code: 'PERMISSION_DENIED', readings: [] }, position: { coords: { latitude: 1, longitude: 2, accuracy: 30 }, timestamp: 5 } });
ok(ev.latitude === 1 && ev.accuracy === 30 && ev.timestamp === 5, 'no punch reading: the live tracking position');
ok(gpsEvidence({ error: { readings: [] } }) === null && gpsEvidence() === null, 'no location at all → null (sent as "no location")');
ok(gpsEvidence({ verified: { chosen: { latitude: NaN, longitude: 1, accuracy: 5 } } }) === null, 'invalid coordinates are not sent');

console.log('\nFace framing (guidance only)');
const W = 720, H = 1280;
let f = faceFraming([{ box: { x: 250, y: 300, width: 220, height: 300 }, score: 0.9 }], W, H);
ok(f.status === 'ok' && f.faces === 1 && f.heightRatio === 0.23, 'arm’s-length selfie (face 23% of the height) → OK', f);
f = faceFraming([{ box: { x: 100, y: 200, width: 500, height: 640 }, score: 0.95 }], W, H);
ok(f.status === 'too_close', 'face 50% of the height → too close', f);
f = faceFraming([{ box: { x: 0, y: 0, width: 600, height: 500 }, score: 0.95 }], W, H);
ok(f.status === 'too_close', 'face 83% of the width (landscape-ish crop) → too close', f);
f = faceFraming([{ box: { x: 0, y: 0, width: 80, height: 100 }, score: 0.6 }, { box: { x: 300, y: 300, width: 420, height: 700 }, score: 0.9 }], W, H);
ok(f.status === 'too_close' && f.faces === 2, 'several faces: the largest decides', f);
ok(faceFraming([], W, H).status === 'none' && faceFraming(null, W, H).status === 'none', 'no face → none');
ok(faceFraming([{ box: { x: 0, y: 0, width: 100, height: 100 } }], 0, 0).status === 'none', 'frame not ready → none');

console.log('\nPhoto checks');
ok(meanBrightness(new Uint8ClampedArray(4 * 1000)) === 0, 'black frame → brightness 0');
ok(Math.round(meanBrightness(new Uint8ClampedArray(4 * 1000).fill(255))) === 255, 'white frame → 255');
ok(meanBrightness(new Uint8ClampedArray(4 * 1000).fill(10)) < MIN_BRIGHTNESS, 'covered camera is refused before saving');
ok(jpegBase64('data:image/jpeg;base64,/9j/4AAQ') === '/9j/4AAQ', 'JPEG data URL → base64');
ok(jpegBase64('data:image/png;base64,iVBORw0') === null && jpegBase64(null) === null, 'non-JPEG → refused');
const b = Buffer.alloc(3001, 7).toString('base64');
ok(base64Bytes(b) === 3001 && base64Bytes(Buffer.alloc(3000).toString('base64')) === 3000 && base64Bytes(null) === 0, 'decoded size from base64');

console.log('\nPending requests and the punch button');
const today = '2026-12-18';
const req = (action, status, date = today) => ({ id: `${action}-${status}-${date}`, action, status, attendance_date: date, requested_at: `${date}T04:40:00Z` });
let s = photoRequestState(null, [req('in', 'pending')], today);
ok(s.awaitingIn && !s.awaitingOut && s.pendingIn, 'Punch In pending → waiting for approval (button becomes Punch Out via photo)');
s = photoRequestState(null, [req('in', 'pending'), req('out', 'pending')], today);
ok(s.awaitingIn && s.awaitingOut, 'both pending → "Awaiting approval", button disabled');
s = photoRequestState({ punch_in_at: `${today}T04:40:00Z` }, [req('in', 'approved')], today);
ok(!s.awaitingIn && !s.awaitingOut, 'approved → normal day (attendance row exists)');
s = photoRequestState(null, [req('in', 'rejected')], today);
ok(!s.awaitingIn && !s.pendingIn, 'rejected → can punch / request again');
s = photoRequestState(null, [req('in', 'pending', '2026-12-17')], today);
ok(!s.awaitingIn, 'yesterday’s pending request does not block today');
s = photoRequestState({ punch_in_at: `${today}T04:40:00Z` }, [req('out', 'pending')], today);
ok(s.awaitingOut && !s.awaitingIn, 'GPS punch in + photo punch out pending');
ok(actionLabel('in') === 'Punch In' && actionLabel('out') === 'Punch Out', 'action labels');
ok(gpsCheck('INSIDE').tone === 'green' && gpsCheck('APPROXIMATE').tone === 'red' && gpsCheck('XYZ').label === 'XYZ', 'server GPS check labels');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
