import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useToast } from '../context/ToastContext';
import { formatTime } from '../lib/time';
import { desktopAlerts } from './useTaskAlerts';

/**
 * Admin only: number of late punch-in requests waiting for a decision
 * (navigation badge), plus an in-app toast when a new one arrives. Live through
 * Supabase Realtime, with a 60 s poll fallback. Silent if the table is missing.
 */
export function usePendingLateRequests({ enabled }) {
  const toast = useToast();
  const [pending, setPending] = useState(0);

  const refresh = useCallback(async () => {
    const { count, error } = await supabase.from('late_punch_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending');
    if (!error) setPending(count ?? 0);
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    refresh();
    let timer;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 400);
    };
    const channel = supabase
      .channel(`late-request-alerts-${Math.random().toString(36).slice(2, 8)}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'late_punch_requests' }, (payload) => {
        soon();
        const r = payload.new;
        if (r?.status !== 'pending') return;
        const text = `${r.employee_name ?? 'An employee'} (${r.employee_code ?? '—'}) punched in late at ${formatTime(r.requested_at)} — late day ${(r.late_days_before ?? 3) + 1} this month.`;
        toast.warning(text, { title: 'Late punch-in approval needed', duration: 10000 });
        desktopAlerts.show('Late punch-in approval needed', text);
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'late_punch_requests' }, soon)
      .subscribe();
    const onVisible = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onVisible);
    const poll = setInterval(() => document.visibilityState === 'visible' && refresh(), 60000);
    return () => {
      clearTimeout(timer);
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      supabase.removeChannel(channel);
    };
  }, [enabled, refresh, toast]);

  return { pending, refresh };
}
