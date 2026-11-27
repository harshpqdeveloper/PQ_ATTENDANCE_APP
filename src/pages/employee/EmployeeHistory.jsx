import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlarmClock, CalendarCheck2, CalendarX2, History, Hourglass, MapPinned, Percent } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useOffice } from '../../context/OfficeContext';
import { Card, CardHeader } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { PageHeader, StatCard, TableWrap } from '../../components/ui/Layout';
import { MonthPicker } from '../../components/attendance/MonthPicker';
import { DayStatusBadges, SourceTag } from '../../components/attendance/StatusBadges';
import { buildMonthDays, RESULT_LABELS, summarizeDays } from '../../lib/attendance';
import { formatDistance } from '../../lib/geo';
import { formatDateKey, formatDateTime, formatDuration, formatMinutesOfDay, formatTime, monthLabel, monthRange, weekdayShort } from '../../lib/time';


export default function EmployeeHistory() {
  const { employee } = useAuth();
  const { settings, holidays, todayKey } = useOffice();
  const today = todayKey();
  const [monthKey, setMonthKey] = useState(today.slice(0, 7));
  const [records, setRecords] = useState([]);
  const [attempts, setAttempts] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setStatus('loading');
    const { start, end } = monthRange(monthKey);
    try {
      const [att, logs] = await Promise.all([
        supabase.from('attendance').select('*').eq('employee_id', employee.id).gte('attendance_date', start).lte('attendance_date', end),
        supabase
          .from('attendance_location_logs')
          .select('id, action, accepted, result_code, distance_m, accuracy_m, server_time')
          .eq('employee_id', employee.id)
          .gte('server_time', `${start}T00:00:00+05:30`)
          .lte('server_time', `${end}T23:59:59.999+05:30`)
          .order('server_time', { ascending: false })
          .limit(50),
      ]);
      if (att.error) throw att.error;
      if (logs.error) throw logs.error;
      setRecords(att.data ?? []);
      setAttempts(logs.data ?? []);
      setStatus('ready');
    } catch (e) {
      setError(e);
      setStatus('error');
    }
  }, [employee.id, monthKey]);

  useEffect(() => {
    load();
  }, [load]);

  const days = useMemo(
    () => buildMonthDays({ monthKey, todayKey: today, records, settings, holidays, employee }),
    [monthKey, today, records, settings, holidays, employee],
  );
  const summary = useMemo(() => summarizeDays(days), [days]);
  const visibleDays = useMemo(() => days.filter((d) => d.status !== 'upcoming' && d.status !== 'not_joined').reverse(), [days]);

  return (
    <div>
      <PageHeader
        title="Attendance history"
        subtitle={`Your day-by-day attendance for ${monthLabel(monthKey)}.`}
        actions={<MonthPicker value={monthKey} onChange={setMonthKey} max={today.slice(0, 7)} />}
      />

      {status === 'error' ? (
        <Card><ErrorState error={error} onRetry={load} /></Card>
      ) : status === 'loading' ? (
        <PageLoader />
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
            <StatCard label="Present" value={summary.present} icon={CalendarCheck2} tone="green" hint={`${summary.workingDays} working days`} />
            <StatCard label="Absent" value={summary.absent} icon={CalendarX2} tone="red" />
            <StatCard label="Late" value={summary.late} icon={AlarmClock} tone="amber" />
            <StatCard label="Total hours" value={formatDuration(summary.totalMinutes)} icon={Hourglass} tone="blue" hint={summary.avgMinutes != null ? `Avg ${formatDuration(summary.avgMinutes)}/day` : undefined} />
            <StatCard label="Attendance" value={summary.attendancePct != null ? `${summary.attendancePct}%` : '—'} icon={Percent} tone="navy" hint={`Avg in ${formatMinutesOfDay(summary.avgPunchIn)}`} />
          </div>

          <Card>
            <CardHeader title="Daily attendance" subtitle={`${visibleDays.length} days`} icon={History} />
            {visibleDays.length === 0 ? (
              <EmptyState title="No days to show" description="There is no attendance data for this month yet." />
            ) : (
              <TableWrap>
                <table className="table-modern">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Punch In</th>
                      <th>Punch Out</th>
                      <th>Working hours</th>
                      <th>Status</th>
                      <th>Remarks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleDays.map((d) => (
                      <tr key={d.dateKey} className={d.status === 'absent' ? 'bg-rose-50/30' : ''}>
                        <td>
                          <p className="font-medium text-slate-900">{formatDateKey(d.dateKey)}</p>
                          <p className="text-xs text-slate-500">{d.dateKey === today ? 'Today' : weekdayShort(d.dateKey)}</p>
                        </td>
                        <td className="tabular-nums">
                          {formatTime(d.record?.punch_in_at)}
                          <SourceTag source={d.record?.punch_in_source} />
                        </td>
                        <td className="tabular-nums">
                          {formatTime(d.record?.punch_out_at)}
                          <SourceTag source={d.record?.punch_out_source} />
                        </td>
                        <td className="font-medium tabular-nums">{d.record?.work_minutes != null ? formatDuration(d.record.work_minutes) : '—'}</td>
                        <td><DayStatusBadges day={d} /></td>
                        <td className="max-w-xs truncate text-xs text-slate-500" title={d.record?.remarks || ''}>{d.record?.remarks || ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </Card>

          <Card>
            <CardHeader title="My punch attempts" subtitle="Every Punch In / Punch Out attempt is verified and logged" icon={MapPinned} />
            {attempts.length === 0 ? (
              <EmptyState title="No attempts this month" icon={MapPinned} />
            ) : (
              <TableWrap>
                <table className="table-modern">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Action</th>
                      <th>Result</th>
                      <th>Distance</th>
                      <th>Accuracy</th>
                    </tr>
                  </thead>
                  <tbody>
                    {attempts.map((a) => (
                      <tr key={a.id}>
                        <td className="tabular-nums">{formatDateTime(a.server_time)}</td>
                        <td>{a.action === 'in' ? 'Punch In' : 'Punch Out'}</td>
                        <td>
                          <Badge tone={a.accepted ? 'green' : 'red'} dot>{RESULT_LABELS[a.result_code] ?? a.result_code}</Badge>
                        </td>
                        <td className="tabular-nums">{formatDistance(a.distance_m)}</td>
                        <td className="tabular-nums">{a.accuracy_m != null ? `±${Math.round(a.accuracy_m)} m` : '—'}</td>
                      </tr>
                    ))}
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

