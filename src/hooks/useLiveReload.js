import { useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase';

/**
 * Calls `reload` when rows of `table` change (Supabase Realtime; row level
 * security still decides which changes this user receives), when the tab
 * becomes visible again, and every `pollMs` as a fallback.
 */
export function useLiveReload(reload, { table, filter, channel, pollMs = 30000, enabled = true }) {
  const reloadRef = useRef(reload);
  useEffect(() => {
    reloadRef.current = reload;
  });

  useEffect(() => {
    if (!enabled) return undefined;
    let timer;
    const run = (delay = 500) => {
      clearTimeout(timer);
      timer = setTimeout(() => reloadRef.current?.(), delay);
    };
    const live = supabase
      .channel(`${channel}-${Math.random().toString(36).slice(2, 8)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table, ...(filter ? { filter } : {}) }, () => run())
      .subscribe();
    const onVisible = () => {
      if (document.visibilityState === 'visible') run(0);
    };
    document.addEventListener('visibilitychange', onVisible);
    const poll = pollMs > 0
      ? setInterval(() => {
        if (document.visibilityState === 'visible') reloadRef.current?.();
      }, pollMs)
      : null;
    return () => {
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      supabase.removeChannel(live);
    };
  }, [table, filter, channel, pollMs, enabled]);
}
