// Location acquisition and distance logic (src/lib/geo.js), driven by a fake
// navigator.geolocation that replays timed readings. Includes a replay of a
// real "1.3–1.7 km away" case: Android Chrome with Approximate location.
import {
  acquireVerifiedPosition, accuracyBand, chooseReading, distanceMeters, isApproximate, readingsAgree,
} from '../src/lib/geo.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label, extra !== undefined ? JSON.stringify(extra) : ''); }
};

const OFFICE = { lat: 19.1231243, lng: 72.8763854 }; // production office_settings
const M_PER_DEG_LAT = 111194.9;

// ── Distance ────────────────────────────────────────────────────────────────
console.log('\nDistance (Haversine)');
ok(Math.abs(distanceMeters(OFFICE.lat, OFFICE.lng, OFFICE.lat + 300 / M_PER_DEG_LAT, OFFICE.lng) - 300) < 0.5, '300 m due north measures 300 m');
ok(distanceMeters(OFFICE.lat, OFFICE.lng, OFFICE.lat, OFFICE.lng) === 0, 'same point is 0 m');
ok(Math.abs(distanceMeters(1, 2, 3, 4) - distanceMeters(3, 4, 1, 2)) < 1e-6, 'symmetric');
ok(distanceMeters(OFFICE.lat, OFFICE.lng, OFFICE.lng, OFFICE.lat) > 5_000_000, 'swapping lat/lng is detectable (thousands of km)');

// Attempts logged by the production server (coordinates rounded to 5 decimals,
// distance computed by the database's own distance_m()). The browser formula
// must agree with the server.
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
console.log('\nAccuracy bands');
ok(accuracyBand(5).key === 'excellent' && accuracyBand(20).key === 'excellent', '≤20 m excellent');
ok(accuracyBand(21).key === 'good' && accuracyBand(50).key === 'good', '20–50 m good');
ok(accuracyBand(51).key === 'moderate' && accuracyBand(100).key === 'moderate', '50–100 m moderate');
ok(accuracyBand(150).key === 'poor', '>100 m poor');
ok(accuracyBand(2000).key === 'approximate' && isApproximate(2000) && !isApproximate(999), '≥1000 m approximate');
ok(accuracyBand(null).key === 'unknown' && accuracyBand(0).key === 'unknown', 'missing accuracy is unknown');

// ── Fake geolocation ────────────────────────────────────────────────────────
/**
 * events: [{ at: ms after the request, lat, lng, acc, age?: ms old when delivered,
 *            via?: 'current' | 'watch' | 'both', error?: code }]
 */
function fakeGeo(events) {
  const state = { cleared: [], calls: [], timers: [] };
  let nextId = 1;
  const sinks = { current: null, watch: null };
  const deliver = (e) => {
    if (e.error) {
      const target = e.via === 'watch' ? sinks.watch : sinks.current ?? sinks.watch;
      target?.error({ code: e.error, message: 'fake error' });
      return;
    }
    const ts = Date.now() - (e.age ?? 0);
    const pos = { coords: { latitude: e.lat, longitude: e.lng, accuracy: e.acc, altitude: null, speed: null }, timestamp: ts };
    const via = e.via ?? 'watch';
    if ((via === 'current' || via === 'both') && sinks.current) { const s = sinks.current; sinks.current = null; s.success(pos); }
    if ((via === 'watch' || via === 'both') && sinks.watch && !state.cleared.includes(sinks.watch.id)) sinks.watch.success(pos);
  };
  return {
    state,
    getCurrentPosition(success, error, opts) {
      state.calls.push(['current', opts]);
      sinks.current = { success, error };
      for (const e of events) state.timers.push(setTimeout(() => deliver(e), e.at));
    },
    watchPosition(success, error, opts) {
      state.calls.push(['watch', opts]);
      const id = nextId++;
      sinks.watch = { success, error, id };
      return id;
    },
    clearWatch(id) { state.cleared.push(id); },
    stop() { state.timers.forEach(clearTimeout); },
  };
}

const at = (dNorthM, dEastM = 0) => ({
  lat: OFFICE.lat + dNorthM / M_PER_DEG_LAT,
  lng: OFFICE.lng + dEastM / (M_PER_DEG_LAT * Math.cos((OFFICE.lat * Math.PI) / 180)),
});
const FAST = { targetAccuracy: 20, maxAccuracy: 50, maxWaitMs: 900, settleMs: 300, minReadings: 2 };
async function run(events, opts = {}) {
  const geo = fakeGeo(events);
  const t0 = Date.now();
  try {
    const r = await acquireVerifiedPosition({ ...FAST, ...opts, geolocation: geo });
    return { r, ms: Date.now() - t0, geo };
  } catch (err) {
    return { err, ms: Date.now() - t0, geo };
  } finally {
    geo.stop();
  }
}

console.log('\nAcquisition: request options');
{
  const { geo } = await run([{ at: 10, ...at(50), acc: 8 }, { at: 40, ...at(51), acc: 7 }]);
  const [kind, opts] = geo.state.calls[0];
  ok(kind === 'current' && opts.enableHighAccuracy === true && opts.maximumAge === 0, 'getCurrentPosition: enableHighAccuracy + maximumAge 0');
  ok(geo.state.calls[1][0] === 'watch' && geo.state.calls[1][1].maximumAge === 0, 'watchPosition: maximumAge 0');
  ok(geo.state.cleared.length === 1, 'watch is cleared when finished');
}

console.log('\nAcquisition: real case replay (Android, Approximate location)');
{
  // Both production attempts: ±2000 m, identical coordinates, delivered ~5 min old.
  const { r, ms } = await run([
    { at: 20, lat: 19.11712, lng: 72.86529, acc: 2000, age: 284_000, via: 'both' },
    { at: 400, lat: 19.11712, lng: 72.86529, acc: 2000, age: 284_400 },
  ]);
  ok(r && r.approximate === true, 'flagged as approximate location', r && { approximate: r.approximate });
  ok(r && r.cached === true, 'flagged as cached (reading was minutes old)');
  ok(r && r.quality === 'approximate', 'quality = approximate');
  ok(ms >= FAST.maxWaitMs - 50, 'does not finish early on approximate readings (waits for a real fix)', ms);
}

console.log('\nAcquisition: normal GPS');
{
  const { r, ms } = await run([{ at: 30, ...at(120), acc: 9 }, { at: 80, ...at(122), acc: 6 }]);
  ok(r && r.chosen.accuracy === 6, 'picks the most accurate fresh reading');
  ok(r && !r.approximate && !r.cached && !r.unstable, 'not approximate / cached / unstable');
  ok(ms < FAST.settleMs, 'finishes early once two precise readings agree', ms);
  ok(r && r.readingCount === 2 && r.freshCount === 2, 'counts readings');
}

console.log('\nAcquisition: coarse network fix first, GPS later');
{
  const { r } = await run([{ at: 10, ...at(900), acc: 1500 }, { at: 60, ...at(100), acc: 14 }, { at: 120, ...at(101), acc: 12 }]);
  ok(r && r.chosen.accuracy === 12 && !r.approximate, 'ignores the coarse first reading');
  ok(r && Math.round(distanceMeters(OFFICE.lat, OFFICE.lng, r.position.coords.latitude, r.position.coords.longitude)) <= 102, 'distance comes from the GPS fix');
}

console.log('\nAcquisition: stale cached reading vs fresh reading');
{
  const { r } = await run([{ at: 10, ...at(20), acc: 8, age: 120_000, via: 'current' }, { at: 60, ...at(150), acc: 30 }]);
  ok(r && r.chosen.accuracy === 30 && r.cached === false, 'prefers the fresh reading over a more "accurate" cached one');
}
{
  const { r } = await run([{ at: 10, ...at(20), acc: 8, age: 120_000, via: 'both' }]);
  ok(r && r.cached === true && r.chosen.accuracy === 8, 'cached reading used only when nothing fresh arrives, and flagged');
}

console.log('\nAcquisition: unstable readings');
{
  const { r, ms } = await run([{ at: 20, ...at(0), acc: 15 }, { at: 60, ...at(400), acc: 15 }]);
  ok(r && r.unstable === true, 'readings 400 m apart with ±15 m are flagged unstable');
  ok(ms >= FAST.settleMs - 30, 'disagreeing readings do not trigger an early finish', ms);
  ok(r && r.spreadM >= 390, 'reports the spread', r && r.spreadM);
}

console.log('\nAcquisition: one fix only (phone standing still)');
{
  const { r, ms } = await run([{ at: 20, ...at(80), acc: 11, via: 'both' }]);
  ok(r && r.chosen.accuracy === 11, 'accepts a single good fix after the settle window');
  ok(ms >= FAST.settleMs - 30 && ms < FAST.maxWaitMs, 'waited for confirmation, then settled', ms);
  ok(r && r.readingCount === 1, 'duplicate delivery (current + watch) counted once');
}

console.log('\nAcquisition: readings are never averaged');
{
  const a = at(10), b = at(30);
  const { r } = await run([{ at: 20, ...a, acc: 12 }, { at: 60, ...b, acc: 10 }]);
  const c = r?.position.coords;
  ok(c && ((c.latitude === a.lat && c.longitude === a.lng) || (c.latitude === b.lat && c.longitude === b.lng)), 'submitted coordinates are one real reading');
}

console.log('\nAcquisition: errors');
{
  const { err, ms } = await run([{ at: 20, error: 1 }]);
  ok(err?.code === 'PERMISSION_DENIED' && ms < 200, 'permission denied rejects immediately', { code: err?.code, ms });
}
{
  const { err } = await run([]);
  ok(err?.code === 'TIMEOUT', 'no reading at all times out');
}
{
  const { err } = await run([{ at: 20, error: 2 }]);
  ok(err?.code === 'POSITION_UNAVAILABLE', 'location services off is reported as unavailable');
}

console.log('\nchooseReading helpers');
{
  const r1 = { latitude: OFFICE.lat, longitude: OFFICE.lng, accuracy: 10, timestamp: 1, ageMs: 100 };
  const r2 = { ...at(15), latitude: at(15).lat, longitude: at(15).lng, accuracy: 10, timestamp: 2, ageMs: 100 };
  ok(readingsAgree(r1, r2), '15 m apart with ±10 m each agree');
  ok(chooseReading([]) === null, 'no readings → null');
  const v = chooseReading([r1, { ...r2, accuracy: 10 }]);
  ok(v.chosen === r2 || v.chosen.timestamp === 2, 'equal accuracy → most recent wins');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
