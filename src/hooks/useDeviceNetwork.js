import { useCallback, useEffect, useRef, useState } from 'react';
import { isDesktopModuleMissing, officeApi } from '../lib/desktop';
import { useLiveReload } from './useLiveReload';

/**
 * Admin data for Offices and Device & Network: summary, offices with their
 * IPs, employees with devices, recent unauthorized attempts. Refreshes on
 * attendance changes (realtime), when the tab becomes visible, and every 30 s.
 * status 'missing' = the multi-office migration is not installed yet.
 */
export function useDeviceNetwork() {
  const [state, setState] = useState({ status: 'loading', data: null, error: null, updatedAt: null });
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const id = ++seq.current;
    try {
      const data = await officeApi.overview();
      if (id === seq.current) setState({ status: 'ready', data, error: null, updatedAt: new Date() });
    } catch (error) {
      if (id !== seq.current) return;
      setState((s) => ({
        ...s,
        status: isDesktopModuleMissing(error) ? 'missing' : s.data ? 'ready' : 'error',
        error,
      }));
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  useLiveReload(reload, { table: 'attendance', channel: 'device-network', pollMs: 30000, enabled: state.status === 'ready' });

  return { ...state, reload };
}
