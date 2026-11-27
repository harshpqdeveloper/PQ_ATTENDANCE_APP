import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { EMPLOYEE_EMAIL_DOMAIN } from '../lib/config';
import { employeeLoginEmail } from '../../shared/identity.js';

const AuthContext = createContext(null);

async function fetchProfile(user) {
  if (!user) return { employee: null, admin: null };
  const [emp, adm] = await Promise.all([
    supabase.from('employees').select('*').eq('user_id', user.id).maybeSingle(),
    supabase.from('admin_users').select('*').eq('user_id', user.id).maybeSingle(),
  ]);
  if (emp.error) throw emp.error;
  if (adm.error) throw adm.error;
  return { employee: emp.data ?? null, admin: adm.data?.is_active ? adm.data : null };
}

export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading', session: null, employee: null, admin: null, error: null });
  const userIdRef = useRef(undefined);

  useEffect(() => {
    let alive = true;

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      const uid = session?.user?.id ?? null;

      // Same user (token refresh, metadata update): just keep the session fresh.
      if (uid === userIdRef.current && event !== 'INITIAL_SESSION') {
        setState((s) => ({ ...s, session }));
        return;
      }

      userIdRef.current = uid;
      setState((s) => ({ ...s, status: 'loading', session }));

      // Defer Supabase calls out of the auth callback (avoids an auth-lock deadlock).
      setTimeout(async () => {
        try {
          const profile = await fetchProfile(session?.user);
          if (alive && userIdRef.current === uid) {
            setState({ status: 'ready', session, ...profile, error: null });
          }
        } catch (err) {
          if (alive && userIdRef.current === uid) {
            setState({ status: 'ready', session, employee: null, admin: null, error: err });
          }
        }
      }, 0);
    });

    return () => {
      alive = false;
      subscription.unsubscribe();
    };
  }, []);

  const signInWithPassword = useCallback(async (email, password) => {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return fetchProfile(data.user);
  }, []);

  /** Employee login with Employee ID (or full email) + password. */
  const signInEmployee = useCallback((idOrEmail, password) => {
    const v = idOrEmail.trim();
    const email = v.includes('@') ? v.toLowerCase() : employeeLoginEmail(v, EMPLOYEE_EMAIL_DOMAIN);
    return signInWithPassword(email, password);
  }, [signInWithPassword]);

  const signInAdmin = useCallback((email, password) => signInWithPassword(email.trim().toLowerCase(), password), [signInWithPassword]);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut({ scope: 'local' });
  }, []);

  const refreshProfile = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession();
    const profile = await fetchProfile(session?.user);
    setState((s) => ({ ...s, ...profile }));
    return profile;
  }, []);

  const value = useMemo(() => ({
    ...state,
    user: state.session?.user ?? null,
    isAdmin: Boolean(state.admin),
    isEmployee: Boolean(state.employee),
    signInEmployee,
    signInAdmin,
    signOut,
    refreshProfile,
  }), [state, signInEmployee, signInAdmin, signOut, refreshProfile]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
