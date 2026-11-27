import { useCallback, useEffect, useRef, useState } from 'react';
import { acquirePosition, geoErrorFromPosition, geolocationSupport } from '../lib/geo';

/**
 * Live location tracking for the employee dashboard.
 * - Reports permission state (granted / prompt / denied / unknown)
 * - Watches position while `enabled`
 * - `acquire()` collects a fresh, high-accuracy reading for a punch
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
        setPosition(pos);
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
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 },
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

  const acquire = useCallback(async (opts) => {
    try {
      const pos = await acquirePosition({ seed: positionRef.current, ...opts });
      setPosition(pos);
      setError(null);
      setPermission('granted');
      return pos;
    } catch (err) {
      setError(err);
      if (err.code === 'PERMISSION_DENIED') setPermission('denied');
      throw err;
    }
  }, []);

  return { support, permission, position, error, watching, start, stop, acquire };
}
