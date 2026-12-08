import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarDays, CheckCircle2, ClipboardList, ListChecks, ListTodo, RefreshCw, Timer, Users, X } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useOffice } from '../../context/OfficeContext';
import { useEmployees } from '../../hooks/useEmployees';
import { useLiveReload } from '../../hooks/useLiveReload';
import { Card, CardHeader } from '../../components/ui/Card';
import { Button, IconButton } from '../../components/ui/Button';
import { Input, SearchInput, Select } from '../../components/ui/Field';
import { Alert, EmptyState, ErrorState, InlineLoader, PageLoader } from '../../components/ui/Feedback';
import { Avatar, EmployeeCell, Meta, MobileList, PageHeader, StatCard, TableWrap } from '../../components/ui/Layout';
import { LiveTotal, TaskModuleMissing, TaskStatusBadge, TaskTime, WhenText } from '../../components/tasks/TaskUI';
import { formatDateKey, formatDateTime, formatTime, weekdayShort } from '../../lib/time';
import {
  TASK_LIST_LIMIT, TASK_STATUS, activeOnDateFilter, formatSpent, isTaskModuleMissing, likePattern, sortTasks,
} from '../../lib/tasks';

const HISTORY_DAYS = 30;

/** Date on one line, time below (keeps the wide table readable). */
function WhenCell({ value }) {
  return <span className="block font-medium text-slate-800"><WhenText value={value} /></span>;
}

function useDebounced(value, ms) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Overview numbers for one employee (all time) + running task + daily history. */
function EmployeeTracking({ employee, data, onClose }) {
  const ov = data?.overview;
  const ongoing = data?.ongoing;
  const days = data?.days ?? [];
  return (
    <Card className="mb-5">
      <CardHeader
        title={employee ? `${employee.full_name} · task tracking` : 'Employee task tracking'}
        subtitle={employee ? `${employee.employee_code}${employee.designation ? ` · ${employee.designation}` : ''} · all-time totals and last ${HISTORY_DAYS} days` : undefined}
        icon={Users}
        actions={<Button variant="secondary" size="sm" icon={X} onClick={onClose}>All employees</Button>}
      />
      <div className="space-y-5 p-4 sm:p-5">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {[
            { label: 'All tasks', value: ov?.total ?? 0, cls: 'bg-navy-50 text-navy-800 ring-navy-100' },
            { label: 'Ongoing', value: ov?.ongoing ?? 0, cls: 'bg-emerald-50 text-emerald-800 ring-emerald-100' },
            { label: 'Lineup', value: ov?.lineup ?? 0, cls: 'bg-blue-50 text-blue-800 ring-blue-100' },
            { label: 'Completed', value: ov?.completed ?? 0, cls: 'bg-slate-100 text-slate-700 ring-slate-200' },
          ].map((s) => (
            <div key={s.label} className={`rounded-xl px-3 py-2.5 ring-1 ring-inset ${s.cls}`}>
              <p className="text-[11px] font-semibold opacity-80">{s.label}</p>
              <p className="mt-0.5 font-display text-xl font-extrabold tabular-nums">{s.value}</p>
            </div>
          ))}
          <div className="col-span-2 rounded-xl bg-brand-50 px-3 py-2.5 text-brand-800 ring-1 ring-brand-100 ring-inset sm:col-span-1">
            <p className="text-[11px] font-semibold opacity-80">Total working time</p>
            <p className="mt-0.5 font-display text-xl font-extrabold">
              <LiveTotal baseSeconds={Number(ov?.completed_seconds ?? 0)} running={ongoing ? [ongoing] : []} />
            </p>
          </div>
        </div>

        {ongoing ? (
          <div className="flex flex-col gap-2 rounded-2xl bg-emerald-50/70 p-4 ring-1 ring-emerald-200/70 ring-inset sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <TaskStatusBadge status="ongoing" />
              <p className="mt-2 font-semibold break-words text-navy-950">{ongoing.title}</p>
              <p className="text-xs text-slate-500">Started {formatDateTime(ongoing.started_at)}</p>
            </div>
            <p className="font-display text-3xl font-extrabold text-emerald-700"><TaskTime task={ongoing} clock /></p>
          </div>
        ) : (
          <p className="rounded-2xl bg-slate-50 px-4 py-3 text-sm text-slate-500 ring-1 ring-slate-200/60">No task running right now.</p>
        )}

        <div>
          <p className="mb-2 text-[11px] font-bold tracking-[0.1em] text-slate-500 uppercase">Daily task history</p>
          {days.length === 0 ? (
            <p className="text-sm text-slate-500">No tasks in the last {HISTORY_DAYS} days.</p>
          ) : (
            <TableWrap className="rounded-xl ring-1 ring-slate-200/70">
              <table className="table-modern">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Tasks</th>
                    <th>Completed</th>
                    <th>Ongoing</th>
                    <th>Lineup</th>
                    <th className="text-right">Time spent</th>
                  </tr>
                </thead>
                <tbody>
                  {days.map((d) => (
                    <tr key={d.task_date}>
                      <td>
                        <span className="font-semibold text-slate-900">{formatDateKey(d.task_date)}</span>
                        <span className="ml-2 text-xs text-slate-500">{weekdayShort(d.task_date)}</span>
                      </td>
                      <td className="font-semibold tabular-nums">{d.total}</td>
                      <td className="tabular-nums">{d.completed}</td>
                      <td className="tabular-nums">{d.ongoing ? <span className="font-semibold text-emerald-700">{d.ongoing}</span> : 0}</td>
                      <td className="tabular-nums">{d.lineup}</td>
                      <td className="text-right font-semibold text-navy-950">
                        {d.ongoing && ongoing
                          ? <LiveTotal baseSeconds={Number(d.completed_seconds)} running={[ongoing]} />
                          : formatSpent(Number(d.completed_seconds) + Number(d.ongoing_seconds))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <p className="mt-2 text-xs text-slate-400">A task is listed on the day its work started (Lineup tasks: the day they were added).</p>
        </div>
      </div>
    </Card>
  );
}

export default function TaskManagementPage() {
  const { todayKey } = useOffice();
  const today = todayKey();
  const [searchParams, setSearchParams] = useSearchParams();
  const { employees, byId, status: empStatus, error: empError } = useEmployees();

  const employeeId = searchParams.get('employee') ?? '';
  const [date, setDate] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [query, setQuery] = useState('');
  const search = useDebounced(query.trim(), 350);

  const [tasks, setTasks] = useState([]);
  const [overview, setOverview] = useState(null);
  const [person, setPerson] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | error | missing
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [pending, setPending] = useState(false);
  const requestRef = useRef(0);

  const setEmployeeId = useCallback((id) => {
    setSearchParams((p) => {
      const next = new URLSearchParams(p);
      if (id) next.set('employee', id);
      else next.delete('employee');
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  const load = useCallback(async ({ silent = false } = {}) => {
    const req = ++requestRef.current;
    if (!silent) {
      setState((s) => (s === 'ready' ? s : 'loading'));
      setPending(true);
    }
    let list = supabase.from('employee_tasks').select('*').order('created_at', { ascending: false }).limit(TASK_LIST_LIMIT);
    if (employeeId) list = list.eq('employee_id', employeeId);
    if (statusFilter !== 'all') list = list.eq('status', statusFilter);
    if (search) list = list.ilike('title', likePattern(search));
    if (date) list = list.or(activeOnDateFilter(date));

    const jobs = [
      list,
      supabase.rpc('task_overview', { p_employee_id: employeeId || null, p_date: date || null, p_search: search || null }),
    ];
    if (employeeId) {
      jobs.push(
        supabase.rpc('task_overview', { p_employee_id: employeeId }),
        supabase.rpc('task_daily_summary', { p_employee_id: employeeId, p_days: HISTORY_DAYS }),
        supabase.from('employee_tasks').select('*').eq('employee_id', employeeId).eq('status', 'ongoing').maybeSingle(),
      );
    }
    const [listRes, ovRes, pOv, pDays, pOngoing] = await Promise.all(jobs);
    if (req !== requestRef.current) return; // a newer request superseded this one
    setPending(false);
    const err = [listRes, ovRes, pOv, pDays, pOngoing].find((r) => r?.error)?.error;
    if (err) {
      if (isTaskModuleMissing(err)) setState('missing');
      else if (!silent) {
        setError(err);
        setState('error');
      }
      return;
    }
    setTasks(listRes.data ?? []);
    setOverview(ovRes.data ?? null);
    setPerson(employeeId ? { overview: pOv.data, days: pDays.data ?? [], ongoing: pOngoing.data } : null);
    setLastUpdated(new Date());
    setState('ready');
  }, [employeeId, statusFilter, search, date]);

  useEffect(() => {
    load();
  }, [load]);

  // Live monitoring: reload when any task changes (start / complete / new / edit).
  useLiveReload(() => load({ silent: true }), { table: 'employee_tasks', channel: 'admin-tasks', pollMs: 30000, enabled: state !== 'missing' });

  const refresh = async () => {
    setRefreshing(true);
    try {
      await load({ silent: true });
    } finally {
      setRefreshing(false);
    }
  };

  const rows = useMemo(() => sortTasks(tasks), [tasks]);
  const ongoingRows = useMemo(() => tasks.filter((t) => t.status === 'ongoing'), [tasks]);
  const sortedEmployees = useMemo(() => [...employees].sort((a, b) => a.full_name.localeCompare(b.full_name)), [employees]);
  const selected = employeeId ? byId.get(employeeId) : null;
  const filtersActive = Boolean(employeeId || date || statusFilter !== 'all' || search);

  if (empStatus === 'loading' || state === 'loading') return <PageLoader />;
  if (empStatus === 'error') return <Card><ErrorState error={empError} /></Card>;

  const header = (
    <PageHeader
      eyebrow="Management"
      title="Task Management"
      subtitle="Every employee’s tasks in one place. Start and completion times come from the server and are shown in IST."
      actions={state !== 'missing' && (
        <Button variant="secondary" icon={RefreshCw} loading={refreshing} onClick={refresh}>Refresh</Button>
      )}
    />
  );

  if (state === 'missing') {
    return (
      <div>
        {header}
        <TaskModuleMissing admin />
      </div>
    );
  }

  const statusCard = (value) => () => setStatusFilter((s) => (s === value ? 'all' : value));
  const ov = overview ?? {};

  return (
    <div>
      {header}

      <div className="mb-5 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard
          label="Total tasks"
          value={ov.total ?? 0}
          hint={<>Time logged: <LiveTotal baseSeconds={Number(ov.completed_seconds ?? 0)} running={ongoingRows} /></>}
          icon={ClipboardList}
          tone="navy"
          onClick={() => setStatusFilter('all')}
          active={statusFilter === 'all'}
        />
        <StatCard label="Ongoing tasks" value={ov.ongoing ?? 0} hint="Timers running now" icon={Timer} tone="green" onClick={statusCard('ongoing')} active={statusFilter === 'ongoing'} />
        <StatCard label="Lineup tasks" value={ov.lineup ?? 0} hint="Not started yet" icon={ListTodo} tone="sky" onClick={statusCard('lineup')} active={statusFilter === 'lineup'} />
        <StatCard
          label="Completed tasks"
          value={ov.completed ?? 0}
          hint={`Time spent: ${formatSpent(Number(ov.completed_seconds ?? 0))}`}
          icon={CheckCircle2}
          tone="slate"
          onClick={statusCard('completed')}
          active={statusFilter === 'completed'}
        />
      </div>

      {employeeId && <EmployeeTracking employee={selected} data={person} onClose={() => setEmployeeId('')} />}

      <Card>
        <div className="space-y-3 border-b border-slate-100 p-4 sm:p-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.9fr)_minmax(0,0.9fr)_minmax(0,1.2fr)]">
            <Select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} aria-label="Filter by employee">
              <option value="">All employees</option>
              {sortedEmployees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.full_name} ({e.employee_code}){e.is_active ? '' : ' · inactive'}
                </option>
              ))}
            </Select>
            <div className="flex items-center gap-1">
              <Input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} aria-label="Filter by date" icon={CalendarDays} fieldClassName="min-w-0 flex-1" />
              {date && <IconButton icon={X} label="Clear date" onClick={() => setDate('')} />}
            </div>
            <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
              <option value="all">All statuses</option>
              <option value="ongoing">Ongoing</option>
              <option value="lineup">Lineup</option>
              <option value="completed">Completed</option>
            </Select>
            <SearchInput value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search task title" aria-label="Search by task title" />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <p>
              {rows.length} {rows.length === 1 ? 'task' : 'tasks'}
              {date && <> active on <b className="text-slate-700">{formatDateKey(date)}</b> (created, started or completed)</>}
              {filtersActive && (
                <button
                  type="button"
                  className="ml-2 font-semibold text-brand-700 hover:underline"
                  onClick={() => {
                    setEmployeeId('');
                    setDate('');
                    setStatusFilter('all');
                    setQuery('');
                  }}
                >
                  Clear filters
                </button>
              )}
            </p>
            <p className="flex items-center gap-1.5">
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
              </span>
              {pending ? 'Updating…' : <>Live{lastUpdated && <> · updated {formatTime(lastUpdated, { seconds: true })}</>}</>}
            </p>
          </div>
        </div>

        {state === 'error' ? (
          <ErrorState error={error} onRetry={() => load()} />
        ) : refreshing && rows.length === 0 ? (
          <InlineLoader />
        ) : rows.length === 0 ? (
          <EmptyState icon={ListChecks} title="No tasks found" description={filtersActive ? 'Try another employee, date, status or search.' : 'Tasks appear here as soon as employees add them.'} />
        ) : (
          <>
            <TableWrap className="hidden md:block">
              <table className="table-modern">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Task title</th>
                    <th className="hidden 2xl:table-cell">Description</th>
                    <th>Created</th>
                    <th>Started</th>
                    <th>Completed</th>
                    <th>Total time</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((t) => (
                    <tr key={t.id}>
                      <td>
                        <button type="button" onClick={() => setEmployeeId(t.employee_id)} className="text-left transition hover:opacity-80" title="View this employee’s tasks">
                          <EmployeeCell employee={byId.get(t.employee_id)} />
                        </button>
                      </td>
                      <td className="max-w-[300px] min-w-[180px] whitespace-normal">
                        <p className="line-clamp-2 font-semibold break-words text-slate-900" title={t.title}>{t.title}</p>
                        {t.description && <p className="mt-0.5 line-clamp-1 text-xs break-words text-slate-500 2xl:hidden" title={t.description}>{t.description}</p>}
                      </td>
                      <td className="hidden max-w-[280px] min-w-[180px] whitespace-normal 2xl:table-cell">
                        {t.description ? <p className="line-clamp-2 text-[13px] break-words text-slate-600" title={t.description}>{t.description}</p> : <span className="text-slate-400">—</span>}
                      </td>
                      <td className="tabular-nums"><WhenCell value={t.created_at} /></td>
                      <td className="tabular-nums"><WhenCell value={t.started_at} /></td>
                      <td className="tabular-nums"><WhenCell value={t.completed_at} /></td>
                      <td className={`font-semibold ${t.status === 'ongoing' ? 'text-emerald-700' : 'text-navy-950'}`}><TaskTime task={t} /></td>
                      <td><TaskStatusBadge status={t.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>

            <MobileList>
              {rows.map((t) => {
                const emp = byId.get(t.employee_id);
                return (
                  <li key={t.id} className="px-4 py-4">
                    <div className="flex items-center gap-3">
                      <button type="button" onClick={() => setEmployeeId(t.employee_id)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                        <Avatar name={emp?.full_name} size="sm" />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold text-navy-950">{emp?.full_name ?? 'Unknown'}</span>
                          <span className="block font-mono text-[11px] text-slate-500">{emp?.employee_code}</span>
                        </span>
                      </button>
                      <TaskStatusBadge status={t.status} />
                    </div>
                    <p className="mt-2.5 font-semibold break-words text-slate-900">{t.title}</p>
                    {t.description && <p className="mt-0.5 line-clamp-2 text-sm break-words text-slate-600">{t.description}</p>}
                    <div className={`mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl px-3 py-2.5 ring-1 ring-inset ${t.status === 'ongoing' ? 'bg-emerald-50/60 ring-emerald-200/60' : 'bg-slate-50 ring-slate-200/60'}`}>
                      <Meta label="Created"><WhenText value={t.created_at} /></Meta>
                      <Meta label="Started"><WhenText value={t.started_at} /></Meta>
                      <Meta label="Completed"><WhenText value={t.completed_at} /></Meta>
                      <Meta label="Total time"><TaskTime task={t} /></Meta>
                    </div>
                  </li>
                );
              })}
            </MobileList>
          </>
        )}
        {rows.length >= TASK_LIST_LIMIT && (
          <div className="border-t border-slate-100 p-4">
            <Alert tone="info">Showing the latest {TASK_LIST_LIMIT} tasks. Use the filters to narrow down — the summary numbers above always include every task.</Alert>
          </div>
        )}
      </Card>
      <p className="mt-3 text-xs text-slate-400">
        Status colours: <span className="font-semibold text-blue-600">{TASK_STATUS.lineup.label}</span> · <span className="font-semibold text-emerald-600">{TASK_STATUS.ongoing.label}</span> · <span className="font-semibold text-slate-500">{TASK_STATUS.completed.label}</span>. All times are IST.
      </p>
    </div>
  );
}
