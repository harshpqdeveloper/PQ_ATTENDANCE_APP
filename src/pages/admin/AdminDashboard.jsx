import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlarmClock, ArrowRight, Briefcase, CheckCircle2, ClipboardList, PartyPopper, RefreshCw, ShieldAlert, UserCheck, UserX, Users,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useOffice } from '../../context/OfficeContext';
import { useNow } from '../../hooks/useNow';
import { Card, CardHeader } from '../../components/ui/Card';
import { Button, LinkButton } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Alert, EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { Avatar, EmployeeCell, MobileList, PageHeader, SegmentedControl, StatCard, TableWrap } from '../../components/ui/Layout';
import { DayStatusBadges, SourceTag } from '../../components/attendance/StatusBadges';
import { dayStatus, holidayMapOf, joinDateKey, liveWorkMinutes, RESULT_LABELS } from '../../lib/attendance';
import { formatDistance } from '../../lib/geo';
import { formatClockTime, formatDuration, formatLongDate, formatTime, greetingFor, istMinutesOfDay } from '../../lib/time';

function LiveHours({ record }) {
  const now = useNow(30000);
  const mins = liveWorkMinutes(record, now);
  return <span className="tabular-nums">{mins == null ? '—' : formatDuration(mins)}</span>;
}

function OverviewCard({ stats }) {
  const total = Math.max(stats.active, 1);
  const rate = stats.active ? Math.round((stats.present / stats.active) * 100) : 0;
  const r = 52;
  const c = 2 * Math.PI * r;
  const segments = [
    { key: 'working', label: 'Working', value: stats.working, color: 'bg-brand-400' },
    { key: 'completed', label: 'Completed', value: stats.completed, color: 'bg-emerald-400' },
    { key: 'notIn', label: 'Not in', value: stats.notIn, color: 'bg-white/25' },
  ];
  return (
    <div className="bg-hero relative flex h-full flex-col justify-between gap-6 overflow-hidden rounded-[24px] p-5 text-white shadow-elevated sm:p-6">
      <div className="bg-grid pointer-events-none absolute inset-0 opacity-40 [mask-image:radial-gradient(ellipse_at_top_right,black,transparent_70%)]" />
      <div className="relative flex items-center gap-5">
        <div className="relative size-[128px] shrink-0">
          <svg viewBox="0 0 120 120" className="size-full -rotate-90" aria-hidden="true">
            <circle cx="60" cy="60" r={r} fill="none" stroke="rgb(255 255 255 / 0.12)" strokeWidth="10" />
            <circle
              cx="60"
              cy="60"
              r={r}
              fill="none"
              stroke="url(#overview-ring)"
              strokeWidth="10"
              strokeLinecap="round"
              strokeDasharray={`${(c * rate) / 100} ${c}`}
              style={{ transition: 'stroke-dasharray 900ms ease' }}
            />
            <defs>
              <linearGradient id="overview-ring" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#93c5fd" />
                <stop offset="1" stopColor="#34d399" />
              </linearGradient>
            </defs>
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="font-display text-[32px] leading-none font-extrabold tabular-nums">{rate}%</span>
            <span className="mt-1 text-[10px] font-semibold tracking-wider text-navy-200 uppercase">Present</span>
          </div>
        </div>
        <div className="min-w-0">
          <p className="text-[11px] font-bold tracking-[0.12em] text-brand-300 uppercase">Today’s attendance</p>
          <p className="mt-1.5 font-display text-2xl font-extrabold tracking-tight">
            {stats.present} <span className="text-base font-semibold text-navy-200">of {stats.active} present</span>
          </p>
          <p className="mt-1 text-[13px] text-navy-200">{stats.late ? `${stats.late} arrived late` : 'No late arrivals so far'}</p>
        </div>
      </div>
      <div className="relative">
        <div className="flex h-2.5 overflow-hidden rounded-full bg-white/10">
          {segments.map((s) => (
            <div key={s.key} className={`${s.color} transition-all duration-700`} style={{ width: `${(s.value / total) * 100}%` }} />
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5">
          {segments.map((s) => (
            <span key={s.key} className="flex items-center gap-2 text-xs text-navy-100">
              <span className={`size-2.5 rounded-full ${s.color}`} />
              {s.label} <b className="text-white tabular-nums">{s.value}</b>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function AdminDashboard() {
  const { admin } = useAuth();
  const { settings, holidays, todayKey } = useOffice();
  const today = todayKey();
  const now = useNow(60000);

  const [employees, setEmployees] = useState([]);
  const [records, setRecords] = useState([]);
  const [alerts, setAlerts] = useState([]);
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
    setAlerts((logs.data ?? []).filter((l) => !l.accepted || (l.flags ?? []).length > 0).slice(0, 8));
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
    <div className="space-y-5 sm:space-y-6">
      <PageHeader
        eyebrow={formatLongDate(now)}
        title={`${greetingFor(now)}, ${admin?.full_name?.split(' ')[0] ?? 'Admin'}`}
        subtitle={`Office hours ${formatClockTime(settings.work_start_time)} – ${formatClockTime(settings.work_end_time)} · Late after ${settings.late_grace_minutes} min grace · Updated ${lastUpdated ? formatTime(lastUpdated, { seconds: true }) : '—'}`}
        actions={
          <>
            <Button variant="secondary" icon={RefreshCw} loading={refreshing} onClick={refresh}>Refresh</Button>
            <LinkButton to="/admin/attendance" icon={ClipboardList}>Manage attendance</LinkButton>
          </>
        }
      />

      {dayNotice && <Alert tone="info" icon={PartyPopper}>{dayNotice} Employees who work today can still punch in.</Alert>}

      <div className="grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <OverviewCard stats={stats} />
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:col-span-7">
          <StatCard label="Active staff" value={stats.active} icon={Users} tone="navy" hint="Total employees" />
          <StatCard label="Present" value={stats.present} hint={stats.active ? `${Math.round((stats.present / stats.active) * 100)}% of staff` : '—'} icon={UserCheck} tone="green" onClick={() => setFilter('all')} active={filter === 'all'} />
          <StatCard label="Working now" value={stats.working} hint="Punched in, not out" icon={Briefcase} tone="blue" onClick={() => setFilter('working')} active={filter === 'working'} />
          <StatCard label="Late" value={stats.late} hint={`After ${formatClockTime(settings.work_start_time)}`} icon={AlarmClock} tone="amber" onClick={() => setFilter('late')} active={filter === 'late'} />
          <StatCard label="Not punched in" value={stats.notIn} hint="Yet to arrive" icon={UserX} tone="red" onClick={() => setFilter('not_in')} active={filter === 'not_in'} />
          <StatCard label="Completed" value={stats.completed} hint="Punched out" icon={CheckCircle2} tone="violet" onClick={() => setFilter('completed')} active={filter === 'completed'} />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 sm:gap-6 xl:grid-cols-12">
        <Card className="xl:col-span-8">
          <CardHeader title="Today’s attendance" subtitle={`${filtered.length} of ${rows.length} employees`} icon={UserCheck} tone="emerald" />
          <div className="border-b border-slate-100 px-4 py-3 sm:px-5">
            <SegmentedControl
              size="sm"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: 'All', count: rows.length },
                { value: 'working', label: 'Working', count: stats.working },
                { value: 'late', label: 'Late', count: stats.late },
                { value: 'not_in', label: 'Not in', count: stats.notIn },
                { value: 'completed', label: 'Done', count: stats.completed },
              ]}
            />
          </div>
          {filtered.length === 0 ? (
            <EmptyState
              icon={Users}
              title={employees.length === 0 ? 'No employees yet' : 'Nobody in this list'}
              description={employees.length === 0 ? 'Add your team on the Employees page to start tracking attendance.' : undefined}
              action={employees.length === 0 ? <LinkButton to="/admin/employees" size="sm">Add employees</LinkButton> : undefined}
            />
          ) : (
            <>
              <TableWrap className="hidden md:block">
                <table className="table-modern">
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th>Punch In</th>
                      <th>Punch Out</th>
                      <th>Hours</th>
                      <th className="hidden 2xl:table-cell">Distance</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((r) => (
                      <tr key={r.employee.id}>
                        <td><EmployeeCell employee={r.employee} /></td>
                        <td className="font-medium tabular-nums">{formatTime(r.record?.punch_in_at)}<SourceTag source={r.record?.punch_in_source} /></td>
                        <td className="font-medium tabular-nums">{formatTime(r.record?.punch_out_at)}<SourceTag source={r.record?.punch_out_source} /></td>
                        <td className="font-semibold text-navy-950">{r.record ? <LiveHours record={r.record} /> : '—'}</td>
                        <td className="hidden text-xs text-slate-500 tabular-nums 2xl:table-cell">{r.record?.punch_in_distance_m != null ? formatDistance(r.record.punch_in_distance_m) : '—'}</td>
                        <td><DayStatusBadges day={r} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              <MobileList>
                {filtered.map((r) => (
                  <li key={r.employee.id} className="flex items-center gap-3 px-4 py-3.5">
                    <Avatar name={r.employee.full_name} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-navy-950">{r.employee.full_name}</p>
                      <p className="mt-0.5 truncate text-xs text-slate-500 tabular-nums">
                        {r.record ? (
                          <>
                            {formatTime(r.record.punch_in_at)} → {formatTime(r.record.punch_out_at)} · <LiveHours record={r.record} />
                          </>
                        ) : (
                          r.employee.employee_code
                        )}
                      </p>
                    </div>
                    <DayStatusBadges day={r} compact />
                  </li>
                ))}
              </MobileList>
            </>
          )}
        </Card>

        <div className="space-y-5 sm:space-y-6 xl:col-span-4">
          <Card>
            <CardHeader title="Late arrivals" subtitle={`${lateList.length} today`} icon={AlarmClock} tone="amber" />
            {lateList.length === 0 ? (
              <EmptyState icon={CheckCircle2} title="No late arrivals" description="Everyone who punched in was on time." className="py-10" />
            ) : (
              <ul className="divide-y divide-slate-100">
                {lateList.map((r) => (
                  <li key={r.employee.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                    <EmployeeCell employee={r.employee} />
                    <div className="shrink-0 text-right">
                      <p className="text-sm font-bold text-navy-950 tabular-nums">{formatTime(r.record.punch_in_at)}</p>
                      <p className="text-xs font-semibold text-amber-600">+{formatDuration(istMinutesOfDay(r.record.punch_in_at) - startMinutes)} late</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader
              title="Security alerts"
              subtitle="Rejected or flagged punches today"
              icon={ShieldAlert}
              tone="rose"
              actions={
                <Link to="/admin/location-logs" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700">
                  All logs <ArrowRight className="size-3.5" />
                </Link>
              }
            />
            {alerts.length === 0 ? (
              <EmptyState icon={ShieldAlert} title="All clear" description="No rejected or suspicious punches today." className="py-10" />
            ) : (
              <ul className="divide-y divide-slate-100">
                {alerts.map((l) => (
                  <li key={l.id} className="flex items-start justify-between gap-3 px-4 py-3 sm:px-5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-navy-950">
                        {employeesById.get(l.employee_id)?.full_name ?? 'Unknown'}{' '}
                        <span className="font-mono text-[11px] font-normal text-slate-400">{employeesById.get(l.employee_id)?.employee_code}</span>
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        <Badge tone={l.accepted ? 'amber' : 'red'}>{l.accepted ? 'Flagged' : RESULT_LABELS[l.result_code] ?? l.result_code}</Badge>
                        {(l.flags ?? []).map((f) => <Badge key={f} tone="amber">{f.replace(/_/g, ' ').toLowerCase()}</Badge>)}
                      </div>
                    </div>
                    <div className="shrink-0 text-right text-xs text-slate-500">
                      <p className="font-semibold text-slate-700 tabular-nums">{formatTime(l.server_time)}</p>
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
