import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';

/** All employees (admin only — RLS returns just your own row otherwise). */
export function useEmployees() {
  const [employees, setEmployees] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);

  const reload = useCallback(async () => {
    const { data, error: err } = await supabase.from('employees').select('*').order('employee_code');
    if (err) {
      setError(err);
      setStatus('error');
      throw err;
    }
    setEmployees(data ?? []);
    setStatus('ready');
    return data;
  }, []);

  useEffect(() => {
    reload().catch(() => {});
  }, [reload]);

  const byId = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);

  return { employees, byId, status, error, reload, setEmployees };
}

/** Case-insensitive match on Employee ID or name. */
export function matchesEmployee(employee, query) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (!employee) return false;
  return employee.employee_code.toLowerCase().includes(q) || employee.full_name.toLowerCase().includes(q);
}
