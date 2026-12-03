import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { useOffice } from '../context/OfficeContext';

const isMissingTable = (e) => e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|could not find the table/i.test(e.message || ''));

/**
 * The signed-in employee's registered-device state.
 * status 'unavailable' = the device migration is not installed yet (the app
 * then behaves exactly as before).
 */
export function useDeviceStatus() {
  const { employee } = useAuth();
  const { settings } = useOffice();
  const [state, setState] = useState({ status: 'loading', bindings: [], grants: [], error: null });

  const reload = useCallback(async () => {
    if (!employee) return;
    const [b, g] = await Promise.all([
      supabase
        .from('employee_device_bindings')
        .select('id, device_name, device_type, authenticator_attachment, backup_eligible, status, registered_at, last_verified_at, revoked_at, revoke_reason')
        .eq('employee_id', employee.id)
        .order('registered_at', { ascending: false }),
      supabase
        .from('device_registration_grants')
        .select('id, created_at, expires_at, used_at, cancelled_at')
        .eq('employee_id', employee.id)
        .order('created_at', { ascending: false }),
    ]);
    const err = b.error || g.error;
    if (err) {
      setState({ status: isMissingTable(err) ? 'unavailable' : 'error', bindings: [], grants: [], error: err });
      return;
    }
    setState({ status: 'ready', bindings: b.data ?? [], grants: g.data ?? [], error: null });
  }, [employee]);

  useEffect(() => {
    reload();
  }, [reload]);

  return useMemo(() => {
    const active = state.bindings.find((x) => x.status === 'active') ?? null;
    const blocked = state.bindings.find((x) => x.status === 'blocked') ?? null;
    const now = Date.now();
    const pendingGrant = state.grants.find((x) => !x.used_at && !x.cancelled_at && new Date(x.expires_at).getTime() > now) ?? null;
    const canRegister = state.status === 'ready' && !active && !blocked && (state.bindings.length === 0 || Boolean(pendingGrant));
    return {
      ...state,
      available: state.status === 'ready',
      active,
      blocked,
      pendingGrant,
      canRegister,
      enforced: state.status === 'ready' && Boolean(settings?.require_registered_device),
      reload,
    };
  }, [state, settings, reload]);
}
