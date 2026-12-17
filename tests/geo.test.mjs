// Location acquisition, accuracy and distance logic (src/lib/geo.js), driven by
// a fake navigator.geolocation that replays timed readings / errors. Covers the
// field scenarios: inside / 50 / 200 / 299 / 301 m / 1 km, GPS disabled,
// permission denied, weak signal, slow first fix, and a replay of the real
// "1–2 km away" case (Android Chrome with Approximate location).
import {
  acquireVerifiedPosition, accuracyBand, approximateCause, approximateSeenRecently, bestRecentReading, chooseReading,
  classifyReading, distanceMeters, GEO_REQUEST, isApproximate, noteReadingAccuracy, readingsAgree, readingVerdict,
  suspicionFlags,
} from '../src/lib/geo.js';
import { detectPlatform, locationHelp } from '../src/lib/locationHelp.js';
import { errorMessage } from '../src/lib/errors.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label, extra !== undefined ? JSON.stringify(extra) : ''); }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const OFFICE = { lat: 19.1231243, lng: 72.8763854 }; // production office_settings
const RADIUS = 300;
const R = 6371008.8;

/** Exact point `d` metres from the office on bearing `deg` (spherical destination formula). */
function offset(d, deg = 0) {
  const δ = d / R, θ = (deg * Math.PI) / 180;
  const φ1 = (OFFICE.lat * Math.PI) / 180, λ1 = (OFFICE.lng * Math.PI) / 180;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return { lat: (φ2 * 180) / Math.PI, lng: (λ2 * 180) / Math.PI };
}

// ── Distance / geofence ─────────────────────────────────────────────────────
console.log('\nDistance (Haversine) and the 300 m geofence');
for (const [d, inside] of [[0, true], [50, true], [200, true], [299, true], [300, true], [301, false], [1000, false]]) {
  for (const bearing of [0, 90, 225]) {
    const p = offset(d, bearing);
    const m = distanceMeters(OFFICE.lat, OFFICE.lng, p.lat, p.lng);
    ok(Math.abs(m - d) < 0.01 && (m <= RADIUS) === inside, `${d} m (bearing ${bearing}°) → ${inside ? 'inside' : 'outside'}`, { measured: m });
  }
}
ok(Math.abs(distanceMeters(1, 2, 3, 4) - distanceMeters(3, 4, 1, 2)) < 1e-6, 'symmetric');
ok(distanceMeters(OFFICE.lat, OFFICE.lng, OFFICE.lng, OFFICE.lat) > 5_000_000, 'swapping lat/lng is detectable (thousands of km)');

// Attempts logged by the production server (coordinates rounded to 5 decimals,
// distance computed by the database's own distance_m()). Browser and server agree.
const LOGGED = [
  [19.12820, 72.87850, 606], [19.12314, 72.87634, 5], [19.12455, 72.87568, 175], [19.12914, 72.87755, 680],
  [19.12739, 72.87752, 489], [19.12577, 72.87601, 297], [19.12567, 72.87572, 292], [19.11712, 72.86529, 1344],
  [19.12447, 72.87677, 155], [19.12354, 72.87581, 76],
];
for (const [lat, lng, server] of LOGGED) {
  const js = distanceMeters(OFFICE.lat, OFFICE.lng, lat, lng);
  ok(Math.abs(js - server) <= 2, `browser distance matches server log (${server} m)`, { js: Math.round(js), server });
}

// ── Accuracy bands ──────────────────────────────────────────────────────────
console.log('\nAccuracy bands (accuracy is never mixed into distance)');
ok(accuracyBand(5).key === 'excellent' && accuracyBand(20).key === 'excellent', '0–20 m excellent');
ok(accuracyBand(21).key === 'good' && accuracyBand(50).key === 'good', '20–50 m good');
ok(accuracyBand(51).key === 'moderate' && accuracyBand(100).key === 'moderate', '50–100 m moderate');
ok(accuracyBand(150).key === 'poor' && accuracyBand(150).label === 'Poor', 'above 100 m poor');
ok(accuracyBand(2000).key === 'approximate' && isApproximate(2000) && !isApproximate(999), '≥1000 m poor · approximate');
ok(accuracyBand(null).key === 'unknown' && accuracyBand(0).key === 'unknown', 'missing accuracy is unknown');

// ── Fake geolocation ────────────────────────────────────────────────────────
/**
 * events: [{ at: ms after the first request, lat, lng, acc, age?: ms old when delivered,
 *            via?: 'current' | 'watch' | 'both', error?: code }]
 * Events are scheduled once; 'current' deliveries go to the latest pending
 * getCurrentPosition call (retries included).
 */
function fakeGeo(events) {
  const state = { cleared: [], calls: [], timers: [], scheduled: false };
  let nextId = 1;
  const sinks = { current: [], watch: null };
  const deliver = (e) => {
    if (e.error) {
      const err = { code: e.error, message: 'fake error' };
      if (e.via !== 'watch') sinks.current.splice(0).forEach((s) => s.error(err));
      if (e.via !== 'current' && sinks.watch && !state.cleared.includes(sinks.watch.id)) sinks.watch.error(err);
      return;
    }
    const pos = { coords: { latitude: e.lat, longitude: e.lng, accuracy: e.acc, altitude: e.alt ?? null, speed: null }, timestamp: Date.now() - (e.age ?? 0) };
    const via = e.via ?? 'watch';
    if (via === 'current' || via === 'both') sinks.current.splice(0).forEach((s) => s.success(pos));
    if ((via === 'watch' || via === 'both') && sinks.watch && !state.cleared.includes(sinks.watch.id)) sinks.watch.success(pos);
  };
  const schedule = () => {
    if (state.scheduled) return;
    state.scheduled = true;
    for (const e of events) state.timers.push(setTimeout(() => deliver(e), e.at));
  };
  return {
    state,
    getCurrentPosition(success, error, opts) {
      state.calls.push(['current', opts]);
      sinks.current.push({ success, error });
      schedule();
    },
    watchPosition(success, error, opts) {
      state.calls.push(['watch', opts]);
      const id = nextId++;
      sinks.watch = { success, error, id };
      schedule();
      return id;
    },
    clearWatch(id) { state.cleared.push(id); },
    stop() { state.timers.forEach(clearTimeout); },
  };
}

const at = (d, bearing = 0) => offset(d, bearing);
// Production timings scaled down ~33x: 30 s → 900 ms, settle 3 s → 100 ms, precise wait 15 s → 500 ms, …
const FAST = {
  targetAccuracy: 20, maxAccuracy: 50, maxWaitMs: 900, settleMs: 100, preciseWaitMs: 500, minReadings: 2,
  retryEveryMs: 170, approximateGiveUpMs: 300, unavailableGiveUpMs: 240, freshMaxAgeMs: 15000,
};
async function run(events, opts = {}) {
  const geo = fakeGeo(events);
  const progress = [];
  const t0 = Date.now();
  try {
    const r = await acquireVerifiedPosition({ ...FAST, onProgress: (p) => progress.push(p), ...opts, geolocation: geo });
    return { r, ms: Date.now() - t0, geo, progress };
  } catch (err) {
    return { err, ms: Date.now() - t0, geo, progress };
  } finally {
    geo.stop();
  }
}

console.log('\nAcquisition: request options');
{
  ok(GEO_REQUEST.enableHighAccuracy === true && GEO_REQUEST.maximumAge === 0 && GEO_REQUEST.timeout === 30000, 'GEO_REQUEST = high accuracy, maximumAge 0, timeout 30000');
  const { geo } = await run([{ at: 10, ...at(50), acc: 8 }, { at: 40, ...at(51), acc: 7 }], { requestOptions: GEO_REQUEST });
  const [kind, opts] = geo.state.calls[0];
  ok(kind === 'current' && opts.enableHighAccuracy === true && opts.maximumAge === 0 && opts.timeout === 30000, 'getCurrentPosition uses GEO_REQUEST');
  ok(geo.state.calls[1][0] === 'watch' && geo.state.calls[1][1].maximumAge === 0, 'watchPosition also used, maximumAge 0');
  ok(geo.state.cleared.length === 1, 'watch is cleared when finished');
}

console.log('\nScenario: employee inside the office / 50 / 200 / 299 / 301 m / 1 km (good GPS)');
for (const d of [0, 50, 200, 299, 301, 1000]) {
  const p = at(d, 45);
  const { r } = await run([{ at: 20, ...p, acc: 9 }, { at: 50, ...at(d, 45.5), acc: 8 }]);
  const dist = r && distanceMeters(OFFICE.lat, OFFICE.lng, r.position.coords.latitude, r.position.coords.longitude);
  const verdict = r && readingVerdict(r, { maxAccuracy: 50, maxAgeS: 120 });
  ok(r && verdict === null && Math.abs(dist - d) < 0.01 && (dist <= RADIUS) === (d <= RADIUS),
    `${d} m: reading accepted for submission, distance ${dist?.toFixed(2)} m → ${d <= RADIUS ? 'inside' : 'outside (server rejects)'}`);
}

console.log('\nScenario: real case replay (Android Chrome, Approximate location)');
{
  // Production attempts: ±2000 m, identical coordinates, delivered 48 s – 5 min old.
  const { r, ms } = await run([
    { at: 20, lat: 19.11712, lng: 72.86529, acc: 2000, age: 284_000, via: 'both' },
    { at: 200, lat: 19.11712, lng: 72.86529, acc: 2000, age: 284_200 },
  ]);
  ok(r && r.approximate === true && r.cached === true && r.quality === 'approximate', 'flagged approximate + cached');
  ok(ms >= FAST.approximateGiveUpMs - 20 && ms < FAST.maxWaitMs - 100, 'stops early instead of waiting the full 30 s (precise fix will not come)', ms);
  ok(readingVerdict(r, { maxAccuracy: 50 }) === 'APPROXIMATE', 'not submitted: employee is asked to turn on precise location');
}
{
  // A genuine cold start: coarse cell fix first, GPS arrives later → must not give up early.
  const { r } = await run([{ at: 10, ...at(900), acc: 1500 }, { at: 450, ...at(100), acc: 14 }, { at: 500, ...at(101), acc: 12 }]);
  ok(r && r.chosen.accuracy === 12 && !r.approximate, 'fresh coarse fix followed by GPS: waits for GPS and uses it');
}

console.log('\nScenario: iPhone indoors — Wi-Fi estimate ~90 m off first, GPS fix later (field report)');
{
  // Field report (Varanasi, iPhone Safari): the page showed a point ~90 m from where the employee stood.
  const truth = at(150, 30);
  const wifi = at(150 + 90, 30); // Wi-Fi / cell estimate, ±35 m but 90 m off
  const { r, ms } = await run([
    { at: 20, ...wifi, acc: 35, via: 'both' },
    { at: 60, ...wifi, acc: 35 },
    { at: 330, ...at(152, 30), acc: 8 },
    { at: 360, ...truth, acc: 5 },
  ]);
  const off = r && distanceMeters(truth.lat, truth.lng, r.position.coords.latitude, r.position.coords.longitude);
  ok(r && r.chosen.accuracy <= 8 && off < 5, 'waits for the GPS fix instead of submitting the ±35 m Wi-Fi estimate', { acc: r?.chosen.accuracy, offM: off && Math.round(off), ms });
  ok(ms < FAST.preciseWaitMs, 'finishes as soon as GPS fixes agree', ms);
}
{
  const p = at(150, 30);
  const { r, ms } = await run([{ at: 20, ...p, acc: 35, via: 'both' }, { at: 80, ...p, acc: 32 }]);
  ok(r && r.chosen.accuracy === 32 && ms >= FAST.preciseWaitMs - 20 && ms < FAST.maxWaitMs,
    'only Wi-Fi estimates (±32–35 m): waits ~15 s (scaled) for GPS, then uses the best one', { acc: r?.chosen.accuracy, ms });
  ok(r && readingVerdict(r, { maxAccuracy: 50 }) === null, '…which the server rules still accept (within ±50 m)');
}

console.log('\nLive display: best recent reading');
{
  const rd = (acc, t, lat = 1) => ({ latitude: lat, longitude: 1, accuracy: acc, timestamp: t, receivedAt: t });
  ok(bestRecentReading([]) === null, 'no readings → nothing shown');
  const gps = rd(6, 1000, 1.0001), wifi = rd(40, 2000, 1.0009);
  ok(bestRecentReading([gps, wifi]) === gps, 'a later ±40 m Wi-Fi estimate does not replace a ±6 m GPS fix');
  const gps2 = rd(7, 3000, 1.0002);
  ok(bestRecentReading([gps, wifi, gps2]) === gps2, 'a new fix of similar accuracy is shown (movement still visible)');
  ok(bestRecentReading([rd(60, 1), rd(30, 2)]).accuracy === 30, 'improving readings: the better one is shown');
}

console.log('\nScenario: weak GPS signal');
{
  const { r, geo, progress } = await run([{ at: 20, ...at(120), acc: 140 }, { at: 60, ...at(130), acc: 120, via: 'watch' }]);
  const retries = geo.state.calls.filter(([k]) => k === 'current').length - 1;
  ok(retries >= 2, 'automatically re-requests a fresh fix while accuracy is poor', retries);
  ok(r && r.chosen.accuracy === 120 && readingVerdict(r, { maxAccuracy: 50 }) === 'WEAK_GPS', 'poor reading is never submitted (WEAK_GPS)');
  ok(progress.some((p) => p.phase === 'improving' && p.best?.accuracy === 120), 'progress reports "improving" with live accuracy');
}
{
  const { r } = await run([{ at: 20, ...at(120), acc: 140 }, { at: 400, ...at(121), acc: 18, via: 'current' }, { at: 430, ...at(122), acc: 15 }]);
  ok(r && r.chosen.accuracy === 15 && readingVerdict(r, { maxAccuracy: 50 }) === null, 'signal improves during the retry window → accepted');
}

console.log('\nScenario: slow GPS detection');
{
  const { r, ms, progress } = await run([{ at: 650, ...at(80), acc: 12, via: 'both' }, { at: 700, ...at(81), acc: 10 }]);
  ok(r && r.chosen.accuracy === 10, 'first fix after ~20 s (scaled) still succeeds within the 30 s window', ms);
  ok(progress[0]?.phase === 'detecting', 'progress starts with "detecting"');
}
{
  const { err, ms } = await run([]);
  ok(err?.code === 'TIMEOUT' && ms >= FAST.maxWaitMs - 20, 'no fix at all → TIMEOUT after the full window', { code: err?.code, ms });
}

console.log('\nScenario: GPS disabled / location unavailable');
{
  const { err, ms } = await run([{ at: 10, error: 2 }, { at: 30, error: 2, via: 'watch' }, { at: 260, error: 2 }]);
  ok(err?.code === 'POSITION_UNAVAILABLE', 'reported as location unavailable (turn on GPS)', err?.code);
  ok(ms < FAST.maxWaitMs - 200, 'gives up early instead of hanging for 30 s', ms);
}
{
  const { r } = await run([{ at: 10, error: 2 }, { at: 120, ...at(60), acc: 11, via: 'both' }]);
  ok(r && r.chosen.accuracy === 11, 'one transient "unavailable" (common on iPhone) then a fix → succeeds');
}

console.log('\nScenario: location permission denied');
{
  const { err, ms } = await run([{ at: 20, error: 1 }]);
  ok(err?.code === 'PERMISSION_DENIED' && ms < 150, 'permission denied rejects immediately', { code: err?.code, ms });
}

console.log('\nAcquisition: reading selection');
{
  const { r, ms } = await run([{ at: 30, ...at(120), acc: 9 }, { at: 60, ...at(121), acc: 6 }]);
  ok(r && r.chosen.accuracy === 6 && !r.approximate && !r.cached && !r.unstable, 'picks the most accurate fresh reading');
  ok(ms < FAST.settleMs + 60, 'finishes early once two precise readings agree', ms);
}
{
  const { r } = await run([{ at: 10, ...at(20), acc: 8, age: 120_000, via: 'current' }, { at: 60, ...at(150), acc: 30 }]);
  ok(r && r.chosen.accuracy === 30 && r.cached === false, 'prefers a fresh reading over a more "accurate" cached one');
}
{
  const { r } = await run([{ at: 20, ...at(0), acc: 15 }, { at: 60, ...at(400), acc: 15 }]);
  ok(r && r.unstable === true && r.spreadM >= 390, 'readings 400 m apart with ±15 m are flagged unstable');
}
{
  const { r, ms } = await run([{ at: 20, ...at(80), acc: 11, via: 'both' }]);
  ok(r && r.chosen.accuracy === 11 && r.readingCount === 1 && ms >= FAST.settleMs, 'single fix accepted after the settle window; duplicate delivery counted once');
}
{
  const a = at(10), b = at(30);
  const { r } = await run([{ at: 20, ...a, acc: 12 }, { at: 50, ...b, acc: 10 }]);
  const c = r?.position.coords;
  ok(c && ((c.latitude === a.lat && c.longitude === a.lng) || (c.latitude === b.lat && c.longitude === b.lng)), 'readings are never averaged');
}
{
  const { r } = await run([{ at: 20, ...at(40), acc: 9, alt: 14.5 }, { at: 50, ...at(41), acc: 8, alt: 14.9 }]);
  ok(r && r.readings.every((x) => typeof x.altitude === 'number') && typeof r.chosen.timestamp === 'number', 'captures latitude, longitude, accuracy, timestamp and altitude');
}

console.log('\nAcquisition: tracking stops when finished');
{
  const { geo } = await run([{ at: 20, ...at(100), acc: 140 }]);
  const calls = geo.state.calls.length;
  await wait(600);
  ok(geo.state.calls.length === calls && geo.state.cleared.length === 1, 'no further requests after the result (watch + retry timer cleared)');
}

console.log('\nreadingVerdict (checked before submitting)');
{
  const now = Date.now();
  const v = (acc, ageS = 2, approximate = false) => ({ chosen: { accuracy: acc, timestamp: now - ageS * 1000 }, approximate });
  ok(readingVerdict(v(12), { maxAccuracy: 50, maxAgeS: 120, nowMs: now }) === null, '±12 m fresh → submit');
  ok(readingVerdict(v(50), { maxAccuracy: 50, maxAgeS: 120, nowMs: now }) === null, '±50 m (limit) → submit');
  ok(readingVerdict(v(51), { maxAccuracy: 50, maxAgeS: 120, nowMs: now }) === 'WEAK_GPS', '±51 m → fresh reading needed');
  ok(readingVerdict(v(2000, 2, true), { maxAccuracy: 50, maxAgeS: 120, nowMs: now }) === 'APPROXIMATE', 'approximate → precise location needed');
  ok(readingVerdict(v(12, 200), { maxAccuracy: 50, maxAgeS: 120, nowMs: now }) === 'OLD_READING', '200 s old → fresh reading needed');
  ok(readingVerdict(null) === 'NO_READING', 'no reading');
}

console.log('\nSuspicious GPS heuristics');
{
  const t = Date.now();
  const rd = (p, acc, i, ageMs = 500) => ({ latitude: p.lat, longitude: p.lng, accuracy: acc, timestamp: t - 10_000 + i * 1000, ageMs });
  const p = at(120);
  const office = { latitude: OFFICE.lat, longitude: OFFICE.lng };
  ok(suspicionFlags([rd(p, 5, 0), rd(p, 5, 1), rd(p, 5, 2), rd(p, 5, 3)]).includes('identical_readings'), '4 identical fresh fixes → identical_readings');
  ok(suspicionFlags([rd(at(120), 6, 0), rd(at(121), 5, 1), rd(at(119), 7, 2), rd(at(120.5), 6, 3)]).length === 0, 'normal GPS jitter → no flags');
  ok(suspicionFlags([rd({ lat: OFFICE.lat, lng: OFFICE.lng }, 5, 0)], { office }).includes('exact_office_coordinates'), 'exact office coordinates');
  ok(suspicionFlags([rd(p, 0.5, 0)]).includes('unrealistic_accuracy'), 'accuracy under 1 m');
  ok(suspicionFlags([rd(at(0), 5, 0), rd(at(3000), 5, 2)]).includes('impossible_jump'), '3 km in 2 s → impossible_jump');
  ok(suspicionFlags([rd(p, 5, 0, -60_000)]).includes('future_timestamp'), 'reading timestamp in the future');
  const { r } = await run([{ at: 20, lat: OFFICE.lat, lng: OFFICE.lng, acc: 5 }, { at: 50, lat: OFFICE.lat, lng: OFFICE.lng, acc: 5 }], { office });
  ok(r && r.flags.includes('exact_office_coordinates'), 'acquisition result carries the flags');
}

console.log('\nMobile browsers: platform detection and fix-it steps');
{
  const UA = {
    androidChrome: 'Mozilla/5.0 (Linux; Android 14; SM-A146B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    androidWebView: 'Mozilla/5.0 (Linux; Android 14; SM-A146B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36',
    samsung: 'Mozilla/5.0 (Linux; Android 14; SM-A146B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
    iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
    instagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0',
  };
  const P = Object.fromEntries(Object.entries(UA).map(([k, ua]) => [k, detectPlatform(ua)]));
  ok(P.androidChrome.os === 'android' && P.androidChrome.browser === 'chrome' && !P.androidChrome.inApp, 'Android Chrome detected');
  ok(P.iphoneSafari.os === 'ios' && P.iphoneSafari.browser === 'safari' && !P.iphoneSafari.inApp, 'iPhone Safari detected');
  ok(P.iphoneChrome.os === 'ios' && P.iphoneChrome.browser === 'chrome' && !P.iphoneChrome.inApp, 'iPhone Chrome detected');
  ok(P.samsung.browser === 'samsung', 'Samsung Internet detected');
  ok(P.androidWebView.inApp && P.instagram.inApp, 'Android WebView / in-app browsers detected');
  const steps = (issue, k) => locationHelp(issue, P[k]).steps.join(' ');
  ok(/Use precise location/.test(steps('approximate', 'androidChrome')) && /Chrome/.test(steps('approximate', 'androidChrome')), 'Android: "Use precise location" for Chrome');
  ok(/Safari Websites/.test(steps('approximate', 'iphoneSafari')) && /Precise Location/.test(steps('approximate', 'iphoneSafari')), 'iPhone Safari: Safari Websites → Precise Location');
  ok(/"Chrome"/.test(steps('approximate', 'iphoneChrome')), 'iPhone Chrome: Chrome app location permission');
  ok(/aA/.test(steps('denied', 'iphoneSafari')) && /Permissions|Site settings/.test(steps('denied', 'androidChrome')), 'permission-denied steps per browser');
  ok(/Location/.test(steps('off', 'androidChrome')) && /Location Services/.test(steps('off', 'iphoneSafari')), 'GPS-off steps per platform');
  ok(/Open in Chrome/.test(steps('inapp', 'androidWebView')) && /Open in Safari/.test(steps('inapp', 'instagram')), 'in-app browser: open in Chrome / Safari');
}

console.log('\nchooseReading helpers');
{
  const p = at(15);
  const r1 = { latitude: OFFICE.lat, longitude: OFFICE.lng, accuracy: 10, timestamp: 1, ageMs: 100 };
  const r2 = { latitude: p.lat, longitude: p.lng, accuracy: 10, timestamp: 2, ageMs: 100 };
  ok(readingsAgree(r1, r2), '15 m apart with ±10 m each agree');
  ok(chooseReading([]) === null, 'no readings → null');
  ok(chooseReading([r1, r2]).chosen === r2, 'equal accuracy → most recent wins');
}

// ── Approximate location: which cause, which fix ────────────────────────────
console.log('\nApproximate location: cause of a ±1 km+ reading');
ok(approximateCause(2000, 'android') === 'permission', 'Android ±2000 m → Chrome has only approximate-location permission');
ok(approximateCause(1500, 'android') === 'network', 'Android ±1500 m → tower / Wi-Fi estimate without GPS');
ok(approximateCause(1500, 'ios') === 'permission', 'iPhone ±1500 m → Precise Location off');
ok(approximateCause(1873, 'desktop') === 'computer', 'computer ±1873 m (production Edge reading) → Wi-Fi / IP location');
ok(approximateCause(999, 'android') === null && approximateCause(40, 'android') === null, 'better than ±1000 m is not approximate');

console.log('\nReal case replay: the affected Android phone (production gps_diagnostics, 8–16 Dec)');
{
  // Every reading exactly ±2000 m; the same two grid points (1071 m and 1344 m from the
  // office) came back on different days; one reading per attempt, 0–15 min old.
  const P1071 = offset(1071, 200), P1344 = offset(1344, 160);
  const { r, ms } = await run([{ at: 20, lat: P1344.lat, lng: P1344.lng, acc: 2000, age: 17_000, via: 'both' }]);
  ok(r && r.approximate && r.cached && readingVerdict(r, { maxAccuracy: 50 }) === 'APPROXIMATE', '±2000 m, 17 s old → approximate, never submitted');
  ok(ms >= FAST.approximateGiveUpMs - 20 && ms < FAST.maxWaitMs - 100, 'gives up early (a precise fix will not come)', ms);
  const { r: r2 } = await run([{ at: 20, lat: P1071.lat, lng: P1071.lng, acc: 2000, age: 0, via: 'both' }]);
  ok(r2 && r2.approximate && readingVerdict(r2, { maxAccuracy: 50 }) === 'APPROXIMATE', 'fresh ±2000 m reading (age 0 s) → still approximate');
  ok(approximateCause(r2.chosen.accuracy, 'android') === 'permission', 'diagnosed as approximate-location permission, not weak GPS');
}

// ── Live display classification (the 10 field scenarios) ────────────────────
console.log('\nLive display: field scenarios (classifyReading)');
{
  const SET = { latitude: OFFICE.lat, longitude: OFFICE.lng, radius_m: RADIUS, max_accuracy_m: 50 };
  const NOW = 1_765_000_000_000;
  const pos = (d, acc, { deliveredAge = 500, receivedAgo = 0, deg = 90 } = {}) => {
    const p = offset(d, deg);
    const receivedAt = NOW - receivedAgo;
    return { coords: { latitude: p.lat, longitude: p.lng, accuracy: acc }, timestamp: receivedAt - deliveredAge, receivedAt };
  };
  const cls = (position, extra = {}) => classifyReading({ position, settings: SET, os: 'android', watching: true, nowMs: NOW, ...extra });

  let c = cls(pos(75, 18));
  ok(c.key === 'ready' && c.acceptable && Math.round(c.distance) === 75, '1/6. accurate GPS (±18 m), 75 m away → Reliable · Inside office', { key: c.key, d: c.distance });
  c = cls(pos(299, 12));
  ok(c.key === 'ready' && c.inside, '6. 299 m with ±12 m → inside the 300 m zone');
  c = cls(pos(350, 12));
  ok(c.key === 'outside' && !c.acceptable, '7. 350 m with ±12 m → Outside office, not acceptable');
  c = cls(pos(1344, 2000, { deliveredAge: 17_000 }));
  ok(c.key === 'approximate' && c.approximateCause === 'permission' && !c.acceptable, '2. ±2000 m → Approximate only (permission), not acceptable');
  c = cls(pos(100, 2000));
  ok(c.key === 'approximate' && !c.acceptable, '2. ±2000 m reading that happens to land 100 m from office → still NOT inside');
  c = cls(pos(800, 1500));
  ok(c.key === 'approximate' && c.approximateCause === 'network', '2. Android ±1500 m → GPS not in use (network estimate)');
  c = cls(pos(60, 80));
  ok(c.key === 'low-accuracy' && !c.acceptable, '8. poor accuracy ±80 m (limit ±50 m) → weak GPS, not acceptable');
  c = cls(pos(60, 80), { warmingUp: true });
  ok(c.key === 'improving', '8. ±80 m in the first seconds → Improving (waiting for GPS)');
  c = cls(pos(60, 35), { warmingUp: true });
  ok(c.key === 'improving', '±35 m Wi-Fi estimate while warming up → waits for a real GPS fix');
  c = cls(pos(50, 10, { deliveredAge: 120_000 }));
  ok(c.key === 'stale' && !c.acceptable, '9. previously cached location (delivered 2 min old) → Old reading, not acceptable');
  c = cls(pos(50, 10, { receivedAgo: 90_000 }), { signalLost: true });
  ok(c.key === 'slow' && !c.acceptable, '5. timeout after the last reading (90 s ago) → signal lost, not acceptable');
  c = cls(pos(50, 10, { receivedAgo: 5_000 }), { signalLost: true });
  ok(c.key === 'ready', '   one timeout does not hide a reading received 5 s ago');
  c = cls(pos(50, 10, { receivedAgo: 90_000 }), { signalLost: true, watching: false });
  ok(c.key === 'ready', '   tracking stopped (day complete) → last reading kept, not "signal lost"');
  c = cls(pos(50, 10), { verified: true });
  ok(c.key === 'verified', 'reading accepted by the server at the last punch → Verified');
  ok(Math.abs(cls(pos(250, 45)).distance - 250) < 0.5, 'distance is pure Haversine (accuracy never added or subtracted)');
}

console.log('\nScenario 3/4/5: GPS disabled, permission denied, timeout (acquisition)');
{
  const off = await run([{ at: 20, error: 2 }, { at: 200, error: 2 }, { at: 400, error: 2 }]);
  ok(!off.r && off.err?.code === 'POSITION_UNAVAILABLE', '3. GPS disabled → POSITION_UNAVAILABLE');
  const denied = await run([{ at: 20, error: 1 }]);
  ok(!denied.r && denied.err?.code === 'PERMISSION_DENIED' && denied.ms < 200, '4. permission denied → PERMISSION_DENIED immediately');
  const silent = await run([]);
  ok(!silent.r && silent.err?.code === 'TIMEOUT', '5. no reading at all → TIMEOUT (after the full wait)');
}

console.log('\nScenario 10: network unavailable');
ok(/Network error/.test(errorMessage(new TypeError('Failed to fetch'))), '10. fetch failure → "Network error. Check your internet connection"');
ok(/Network error/.test(errorMessage({ message: 'NetworkError when attempting to fetch resource.' })), '10. Firefox network error recognised');

console.log('\nApproximate-location memory (a timeout on a phone that recently sent ±2000 m)');
{
  const T = 1_765_000_000_000;
  ok(approximateSeenRecently(T) === false, 'no storage (Node / blocked) → false, no crash');
  noteReadingAccuracy(2000, T); // must not throw without storage
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  noteReadingAccuracy(2000, T);
  ok(approximateSeenRecently(T + 3600_000), 'remembered after a ±2000 m reading');
  noteReadingAccuracy(300, T + 1);
  ok(approximateSeenRecently(T + 2), 'a ±300 m reading neither sets nor clears it');
  noteReadingAccuracy(25, T + 3);
  ok(!approximateSeenRecently(T + 4), 'cleared after a precise reading (precise location fixed)');
  noteReadingAccuracy(2000, T);
  ok(!approximateSeenRecently(T + 8 * 86400_000), 'forgotten after 7 days');
  delete globalThis.localStorage;
}

console.log('\nFix-it steps for the approximate-location phone');
{
  const ua = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36';
  const frozen = detectPlatform(ua);
  ok(frozen.os === 'android' && frozen.osMajor === null && frozen.osLabel === 'Android', 'frozen "Android 10; K" user agent is not trusted as the real version');
  const a14 = detectPlatform(ua, { platform: 'Android', version: '14.0.0', model: 'SM-A146B' });
  ok(a14.osMajor === 14 && a14.osLabel === 'Android 14' && a14.model === 'SM-A146B', 'real version and model from client hints');
  const mismatch = detectPlatform(ua, { platform: 'Windows', version: '19.0.0', model: '' });
  ok(mismatch.osMajor === null && mismatch.osLabel === 'Android', 'client hints that disagree with the user agent are ignored');
  const s14 = locationHelp('approximate', a14).steps.join(' ');
  ok(/Turn ON "Use precise location"/.test(s14) && /Google Maps has its own/.test(s14) && /swipe it away/.test(s14), 'Android 12+: precise switch for Chrome itself, then restart Chrome');
  ok(!/Google Location Accuracy/.test(s14), 'approximate fix no longer sends people to "Google Location Accuracy" (does not help here)');
  const s11 = locationHelp('approximate', detectPlatform(ua, { platform: 'Android', version: '11', model: 'M2101K7AI' })).steps.join(' ');
  ok(!/Turn ON "Use precise location"/.test(s11) && /Android 11 has no "Use precise location"/.test(s11) && /blurred/.test(s11), 'Android 11: no precise switch → phone privacy setting instead');
  const net = locationHelp('network', a14);
  ok(/not using GPS/.test(net.title) && /Google Location Accuracy/.test(net.steps.join(' ')), 'tower / Wi-Fi estimate: Location + Google Location Accuracy steps');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
