import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  AlarmClock, ArrowLeft, CalendarCheck2, CalendarDays, CalendarX2, FileSpreadsheet, Hourglass, KeyRound, LogIn, Mail,
  Pencil, Percent, Phone, Plus, Power, UserX,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { Card, CardHeader } from '../../components/ui/Card';
import { Button, IconButton, LinkButton } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Input } from '../../components/ui/Field';
import { Alert, EmptyState, ErrorState, InlineLoader, PageLoader } from '../../components/ui/Feedback';
import { Avatar, SegmentedControl, StatCard, TableWrap } from '../../components/ui/Layout';
import { MonthPicker } from '../../components/attendance/MonthPicker';
import { DayRow, DayStatusBadges, SourceTag } from '../../components/attendance/StatusBadges';
import { CredentialsModal, EmployeeFormModal, EmployeeStatusModal, ResetPasswordModal } from '../../components/admin/EmployeeModals';
import { AttendanceEditModal } from '../../components/admin/AttendanceModals';
import { buildDaysForKeys, joinDateKey, summarizeDays } from '../../lib/attendance';
import { formatDistance } from '../../lib/geo';
import { errorMessage } from '../../lib/errors';
import {
  addDays, dateKeysBetween, formatDateKey, formatDuration, formatMinutesOfDay, formatTime, monthLabel, monthRange, weekdayShort,
} from '../../lib/time';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_RANGE_DAYS = 731;
const PAGE = 1000;

/** Fetches every attendance row of one employee in a date window (paged past the 1000-row API limit). */
async function fetchAttendance(employeeId, start, end) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    let q = supabase.from('attendance').select('*').eq('employee_id', employeeId).order('attendance_date', { ascending: true }).range(from, from + PAGE - 1);
    if (start) q = q.gte('attendance_date', start);
    if (end) q = q.lte('attendance_date', end);
    const { data, error } = await q;
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

export default function EmployeeDetailPage() {
  const { employeeId } = useParams();
  const { admin } = useAuth();
  const { settings, holidays, todayKey } = useOffice();
  const toast = useToast();
  const today = todayKey();

  const [employee, setEmployee] = useState(null);
  const [empStatus, setEmpStatus] = useState('loading');
  const [empError, setEmpError] = useState(null);

  const [mode, setMode] = useState('month');
  const [month, setMonth] = useState(today.slice(0, 7));
  const [range, setRange] = useState({ from: addDays(today, -29), to: today });

  const [records, setRecords] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [exporting, setExporting] = useState(false);

  const [editOpen, setEditOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [credentials, setCredentials] = useState(null);
  const [dayEdit, setDayEdit] = useState(null); // { record?, dateKey }

  // ── Employee ─────────────────────────────────────────────────────────
  const loadEmployee = useCallback(async () => {
    if (!UUID_RE.test(employeeId ?? '')) {
      setEmpStatus('notfound');
      return;
    }
    setEmpStatus('loading');
    const { data, error: err } = await supabase.from('employees').select('*').eq('id', employeeId).maybeSingle();
    if (err) {
      setEmpError(err);
      setEmpStatus('error');
    } else if (!data) {
      setEmpStatus('notfound');
    } else {
      setEmployee(data);
      setEmpStatus('ready');
    }
  }, [employeeId]);

  useEffect(() => {
    loadEmployee();
  }, [loadEmployee]);

  // ── Period ───────────────────────────────────────────────────────────
  const rangeError = useMemo(() => {
    if (mode !== 'range') return null;
    if (!range.from || !range.to) return 'Choose both dates.';
    if (range.from > range.to) return '“From” must be before “To”.';
    if (dateKeysBetween(range.from, range.to).length > MAX_RANGE_DAYS) return 'Choose at most 2 years.';
    return null;
  }, [mode, range]);

  const query = useMemo(() => {
    if (mode === 'month') {
      const r = monthRange(month);
      return { start: r.start, end: r.end };
    }
    if (mode === 'range') return { start: range.from, end: range.to };
    return { start: null, end: today };
  }, [mode, month, range, today]);

  const loadRecords = useCallback(async () => {
    if (!employee || rangeError) return;
    setStatus('loading');
    try {
      setRecords(await fetchAttendance(employee.id, query.start, query.end));
      setStatus('ready');
    } catch (err) {
      setError(err);
      setStatus('error');
    }
  }, [employee, query.start, query.end, rangeError]);

  useEffect(() => {
    loadRecords();
  }, [loadRecords]);

  // Effective window shown: never before joining (or the first record), never after today.
  const period = useMemo(() => {
    if (!employee) return null;
    const joinKey = joinDateKey(employee) ?? today;
    const firstRecord = records[0]?.attendance_date;
    const earliest = firstRecord && firstRecord < joinKey ? firstRecord : joinKey;
    let start = query.start ?? earliest;
    let end = query.end > today ? today : query.end;
    if (mode === 'all' && start > end) start = end;
    const label =
      mode === 'month' ? monthLabel(month) : mode === 'range' ? `${formatDateKey(range.from)} – ${formatDateKey(range.to)}` : `All time (${formatDateKey(start)} – ${formatDateKey(end)})`;
    const slug = mode === 'month' ? month : mode === 'range' ? `${range.from}_to_${range.to}` : `all-time_${start}_to_${end}`;
    return { start, end, label, slug };
  }, [employee, records, query, mode, month, range, today]);

  const days = useMemo(() => {
    if (!period || period.start > period.end) return [];
    return buildDaysForKeys({ dateKeys: dateKeysBetween(period.start, period.end), todayKey: today, records, settings, holidays, employee }).filter(
      (d) => d.status !== 'upcoming' && d.status !== 'not_joined',
    );
  }, [period, today, records, settings, holidays, employee]);

  const summary = useMemo(() => summarizeDays(days), [days]);
  const newestFirst = useMemo(() => [...days].reverse(), [days]);

  const exportExcel = async () => {
    if (!days.length) {
      toast.warning('There is no attendance in this period to export.');
      return;
    }
    setExporting(true);
    try {
      const { exportEmployeeAttendance } = await import('../../lib/excel');
      await exportEmployeeAttendance({
        employee,
        days,
        summary,
        periodLabel: period.label,
        generatedBy: admin?.full_name,
        filename: `PQ-Attendance-${employee.employee_code}-${period.slug}.xlsx`,
      });
      toast.success(`${employee.full_name}'s attendance (${period.label}) downloaded.`, { title: 'Excel exported' });
    } catch (err) {
      toast.error(errorMessage(err, 'Export failed.'));
    } finally {
      setExporting(false);
    }
  };

  // ── Render ───────────────────────────────────────────────────────────
  if (empStatus === 'loading' || !settings) return <PageLoader label="Loading employee…" />;
  if (empStatus === 'error') return <Card><ErrorState error={empError} onRetry={loadEmployee} /></Card>;
  if (empStatus === 'notfound') {
    return (
      <Card>
        <EmptyState
          icon={UserX}
          title="Employee not found"
          description="This employee does not exist or the link is incorrect."
          action={<LinkButton to="/admin/employees" icon={ArrowLeft}>Back to employees</LinkButton>}
        />
      </Card>
    );
  }

  return (
    <div className="space-y-5 sm:space-y-6">
      <LinkButton to="/admin/employees" variant="ghost" size="sm" icon={ArrowLeft} className="-ml-2">All employees</LinkButton>

      {/* Profile */}
      <div className="bg-hero relative overflow-hidden rounded-[28px] p-5 text-white shadow-elevated sm:p-7">
        <div className="bg-grid pointer-events-none absolute inset-0 opacity-50 [mask-image:radial-gradient(ellipse_at_top_right,black,transparent_70%)]" />
        <div className="relative flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-center gap-4">
            <Avatar name={employee.full_name} size="xl" className="ring-4 ring-white/20" />
            <div className="min-w-0">
              <h1 className="truncate text-2xl font-extrabold tracking-tight sm:text-[28px]">{employee.full_name}</h1>
              <p className="mt-0.5 truncate text-sm text-navy-200">{[employee.designation, employee.department].filter(Boolean).join(' · ') || 'Employee'}</p>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <span className="rounded-lg bg-white/10 px-2.5 py-1 font-mono text-xs font-bold tracking-wider ring-1 ring-white/15">{employee.employee_code}</span>
                <Badge tone={employee.is_active ? 'green' : 'slate'} dot>{employee.is_active ? 'Active' : 'Inactive'}</Badge>
                {!employee.user_id && <Badge tone="amber">No login</Badge>}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <Button variant="accent" icon={FileSpreadsheet} loading={exporting} onClick={exportExcel} className="col-span-2 sm:col-span-1">Export Excel</Button>
            <Button variant="glass" icon={Pencil} onClick={() => setEditOpen(true)}>Edit</Button>
            <Button variant="glass" icon={KeyRound} onClick={() => setResetOpen(true)}>Password</Button>
            <Button variant="glass" icon={Power} onClick={() => setStatusOpen(true)} className="col-span-2 sm:col-span-1">
              {employee.is_active ? 'Deactivate' : 'Activate'}
            </Button>
          </div>
        </div>
        <div className="relative mt-6 grid grid-cols-1 gap-2 text-[13px] sm:grid-cols-3">
          {[
            [Phone, employee.phone || 'No phone'],
            [Mail, employee.email || 'No email'],
            [CalendarDays, employee.date_of_joining ? `Joined ${formatDateKey(employee.date_of_joining)}` : 'Joining date not set'],
          ].map(([Icon, text]) => (
            <div key={text} className="flex min-w-0 items-center gap-2.5 rounded-xl bg-white/[0.07] px-3 py-2.5 ring-1 ring-white/10">
              <Icon className="size-4 shrink-0 text-brand-300" />
              <span className="truncate text-navy-100">{text}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Period */}
      <Card>
        <div className="flex flex-col gap-3 p-4 sm:p-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
            <SegmentedControl
              value={mode}
              onChange={setMode}
              options={[{ value: 'month', label: 'Month' }, { value: 'range', label: 'Date range' }, { value: 'all', label: 'All time' }]}
            />
            {mode === 'month' && <MonthPicker value={month} onChange={setMonth} max={today.slice(0, 7)} className="w-full sm:w-auto" />}
            {mode === 'range' && (
              <div className="grid grid-cols-2 gap-2">
                <Input type="date" label="From" value={range.from} max={today} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
                <Input type="date" label="To" value={range.to} max={today} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
              </div>
            )}
          </div>
          <p className="text-xs font-medium text-slate-500">Showing <b className="text-navy-950">{period?.label}</b></p>
        </div>
        {rangeError && <Alert tone="warning" className="mx-4 mb-4 sm:mx-5">{rangeError}</Alert>}
      </Card>

      {status === 'error' ? (
        <Card><ErrorState error={error} onRetry={loadRecords} /></Card>
      ) : status === 'loading' ? (
        <InlineLoader label="Loading attendance…" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-6">
            <StatCard label="Present" value={summary.present} hint={`of ${summary.workingDays} working days`} icon={CalendarCheck2} tone="green" />
            <StatCard label="Absent" value={summary.absent} hint="Working days missed" icon={CalendarX2} tone="red" />
            <StatCard label="Late" value={summary.late} hint="After grace period" icon={AlarmClock} tone="amber" />
            <StatCard label="Total hours" value={formatDuration(summary.totalMinutes)} hint={summary.avgMinutes != null ? `Avg ${formatDuration(summary.avgMinutes)}/day` : 'No completed days'} icon={Hourglass} tone="blue" />
            <StatCard label="Avg punch in" value={formatMinutesOfDay(summary.avgPunchIn)} hint={`Avg out ${formatMinutesOfDay(summary.avgPunchOut)}`} icon={LogIn} tone="violet" />
            <StatCard label="Attendance" value={summary.attendancePct != null ? `${summary.attendancePct}%` : '—'} hint={summary.missingPunchOut ? `${summary.missingPunchOut} missing punch out` : 'No missing punches'} icon={Percent} tone="navy" />
          </div>

          <Card>
            <CardHeader
              title="Daily attendance"
              subtitle={`${days.length} days · ${period?.label}`}
              icon={CalendarDays}
              tone="emerald"
              actions={<Button variant="secondary" size="sm" icon={FileSpreadsheet} loading={exporting} onClick={exportExcel}>Export Excel</Button>}
            />
            {days.length === 0 ? (
              <EmptyState icon={CalendarDays} title="No days in this period" description="The employee had not joined yet, or the period is empty." />
            ) : (
              <>
                <TableWrap className="hidden md:block">
                  <table className="table-modern">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Punch In</th>
                        <th>Punch Out</th>
                        <th>Working hours</th>
                        <th>Status</th>
                        <th>GPS (in)</th>
                        <th>Remarks</th>
                        <th className="text-right">Fix</th>
                      </tr>
                    </thead>
                    <tbody>
                      {newestFirst.map((d) => (
                        <tr key={d.dateKey} className={d.status === 'absent' ? 'bg-rose-50/40' : ''}>
                          <td>
                            <p className="font-semibold text-slate-900">{formatDateKey(d.dateKey)}</p>
                            <p className="text-xs text-slate-500">{d.dateKey === today ? 'Today' : weekdayShort(d.dateKey)}</p>
                          </td>
                          <td className="font-medium tabular-nums">{formatTime(d.record?.punch_in_at)}<SourceTag source={d.record?.punch_in_source} /></td>
                          <td className="font-medium tabular-nums">{formatTime(d.record?.punch_out_at)}<SourceTag source={d.record?.punch_out_source} /></td>
                          <td className="font-semibold text-navy-950 tabular-nums">{d.record?.work_minutes != null ? formatDuration(d.record.work_minutes) : '—'}</td>
                          <td><DayStatusBadges day={d} /></td>
                          <td className="text-xs text-slate-500 tabular-nums">{d.record ? formatDistance(d.record.punch_in_distance_m) : '—'}</td>
                          <td className="max-w-[220px] truncate text-xs text-slate-500" title={d.record?.remarks || d.record?.correction_reason || ''}>
                            {d.record?.remarks || d.record?.correction_reason || ''}
                          </td>
                          <td className="text-right">
                            {d.record ? (
                              <IconButton icon={Pencil} label="Correct attendance" onClick={() => setDayEdit({ record: d.record, dateKey: d.dateKey })} />
                            ) : d.status === 'absent' || d.status === 'pending' ? (
                              <IconButton icon={Plus} label="Add missed punch" tone="brand" onClick={() => setDayEdit({ dateKey: d.dateKey })} />
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-navy-900 text-white">
                        <td className="rounded-bl-2xl px-5 py-3.5 font-bold">TOTAL</td>
                        <td className="px-4 py-3.5 text-sm font-semibold" colSpan={2}>{summary.present} days present</td>
                        <td className="px-4 py-3.5 font-display text-base font-extrabold tabular-nums">{formatDuration(summary.totalMinutes)}</td>
                        <td className="rounded-br-2xl px-4 py-3.5 pr-5 text-sm text-navy-100" colSpan={4}>
                          {summary.absent} absent · {summary.late} late · {summary.missingPunchOut} missing punch out
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </TableWrap>

                <div className="divide-y divide-slate-100 md:hidden">
                  {newestFirst.map((d) => (
                    <DayRow
                      key={d.dateKey}
                      day={d}
                      todayKey={today}
                      onClick={d.record || d.status === 'absent' || d.status === 'pending' ? () => setDayEdit({ record: d.record ?? undefined, dateKey: d.dateKey }) : undefined}
                    />
                  ))}
                  <div className="flex items-center justify-between gap-3 rounded-b-2xl bg-navy-900 px-4 py-4 text-white">
                    <div>
                      <p className="text-[11px] font-bold tracking-[0.1em] text-brand-300 uppercase">Total</p>
                      <p className="mt-0.5 text-xs text-navy-100">{summary.present} present · {summary.absent} absent · {summary.late} late</p>
                    </div>
                    <p className="font-display text-xl font-extrabold tabular-nums">{formatDuration(summary.totalMinutes)}</p>
                  </div>
                </div>
              </>
            )}
          </Card>
        </>
      )}

      <EmployeeFormModal
        open={editOpen}
        employee={employee}
        onClose={() => setEditOpen(false)}
        onSaved={(emp) => {
          setEmployee(emp);
          setEditOpen(false);
        }}
      />
      <ResetPasswordModal
        employee={resetOpen ? employee : null}
        onClose={() => setResetOpen(false)}
        onDone={(creds) => {
          setResetOpen(false);
          setCredentials(creds);
          loadEmployee();
        }}
      />
      <EmployeeStatusModal
        employee={statusOpen ? employee : null}
        onClose={() => setStatusOpen(false)}
        onDone={(emp) => {
          setEmployee(emp);
          setStatusOpen(false);
        }}
      />
      <CredentialsModal credentials={credentials} onClose={() => setCredentials(null)} />
      <AttendanceEditModal
        open={Boolean(dayEdit)}
        record={dayEdit?.record}
        employee={employee}
        dateKey={dayEdit?.dateKey}
        employees={[employee]}
        onClose={() => setDayEdit(null)}
        onSaved={() => {
          setDayEdit(null);
          loadRecords();
        }}
      />
    </div>
  );
}
