// Browser geolocation helpers. Distances shown in the UI are informational:
// the database (record_punch) recomputes and enforces the geofence itself.

const EARTH_RADIUS_M = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

export function distanceMeters(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Initial bearing from point 1 to point 2, degrees clockwise from north. */
export function bearingDegrees(lat1, lon1, lat2, lon2) {
  const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function formatDistance(m) {
  if (m === null || m === undefined || Number.isNaN(Number(m))) return '—';
  const v = Number(m);
  if (v < 1000) return `${Math.round(v)} m`;
  return `${(v / 1000).toFixed(v < 10000 ? 2 : 1)} km`;
}

export function mapsUrl(lat, lng) {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`;
}

// ── Accuracy ────────────────────────────────────────────────────────────────

/**
 * At or above this the browser is only getting an approximate position:
 * Android "Approximate location" (reported as ±2000 m, snapped to a ~2 km grid
 * and refreshed only every few minutes), iPhone "Precise Location" switched off,
 * or Wi-Fi / cell-tower positioning without GPS. A distance computed from such a
 * reading is meaningless for a 300 m geofence.
 */
export const APPROXIMATE_ACCURACY_M = 1000;

/** A reading older than this when it arrives is treated as cached, not fresh. */
export const FRESH_MAX_AGE_MS = 15000;

/** Diagnostic accuracy bands (guidance only; the server enforces max_accuracy_m). */
export function accuracyBand(accuracy) {
  const a = Number(accuracy);
  if (accuracy == null || !Number.isFinite(a) || a <= 0) return { key: 'unknown', label: 'Unknown', tone: 'slate' };
  if (a <= 20) return { key: 'excellent', label: 'Excellent', tone: 'green' };
  if (a <= 50) return { key: 'good', label: 'Good', tone: 'green' };
  if (a <= 100) return { key: 'moderate', label: 'Moderate', tone: 'amber' };
  if (a < APPROXIMATE_ACCURACY_M) return { key: 'poor', label: 'Poor', tone: 'red' };
  return { key: 'approximate', label: 'Poor · approximate', tone: 'red' };
}

export const isApproximate = (accuracy) => Number(accuracy) >= APPROXIMATE_ACCURACY_M;

/**
 * Android's "Approximate location" permission always reports at least this
 * accuracy: the OS snaps the position to a ~2 km grid, so the same point repeats
 * for hours or days. Chrome passes it on to websites unchanged.
 */
export const ANDROID_APPROXIMATE_M = 2000;

/**
 * Why a reading is too rough for the geofence (null when it is not):
 * - 'permission': the browser app may use only an approximate location
 *   (Android ±2000 m grid, iPhone "Precise Location" off). Google Maps can
 *   still be right because it has its own location permission;
 * - 'network': an Android Wi-Fi / mobile-tower estimate without GPS (±1–2 km);
 * - 'computer': a desktop / laptop browser (Wi-Fi or IP based).
 * A website cannot switch a phone to precise location; it can only tell which
 * of these it received and show the right fix.
 */
export function approximateCause(accuracy, os) {
  if (!isApproximate(accuracy)) return null;
  if (os === 'desktop') return 'computer';
  if (os === 'android' && Number(accuracy) < ANDROID_APPROXIMATE_M) return 'network';
  return 'permission';
}

// ── Errors ──────────────────────────────────────────────────────────────────

export class GeoError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function geoErrorFromPosition(err) {
  switch (err?.code) {
    case 1:
      return new GeoError('PERMISSION_DENIED',
        'Location permission was denied. Allow location access for this website in your browser settings, then reload the page.');
    case 2:
      return new GeoError('POSITION_UNAVAILABLE',
        'Your phone could not provide a location. Turn on Location / GPS on your device, then try again.');
    case 3:
      return new GeoError('TIMEOUT', 'No GPS signal yet. Move to an open area or near a window and try again.');
    default:
      return new GeoError('UNKNOWN', err?.message || 'Could not get your location.');
  }
}

export function geolocationSupport() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    return new GeoError('UNSUPPORTED', 'This browser does not support location services. Use a recent Chrome, Safari, Edge or Firefox.');
  }
  if (!window.isSecureContext) {
    return new GeoError('INSECURE', 'Location requires a secure (HTTPS) connection. Open the app using its https:// address.');
  }
  return null;
}

// ── Readings ────────────────────────────────────────────────────────────────

/**
 * Plain copy of a GeolocationPosition. The browser object keeps its values on
 * prototype getters, so spreading or JSON-encoding it can silently lose them.
 */
export function snapshotPosition(pos, source = 'watch', receivedAt = Date.now()) {
  const c = pos.coords;
  return {
    latitude: c.latitude,
    longitude: c.longitude,
    accuracy: c.accuracy,
    altitude: c.altitude ?? null,
    speed: c.speed ?? null,
    timestamp: pos.timestamp,
    receivedAt,
    ageMs: receivedAt - pos.timestamp,
    source,
  };
}

/** Rebuilds a GeolocationPosition-shaped object from a snapshot. */
export function positionFromSnapshot(s) {
  return {
    coords: { latitude: s.latitude, longitude: s.longitude, accuracy: s.accuracy, altitude: s.altitude, speed: s.speed },
    timestamp: s.timestamp,
    receivedAt: s.receivedAt,
  };
}

const isFresh = (r, freshMaxAgeMs) => r.ageMs <= freshMaxAgeMs;

/** Two readings agree when they are no farther apart than their combined uncertainty (+ a small margin). */
export function readingsAgree(a, b, marginM = 10) {
  return distanceMeters(a.latitude, a.longitude, b.latitude, b.longitude) <= a.accuracy + b.accuracy + marginM;
}

/**
 * Picks the reading to submit from everything collected, and describes how
 * trustworthy it is. Readings are never averaged: an average of a good fix and
 * a bad one is simply a wrong position.
 */
export function chooseReading(readings, { maxAccuracy = 50, freshMaxAgeMs = FRESH_MAX_AGE_MS } = {}) {
  if (!readings.length) return null;
  const fresh = readings.filter((r) => isFresh(r, freshMaxAgeMs));
  // Cached readings are a last resort, used only when nothing fresh arrived.
  const pool = fresh.length ? fresh : readings;
  const good = pool.filter((r) => r.accuracy <= maxAccuracy);
  const ranked = [...(good.length ? good : pool)].sort((a, b) => a.accuracy - b.accuracy || b.timestamp - a.timestamp);
  const chosen = ranked[0];

  // Stability: do the other usable readings agree with the chosen one?
  const others = good.filter((r) => r !== chosen);
  let spreadM = 0;
  let unstable = false;
  for (const r of others) {
    spreadM = Math.max(spreadM, distanceMeters(chosen.latitude, chosen.longitude, r.latitude, r.longitude));
    if (!readingsAgree(chosen, r)) unstable = true;
  }

  return {
    chosen,
    readingCount: readings.length,
    freshCount: fresh.length,
    goodCount: good.length,
    cached: !isFresh(chosen, freshMaxAgeMs),
    approximate: pool.every((r) => isApproximate(r.accuracy)),
    unstable,
    spreadM: Math.round(spreadM),
    quality: accuracyBand(chosen.accuracy).key,
  };
}

/**
 * Picks the reading to display from the recent live readings: the most
 * accurate one, unless the newest is about as accurate (then the newest, so
 * movement still shows). Phones mix Wi-Fi estimates (±30–65 m, often tens of
 * metres off) with GPS fixes (±5–15 m); showing only the latest would make the
 * position jump to the rough estimate.
 */
export function bestRecentReading(recent) {
  if (!recent.length) return null;
  const newest = recent[recent.length - 1];
  const best = recent.reduce((a, b) => (b.accuracy <= a.accuracy ? b : a));
  return newest.accuracy <= best.accuracy * 1.25 + 3 ? newest : best;
}

/** Options for every location request: real GPS, never a cached position, 30 s per request. */
export const GEO_REQUEST = Object.freeze({ enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });

/**
 * Heuristic signs of a mocked / manipulated location in the readings of one
 * attempt. Informational only (shown to admins): a browser cannot reliably
 * detect every spoofing method, and the server never trusts these values.
 */
export function suspicionFlags(readings, { office = null, freshMaxAgeMs = FRESH_MAX_AGE_MS } = {}) {
  const flags = new Set();
  if (readings.some((r) => r.accuracy > 0 && r.accuracy < 1)) flags.add('unrealistic_accuracy');
  if (office && readings.some((r) => r.latitude === office.latitude && r.longitude === office.longitude)) flags.add('exact_office_coordinates');
  if (readings.some((r) => r.ageMs < -5000)) flags.add('future_timestamp');
  // Real GPS jitters slightly between fixes; mock-location apps often repeat one exact fix.
  const precise = readings.filter((r) => isFresh(r, freshMaxAgeMs) && r.accuracy < 100);
  if (precise.length >= 4 && precise.every((r) => r.latitude === precise[0].latitude
    && r.longitude === precise[0].longitude && r.accuracy === precise[0].accuracy)) flags.add('identical_readings');
  // A precise fix that jumps faster than a car within seconds.
  const sorted = [...precise].sort((a, b) => a.timestamp - b.timestamp);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1], b = sorted[i];
    const d = distanceMeters(a.latitude, a.longitude, b.latitude, b.longitude);
    const dt = Math.max(1, (b.timestamp - a.timestamp) / 1000);
    if (d > 200 + a.accuracy + b.accuracy && d / dt > 70) { flags.add('impossible_jump'); break; }
  }
  return [...flags];
}

/**
 * Collects several fresh, high-accuracy readings for a punch and returns the
 * most reliable one together with diagnostics. It never trusts a single reading:
 *
 * - every request uses GEO_REQUEST (enableHighAccuracy, maximumAge 0, 30 s);
 *   getCurrentPosition and watchPosition run together to get improving fixes;
 * - readings that arrive already old (OS cache, Android approximate location)
 *   are kept for diagnostics but not preferred;
 * - aims for a real GPS fix (`targetAccuracy`, default ±20 m): finishes as soon
 *   as `minReadings` precise readings agree, or `settleMs` after a single
 *   precise reading (a phone standing still may emit one fix only);
 * - phones first report a Wi-Fi / cell estimate (often ±30–65 m and tens of
 *   metres off, especially indoors). Such a "usable" but imprecise reading is
 *   accepted only if no precise fix arrives within `preciseWaitMs`;
 * - while there is no precise reading it re-requests a fix every
 *   `retryEveryMs` (automatic retry), up to `maxWaitMs` in total;
 * - stops early when the browser offers only an approximate location
 *   (`approximateGiveUpMs`) or location services stay unavailable
 *   (`unavailableGiveUpMs`) — waiting longer would not help;
 * - permission denied stops immediately; all watches are cleared at the end.
 *
 * `onProgress({ phase: 'detecting' | 'improving', readingCount, best, elapsedMs })`
 * reports real progress. Resolves `{ position, readings, flags, ...chooseReading() }`.
 * The server re-checks accuracy, reading age and distance itself.
 */
export function acquireVerifiedPosition({
  targetAccuracy = 20,
  maxAccuracy = 50,
  maxWaitMs = 30000,
  minReadings = 2,
  settleMs = 3000,
  preciseWaitMs = 15000,
  retryEveryMs = 5000,
  approximateGiveUpMs = 10000,
  unavailableGiveUpMs = 8000,
  freshMaxAgeMs = FRESH_MAX_AGE_MS,
  office = null,
  onProgress = null,
  seed = null,
  // Injected only by tests; the browser API (with its HTTPS check) is used otherwise.
  geolocation = null,
  requestOptions = GEO_REQUEST,
  now = () => Date.now(),
} = {}) {
  if (!geolocation) {
    const unsupported = geolocationSupport();
    if (unsupported) return Promise.reject(unsupported);
    geolocation = navigator.geolocation;
  }

  const startedAt = now();
  const readings = [];
  const elapsed = () => now() - startedAt;

  return new Promise((resolve, reject) => {
    let done = false;
    let watchId = null;
    let settleTimer = null;
    let lastError = null;
    let unavailableErrors = 0;
    const timers = [];

    const cleanup = () => {
      timers.forEach((t) => { clearTimeout(t); clearInterval(t); });
      clearTimeout(settleTimer);
      if (watchId !== null) geolocation.clearWatch(watchId);
    };

    const fail = (err) => {
      done = true;
      cleanup();
      err.readings = readings;
      err.elapsedMs = elapsed();
      reject(err);
    };

    const finish = () => {
      if (done) return;
      const verdict = chooseReading(readings, { maxAccuracy, freshMaxAgeMs });
      if (!verdict) {
        fail(geoErrorFromPosition(lastError ?? { code: 3 }));
        return;
      }
      done = true;
      cleanup();
      resolve({
        position: positionFromSnapshot(verdict.chosen),
        readings,
        flags: suspicionFlags(readings, { office, freshMaxAgeMs }),
        startedAt,
        elapsedMs: elapsed(),
        ...verdict,
      });
    };

    const report = () => {
      if (!onProgress || done) return;
      const v = chooseReading(readings, { maxAccuracy, freshMaxAgeMs });
      try {
        onProgress({ phase: readings.length ? 'improving' : 'detecting', readingCount: readings.length, best: v?.chosen ?? null, elapsedMs: elapsed() });
      } catch { /* a UI error must not break acquisition */ }
    };

    const hasUsable = () => readings.some((r) => isFresh(r, freshMaxAgeMs) && r.accuracy <= maxAccuracy);
    const hasPrecise = () => readings.some((r) => isFresh(r, freshMaxAgeMs) && r.accuracy <= Math.min(targetAccuracy, maxAccuracy));

    // Android "Approximate location" / iPhone "Precise Location" off: only ±1 km+
    // readings that are stale or frozen. A precise fix will not come, so stop.
    const onlyApproximate = () => readings.length > 0
      && readings.every((r) => isApproximate(r.accuracy))
      && (!readings.some((r) => isFresh(r, freshMaxAgeMs))
        || (readings.length >= 2 && readings.every((r) => r.latitude === readings[0].latitude && r.longitude === readings[0].longitude)));

    const add = (reading) => {
      if (done) return;
      // getCurrentPosition and watchPosition often deliver the same fix: count it once.
      const duplicate = readings.some((r) => r.timestamp === reading.timestamp && r.latitude === reading.latitude
        && r.longitude === reading.longitude && r.accuracy === reading.accuracy);
      if (duplicate) return;
      readings.push(reading);
      if (readings.length > 40) readings.shift();

      const usable = readings.filter((r) => isFresh(r, freshMaxAgeMs) && r.accuracy <= maxAccuracy);
      const precise = usable.filter((r) => r.accuracy <= targetAccuracy);
      if (precise.length >= minReadings) {
        const [a, b] = precise.slice(-2);
        if (readingsAgree(a, b)) { finish(); return; }
      }
      // One precise fix: wait briefly for a confirming one, then accept it.
      if (precise.length && !settleTimer) settleTimer = setTimeout(finish, settleMs);
      // Only Wi-Fi / cell estimates so far: keep waiting for GPS until preciseWaitMs.
      if (!precise.length && usable.length && elapsed() >= preciseWaitMs) { finish(); return; }
      if (elapsed() >= approximateGiveUpMs && onlyApproximate()) { finish(); return; }
      report();
    };

    const onPosition = (source) => (pos) => add(snapshotPosition(pos, source, now()));
    const onError = (err) => {
      if (done) return;
      if (err?.code === 1) {
        fail(geoErrorFromPosition(err)); // permission denied: stop immediately
        return;
      }
      lastError = err; // unavailable / timeout: keep trying until the deadline
      if (err?.code === 2) unavailableErrors += 1;
      if (!readings.length && unavailableErrors >= 2 && elapsed() >= unavailableGiveUpMs) finish();
    };

    timers.push(setTimeout(finish, maxWaitMs));
    timers.push(setTimeout(() => { if (!done && onlyApproximate()) finish(); }, approximateGiveUpMs));
    timers.push(setTimeout(() => { if (!done && !hasPrecise() && hasUsable()) finish(); }, preciseWaitMs));
    timers.push(setInterval(() => {
      if (done) return;
      if (!readings.length && unavailableErrors >= 2 && elapsed() >= unavailableGiveUpMs) { finish(); return; }
      // Automatic retry until there is a precise fix: ask for a brand-new one.
      if (!hasPrecise()) geolocation.getCurrentPosition(onPosition('retry'), onError, requestOptions);
    }, retryEveryMs));

    // Optional extra reading (not used for punches, which always start fresh).
    if (seed?.coords) add(snapshotPosition(seed, 'live', now()));

    report();
    geolocation.getCurrentPosition(onPosition('current'), onError, requestOptions);
    if (!done) watchId = geolocation.watchPosition(onPosition('watch'), onError, requestOptions);
  });
}

/**
 * Client-side check of a verified reading before it is submitted for a punch.
 * Returns null when it may be sent, otherwise why a fresh reading is needed:
 * APPROXIMATE (browser has only approximate location), WEAK_GPS (accuracy worse
 * than the office limit) or OLD_READING (older than the server accepts).
 * The server applies the same rules, plus the geofence, independently.
 */
export function readingVerdict(verified, { maxAccuracy = 50, maxAgeS = 120, nowMs = Date.now() } = {}) {
  if (!verified?.chosen) return 'NO_READING';
  if (verified.approximate) return 'APPROXIMATE';
  if (!(verified.chosen.accuracy > 0) || verified.chosen.accuracy > maxAccuracy) return 'WEAK_GPS';
  if (maxAgeS > 0 && (nowMs - verified.chosen.timestamp) / 1000 > maxAgeS) return 'OLD_READING';
  return null;
}

// ── Live display ────────────────────────────────────────────────────────────

/** A reading delivered this old, or not updated for this long while tracking, is not current. */
export const DISPLAY_STALE_MS = 60000;
/** A real GPS fix; Wi-Fi / cell estimates are usually worse than this. */
export const PRECISE_M = 20;

/**
 * Display state of the live reading on the employee dashboard. Guidance only:
 * a punch always takes new readings, and the server (record_punch) checks
 * accuracy, age and the geofence again. Accuracy is never added to or
 * subtracted from the distance, and an approximate reading is never "inside".
 *
 * key: verified | approximate | slow (no new reading: signal lost) | improving
 *      | low-accuracy | stale (delivered already old) | ready | outside
 */
export function classifyReading({
  position, settings, os = 'android', watching = false, warmingUp = false,
  verified = false, signalLost = false, nowMs = Date.now(),
}) {
  const { latitude, longitude, accuracy } = position.coords;
  // Haversine distance between this reading and the saved office location.
  const distance = distanceMeters(settings.latitude, settings.longitude, latitude, longitude);
  const inside = distance <= settings.radius_m;
  const accurate = accuracy <= settings.max_accuracy_m;
  const approximate = isApproximate(accuracy);
  const receivedAt = position.receivedAt ?? position.timestamp;
  // Already old when the phone delivered it (OS cache, approximate location, sleeping GPS).
  const stale = receivedAt - position.timestamp > DISPLAY_STALE_MS;
  // Tracking is on, the phone reported a timeout / error and sent nothing new for a while.
  const lost = watching && signalLost && nowMs - receivedAt > DISPLAY_STALE_MS;
  let key;
  if (verified) key = 'verified'; // the reading the server accepted for the last punch
  else if (approximate) key = 'approximate'; // ±1 km or worse: the distance means nothing
  else if (lost) key = 'slow';
  else if (!accurate) key = watching && warmingUp ? 'improving' : 'low-accuracy';
  else if (accuracy > PRECISE_M && watching && warmingUp) key = 'improving'; // waiting for a GPS fix
  else if (stale) key = 'stale';
  else key = inside ? 'ready' : 'outside';
  return {
    key, distance, accuracy, inside, accurate, approximate, stale, receivedAt,
    approximateCause: approximateCause(accuracy, os),
    band: accuracyBand(accuracy),
    // Would this reading pass the server's checks right now? (The server decides at punch time.)
    acceptable: key === 'ready',
  };
}

// ── Approximate-location memory ─────────────────────────────────────────────
// A phone with only approximate-location permission sometimes returns no
// reading at all (timeout). When it recently sent a ±2000 m reading, that is
// almost certainly the cause, so the precise-location steps are shown instead
// of "move near a window".
const APPROX_KEY = 'pq_geo_approximate_at';
const APPROX_MEMORY_MS = 7 * 24 * 3600 * 1000;

function storage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // blocked storage (privacy settings)
  }
}

/** Remembers an approximate-permission reading (±2000 m); a precise reading (±100 m or better) clears it. */
export function noteReadingAccuracy(accuracy, now = Date.now()) {
  const s = storage();
  if (!s || !(Number(accuracy) > 0)) return;
  try {
    if (accuracy >= ANDROID_APPROXIMATE_M) s.setItem(APPROX_KEY, String(now));
    else if (accuracy <= 100) s.removeItem(APPROX_KEY);
  } catch { /* storage full / private mode */ }
}

export function approximateSeenRecently(now = Date.now()) {
  const s = storage();
  if (!s) return false;
  try {
    const t = Number(s.getItem(APPROX_KEY));
    return t > 0 && now - t <= APPROX_MEMORY_MS;
  } catch {
    return false;
  }
}

/** Single best position (used by the admin "use my current location" button). */
export function acquirePosition({ targetAccuracy = 20, maxWaitMs = 20000, maxAccuracy = 50 } = {}) {
  return acquireVerifiedPosition({ targetAccuracy, maxAccuracy, maxWaitMs }).then((r) => {
    const pos = r.position;
    pos.verification = r;
    return pos;
  });
}
