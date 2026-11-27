import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { AlarmClock, BarChart3, CalendarDays, ChevronDown, FileSpreadsheet, Hourglass, Percent, Search } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { matchesEmployee, useEmployees } from '../../hooks/useEmployees';
import { Card, CardHeader } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { EmployeeCell, PageHeader, StatCard, TableWrap } from '../../components/ui/Layout';
import { MonthPicker } from '../../components/attendance/MonthPicker';
import { DayStatusBadges } from '../../components/attendance/StatusBadges';
import { buildMonthlyReport } from '../../lib/attendance';
import { errorMessage } from '../../lib/errors';
import { formatDateKey, formatDuration, formatMinutesOfDay, formatTime, monthLabel, monthRange, weekdayShort } from '../../lib/time';

function PctBar({ value }) {
  if (value == null) return <span className="text-slate-400">—</span>;
  const color = value >= 90 ? 'bg-emerald-500' : value >= 75 ? 'bg-amber-500' : 'bg-rose-500';
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-100">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${value}%` }} />
      </div>
      <span className="text-xs font-semibold text-slate-700 tabular-nums">{value}%</span>
    </div>
  );
}

export default function ReportsPage() {
  const { admin } = useAuth();
  const { settings, holidays, todayKey } = useOffice();
  const toast = useToast();
  const today = todayKey();
  const { employees, status: empStatus, error: empError } = useEmployees();

  const [month, setMonth] = useState(today.slice(0, 7));
  const [records, setRecords] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(null);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    setStatus('loading');
    const { start, end } = monthRange(month);
    const { data, error: err } = await supabase.from('attendance').select('*').gte('attendance_date', start).lte('attendance_date', end);
    if (err) {
      setError(err);
      setStatus('error');
      return;
    }
    setRecords(data ?? []);
    setStatus('ready');
  }, [month]);

  useEffect(() => {
    load();
  }, [load]);

  const report = useMemo(() => {
    const withRecords = new Set(records.map((r) => r.employee_id));
    const included = employees.filter((e) => e.is_active || withRecords.has(e.id));
    return buildMonthlyReport({ employees: included, records, monthKey: month, todayKey: today, settings, holidays });
  }, [employees, records, month, today, settings, holidays]);

  const visible = useMemo(() => report.filter((r) => matchesEmployee(r.employee, query)), [report, query]);

  const overall = useMemo(() => {
    const t = { present: 0, absent: 0, late: 0, minutes: 0, pctSum: 0, pctCount: 0 };
    for (const { summary: s } of visible) {
      t.present += s.present;
      t.absent += s.absent;
      t.late += s.late;
      t.minutes += s.totalMinutes;
      if (s.attendancePct != null) {
        t.pctSum += s.attendancePct;
        t.pctCount += 1;
      }
    }
    return { ...t, pct: t.pctCount ? Math.round(t.pctSum / t.pctCount) : null };
  }, [visible]);

  const exportExcel = async () => {
    if (!visible.length) {
      toast.warning('Nothing to export.');
      return;
    }
    setExporting(true);
    try {
      const { exportMonthlyReport } = await import('../../lib/excel');
      await exportMonthlyReport({ monthKey: month, report: visible, generatedBy: admin?.full_name });
      toast.success(`Monthly report for ${monthLabel(month)} downloaded.`);
    } catch (err) {
      toast.error(errorMessage(err, 'Export failed.'));
    } finally {
      setExporting(false);
    }
  };

  if (empStatus === 'loading') return <PageLoader />;
  if (empStatus === 'error') return <Card><ErrorState error={empError} /></Card>;

  return (
    <div>
      <PageHeader
        title="Monthly reports"
        subtitle="Present, absent and late days with working hours for every employee."
        actions={
          <>
            <MonthPicker value={month} onChange={(m) => { setMonth(m); setExpanded(null); }} max={today.slice(0, 7)} />
            <Button icon={FileSpreadsheet} loading={exporting} onClick={exportExcel}>Download Excel</Button>
          </>
        }
      />

      {status === 'error' ? (
        <Card><ErrorState error={error} onRetry={load} /></Card>
      ) : status === 'loading' ? (
        <PageLoader />
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <StatCard label="Present days" value={overall.present} hint={`${visible.length} employees`} icon={CalendarDays} tone="green" />
            <StatCard label="Absent days" value={overall.absent} icon={CalendarDays} tone="red" />
            <StatCard label="Late days" value={overall.late} icon={AlarmClock} tone="amber" />
            <StatCard label="Total hours" value={formatDuration(overall.minutes)} hint={overall.pct != null ? `Avg attendance ${overall.pct}%` : undefined} icon={Hourglass} tone="blue" />
          </div>

          <Card>
            <CardHeader
              title={`Report · ${monthLabel(month)}`}
              subtitle="Click a row to see daily punch times"
              icon={BarChart3}
              actions={
                <div className="relative w-56">
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Employee ID or name" className="input h-9 pl-9" aria-label="Search employees" />
                </div>
              }
            />
            {visible.length === 0 ? (
              <EmptyState icon={BarChart3} title="No employees to report" />
            ) : (
              <TableWrap>
                <table className="table-modern">
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th className="text-center">Present</th>
                      <th className="text-center">Absent</th>
                      <th className="text-center">Late</th>
                      <th className="text-center">No punch out</th>
                      <th>Total hours</th>
                      <th>Avg in</th>
                      <th>Avg out</th>
                      <th><span className="inline-flex items-center gap-1"><Percent className="size-3" /> Attendance</span></th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map(({ employee, days, summary: s }) => {
                      const open = expanded === employee.id;
                      return (
                        <Fragment key={employee.id}>
                          <tr className="cursor-pointer" onClick={() => setExpanded(open ? null : employee.id)}>
                            <td><EmployeeCell employee={employee} /></td>
                            <td className="text-center font-semibold text-emerald-700 tabular-nums">{s.present}</td>
                            <td className="text-center font-semibold text-rose-600 tabular-nums">{s.absent}</td>
                            <td className="text-center font-semibold text-amber-600 tabular-nums">{s.late}</td>
                            <td className="text-center tabular-nums">{s.missingPunchOut}</td>
                            <td className="font-semibold text-navy-950 tabular-nums">{formatDuration(s.totalMinutes)}</td>
                            <td className="tabular-nums">{formatMinutesOfDay(s.avgPunchIn)}</td>
                            <td className="tabular-nums">{formatMinutesOfDay(s.avgPunchOut)}</td>
                            <td><PctBar value={s.attendancePct} /></td>
                            <td className="text-right">
                              <ChevronDown className={`inline size-4 text-slate-400 transition ${open ? 'rotate-180' : ''}`} />
                            </td>
                          </tr>
                          {open && (
                            <tr className="hover:bg-transparent">
                              <td colSpan={10} className="bg-slate-50/70 p-0">
                                <div className="grid gap-2 p-4 sm:grid-cols-2 xl:grid-cols-3">
                                  {days.filter((d) => d.status !== 'upcoming' && d.status !== 'not_joined').map((d) => (
                                    <div key={d.dateKey} className="flex items-center justify-between gap-3 rounded-xl bg-white px-3 py-2 ring-1 ring-slate-100">
                                      <div className="min-w-0">
                                        <p className="text-xs font-semibold text-slate-800">{formatDateKey(d.dateKey)} <span className="font-normal text-slate-400">{weekdayShort(d.dateKey)}</span></p>
                                        <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                                          {d.record ? `${formatTime(d.record.punch_in_at)} → ${formatTime(d.record.punch_out_at)} · ${d.record.work_minutes != null ? formatDuration(d.record.work_minutes) : '—'}` : ' '}
                                        </p>
                                      </div>
                                      <DayStatusBadges day={d} />
                                    </div>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
