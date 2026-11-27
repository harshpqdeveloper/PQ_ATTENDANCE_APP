import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlarmClock, ArrowRight, Briefcase, CheckCircle2, ClipboardList, PartyPopper, RefreshCw, ShieldAlert, UserCheck,
  UserX, Users,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useOffice } from '../../context/OfficeContext';
import { useNow } from '../../hooks/useNow';
import { Card, CardHeader } from '../../components/ui/Card';
import { Button, LinkButton } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Alert, EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { EmployeeCell, PageHeader, SegmentedControl, StatCard, TableWrap } from '../../components/ui/Layout';
import { DayStatusBadges, SourceTag } from '../../components/attendance/StatusBadges';
import { dayStatus, holidayMapOf, joinDateKey, liveWorkMinutes, RESULT_LABELS } from '../../lib/attendance';
import { formatDistance } from '../../lib/geo';
import { formatClockTime, formatDuration, formatLongDate, formatTime, greetingFor, istMinutesOfDay } from '../../lib/time';

function LiveHours({ record }) {
  const now = useNow(30000);
  const mins = liveWorkMinutes(record, now);
  return <span className="tabular-nums">{mins == null ? '—' : formatDuration(mins)}</span>;
}

export default function AdminDashboard() {
  const { admin } = useAuth();
  const { settings, holidays, todayKey } = useOffice();
  const today = todayKey();
  const now = useNow(60000);

  const [employees, setEmployees] = useState([]);
  const [records, setRecords] = useState([]);
  const [rejected, setRejected] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState('all');
  const [lastUpdated, setLastUpdated] = useState(null);
  const debounceRef = useRef(null);

  const load = useCallback(async () => {
    const [emp, att, logs] = await Promise.all([
      supabase.from('employees').select('*').order('employee_code'),
      supabase.from('attendance').select('*').eq('attendance_date', today),
      supabase
        .from('attendance_location_logs')
        .select('id, employee_id, action, result_code, distance_m, accuracy_m, server_time, flags, accepted')
        .gte('server_time', `${today}T00:00:00+05:30`)
        .order('server_time', { ascending: false })
        .limit(300),
    ]);
    for (const r of [emp, att, logs]) if (r.error) throw r.error;
    setEmployees(emp.data ?? []);
    setRecords(att.data ?? []);
    setRejected((logs.data ?? []).filter((l) => !l.accepted || (l.flags ?? []).length > 0).slice(0, 8));
    setLastUpdated(new Date());
  }, [today]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await load();
      setStatus('ready');
    } catch (e) {
      setError(e);
      setStatus('error');
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  useEffect(() => {
    refresh();
    const poll = setInterval(() => load().catch(() => {}), 60000);
    // Live updates when employees punch (requires the attendance table in the realtime publication).
    const channel = supabase
      .channel('admin-attendance-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance' }, () => {
        clearTimeout(debounceRef.current);
        debounceRef.current = setTimeout(() => load().catch(() => {}), 800);
      })
      .subscribe();
    return () => {
      clearInterval(poll);
      clearTimeout(debounceRef.current);
      supabase.removeChannel(channel);
    };
  }, [refresh, load]);

  const employeesById = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);

  const rows = useMemo(() => {
    const byEmployee = new Map(records.map((r) => [r.employee_id, r]));
    const holidayMap = holidayMapOf(holidays);
    return employees
      .filter((e) => e.is_active || byEmployee.has(e.id))
      .map((employee) => ({
        employee,
        ...dayStatus({ dateKey: today, todayKey: today, record: byEmployee.get(employee.id), settings, holidayMap, joinKey: joinDateKey(employee) }),
      }))
      .filter((r) => r.status !== 'not_joined');
  }, [employees, records, holidays, settings, today]);

  const stats = useMemo(() => {
    const present = rows.filter((r) => r.record?.punch_in_at);
    return {
      active: employees.filter((e) => e.is_active).length,
      present: present.length,
      working: rows.filter((r) => r.status === 'working').length,
      late: present.filter((r) => r.isLate).length,
      notIn: rows.filter((r) => !r.record?.punch_in_at).length,
      completed: present.filter((r) => r.record.punch_out_at).length,
    };
  }, [rows, employees]);

  const filtered = useMemo(() => {
    const list = rows.filter((r) => {
      if (filter === 'working') return r.status === 'working';
      if (filter === 'late') return r.isLate;
      if (filter === 'not_in') return !r.record?.punch_in_at;
      if (filter === 'completed') return Boolean(r.record?.punch_out_at);
      return true;
    });
    return list.sort((a, b) => {
      const ai = a.record?.punch_in_at ?? '9';
      const bi = b.record?.punch_in_at ?? '9';
      return ai === bi ? a.employee.employee_code.localeCompare(b.employee.employee_code) : ai.localeCompare(bi);
    });
  }, [rows, filter]);

  const lateList = useMemo(
    () => rows.filter((r) => r.isLate).sort((a, b) => b.record.punch_in_at.localeCompare(a.record.punch_in_at)),
    [rows],
  );

  const startMinutes = settings ? Number(settings.work_start_time.slice(0, 2)) * 60 + Number(settings.work_start_time.slice(3, 5)) : 0;
  const todayMeta = rows[0];
  const dayNotice = todayMeta?.holidayName ? `Today is a holiday: ${todayMeta.holidayName}.` : todayMeta?.isWeeklyOff ? 'Today is a weekly off.' : null;

  if (status === 'loading' || !settings) return <PageLoader label="Loading today’s attendance…" />;
  if (status === 'error') return <Card><ErrorState error={error} onRetry={refresh} /></Card>;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={formatLongDate(now)}
        title={`${greetingFor(now)}, ${admin?.full_name?.split(' ')[0] ?? 'Admin'}`}
        subtitle={`Live attendance overview · Office hours ${formatClockTime(settings.work_start_time)} – ${formatClockTime(settings.work_end_time)} · Late after ${settings.late_grace_minutes} min grace`}
        actions={
          <>
            <span className="text-xs text-slate-400">Updated {lastUpdated ? formatTime(lastUpdated, { seconds: true }) : '—'}</span>
            <Button variant="secondary" size="sm" icon={RefreshCw} loading={refreshing} onClick={refresh}>Refresh</Button>
            <LinkButton to="/admin/attendance" size="sm" icon={ClipboardList}>Manage attendance</LinkButton>
          </>
        }
      />

      {dayNotice && <Alert tone="info" icon={PartyPopper}>{dayNotice} Employees who work today can still punch in.</Alert>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
        <StatCard label="Active staff" value={stats.active} icon={Users} tone="navy" />
        <StatCard label="Present" value={stats.present} hint={stats.active ? `${Math.round((stats.present / stats.active) * 100)}% of staff` : undefined} icon={UserCheck} tone="green" onClick={() => setFilter('all')} active={filter === 'all'} />
        <StatCard label="Working now" value={stats.working} hint="Punched in, not out" icon={Briefcase} tone="blue" onClick={() => setFilter('working')} active={filter === 'working'} />
        <StatCard label="Late" value={stats.late} hint={`After ${formatClockTime(settings.work_start_time)}`} icon={AlarmClock} tone="amber" onClick={() => setFilter('late')} active={filter === 'late'} />
        <StatCard label="Not punched in" value={stats.notIn} icon={UserX} tone="red" onClick={() => setFilter('not_in')} active={filter === 'not_in'} />
        <StatCard label="Completed" value={stats.completed} hint="Punched out" icon={CheckCircle2} tone="violet" onClick={() => setFilter('completed')} active={filter === 'completed'} />
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Today’s attendance"
            subtitle={`${filtered.length} of ${rows.length} employees`}
            icon={UserCheck}
            actions={
              <SegmentedControl
                size="sm"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'all', label: 'All', count: rows.length },
                  { value: 'working', label: 'Working', count: stats.working },
                  { value: 'late', label: 'Late', count: stats.late },
                  { value: 'not_in', label: 'Not in', count: stats.notIn },
                ]}
              />
            }
          />
          {filtered.length === 0 ? (
            <EmptyState title={employees.length === 0 ? 'No employees yet' : 'Nobody in this list'} description={employees.length === 0 ? 'Add your team on the Employees page.' : undefined}
              action={employees.length === 0 ? <LinkButton to="/admin/employees" size="sm">Add employees</LinkButton> : undefined} />
          ) : (
            <TableWrap>
              <table className="table-modern">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Punch In</th>
                    <th>Punch Out</th>
                    <th>Hours</th>
                    <th>Distance</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((r) => (
                    <tr key={r.employee.id}>
                      <td><EmployeeCell employee={r.employee} /></td>
                      <td className="tabular-nums">
                        {formatTime(r.record?.punch_in_at)}
                        <SourceTag source={r.record?.punch_in_source} />
                      </td>
                      <td className="tabular-nums">
                        {formatTime(r.record?.punch_out_at)}
                        <SourceTag source={r.record?.punch_out_source} />
                      </td>
                      <td>{r.record ? <LiveHours record={r.record} /> : '—'}</td>
                      <td className="text-xs text-slate-500 tabular-nums">
                        {r.record?.punch_in_distance_m != null ? formatDistance(r.record.punch_in_distance_m) : '—'}
                      </td>
                      <td><DayStatusBadges day={r} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Late arrivals" subtitle={`${lateList.length} today`} icon={AlarmClock} />
            {lateList.length === 0 ? (
              <EmptyState icon={CheckCircle2} title="No late arrivals" description="Everyone who punched in was on time." className="py-8" />
            ) : (
              <ul className="divide-y divide-slate-100">
                {lateList.map((r) => {
                  const lateBy = istMinutesOfDay(r.record.punch_in_at) - startMinutes;
                  return (
                    <li key={r.employee.id} className="flex items-center justify-between gap-3 px-5 py-3">
                      <EmployeeCell employee={r.employee} />
                      <div className="text-right">
                        <p className="text-sm font-semibold text-navy-950 tabular-nums">{formatTime(r.record.punch_in_at)}</p>
                        <p className="text-xs font-medium text-amber-600">+{formatDuration(lateBy)} late</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader
              title="Security alerts"
              subtitle="Rejected or flagged punch attempts today"
              icon={ShieldAlert}
              actions={<Link to="/admin/location-logs" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700">All logs <ArrowRight className="size-3.5" /></Link>}
            />
            {rejected.length === 0 ? (
              <EmptyState icon={ShieldAlert} title="No alerts today" className="py-8" />
            ) : (
              <ul className="divide-y divide-slate-100">
                {rejected.map((l) => (
                  <li key={l.id} className="flex items-start justify-between gap-3 px-5 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">
                        {employeesById.get(l.employee_id)?.full_name ?? 'Unknown'}{' '}
                        <span className="font-mono text-xs text-slate-400">{employeesById.get(l.employee_id)?.employee_code}</span>
                      </p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        <Badge tone={l.accepted ? 'amber' : 'red'}>{l.accepted ? 'Flagged' : RESULT_LABELS[l.result_code] ?? l.result_code}</Badge>
                        {(l.flags ?? []).map((f) => <Badge key={f} tone="amber">{f.replace(/_/g, ' ').toLowerCase()}</Badge>)}
                      </div>
                    </div>
                    <div className="shrink-0 text-right text-xs text-slate-500">
                      <p className="tabular-nums">{formatTime(l.server_time)}</p>
                      <p className="tabular-nums">{formatDistance(l.distance_m)}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
