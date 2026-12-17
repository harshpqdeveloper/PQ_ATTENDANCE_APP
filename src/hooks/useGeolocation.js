import { useCallback, useEffect, useRef, useState } from 'react';
import {
  acquireVerifiedPosition, bestRecentReading, GEO_REQUEST, geoErrorFromPosition, geolocationSupport, noteReadingAccuracy,
  positionFromSnapshot, snapshotPosition,
} from '../lib/geo';

/** After this long without a precise fix, "improving accuracy" becomes "weak signal". */
const WARM_UP_MS = 20000;
/** Live display keeps the most accurate reading of this recent window. */
const BEST_WINDOW_MS = 15000;

/**
 * Live location tracking for the employee dashboard.
 * - Reports permission state (granted / prompt / denied / unknown).
 * - `autoStart`: starts tracking once when enabled, whatever the permission
 *   state, so the browser asks for permission right away instead of the page
 *   silently waiting (iPhone "Ask" setting, first visit, no Permissions API).
 * - Tracking uses GEO_REQUEST (high accuracy, never a cached fix), pauses while
 *   the page is hidden and resumes when it is visible again.
 * - `stop()` ends tracking (e.g. after a punch); `start()` begins again.
 *   A (re)start clears the shown reading, so after Refresh or coming back to
 *   the page (e.g. from the phone's location settings) an old / approximate
 *   reading is never shown as current; `start({ keepPosition: true })` keeps it.
 * - Location allowed again after a denial (Permissions API change event):
 *   tracking restarts by itself, no reload needed.
 * - Errors stay distinct: PERMISSION_DENIED, POSITION_UNAVAILABLE, TIMEOUT,
 *   UNSUPPORTED / INSECURE. A timeout or unavailable error keeps the watch
 *   running, so tracking recovers by itself when the signal comes back.
 * - `acquire()` collects several fresh readings for a punch (never the live
 *   reading) and returns the most reliable one with diagnostics.
 */
export function useGeolocation({ autoStart = true } = {}) {
  const [support] = useState(() => geolocationSupport());
  const [permission, setPermission] = useState('unknown');
  const [position, setPosition] = useState(null);
  const [error, setError] = useState(support);
  const [watching, setWatching] = useState(false);
  const [warmingUp, setWarmingUp] = useState(false);
  const watchIdRef = useRef(null);
  const wantedRef = useRef(false); // tracking requested (survives hide/show)
  const warmTimerRef = useRef(null);
  const autoStartedRef = useRef(false);
  const recentRef = useRef([]); // recent live readings (BEST_WINDOW_MS)
  const deniedRef = useRef(false); // tracking stopped because permission was denied
  const startRef = useRef(null);

  // Permission state (not available in every browser)
  useEffect(() => {
    if (support || !navigator.permissions?.query) return undefined;
    let status;
    let alive = true;
    navigator.permissions
      .query({ name: 'geolocation' })
      .then((s) => {
        if (!alive) return;
        status = s;
        setPermission(s.state);
        s.onchange = () => {
          setPermission(s.state);
          // Allowed again in the browser / phone settings: resume tracking.
          if (s.state === 'granted' && deniedRef.current) startRef.current?.();
        };
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (status) status.onchange = null;
    };
  }, [support]);

  const clearWatch = useCallback(() => {
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    clearTimeout(warmTimerRef.current);
    setWatching(false);
    setWarmingUp(false);
  }, []);

  const stop = useCallback(() => {
    wantedRef.current = false;
    clearWatch();
  }, [clearWatch]);

  const start = useCallback(({ keepPosition = false } = {}) => {
    if (support) {
      setError(support);
      return;
    }
    wantedRef.current = true;
    deniedRef.current = false;
    if (watchIdRef.current !== null) navigator.geolocation.clearWatch(watchIdRef.current);
    if (!keepPosition) setPosition(null); // wait for a new reading instead of showing an old one
    setError(null);
    setWatching(true);
    setWarmingUp(true);
    recentRef.current = [];
    clearTimeout(warmTimerRef.current);
    warmTimerRef.current = setTimeout(() => setWarmingUp(false), WARM_UP_MS);
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        // Plain copy + arrival time, so an already-old (cached) fix can be recognised.
        const snap = snapshotPosition(pos, 'watch');
        noteReadingAccuracy(snap.accuracy, snap.receivedAt);
        recentRef.current = [...recentRef.current.filter((r) => snap.receivedAt - r.receivedAt <= BEST_WINDOW_MS), snap];
        const shown = bestRecentReading(recentRef.current);
        setPosition((cur) => (cur && cur.timestamp === shown.timestamp && cur.coords.latitude === shown.latitude
          && cur.coords.accuracy === shown.accuracy ? cur : positionFromSnapshot(shown)));
        setError(null);
        setPermission('granted');
      },
      (err) => {
        setError(geoErrorFromPosition(err));
        if (err.code === 1) {
          setPermission('denied');
          stop();
          deniedRef.current = true;
        }
      },
      GEO_REQUEST,
    );
  }, [support, stop]);

  useEffect(() => {
    startRef.current = start;
  }, [start]);

  // Start once when enabled; stop when disabled (e.g. attendance complete for the day).
  useEffect(() => {
    if (autoStart && !autoStartedRef.current && !support) {
      autoStartedRef.current = true;
      start();
    } else if (!autoStart && wantedRef.current) {
      stop();
    }
  }, [autoStart, support, start, stop]);

  // Pause while the page is hidden; resume if tracking was requested.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (watchIdRef.current !== null) clearWatch();
      } else if (wantedRef.current && watchIdRef.current === null) {
        start();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [start, clearWatch]);

  useEffect(() => clearWatch, [clearWatch]);

  /** Resolves `{ position, readings, chosen, approximate, cached, unstable, flags, ... }`. */
  const acquire = useCallback(async (opts) => {
    try {
      const verified = await acquireVerifiedPosition(opts);
      noteReadingAccuracy(verified.chosen?.accuracy);
      setPosition(verified.position);
      setError(null);
      setPermission('granted');
      return verified;
    } catch (err) {
      setError(err);
      if (err.code === 'PERMISSION_DENIED') {
        setPermission('denied');
        deniedRef.current = true;
      }
      throw err;
    }
  }, []);

  return { support, permission, position, error, watching, warmingUp, start, stop, acquire };
}
