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
  return { key: 'approximate', label: 'Approximate', tone: 'red' };
}

export const isApproximate = (accuracy) => Number(accuracy) >= APPROXIMATE_ACCURACY_M;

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
        'Your location is unavailable. Turn on GPS / Location Services on your device and try again.');
    case 3:
      return new GeoError('TIMEOUT', 'Getting your location took too long. Move to an open area or near a window and try again.');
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
 * Collects several high-accuracy readings for a punch and returns the most
 * reliable one together with diagnostics. It does not trust the first reading:
 *
 * - every request uses enableHighAccuracy and maximumAge 0 (no cached fixes);
 * - readings that arrive already old (OS cache, Android approximate location)
 *   are kept for diagnostics but not preferred;
 * - it finishes early only when `minReadings` fresh readings reach
 *   `targetAccuracy` and agree with each other; after the first usable reading
 *   it waits at most `settleMs` for confirmation (some phones emit a single fix
 *   while standing still), and never longer than `maxWaitMs` overall;
 * - approximate readings (±1 km or worse) are reported as such.
 *
 * Resolves `{ position, readings, ...chooseReading() }`. The server still
 * re-checks accuracy, reading age and distance itself.
 */
export function acquireVerifiedPosition({
  targetAccuracy = 20,
  maxAccuracy = 50,
  maxWaitMs = 15000,
  minReadings = 2,
  settleMs = 4000,
  freshMaxAgeMs = FRESH_MAX_AGE_MS,
  seed = null,
  // Injected only by tests; the browser API (with its HTTPS check) is used otherwise.
  geolocation = null,
  now = () => Date.now(),
} = {}) {
  if (!geolocation) {
    const unsupported = geolocationSupport();
    if (unsupported) return Promise.reject(unsupported);
    geolocation = navigator.geolocation;
  }

  const startedAt = now();
  const readings = [];

  return new Promise((resolve, reject) => {
    let done = false;
    let watchId = null;
    let settleTimer = null;
    let lastError = null;

    const cleanup = () => {
      clearTimeout(deadline);
      clearTimeout(settleTimer);
      if (watchId !== null) geolocation.clearWatch(watchId);
    };

    const finish = () => {
      if (done) return;
      done = true;
      cleanup();
      const verdict = chooseReading(readings, { maxAccuracy, freshMaxAgeMs });
      if (!verdict) {
        const err = lastError ? geoErrorFromPosition(lastError) : geoErrorFromPosition({ code: 3 });
        err.readings = readings;
        err.elapsedMs = now() - startedAt;
        reject(err);
        return;
      }
      resolve({ position: positionFromSnapshot(verdict.chosen), readings, startedAt, elapsedMs: now() - startedAt, ...verdict });
    };

    const add = (reading) => {
      if (done) return;
      // getCurrentPosition and watchPosition often deliver the same fix: count it once.
      const duplicate = readings.some((r) => r.timestamp === reading.timestamp && r.latitude === reading.latitude
        && r.longitude === reading.longitude && r.accuracy === reading.accuracy);
      if (duplicate) return;
      readings.push(reading);
      if (readings.length > 40) readings.shift();

      const usable = readings.filter((r) => isFresh(r, freshMaxAgeMs) && r.accuracy <= maxAccuracy);
      if (usable.length && !settleTimer) settleTimer = setTimeout(finish, settleMs);

      const precise = usable.filter((r) => r.accuracy <= targetAccuracy);
      if (precise.length >= minReadings) {
        const [a, b] = precise.slice(-2);
        if (readingsAgree(a, b)) finish();
      }
    };

    const onPosition = (source) => (pos) => add(snapshotPosition(pos, source, now()));
    const onError = (err) => {
      if (done) return;
      if (err?.code === 1) {
        // Permission denied: stop immediately.
        done = true;
        cleanup();
        const e = geoErrorFromPosition(err);
        e.readings = readings;
        e.elapsedMs = now() - startedAt;
        reject(e);
      } else {
        lastError = err; // transient: keep listening until the deadline
      }
    };

    const deadline = setTimeout(finish, maxWaitMs);

    // A recent reading from the page's live watcher counts as one reading
    // (it still has to be confirmed or survive the settle window).
    if (seed?.coords) add(snapshotPosition(seed, 'live', now()));

    const opts = { enableHighAccuracy: true, maximumAge: 0, timeout: maxWaitMs };
    geolocation.getCurrentPosition(onPosition('current'), onError, opts);
    if (!done) watchId = geolocation.watchPosition(onPosition('watch'), onError, opts);
  });
}

/** Single best position (used by the admin "use my current location" button). */
export function acquirePosition({ targetAccuracy = 20, maxWaitMs = 12000, maxAccuracy = 50, seed = null } = {}) {
  return acquireVerifiedPosition({ targetAccuracy, maxAccuracy, maxWaitMs, seed }).then((r) => {
    const pos = r.position;
    pos.verification = r;
    return pos;
  });
}
