import { useCallback, useEffect, useRef, useState } from 'react';
import { acquireVerifiedPosition, geoErrorFromPosition, geolocationSupport, positionFromSnapshot, snapshotPosition } from '../lib/geo';

/**
 * Live location tracking for the employee dashboard.
 * - Reports permission state (granted / prompt / denied / unknown)
 * - Watches position (high accuracy, never a cached fix) while the page is visible
 * - `acquire()` collects several fresh, high-accuracy readings for a punch and
 *   returns the most reliable one with its diagnostics (see acquireVerifiedPosition)
 */
export function useGeolocation() {
  const [support] = useState(() => geolocationSupport());
  const [permission, setPermission] = useState('unknown');
  const [position, setPosition] = useState(null);
  const [error, setError] = useState(support);
  const [watching, setWatching] = useState(false);
  const watchIdRef = useRef(null);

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
        s.onchange = () => setPermission(s.state);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (status) status.onchange = null;
    };
  }, [support]);

  const stop = useCallback(() => {
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setWatching(false);
  }, []);

  const start = useCallback(() => {
    if (support) {
      setError(support);
      return;
    }
    if (watchIdRef.current !== null) navigator.geolocation.clearWatch(watchIdRef.current);
    setError(null);
    setWatching(true);
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        // Plain copy + arrival time, so an already-old (cached) fix can be recognised.
        setPosition(positionFromSnapshot(snapshotPosition(pos, 'watch')));
        setError(null);
        setPermission('granted');
      },
      (err) => {
        const e = geoErrorFromPosition(err);
        setError(e);
        if (err.code === 1) {
          setPermission('denied');
          stop();
        }
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
    );
  }, [support, stop]);

  // Auto-start when permission is already granted; pause while the tab is hidden.
  useEffect(() => {
    if (permission === 'granted' && watchIdRef.current === null) start();
  }, [permission, start]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stop();
      else if (permission === 'granted') start();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [permission, start, stop]);

  useEffect(() => stop, [stop]);

  // Latest live reading, used as a seed so a punch does not wait for a new fix.
  const positionRef = useRef(null);
  positionRef.current = position;

  /** Resolves `{ position, readings, chosen, approximate, cached, unstable, ... }`. */
  const acquire = useCallback(async (opts) => {
    try {
      const verified = await acquireVerifiedPosition({ seed: positionRef.current, ...opts });
      setPosition(verified.position);
      setError(null);
      setPermission('granted');
      return verified;
    } catch (err) {
      setError(err);
      if (err.code === 'PERMISSION_DENIED') setPermission('denied');
      throw err;
    }
  }, []);

  return { support, permission, position, error, watching, start, stop, acquire };
}
