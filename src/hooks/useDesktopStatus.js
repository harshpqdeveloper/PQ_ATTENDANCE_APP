import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchDesktopStatus } from '../lib/desktop';

/**
 * Live desktop-attendance status of the signed-in employee (registered
 * desktop + office network, as judged by the server). Refreshes when the tab
 * becomes visible, when the connection comes back, and every minute.
 */
export function useDesktopStatus({ enabled = true } = {}) {
  const [state, setState] = useState({ status: enabled ? 'loading' : 'idle', data: null, error: null, checkedAt: null });
  const seq = useRef(0);

  const reload = useCallback(async () => {
    if (!enabled) return;
    const id = ++seq.current;
    setState((s) => ({ ...s, status: s.data ? 'refreshing' : 'loading' }));
    try {
      const data = await fetchDesktopStatus();
      if (id === seq.current) setState({ status: 'ready', data, error: null, checkedAt: Date.now() });
    } catch (error) {
      if (id === seq.current) setState((s) => ({ ...s, status: 'error', error, checkedAt: Date.now() }));
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    reload();
    const onVisible = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', reload);
    const timer = setInterval(onVisible, 60000);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', reload);
      clearInterval(timer);
    };
  }, [enabled, reload]);

  return { ...state, reload };
}
