import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { AlarmClock, BarChart3, CalendarCheck2, CalendarX2, ChevronDown, FileSpreadsheet, Hourglass } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { matchesEmployee, useEmployees } from '../../hooks/useEmployees';
import { Card, CardHeader } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { SearchInput } from '../../components/ui/Field';
import { EmptyState, ErrorState, InlineLoader, PageLoader } from '../../components/ui/Feedback';
import { Avatar, EmployeeCell, MobileList, PageHeader, StatCard, TableWrap } from '../../components/ui/Layout';
import { MonthPicker } from '../../components/attendance/MonthPicker';
import { DayStatusBadges } from '../../components/attendance/StatusBadges';
import { buildMonthlyReport } from '../../lib/attendance';
import { errorMessage } from '../../lib/errors';
import { formatDateKey, formatDuration, formatMinutesOfDay, formatTime, monthLabel, monthRange, weekdayShort } from '../../lib/time';

function PctBar({ value, wide = false }) {
  if (value == null) return <span className="text-slate-400">—</span>;
  const color = value >= 90 ? 'from-emerald-400 to-emerald-500' : value >= 75 ? 'from-amber-400 to-amber-500' : 'from-rose-400 to-rose-500';
  return (
    <div className="flex items-center gap-2.5">
      <div className={`h-2 overflow-hidden rounded-full bg-slate-100 ${wide ? 'flex-1' : 'w-20'}`}>
        <div className={`h-full rounded-full bg-linear-to-r ${color}`} style={{ width: `${value}%` }} />
      </div>
      <span className="text-xs font-bold text-slate-700 tabular-nums">{value}%</span>
    </div>
  );
}

function DailyGrid({ days }) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
      {days.filter((d) => d.status !== 'upcoming' && d.status !== 'not_joined').map((d) => (
        <div key={d.dateKey} className="flex items-center justify-between gap-3 rounded-xl bg-white px-3 py-2.5 ring-1 ring-slate-200/70">
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-800">
              {formatDateKey(d.dateKey)} <span className="font-medium text-slate-400">{weekdayShort(d.dateKey)}</span>
            </p>
            <p className="mt-0.5 truncate text-xs text-slate-500 tabular-nums">
              {d.record ? `${formatTime(d.record.punch_in_at)} → ${formatTime(d.record.punch_out_at)} · ${d.record.work_minutes != null ? formatDuration(d.record.work_minutes) : '—'}` : ' '}
            </p>
          </div>
          <DayStatusBadges day={d} compact />
        </div>
      ))}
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
        eyebrow="Insights"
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
        <InlineLoader />
      ) : (
        <div className="space-y-5 sm:space-y-6">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <StatCard label="Present days" value={overall.present} hint={`${visible.length} employees`} icon={CalendarCheck2} tone="green" />
            <StatCard label="Absent days" value={overall.absent} hint="Working days missed" icon={CalendarX2} tone="red" />
            <StatCard label="Late days" value={overall.late} hint="After grace period" icon={AlarmClock} tone="amber" />
            <StatCard label="Total hours" value={formatDuration(overall.minutes)} hint={overall.pct != null ? `Avg attendance ${overall.pct}%` : undefined} icon={Hourglass} tone="blue" />
          </div>

          <Card>
            <CardHeader title={`Report · ${monthLabel(month)}`} subtitle="Tap an employee to see daily punch times" icon={BarChart3} />
            <div className="border-b border-slate-100 p-4 sm:px-5">
              <SearchInput value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by ID or name" className="sm:max-w-xs" aria-label="Search employees" />
            </div>
            {visible.length === 0 ? (
              <EmptyState icon={BarChart3} title="No employees to report" />
            ) : (
              <>
                <TableWrap className="hidden md:block">
                  <table className="table-modern">
                    <thead>
                      <tr>
                        <th>Employee</th>
                        <th className="text-center">Present</th>
                        <th className="text-center">Absent</th>
                        <th className="text-center">Late</th>
                        <th className="text-center">No out</th>
                        <th>Total hours</th>
                        <th>Avg in</th>
                        <th>Avg out</th>
                        <th>Attendance</th>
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
                              <td className="text-center font-bold text-emerald-600 tabular-nums">{s.present}</td>
                              <td className="text-center font-bold text-rose-600 tabular-nums">{s.absent}</td>
                              <td className="text-center font-bold text-amber-600 tabular-nums">{s.late}</td>
                              <td className="text-center tabular-nums">{s.missingPunchOut}</td>
                              <td className="font-bold text-navy-950 tabular-nums">{formatDuration(s.totalMinutes)}</td>
                              <td className="tabular-nums">{formatMinutesOfDay(s.avgPunchIn)}</td>
                              <td className="tabular-nums">{formatMinutesOfDay(s.avgPunchOut)}</td>
                              <td><PctBar value={s.attendancePct} /></td>
                              <td className="text-right">
                                <ChevronDown className={`inline size-4 text-slate-400 transition ${open ? 'rotate-180' : ''}`} />
                              </td>
                            </tr>
                            {open && (
                              <tr className="hover:bg-transparent">
                                <td colSpan={10} className="bg-slate-50/80 p-4">
                                  <DailyGrid days={days} />
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </TableWrap>

                <MobileList>
                  {visible.map(({ employee, days, summary: s }) => {
                    const open = expanded === employee.id;
                    return (
                      <li key={employee.id}>
                        <button type="button" onClick={() => setExpanded(open ? null : employee.id)} className="w-full px-4 py-4 text-left" aria-expanded={open}>
                          <div className="flex items-center gap-3">
                            <Avatar name={employee.full_name} />
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-semibold text-navy-950">{employee.full_name}</p>
                              <p className="font-mono text-xs text-slate-500">{employee.employee_code}</p>
                            </div>
                            <ChevronDown className={`size-5 text-slate-400 transition ${open ? 'rotate-180' : ''}`} />
                          </div>
                          <div className="mt-3 grid grid-cols-4 gap-2 text-center">
                            {[
                              ['Present', s.present, 'text-emerald-600'],
                              ['Absent', s.absent, 'text-rose-600'],
                              ['Late', s.late, 'text-amber-600'],
                              ['Hours', formatDuration(s.totalMinutes), 'text-navy-950'],
                            ].map(([k, v, cls]) => (
                              <div key={k} className="rounded-xl bg-slate-50 px-1 py-2 ring-1 ring-slate-200/60">
                                <p className={`font-display text-[15px] font-extrabold tabular-nums ${cls}`}>{v}</p>
                                <p className="text-[10px] font-semibold tracking-wide text-slate-400 uppercase">{k}</p>
                              </div>
                            ))}
                          </div>
                          <div className="mt-3">
                            <PctBar value={s.attendancePct} wide />
                          </div>
                        </button>
                        {open && (
                          <div className="bg-slate-50/80 px-4 pb-4">
                            <DailyGrid days={days} />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </MobileList>
              </>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
