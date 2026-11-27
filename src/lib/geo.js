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
  if (typeof window === 'undefined' || !('geolocation' in navigator)) {
    return new GeoError('UNSUPPORTED', 'This browser does not support location services. Use a recent Chrome, Safari, Edge or Firefox.');
  }
  if (!window.isSecureContext) {
    return new GeoError('INSECURE', 'Location requires a secure (HTTPS) connection. Open the app using its https:// address.');
  }
  return null;
}

/**
 * Gets the best available high-accuracy reading for a punch.
 *
 * - `seed`: the latest reading from the page's live watcher. If it is recent
 *   (≤ `seedMaxAgeMs`) and accurate enough it is used immediately — devices
 *   often do not emit a new fix while stationary.
 * - Otherwise a fresh fix is requested (getCurrentPosition + watchPosition in
 *   parallel) for up to `maxWaitMs`, resolving early once a reading reaches
 *   `targetAccuracy`, else with the most accurate reading received.
 * The server independently re-checks accuracy and reading age.
 */
export function acquirePosition({ targetAccuracy = 20, maxWaitMs = 12000, seed = null, seedMaxAgeMs = 30000 } = {}) {
  const unsupported = geolocationSupport();
  if (unsupported) return Promise.reject(unsupported);

  const seedUsable = seed && Date.now() - seed.timestamp <= seedMaxAgeMs;
  if (seedUsable && seed.coords.accuracy <= targetAccuracy) return Promise.resolve(seed);

  return new Promise((resolve, reject) => {
    let best = seedUsable ? seed : null;
    let lastError = null;
    let done = false;
    let watchId = null;

    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      fn(value);
    };

    const consider = (pos) => {
      if (done) return;
      if (!best || pos.coords.accuracy <= best.coords.accuracy) best = pos;
      if (pos.coords.accuracy <= targetAccuracy) finish(resolve, pos);
    };

    const onError = (err) => {
      if (err.code === 1) finish(reject, geoErrorFromPosition(err)); // permission denied: stop now
      else lastError = err; // transient: keep waiting until the deadline
    };

    const timer = setTimeout(() => {
      if (best) finish(resolve, best);
      else finish(reject, lastError ? geoErrorFromPosition(lastError) : geoErrorFromPosition({ code: 3 }));
    }, maxWaitMs);

    const opts = { enableHighAccuracy: true, maximumAge: 0, timeout: maxWaitMs };
    navigator.geolocation.getCurrentPosition(consider, onError, opts);
    watchId = navigator.geolocation.watchPosition(consider, onError, opts);
  });
}
