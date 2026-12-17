// Temporary GPS diagnostics: after each punch attempt the client reports what
// the browser actually returned (all readings, permission state, device), so
// an administrator can see why a particular phone shows a wrong distance.
// Purely informational: it never affects whether a punch is accepted — the
// database function record_punch alone decides that.
import { supabase } from './supabase';
import { approximateCause, approximateSeenRecently, distanceMeters } from './geo';
import { detectPlatform, deviceDetails } from './locationHelp';

let unavailable = false; // migration not installed yet → stop trying

const num = (v, digits) => (Number.isFinite(v) ? (digits == null ? v : Number(v.toFixed(digits))) : null);
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

export function buildGpsDiagnostics({ action, verified, error, settings, permission, resultCode, offsetMs = 0 }) {
  const device = deviceDetails();
  const platform = detectPlatform(undefined, device);
  const chosen = verified?.chosen ?? null;
  const readings = (verified?.readings ?? error?.readings ?? []).slice(-20).map((r) => ({
    lat: num(r.latitude),
    lng: num(r.longitude),
    acc: num(r.accuracy, 1),
    alt: num(r.altitude, 1),
    age_ms: Number.isFinite(r.ageMs) ? Math.round(r.ageMs) : null,
    src: r.source,
    at: iso(r.timestamp + offsetMs),
  }));
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  return {
    action,
    result_code: resultCode,
    latitude: num(chosen?.latitude),
    longitude: num(chosen?.longitude),
    accuracy_m: num(chosen?.accuracy, 1),
    captured_at: chosen ? iso(chosen.timestamp + offsetMs) : null,
    reading_count: verified?.readingCount ?? readings.length,
    fresh_count: verified?.freshCount ?? null,
    good_count: verified?.goodCount ?? null,
    approximate: verified?.approximate ?? null,
    cached: verified?.cached ?? null,
    unstable: verified?.unstable ?? null,
    spread_m: verified?.spreadM ?? null,
    quality: verified?.quality ?? null,
    flags: verified?.flags ?? [],
    elapsed_ms: verified?.elapsedMs ?? error?.elapsedMs ?? null,
    permission: permission ?? 'unknown',
    platform: platform.label,
    os: platform.os,
    browser: platform.browser,
    client_distance_m: chosen && settings
      ? num(distanceMeters(settings.latitude, settings.longitude, chosen.latitude, chosen.longitude), 1)
      : null,
    error: error ? { code: String(error.code ?? 'ERROR'), message: String(error.message ?? '').slice(0, 200) } : null,
    readings,
    client: {
      language: nav.language ?? null,
      online: nav.onLine ?? null,
      secure: typeof window !== 'undefined' ? window.isSecureContext : null,
      screen: typeof screen !== 'undefined' ? `${screen.width}x${screen.height}@${window.devicePixelRatio ?? 1}` : null,
      ua_platform: nav.userAgentData?.platform ?? null,
      ua_mobile: nav.userAgentData?.mobile ?? null,
      // Real OS version and model (the user agent says "Android 10; K" on every Android phone).
      os_version: device?.version ?? null,
      model: device?.model ?? null,
      approximate_cause: chosen ? approximateCause(chosen.accuracy, platform.os) : null,
      approximate_seen_recently: approximateSeenRecently(),
    },
  };
}

/** Fire-and-forget; failures are ignored so they can never block a punch. */
export async function logGpsDiagnostics(payload) {
  if (unavailable) return;
  try {
    const { error } = await supabase.rpc('log_gps_diagnostics', { p_payload: payload });
    if (error && (error.code === 'PGRST202' || /could not find the function/i.test(error.message ?? ''))) unavailable = true;
  } catch {
    /* ignore */
  }
}
