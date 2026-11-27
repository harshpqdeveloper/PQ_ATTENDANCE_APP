import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { istDateKey } from '../lib/time';

const OfficeContext = createContext(null);

/**
 * Office settings, holidays and a server-synchronised clock for signed-in users.
 * The clock offset corrects devices whose time is wrong, so the UI shows the
 * same time the server will record.
 */
export function OfficeProvider({ children }) {
  const [settings, setSettings] = useState(null);
  const [holidays, setHolidays] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [offsetMs, setOffsetMs] = useState(0);

  const syncClock = useCallback(async () => {
    const t0 = Date.now();
    const { data, error: err } = await supabase.rpc('get_server_context');
    const t1 = Date.now();
    if (err || !data?.server_time) return;
    setOffsetMs(new Date(data.server_time).getTime() - (t0 + t1) / 2);
  }, []);

  const refresh = useCallback(async () => {
    const [s, h] = await Promise.all([
      supabase.from('office_settings').select('*').eq('id', 1).maybeSingle(),
      supabase.from('holidays').select('*').order('holiday_date'),
    ]);
    if (s.error) throw s.error;
    if (h.error) throw h.error;
    setSettings(s.data);
    setHolidays(h.data ?? []);
    return s.data;
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        await Promise.all([refresh(), syncClock()]);
        if (alive) setStatus('ready');
      } catch (err) {
        if (alive) {
          setError(err);
          setStatus('error');
        }
      }
    })();
    const id = setInterval(syncClock, 10 * 60 * 1000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [refresh, syncClock]);

  const now = useCallback(() => new Date(Date.now() + offsetMs), [offsetMs]);

  const value = useMemo(() => ({
    settings,
    holidays,
    status,
    error,
    offsetMs,
    now,
    /** Today's date key in IST according to the server clock. */
    todayKey: () => istDateKey(now()),
    refresh,
    syncClock,
  }), [settings, holidays, status, error, offsetMs, now, refresh, syncClock]);

  return <OfficeContext.Provider value={value}>{children}</OfficeContext.Provider>;
}

export function useOffice() {
  const ctx = useContext(OfficeContext);
  if (!ctx) throw new Error('useOffice must be used inside <OfficeProvider>');
  return ctx;
}
