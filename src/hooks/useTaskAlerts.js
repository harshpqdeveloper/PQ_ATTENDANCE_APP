import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useToast } from '../context/ToastContext';

/** Browser (system) notifications, used only when the admin allowed them and the tab is in the background. */
export const desktopAlerts = {
  supported: () => typeof window !== 'undefined' && 'Notification' in window,
  permission: () => (desktopAlerts.supported() ? window.Notification.permission : 'unsupported'),
  request: async () => (desktopAlerts.supported() ? window.Notification.requestPermission() : 'unsupported'),
  show(title, body) {
    if (desktopAlerts.permission() !== 'granted' || document.visibilityState === 'visible') return;
    try {
      const n = new window.Notification(title, { body, tag: 'pq-task-approval' });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // Some mobile browsers only allow notifications from a service worker; the in-app toast still shows.
    }
  },
};

/**
 * Admin only: number of tasks waiting for approval (for the navigation badge),
 * plus a toast (and a desktop notification when allowed) as soon as an employee
 * submits a new task. Live through Supabase Realtime, with a 60 s poll fallback.
 */
export function usePendingTaskAlerts({ enabled }) {
  const toast = useToast();
  const [pending, setPending] = useState(0);
  const names = useRef(new Map());

  const refresh = useCallback(async () => {
    const { count, error } = await supabase.from('employee_tasks').select('id', { count: 'exact', head: true }).eq('status', 'pending');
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
    const announce = async (task) => {
      if (task?.status !== 'pending') return;
      let name = names.current.get(task.employee_id);
      if (!name) {
        const { data } = await supabase.from('employees').select('full_name').eq('id', task.employee_id).maybeSingle();
        name = data?.full_name ?? 'An employee';
        names.current.set(task.employee_id, name);
      }
      toast.info(`${name}: “${task.title}”`, { title: 'New task waiting for approval', duration: 9000 });
      desktopAlerts.show('New task waiting for approval', `${name}: ${task.title}`);
    };
    const channel = supabase
      .channel(`task-alerts-${Math.random().toString(36).slice(2, 8)}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'employee_tasks' }, (payload) => {
        soon();
        announce(payload.new);
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'employee_tasks' }, soon)
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'employee_tasks' }, soon)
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
