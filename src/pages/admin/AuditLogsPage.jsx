import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlarmClock, ArrowRight, Building2, CalendarHeart, Camera, ClipboardList, Network, ScrollText, Smartphone, UserRound } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useOffice } from '../../context/OfficeContext';
import { useEmployees } from '../../hooks/useEmployees';
import { Card } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { Input, Select } from '../../components/ui/Field';
import { Alert, EmptyState, ErrorState, InlineLoader } from '../../components/ui/Feedback';
import { PageHeader } from '../../components/ui/Layout';
import { addDays, formatDateKey, formatDateTime, formatDuration, formatTime, istDateKey } from '../../lib/time';

const ACTION_TONES = { create: 'green', update: 'blue', delete: 'red', activate: 'green', deactivate: 'red', password_reset: 'amber', register: 'green', block: 'red', unblock: 'green', revoke: 'red', approve_replacement: 'blue', cancel_grant: 'amber', assign_office: 'violet', approve: 'green', reject: 'red' };
const ENTITY = {
  attendance: { label: 'Attendance', icon: ClipboardList, cls: 'bg-brand-50 text-brand-600 ring-brand-100' },
  employee: { label: 'Employee', icon: UserRound, cls: 'bg-violet-50 text-violet-600 ring-violet-100' },
  office_settings: { label: 'Office settings', icon: Building2, cls: 'bg-amber-50 text-amber-600 ring-amber-100' },
  holiday: { label: 'Holiday', icon: CalendarHeart, cls: 'bg-emerald-50 text-emerald-600 ring-emerald-100' },
  device: { label: 'Device', icon: Smartphone, cls: 'bg-sky-50 text-sky-600 ring-sky-100' },
  office: { label: 'Office', icon: Building2, cls: 'bg-teal-50 text-teal-600 ring-teal-100' },
  office_network: { label: 'Office network', icon: Network, cls: 'bg-indigo-50 text-indigo-600 ring-indigo-100' },
  attendance_request: { label: 'Photo attendance request', icon: Camera, cls: 'bg-amber-50 text-amber-600 ring-amber-100' },
  late_punch_request: { label: 'Late punch-in request', icon: AlarmClock, cls: 'bg-rose-50 text-rose-600 ring-rose-100' },
};
const IGNORED_KEYS = new Set(['updated_at', 'created_at', 'id', 'corrected_at', 'corrected_by', 'correction_reason', 'is_corrected', 'updated_by', 'user_id', 'employee_id', 'created_by', 'office_id', 'registered_office_id', 'decided_by', 'attendance_id']);
const LABELS = {
  punch_in_at: 'Punch In', punch_out_at: 'Punch Out', work_minutes: 'Working time', is_late: 'Late', remarks: 'Remarks',
  punch_in_source: 'In source', punch_out_source: 'Out source', full_name: 'Name', employee_code: 'Employee ID', is_active: 'Active',
  radius_m: 'Radius (m)', max_accuracy_m: 'Max accuracy (m)', max_location_age_s: 'Max location age (s)', latitude: 'Latitude',
  longitude: 'Longitude', work_start_time: 'Work start', work_end_time: 'Work end', late_grace_minutes: 'Grace (min)',
  weekly_off_days: 'Weekly offs', holiday_date: 'Date', name: 'Name', date_of_joining: 'Joined', office_name: 'Office name',
  company_name: 'Company name', status: 'Status', device_name: 'Device', device_type: 'Device type', backup_eligible: 'Synced passkey', registration_allowed_until: 'Register until', replaced_devices: 'Replaced devices', require_registered_device: 'Require registered device', address: 'Address', department: 'Department', designation: 'Designation', phone: 'Phone', email: 'Email',
  decided_by_name: 'Decided by', decided_at: 'Decided at', decision_reason: 'Reason',
  office: 'Office', attendance_mode: 'Attendance mode', network: 'Network', label: 'Label', device_class: 'Device class', registered_ip: 'Registered from IP',
};

function display(key, value) {
  if (value === null || value === undefined || value === '') return '—';
  if (key.endsWith('_at') && typeof value === 'string') return formatTime(value);
  if (key === 'work_minutes') return formatDuration(value);
  if (key === 'holiday_date' || key === 'attendance_date' || key === 'date_of_joining') return formatDateKey(value);
  if (key === 'attendance_mode') return value === 'desktop' ? 'Office desktop' : 'Mobile GPS';
  if (key === 'device_class') return value === 'desktop' ? 'Office desktop' : 'Phone';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.map((v) => (v && typeof v === 'object' ? v.device_name || v.status || '…' : v)).join(', ') || '—';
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
        <div key={k} className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-xl bg-slate-50 px-3 py-2 text-xs ring-1 ring-slate-200/60">
          <span className="font-semibold text-slate-600">{LABELS[k] ?? k}:</span>
          {entry.action !== 'create' && <span className="text-rose-600 line-through decoration-rose-300">{display(k, oldD[k])}</span>}
          {entry.action !== 'create' && entry.action !== 'delete' && <ArrowRight className="size-3 text-slate-400" />}
          {entry.action !== 'delete' && <span className="font-semibold text-emerald-700">{display(k, newD[k])}</span>}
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
      <PageHeader eyebrow="Insights" title="Audit log" subtitle="Permanent, tamper-proof record of every administrative change." />

      <Card className="mb-5 sm:mb-6">
        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3 sm:p-5 lg:flex lg:items-end">
          <Input type="date" label="From" value={from} max={to} onChange={(e) => setFrom(e.target.value)} fieldClassName="lg:w-48" />
          <Input type="date" label="To" value={to} max={today} onChange={(e) => setTo(e.target.value)} fieldClassName="lg:w-48" />
          <Select label="Type" value={entity} onChange={(e) => setEntity(e.target.value)} fieldClassName="lg:w-56">
            <option value="all">All changes</option>
            <option value="attendance">Attendance corrections</option>
            <option value="employee">Employee changes</option>
            <option value="office_settings">Office settings</option>
            <option value="holiday">Holidays</option>
            <option value="device">Devices</option>
            <option value="office">Offices</option>
            <option value="office_network">Office networks</option>
            <option value="attendance_request">Photo attendance requests</option>
            <option value="late_punch_request">Late punch-in requests</option>
          </Select>
        </div>
        {from > to && <Alert tone="warning" className="mx-4 mb-4 sm:mx-5">“From” must be before “To”.</Alert>}
      </Card>

      {status === 'error' ? (
        <Card><ErrorState error={error} onRetry={load} /></Card>
      ) : status === 'loading' ? (
        <InlineLoader />
      ) : entries.length === 0 ? (
        <Card><EmptyState icon={ScrollText} title="No changes in this period" description="Administrative changes will appear here." /></Card>
      ) : (
        <div className="space-y-6">
          {grouped.map(([dateKey, list]) => (
            <section key={dateKey}>
              <p className="mb-2.5 text-[11px] font-bold tracking-[0.12em] text-slate-400 uppercase">{formatDateKey(dateKey)}</p>
              <Card className="divide-y divide-slate-100">
                {list.map((e) => {
                  const ent = ENTITY[e.entity_type] ?? ENTITY.attendance;
                  const Icon = ent.icon;
                  const emp = e.employee_id ? byId.get(e.employee_id) : null;
                  const empName = emp?.full_name ?? e.new_data?.full_name ?? e.old_data?.full_name;
                  const empCode = emp?.employee_code ?? e.new_data?.employee_code ?? e.old_data?.employee_code;
                  return (
                    <div key={e.id} className="flex gap-3.5 px-4 py-4 sm:px-5">
                      <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset ${ent.cls}`}>
                        <Icon className="size-[18px]" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-navy-950">{ent.label}</span>
                            <Badge tone={ACTION_TONES[e.action] ?? 'slate'}>{e.action.replace('_', ' ')}</Badge>
                          </div>
                          <p className="text-xs text-slate-500 tabular-nums">{formatDateTime(e.created_at)}</p>
                        </div>
                        <p className="mt-1 text-[13px] text-slate-600">
                          {empName && <>{empName} {empCode && <span className="font-mono text-xs text-slate-400">{empCode}</span>}</>}
                          {e.attendance_date && <span className="text-slate-500">{empName ? ' · ' : ''}{formatDateKey(e.attendance_date)}</span>}
                          <span className="text-slate-400"> · by </span>
                          <span className="font-semibold text-slate-700">{e.changed_by_name ?? (e.changed_by ? 'Admin' : 'System / SQL')}</span>
                        </p>
                        <p className="mt-2 rounded-xl bg-brand-50/60 px-3 py-2 text-[13px] text-navy-800 ring-1 ring-brand-100">
                          <span className="font-semibold">Reason:</span> {e.reason}
                        </p>
                        <Changes entry={e} />
                      </div>
                    </div>
                  );
                })}
              </Card>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
