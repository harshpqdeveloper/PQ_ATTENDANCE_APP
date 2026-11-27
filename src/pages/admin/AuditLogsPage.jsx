import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, ScrollText } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useOffice } from '../../context/OfficeContext';
import { useEmployees } from '../../hooks/useEmployees';
import { Card } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { Input, Select } from '../../components/ui/Field';
import { Alert, EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { PageHeader } from '../../components/ui/Layout';
import { addDays, formatDateKey, formatDateTime, formatDuration, formatTime, istDateKey } from '../../lib/time';

const ACTION_TONES = { create: 'green', update: 'blue', delete: 'red', activate: 'green', deactivate: 'red', password_reset: 'amber' };
const ENTITY_LABELS = { attendance: 'Attendance', employee: 'Employee', office_settings: 'Office settings', holiday: 'Holiday' };
const IGNORED_KEYS = new Set(['updated_at', 'created_at', 'id', 'corrected_at', 'corrected_by', 'correction_reason', 'is_corrected', 'updated_by', 'user_id', 'employee_id', 'created_by']);
const LABELS = {
  punch_in_at: 'Punch In', punch_out_at: 'Punch Out', work_minutes: 'Working time', is_late: 'Late', remarks: 'Remarks',
  punch_in_source: 'In source', punch_out_source: 'Out source', full_name: 'Name', employee_code: 'Employee ID', is_active: 'Active',
  radius_m: 'Radius (m)', max_accuracy_m: 'Max accuracy (m)', max_location_age_s: 'Max location age (s)', latitude: 'Latitude',
  longitude: 'Longitude', work_start_time: 'Work start', work_end_time: 'Work end', late_grace_minutes: 'Grace (min)',
  weekly_off_days: 'Weekly offs', holiday_date: 'Date', name: 'Name', date_of_joining: 'Joined',
};

function display(key, value) {
  if (value === null || value === undefined || value === '') return '—';
  if (key.endsWith('_at') && typeof value === 'string') return formatTime(value);
  if (key === 'work_minutes') return formatDuration(value);
  if (key === 'holiday_date' || key === 'attendance_date' || key === 'date_of_joining') return formatDateKey(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.join(', ');
  return String(value);
}

function Changes({ entry }) {
  const oldD = entry.old_data ?? {};
  const newD = entry.new_data ?? {};
  // GPS evidence fields are noise for attendance diffs, but meaningful for office settings.
  const isGeoKey = (k) => /latitude|longitude|accuracy|distance/.test(k);
  const keys = [...new Set([...Object.keys(oldD), ...Object.keys(newD)])].filter(
    (k) => !IGNORED_KEYS.has(k) && (!isGeoKey(k) || entry.entity_type === 'office_settings'),
  );
  let changed = keys.filter((k) => JSON.stringify(oldD[k]) !== JSON.stringify(newD[k]));
  if (entry.action === 'delete' || entry.action === 'create') changed = changed.filter((k) => (entry.action === 'delete' ? oldD[k] : newD[k]) != null);
  if (!changed.length) return null;
  return (
    <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
      {changed.slice(0, 12).map((k) => (
        <div key={k} className="flex flex-wrap items-center gap-1.5 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs ring-1 ring-slate-100">
          <span className="font-semibold text-slate-600">{LABELS[k] ?? k}:</span>
          {entry.action !== 'create' && <span className="text-rose-600 line-through decoration-rose-300">{display(k, oldD[k])}</span>}
          {entry.action !== 'create' && entry.action !== 'delete' && <ArrowRight className="size-3 text-slate-400" />}
          {entry.action !== 'delete' && <span className="font-medium text-emerald-700">{display(k, newD[k])}</span>}
        </div>
      ))}
    </div>
  );
}

export default function AuditLogsPage() {
  const { todayKey } = useOffice();
  const today = todayKey();
  const { byId } = useEmployees();
  const [from, setFrom] = useState(addDays(today, -30));
  const [to, setTo] = useState(today);
  const [entity, setEntity] = useState('all');
  const [entries, setEntries] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    if (!from || !to || from > to) return;
    setStatus('loading');
    let q = supabase
      .from('attendance_audit_logs')
      .select('*')
      .gte('created_at', `${from}T00:00:00+05:30`)
      .lte('created_at', `${to}T23:59:59.999+05:30`)
      .order('created_at', { ascending: false })
      .limit(500);
    if (entity !== 'all') q = q.eq('entity_type', entity);
    const { data, error: err } = await q;
    if (err) {
      setError(err);
      setStatus('error');
      return;
    }
    setEntries(data ?? []);
    setStatus('ready');
  }, [from, to, entity]);

  useEffect(() => {
    load();
  }, [load]);

  const grouped = useMemo(() => {
    const map = new Map();
    for (const e of entries) {
      const k = istDateKey(e.created_at);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(e);
    }
    return [...map.entries()];
  }, [entries]);

  return (
    <div>
      <PageHeader title="Audit log" subtitle="Permanent, tamper-proof record of every administrative change." />

      <Card className="mb-6">
        <div className="flex flex-wrap items-end gap-3 p-4">
          <Input type="date" label="From" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="w-44" />
          <Input type="date" label="To" value={to} max={today} onChange={(e) => setTo(e.target.value)} className="w-44" />
          <Select label="Type" value={entity} onChange={(e) => setEntity(e.target.value)} className="w-48">
            <option value="all">All changes</option>
            <option value="attendance">Attendance corrections</option>
            <option value="employee">Employee changes</option>
            <option value="office_settings">Office settings</option>
            <option value="holiday">Holidays</option>
          </Select>
        </div>
        {from > to && <Alert tone="warning" className="mx-4 mb-4">“From” must be before “To”.</Alert>}
      </Card>

      {status === 'error' ? (
        <Card><ErrorState error={error} onRetry={load} /></Card>
      ) : status === 'loading' ? (
        <PageLoader />
      ) : entries.length === 0 ? (
        <Card><EmptyState icon={ScrollText} title="No changes in this period" /></Card>
      ) : (
        <div className="space-y-6">
          {grouped.map(([dateKey, list]) => (
            <div key={dateKey}>
              <p className="mb-2 text-xs font-semibold tracking-wider text-slate-500 uppercase">{formatDateKey(dateKey)}</p>
              <Card className="divide-y divide-slate-100">
                {list.map((e) => {
                  const emp = e.employee_id ? byId.get(e.employee_id) : null;
                  const empName = emp?.full_name ?? e.new_data?.full_name ?? e.old_data?.full_name;
                  const empCode = emp?.employee_code ?? e.new_data?.employee_code ?? e.old_data?.employee_code;
                  return (
                    <div key={e.id} className="px-5 py-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone={ACTION_TONES[e.action] ?? 'slate'}>{e.action.replace('_', ' ')}</Badge>
                          <span className="text-sm font-semibold text-navy-950">{ENTITY_LABELS[e.entity_type] ?? e.entity_type}</span>
                          {empName && (
                            <span className="text-sm text-slate-600">
                              · {empName} {empCode && <span className="font-mono text-xs text-slate-400">{empCode}</span>}
                            </span>
                          )}
                          {e.attendance_date && <span className="text-sm text-slate-500">· {formatDateKey(e.attendance_date)}</span>}
                        </div>
                        <div className="text-right text-xs text-slate-500">
                          <p className="tabular-nums">{formatDateTime(e.created_at)}</p>
                          <p>by <span className="font-medium text-slate-700">{e.changed_by_name ?? (e.changed_by ? 'Admin' : 'System / SQL')}</span></p>
                        </div>
                      </div>
                      <p className="mt-2 text-sm text-slate-700"><span className="font-medium text-slate-500">Reason:</span> {e.reason}</p>
                      <Changes entry={e} />
                    </div>
                  );
                })}
              </Card>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
