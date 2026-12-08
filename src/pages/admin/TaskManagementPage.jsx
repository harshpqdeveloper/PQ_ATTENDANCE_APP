import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  BellRing, CalendarClock, CalendarDays, CheckCircle2, ClipboardCheck, History, Hourglass, ListChecks, ListOrdered, MessageSquarePlus, RefreshCw,
  Timer, TriangleAlert, Users, X,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { useEmployees } from '../../hooks/useEmployees';
import { useLiveReload } from '../../hooks/useLiveReload';
import { desktopAlerts } from '../../hooks/useTaskAlerts';
import { Card, CardHeader } from '../../components/ui/Card';
import { Button, IconButton } from '../../components/ui/Button';
import { Input, SearchInput, Select } from '../../components/ui/Field';
import { Alert, EmptyState, ErrorState, InlineLoader, PageLoader } from '../../components/ui/Feedback';
import { Avatar, EmployeeCell, Meta, PageHeader, StatCard, TableWrap } from '../../components/ui/Layout';
import {
  AdminNote, DeadlineText, OngoingMeter, OverdueBadge, PriorityBadge, TaskHistoryModal, TaskModuleMissing, TaskStatusBadge, TaskTime, WhenText,
} from '../../components/tasks/TaskUI';
import { CommentModal, EditTaskModal, ReviewTaskModal } from '../../components/tasks/AdminTaskModals';
import { formatDateKey, formatDateTime, formatTime, istDateKey, weekdayShort } from '../../lib/time';
import {
  MAX_ONGOING, TASK_LIST_LIMIT, activeOnDateFilter, formatSpent, isOverdue, isTaskModuleMissing, likePattern, lineupQueue, ongoingOrder, sortTasks,
} from '../../lib/tasks';

const HISTORY_DAYS = 30;
const STATUS_FILTERS = [
  { value: 'all', label: 'All statuses' },
  { value: 'pending', label: 'Pending approval' },
  { value: 'ongoing', label: 'Ongoing' },
  { value: 'lineup', label: 'Line Up' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'completed', label: 'Completed' },
  { value: 'rejected', label: 'Rejected' },
];

function useDebounced(value, ms) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Status badge (+ Overdue) with one line of context below. */
function StatusCell({ task, today, badges = true }) {
  const overdue = isOverdue(task, today);
  return (
    <div className="space-y-1">
      {badges && (
        <div className="flex flex-wrap gap-1">
          <TaskStatusBadge status={task.status} />
          {overdue && <OverdueBadge />}
        </div>
      )}
      <p className="text-xs text-slate-500">
        {task.status === 'ongoing' && <>In progress <TaskTime task={task} /></>}
        {task.status === 'lineup' && 'Waiting for a free slot'}
        {task.status === 'pending' && 'Needs your review'}
        {task.status === 'completed' && <>Took <TaskTime task={task} /></>}
        {task.status === 'rejected' && <>on {formatDateKey(istDateKey(task.rejected_at))}</>}
      </p>
    </div>
  );
}

function RowActions({ task, onReview, onEdit, onComment, onHistory }) {
  if (task.status === 'pending') {
    return (
      <div className="flex items-center justify-end gap-1">
        <Button size="xs" icon={ClipboardCheck} onClick={() => onReview(task)}>Review</Button>
        <IconButton icon={History} label="Task history" onClick={() => onHistory(task)} />
      </div>
    );
  }
  return (
    <div className="flex items-center justify-end gap-0.5">
      {(task.status === 'ongoing' || task.status === 'lineup') && (
        <IconButton icon={CalendarClock} label="Change deadline or priority" tone="brand" onClick={() => onEdit(task)} />
      )}
      <IconButton icon={MessageSquarePlus} label="Add comment" onClick={() => onComment(task)} />
      <IconButton icon={History} label="Task history" onClick={() => onHistory(task)} />
    </div>
  );
}

/** Tasks waiting for approval, oldest first. */
function ApprovalQueue({ tasks, byId, statsById, onReview, onFilter }) {
  return (
    <Card className="mb-5 overflow-hidden ring-2 ring-amber-200/70">
      <CardHeader
        title={`Waiting for your approval (${tasks.length})`}
        subtitle="Set a deadline, then approve or reject. Oldest first."
        icon={Hourglass}
        actions={<Button variant="secondary" size="sm" onClick={onFilter}>Show in table</Button>}
      />
      <ul className="divide-y divide-slate-100">
        {tasks.map((t) => {
          const emp = byId.get(t.employee_id);
          const running = statsById.get(t.employee_id)?.ongoing ?? 0;
          return (
            <li key={t.id} className="flex flex-col gap-3 px-4 py-3.5 sm:px-5 md:flex-row md:items-center">
              <div className="w-full md:w-52 md:shrink-0"><EmployeeCell employee={emp} /></div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 font-semibold break-words text-slate-900">{t.title}</p>
                  <PriorityBadge priority={t.priority} />
                </div>
                {t.description && <p className="mt-0.5 line-clamp-1 text-sm break-words text-slate-500" title={t.description}>{t.description}</p>}
                <p className="mt-1 text-xs text-slate-500">Submitted {formatDateKey(istDateKey(t.created_at))} · {formatTime(t.created_at)}</p>
              </div>
              <div className="flex items-center justify-between gap-3 md:justify-end">
                <div className="text-right">
                  <OngoingMeter count={running} />
                  <p className="mt-0.5 text-[11px] text-slate-500">{running >= MAX_ONGOING ? 'Will go to Line Up' : 'Will start now'}</p>
                </div>
                <Button size="sm" icon={ClipboardCheck} onClick={() => onReview(t)}>Review</Button>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Employee-wise ongoing x/3, Line Up, pending, overdue and completed. */
function Workload({ rows, onSelect }) {
  if (!rows.length) return null;
  return (
    <Card className="mb-5">
      <CardHeader title="Team workload" subtitle={`Ongoing tasks per employee (maximum ${MAX_ONGOING}) and completed work.`} icon={Users} />
      <TableWrap className="hidden xl:block">
        <table className="table-modern">
          <thead>
            <tr>
              <th>Employee</th>
              <th>Ongoing</th>
              <th>Line Up</th>
              <th>Pending</th>
              <th>Overdue</th>
              <th>Completed</th>
              <th className="text-right">Tasks</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ emp, s }) => (
              <tr key={emp.id}>
                <td><EmployeeCell employee={emp} /></td>
                <td><OngoingMeter count={s.ongoing} /></td>
                <td className="tabular-nums">{s.lineup || <span className="text-slate-400">0</span>}</td>
                <td className="tabular-nums">{s.pending ? <span className="font-semibold text-amber-700">{s.pending}</span> : <span className="text-slate-400">0</span>}</td>
                <td className="tabular-nums">{s.overdue ? <span className="font-semibold text-rose-600">{s.overdue}</span> : <span className="text-slate-400">0</span>}</td>
                <td className="tabular-nums">
                  <span className="font-semibold text-navy-950">{s.completed}</span>
                  {s.completed_on_time + s.completed_late > 0 && (
                    <span className="ml-1.5 text-xs text-slate-500">{s.completed_on_time} on time · {s.completed_late} late</span>
                  )}
                </td>
                <td className="text-right"><Button variant="secondary" size="xs" onClick={() => onSelect(emp.id)}>View</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {/* Card list below xl: with the sidebar open the table does not fit on tablets / small laptops. */}
      <ul className="divide-y divide-slate-100 xl:hidden">
        {rows.map(({ emp, s }) => (
          <li key={emp.id}>
            <button type="button" onClick={() => onSelect(emp.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left">
              <Avatar name={emp.full_name} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-navy-950">{emp.full_name}</span>
                <span className="block text-xs text-slate-500">
                  {s.lineup} in Line Up · {s.completed} done
                  {s.pending > 0 && <span className="font-semibold text-amber-700"> · {s.pending} pending</span>}
                  {s.overdue > 0 && <span className="font-semibold text-rose-600"> · {s.overdue} overdue</span>}
                </span>
              </span>
              <OngoingMeter count={s.ongoing} />
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** One employee: numbers, ongoing + Line Up tasks and the daily history. */
function EmployeeTracking({ employee, stats, open, days, today, onClose, onEdit }) {
  const s = stats ?? { pending: 0, ongoing: 0, lineup: 0, completed: 0, rejected: 0, overdue: 0, completed_on_time: 0, completed_late: 0 };
  const running = ongoingOrder(open, today);
  const queue = lineupQueue(open);
  return (
    <Card className="mb-5">
      <CardHeader
        title={employee ? `${employee.full_name} · tasks` : 'Employee tasks'}
        subtitle={employee ? `${employee.employee_code}${employee.designation ? ` · ${employee.designation}` : ''} · all-time numbers and last ${HISTORY_DAYS} days` : undefined}
        icon={Users}
        actions={<Button variant="secondary" size="sm" icon={X} onClick={onClose}>All employees</Button>}
      />
      <div className="space-y-5 p-4 sm:p-5">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
          <div className="col-span-2 rounded-xl bg-emerald-50 px-3 py-2.5 text-emerald-900 ring-1 ring-emerald-100 ring-inset sm:col-span-1">
            <p className="text-[11px] font-semibold opacity-80">Ongoing</p>
            <div className="mt-1.5"><OngoingMeter count={s.ongoing} /></div>
          </div>
          {[
            { label: 'Line Up', value: s.lineup, cls: 'bg-blue-50 text-blue-800 ring-blue-100' },
            { label: 'Pending approval', value: s.pending, cls: 'bg-amber-50 text-amber-800 ring-amber-100' },
            { label: 'Overdue', value: s.overdue, cls: s.overdue ? 'bg-rose-50 text-rose-700 ring-rose-100' : 'bg-slate-50 text-slate-600 ring-slate-200' },
            { label: 'Completed', value: s.completed, sub: s.completed_on_time + s.completed_late ? `${s.completed_on_time} on time · ${s.completed_late} late` : null, cls: 'bg-slate-100 text-slate-700 ring-slate-200' },
            { label: 'Rejected', value: s.rejected, cls: 'bg-slate-50 text-slate-600 ring-slate-200' },
          ].map((x) => (
            <div key={x.label} className={`min-w-0 rounded-xl px-3 py-2.5 ring-1 ring-inset ${x.cls}`}>
              <p className="truncate text-[11px] font-semibold opacity-80">{x.label}</p>
              <p className="mt-0.5 font-display text-xl font-extrabold tabular-nums">{x.value}</p>
              {x.sub && <p className="truncate text-[11px] opacity-80">{x.sub}</p>}
            </div>
          ))}
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div>
            <p className="mb-2 text-[11px] font-bold tracking-[0.1em] text-slate-500 uppercase">Ongoing ({running.length}/{MAX_ONGOING})</p>
            {running.length === 0 ? (
              <p className="rounded-2xl bg-slate-50 px-4 py-3 text-sm text-slate-500 ring-1 ring-slate-200/60">No ongoing task.</p>
            ) : (
              <ul className="space-y-2">
                {running.map((t) => (
                  <li key={t.id} className={`rounded-2xl p-3 ring-1 ring-inset ${isOverdue(t, today) ? 'bg-rose-50/70 ring-rose-200' : 'bg-emerald-50/50 ring-emerald-200/60'}`}>
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 font-semibold break-words text-navy-950">{t.title}</p>
                      <button type="button" onClick={() => onEdit(t)} className="shrink-0 rounded-lg p-1 text-brand-600 hover:bg-white" title="Change deadline or priority" aria-label="Change deadline or priority">
                        <CalendarClock className="size-4" />
                      </button>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-3">
                      <Meta label="Deadline"><DeadlineText task={t} /></Meta>
                      <Meta label="In progress"><TaskTime task={t} /></Meta>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <p className="mb-2 text-[11px] font-bold tracking-[0.1em] text-slate-500 uppercase">Line Up ({queue.length})</p>
            {queue.length === 0 ? (
              <p className="rounded-2xl bg-slate-50 px-4 py-3 text-sm text-slate-500 ring-1 ring-slate-200/60">Nothing waiting.</p>
            ) : (
              <ol className="space-y-2">
                {queue.map((t, i) => (
                  <li key={t.id} className="flex items-center gap-3 rounded-2xl bg-blue-50/50 p-3 ring-1 ring-blue-200/60 ring-inset">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-white text-xs font-bold text-blue-700 ring-1 ring-blue-200">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-navy-950">{t.title}</p>
                      <p className="text-xs text-slate-500">Due {formatDateKey(t.deadline)}</p>
                    </div>
                    <PriorityBadge priority={t.priority} />
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>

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
                    <th>Line Up</th>
                    <th>Pending</th>
                    <th className="text-right" title="Sum of the time each task was in progress. Up to 3 tasks can run in parallel.">Task time (sum)</th>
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
                      <td className="tabular-nums">{d.pending}</td>
                      <td className="text-right font-semibold text-navy-950">{formatSpent(Number(d.completed_seconds) + Number(d.ongoing_seconds))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          <p className="mt-2 text-xs text-slate-400">A task is listed on the day its work started (others: the day they were submitted).</p>
        </div>
      </div>
    </Card>
  );
}

export default function TaskManagementPage() {
  const { todayKey } = useOffice();
  const toast = useToast();
  const today = todayKey();
  const [searchParams, setSearchParams] = useSearchParams();
  const { employees, byId, status: empStatus, error: empError } = useEmployees();

  const employeeId = searchParams.get('employee') ?? '';
  const [date, setDate] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [query, setQuery] = useState('');
  const search = useDebounced(query.trim(), 350);

  const [tasks, setTasks] = useState([]);
  const [pendingTasks, setPendingTasks] = useState([]);
  const [overview, setOverview] = useState(null);
  const [stats, setStats] = useState([]);
  const [person, setPerson] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | error | missing | upgrade
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [pending, setPending] = useState(false);
  const [modal, setModal] = useState(null); // { kind: 'review' | 'edit' | 'comment' | 'history', task }
  const [alertPermission, setAlertPermission] = useState(() => desktopAlerts.permission());
  const requestRef = useRef(0);
  const tableRef = useRef(null);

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
    if (statusFilter === 'overdue') list = list.in('status', ['ongoing', 'lineup']).lt('deadline', today);
    else if (statusFilter !== 'all') list = list.eq('status', statusFilter);
    if (search) list = list.ilike('title', likePattern(search));
    if (date) list = list.or(activeOnDateFilter(date));

    const jobs = [
      list,
      supabase.rpc('task_overview', { p_employee_id: employeeId || null, p_date: date || null, p_search: search || null }),
      supabase.rpc('task_employee_stats'),
      supabase.from('employee_tasks').select('*').eq('status', 'pending').order('created_at', { ascending: true }).limit(200),
    ];
    if (employeeId) {
      jobs.push(
        supabase.rpc('task_daily_summary', { p_employee_id: employeeId, p_days: HISTORY_DAYS }),
        supabase.from('employee_tasks').select('*').eq('employee_id', employeeId).in('status', ['ongoing', 'lineup']),
      );
    }
    const [listRes, ovRes, statsRes, pendingRes, daysRes, openRes] = await Promise.all(jobs);
    if (req !== requestRef.current) return; // a newer request superseded this one
    setPending(false);
    if (listRes.error && isTaskModuleMissing(listRes.error)) {
      setState('missing');
      return;
    }
    if (statsRes.error && isTaskModuleMissing(statsRes.error)) {
      setState('upgrade');
      return;
    }
    const err = [listRes, ovRes, statsRes, pendingRes, daysRes, openRes].find((r) => r?.error)?.error;
    if (err) {
      if (!silent) {
        setError(err);
        setState('error');
      }
      return;
    }
    setTasks(listRes.data ?? []);
    setOverview(ovRes.data ?? null);
    setStats(statsRes.data ?? []);
    setPendingTasks(pendingRes.data ?? []);
    setPerson(employeeId ? { days: daysRes.data ?? [], open: openRes.data ?? [] } : null);
    setLastUpdated(new Date());
    setState('ready');
  }, [employeeId, statusFilter, search, date, today]);

  useEffect(() => {
    load();
  }, [load]);

  // Live monitoring: reload when any task changes (new, approved, completed, deadline…).
  useLiveReload(() => load({ silent: true }), { table: 'employee_tasks', channel: 'admin-tasks', pollMs: 30000, enabled: state === 'ready' || state === 'error' });

  const refresh = async () => {
    setRefreshing(true);
    try {
      await load({ silent: true });
    } finally {
      setRefreshing(false);
    }
  };

  const statsById = useMemo(() => new Map(stats.map((s) => [s.employee_id, s])), [stats]);
  const rows = useMemo(() => sortTasks(tasks), [tasks]);
  const sortedEmployees = useMemo(() => [...employees].sort((a, b) => a.full_name.localeCompare(b.full_name)), [employees]);
  const workload = useMemo(() => sortedEmployees
    .map((emp) => ({ emp, s: statsById.get(emp.id) ?? { pending: 0, lineup: 0, ongoing: 0, completed: 0, rejected: 0, overdue: 0, completed_on_time: 0, completed_late: 0 } }))
    .filter(({ emp, s }) => emp.is_active || s.ongoing || s.lineup || s.pending)
    .sort((a, b) => b.s.overdue - a.s.overdue || b.s.pending - a.s.pending || b.s.ongoing - a.s.ongoing || a.emp.full_name.localeCompare(b.emp.full_name)),
  [sortedEmployees, statsById]);
  const queue = useMemo(() => pendingTasks.filter((t) => !employeeId || t.employee_id === employeeId), [pendingTasks, employeeId]);
  const selected = employeeId ? byId.get(employeeId) : null;
  const filtersActive = Boolean(employeeId || date || statusFilter !== 'all' || search);

  const closeModal = () => setModal(null);
  const afterChange = () => {
    closeModal();
    load({ silent: true });
  };
  const nameOf = (task) => byId.get(task?.employee_id)?.full_name ?? 'The employee';

  const onReviewed = (res, kind) => {
    const t = res.task;
    if (kind === 'reject') toast.success(`“${t.title}” was rejected. ${nameOf(t)} can see your reason.`, { title: 'Task rejected' });
    else if (res.code === 'APPROVED_LINEUP') toast.info(`${nameOf(t)} already has ${MAX_ONGOING} ongoing tasks, so “${t.title}” is in Line Up. It starts automatically when a slot is free.`, { title: 'Approved · Line Up' });
    else toast.success(`“${t.title}” is now Ongoing for ${nameOf(t)} (${res.ongoing_count}/${MAX_ONGOING}). Deadline ${formatDateKey(t.deadline)}.`, { title: 'Task approved' });
    afterChange();
  };
  const onEdited = (res) => {
    toast.success(res.code === 'UNCHANGED' ? 'Nothing to change.' : `Saved. Deadline ${formatDateKey(res.task.deadline)} · ${res.task.priority} priority.`, { title: 'Task updated' });
    afterChange();
  };
  const onCommented = () => {
    toast.success('The employee will see it on the task.', { title: 'Comment added' });
    afterChange();
  };

  const enableAlerts = async () => {
    const result = await desktopAlerts.request();
    setAlertPermission(result);
    if (result === 'granted') toast.success('You will get a desktop notification when a new task is submitted while this tab is in the background.', { title: 'Desktop alerts on' });
    else if (result === 'denied') toast.warning('Notifications are blocked for this site in your browser settings.');
  };

  if (empStatus === 'loading' || state === 'loading') return <PageLoader />;
  if (empStatus === 'error') return <Card><ErrorState error={empError} /></Card>;

  const header = (
    <PageHeader
      eyebrow="Management"
      title="Task Management"
      subtitle={`Approve employee tasks, set deadlines and follow progress. Each employee can have up to ${MAX_ONGOING} ongoing tasks; approved extras wait in Line Up.`}
      actions={(state === 'ready' || state === 'error') && (
        <>
          {alertPermission === 'default' && <Button variant="secondary" icon={BellRing} onClick={enableAlerts}>Desktop alerts</Button>}
          <Button variant="secondary" icon={RefreshCw} loading={refreshing} onClick={refresh}>Refresh</Button>
        </>
      )}
    />
  );

  if (state === 'missing' || state === 'upgrade') {
    return (
      <div>
        {header}
        <TaskModuleMissing admin upgrade={state === 'upgrade'} />
      </div>
    );
  }

  const statusCard = (value) => () => setStatusFilter((s) => (s === value ? 'all' : value));
  const ov = overview ?? {};
  const modalTask = modal?.task ? (tasks.find((t) => t.id === modal.task.id) ?? pendingTasks.find((t) => t.id === modal.task.id) ?? modal.task) : null;
  const handlers = {
    onReview: (task) => setModal({ kind: 'review', task }),
    onEdit: (task) => setModal({ kind: 'edit', task }),
    onComment: (task) => setModal({ kind: 'comment', task }),
    onHistory: (task) => setModal({ kind: 'history', task }),
  };

  return (
    <div>
      {header}

      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-5">
        <div className="col-span-2 sm:col-span-1 [&>*]:h-full [&>*]:w-full">
          <StatCard label="Pending approval" value={ov.pending ?? 0} hint={ov.pending ? 'Needs your review' : 'Nothing to review'} icon={Hourglass} tone="amber" onClick={statusCard('pending')} active={statusFilter === 'pending'} wrapLabel />
        </div>
        <StatCard label="Ongoing" value={ov.ongoing ?? 0} hint="In progress now" icon={Timer} tone="green" onClick={statusCard('ongoing')} active={statusFilter === 'ongoing'} />
        <StatCard label="Line Up" value={ov.lineup ?? 0} hint="Approved, waiting" icon={ListOrdered} tone="sky" onClick={statusCard('lineup')} active={statusFilter === 'lineup'} />
        <StatCard
          label="Overdue"
          value={ov.overdue ?? 0}
          hint={ov.overdue ? <span className="font-semibold text-rose-600">Past the deadline</span> : 'All on schedule'}
          icon={TriangleAlert}
          tone="red"
          onClick={statusCard('overdue')}
          active={statusFilter === 'overdue'}
        />
        <StatCard
          label="Completed"
          value={ov.completed ?? 0}
          hint={(ov.completed_on_time ?? 0) + (ov.completed_late ?? 0) ? `${ov.completed_on_time} on time · ${ov.completed_late} late` : 'Saved permanently'}
          icon={CheckCircle2}
          tone="slate"
          onClick={statusCard('completed')}
          active={statusFilter === 'completed'}
        />
      </div>

      {queue.length > 0 && (
        <ApprovalQueue
          tasks={queue}
          byId={byId}
          statsById={statsById}
          onReview={handlers.onReview}
          onFilter={() => {
            setStatusFilter('pending');
            tableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
        />
      )}

      {employeeId ? (
        <EmployeeTracking
          employee={selected}
          stats={statsById.get(employeeId)}
          open={person?.open ?? []}
          days={person?.days ?? []}
          today={today}
          onClose={() => setEmployeeId('')}
          onEdit={handlers.onEdit}
        />
      ) : (
        <Workload rows={workload} onSelect={setEmployeeId} />
      )}

      <Card>
        <div ref={tableRef} className="scroll-mt-24 space-y-3 border-b border-slate-100 p-4 sm:p-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,0.9fr)_minmax(0,0.9fr)_minmax(0,1.2fr)]">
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
              {STATUS_FILTERS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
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
          <EmptyState icon={ListChecks} title="No tasks found" description={filtersActive ? 'Try another employee, date, status or search.' : 'Tasks appear here as soon as employees submit them.'} />
        ) : (
          <>
            <TableWrap className="hidden xl:block">
              <table className="table-modern">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Task</th>
                    <th className="hidden min-[1360px]:table-cell">Created</th>
                    <th>Deadline</th>
                    <th>Status</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((t) => (
                    <tr key={t.id} className={isOverdue(t, today) ? 'bg-rose-50/40' : undefined}>
                      <td>
                        <button type="button" onClick={() => setEmployeeId(t.employee_id)} className="text-left transition hover:opacity-80" title="View this employee’s tasks">
                          <EmployeeCell employee={byId.get(t.employee_id)} />
                        </button>
                      </td>
                      <td className="max-w-[320px] min-w-[190px] whitespace-normal">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="line-clamp-2 font-semibold break-words text-slate-900" title={t.title}>{t.title}</p>
                          <PriorityBadge priority={t.priority} />
                        </div>
                        {t.description && <p className="mt-0.5 line-clamp-1 text-xs break-words text-slate-500" title={t.description}>{t.description}</p>}
                        {t.admin_note && <p className="mt-0.5 line-clamp-1 text-xs break-words text-violet-700" title={t.admin_note}>Note: {t.admin_note}</p>}
                        <p className="mt-0.5 text-xs text-slate-400 tabular-nums min-[1360px]:hidden">Created {formatDateTime(t.created_at)}</p>
                      </td>
                      <td className="hidden tabular-nums min-[1360px]:table-cell"><span className="block font-medium text-slate-800"><WhenText value={t.created_at} /></span></td>
                      <td className="min-w-[130px] tabular-nums"><span className="block font-medium text-slate-800"><DeadlineText task={t} /></span></td>
                      <td className="min-w-[140px]"><StatusCell task={t} today={today} /></td>
                      <td className="text-right"><RowActions task={t} {...handlers} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>

            <ul className="divide-y divide-slate-100 xl:hidden">
              {rows.map((t) => {
                const emp = byId.get(t.employee_id);
                const overdue = isOverdue(t, today);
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
                      <div className="flex flex-col items-end gap-1">
                        <TaskStatusBadge status={t.status} />
                        {overdue && <OverdueBadge />}
                      </div>
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <p className="min-w-0 font-semibold break-words text-slate-900">{t.title}</p>
                      <PriorityBadge priority={t.priority} />
                    </div>
                    {t.description && <p className="mt-0.5 line-clamp-2 text-sm break-words text-slate-600">{t.description}</p>}
                    <div className={`mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl px-3 py-2.5 ring-1 ring-inset ${overdue ? 'bg-rose-50/70 ring-rose-200/70' : 'bg-slate-50 ring-slate-200/60'}`}>
                      <Meta label="Created"><WhenText value={t.created_at} /></Meta>
                      <Meta label="Deadline"><DeadlineText task={t} /></Meta>
                    </div>
                    <AdminNote note={t.admin_note} label={t.status === 'rejected' ? 'Reason' : 'Admin note'} className="mt-3" />
                    <div className="mt-3 flex items-center justify-between gap-2">
                      <div className="min-w-0"><StatusCell task={t} today={today} badges={false} /></div>
                      <RowActions task={t} {...handlers} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {rows.length >= TASK_LIST_LIMIT && (
          <div className="border-t border-slate-100 p-4">
            <Alert tone="info">Showing the latest {TASK_LIST_LIMIT} tasks. Use the filters to narrow down — the numbers above always include every task.</Alert>
          </div>
        )}
      </Card>
      <p className="mt-3 text-xs text-slate-400">
        Overdue = an Ongoing or Line Up task whose deadline (end of day, IST) has passed. It stays where it is until completed or you change the deadline. All times are IST.
      </p>

      <ReviewTaskModal
        open={modal?.kind === 'review'}
        task={modalTask}
        employee={byId.get(modalTask?.employee_id)}
        ongoingCount={statsById.get(modalTask?.employee_id)?.ongoing ?? 0}
        today={today}
        onClose={closeModal}
        onDone={onReviewed}
      />
      <EditTaskModal open={modal?.kind === 'edit'} task={modalTask} employee={byId.get(modalTask?.employee_id)} today={today} onClose={closeModal} onDone={onEdited} />
      <CommentModal open={modal?.kind === 'comment'} task={modalTask} employee={byId.get(modalTask?.employee_id)} onClose={closeModal} onDone={onCommented} />
      <TaskHistoryModal open={modal?.kind === 'history'} task={modalTask} onClose={closeModal} />
    </div>
  );
}
