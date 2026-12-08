import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2, CircleX, History, Hourglass, ListOrdered, ListTodo, Pencil, Plus, Send, Timer, Trash2, TriangleAlert, Undo2,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { useLiveReload } from '../../hooks/useLiveReload';
import { Card } from '../../components/ui/Card';
import { Button, IconButton } from '../../components/ui/Button';
import { Alert, EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { Meta, PageHeader, SegmentedControl, StatCard } from '../../components/ui/Layout';
import {
  AdminNote, ConfirmModal, DeadlineText, OngoingMeter, OverdueBadge, PriorityBadge, TaskFormModal, TaskHistoryModal, TaskModuleMissing,
  TaskStatusBadge, TaskStatusIcon, TaskTime, WhenText,
} from '../../components/tasks/TaskUI';
import { taskApi } from '../../lib/taskApi';
import { errorMessage } from '../../lib/errors';
import { formatDateKey, istDateKey } from '../../lib/time';
import {
  MAX_ONGOING, TASK_LIST_LIMIT, TaskActionError, deadlineInfo, isOverdue, isTaskModuleMissing, lastActivityMs, lineupQueue, ongoingOrder,
  summarizeTasks,
} from '../../lib/tasks';

const EMPTY = {
  lineup: { icon: ListOrdered, title: 'Nothing in Line Up', description: 'Approved tasks wait here only when you already have 3 ongoing tasks.' },
  pending: { icon: Hourglass, title: 'No tasks waiting for approval', description: 'New tasks you submit appear here until the admin approves them and sets a deadline.' },
  completed: { icon: CheckCircle2, title: 'No completed tasks yet', description: 'Completed tasks are kept here permanently, with their deadline result.' },
  rejected: { icon: CircleX, title: 'No rejected tasks', description: 'Tasks the admin does not approve appear here with the reason.' },
};

const byNewest = (field) => (a, b) => (Date.parse(b[field] ?? '') || lastActivityMs(b)) - (Date.parse(a[field] ?? '') || lastActivityMs(a));

/** One of the (max 3) ongoing tasks. */
function OngoingCard({ task, today, busy, onComplete, onHistory }) {
  const overdue = isOverdue(task, today);
  return (
    <article
      className={`flex min-w-0 flex-col rounded-2xl p-4 shadow-card ring-inset sm:p-5 ${
        overdue ? 'bg-rose-50/60 ring-2 ring-rose-300' : 'bg-white ring-1 ring-slate-200/70'
      }`}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {overdue ? <OverdueBadge /> : <TaskStatusBadge status="ongoing" />}
        <PriorityBadge priority={task.priority} />
      </div>
      <h3 className="mt-3 font-display text-[15px] leading-snug font-bold break-words text-navy-950">{task.title}</h3>
      {task.description && <p className="mt-1 line-clamp-3 text-sm break-words whitespace-pre-line text-slate-600">{task.description}</p>}
      <div className={`mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl px-3 py-2.5 ring-1 ring-inset ${overdue ? 'bg-white/80 ring-rose-200/80' : 'bg-slate-50 ring-slate-200/60'}`}>
        <Meta label="Deadline"><DeadlineText task={task} /></Meta>
        <Meta label="In progress">
          <span className="block truncate"><TaskTime task={task} /></span>
          <span className="block truncate text-xs font-medium text-slate-500">since {formatDateKey(istDateKey(task.started_at))}</span>
        </Meta>
      </div>
      <AdminNote note={task.admin_note} className="mt-3" />
      <div className="mt-auto flex items-center gap-2 pt-4">
        <Button variant="success" size="sm" icon={CheckCircle2} loading={busy} onClick={() => onComplete(task)} className="flex-1">
          Mark complete
        </Button>
        <IconButton icon={History} label="Task history" onClick={() => onHistory(task)} />
      </div>
    </article>
  );
}

function FreeSlot({ index }) {
  return (
    <div className="flex min-h-[150px] flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-200 bg-white/40 p-5 text-center">
      <span className="flex size-10 items-center justify-center rounded-xl bg-slate-100 text-slate-400"><Timer className="size-5" /></span>
      <p className="mt-2.5 text-sm font-semibold text-slate-600">Free slot {index}</p>
      <p className="mt-0.5 max-w-[220px] text-xs text-slate-500">Your next approved task starts here automatically.</p>
    </div>
  );
}

/** A task in Line Up, Pending approval, Completed or Rejected. */
function TaskRow({ task, position, busy, onEdit, onDelete, onHistory }) {
  const working = busy?.id === task.id;
  const timing = task.status === 'completed' ? deadlineInfo(task) : null;
  return (
    <li className="px-4 py-4 sm:px-5">
      <div className="flex items-start gap-3">
        <TaskStatusIcon status={task.status} className="hidden sm:flex" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
            <p className="min-w-0 grow basis-52 font-semibold break-words text-navy-950">{task.title}</p>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {task.status === 'lineup' && position === 1 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-navy-900 px-2.5 py-1 text-[11px] leading-none font-semibold text-white">Next up</span>
              )}
              <PriorityBadge priority={task.priority} />
              <TaskStatusBadge status={task.status} />
            </div>
          </div>
          {task.description && <p className="mt-1 line-clamp-3 text-sm break-words whitespace-pre-line text-slate-600">{task.description}</p>}

          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl bg-slate-50 px-3 py-2.5 ring-1 ring-slate-200/60 sm:grid-cols-3">
            {task.status === 'pending' && (
              <>
                <Meta label="Submitted"><WhenText value={task.created_at} /></Meta>
                <Meta label="Approval"><span className="block truncate text-amber-700">Waiting for admin</span></Meta>
                <Meta label="Deadline" className="hidden sm:block"><span className="block truncate text-slate-400">Set at approval</span></Meta>
              </>
            )}
            {task.status === 'lineup' && (
              <>
                <Meta label="Deadline"><DeadlineText task={task} /></Meta>
                <Meta label="Queue"><span className="block truncate">#{position} in Line Up</span></Meta>
                <Meta label="Approved" className="col-span-2 sm:col-span-1"><WhenText value={task.approved_at} /></Meta>
              </>
            )}
            {task.status === 'completed' && (
              <>
                <Meta label="Completed"><WhenText value={task.completed_at} /></Meta>
                <Meta label="Deadline">
                  {task.deadline ? (
                    <>
                      <span className="block truncate">{formatDateKey(task.deadline)}</span>
                      <span className={`block truncate text-xs font-semibold ${timing?.onTime ? 'text-emerald-700' : 'text-rose-600'}`}>{timing?.label}</span>
                    </>
                  ) : <span className="block truncate text-slate-400">No deadline</span>}
                </Meta>
                <Meta label="Time taken" className="col-span-2 sm:col-span-1"><TaskTime task={task} /></Meta>
              </>
            )}
            {task.status === 'rejected' && (
              <>
                <Meta label="Submitted"><WhenText value={task.created_at} /></Meta>
                <Meta label="Rejected"><WhenText value={task.rejected_at} /></Meta>
              </>
            )}
          </div>

          <AdminNote note={task.admin_note} label={task.status === 'rejected' ? 'Reason' : 'Admin note'} className="mt-3" />

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {task.status === 'pending' && (
              <>
                <Button variant="secondary" size="sm" icon={Pencil} disabled={Boolean(busy)} onClick={() => onEdit(task)}>Edit</Button>
                <Button variant="ghost" size="sm" icon={Undo2} loading={working} disabled={Boolean(busy)} onClick={() => onDelete(task)} className="text-rose-600 hover:bg-rose-50 hover:text-rose-700">
                  Withdraw
                </Button>
              </>
            )}
            <Button variant="ghost" size="sm" icon={History} onClick={() => onHistory(task)}>History</Button>
          </div>
        </div>
      </div>
    </li>
  );
}

export default function EmployeeTasks() {
  const { employee } = useAuth();
  const { todayKey, now } = useOffice();
  const toast = useToast();
  const today = todayKey();

  const [tasks, setTasks] = useState([]);
  const [status, setStatus] = useState('loading'); // loading | ready | error | missing | upgrade
  const [error, setError] = useState(null);
  const [tab, setTab] = useState(null);
  const [form, setForm] = useState(null); // { task? }
  const [confirm, setConfirm] = useState(null); // { kind: 'complete' | 'delete', task }
  const [historyTask, setHistoryTask] = useState(null);
  const [busy, setBusy] = useState(null); // { id, action }
  const previous = useRef(null); // id → task, to notice admin decisions between reloads

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!employee?.id) return;
    if (!silent) setStatus('loading');
    const [listRes, probe] = await Promise.all([
      supabase.from('employee_tasks').select('*').eq('employee_id', employee.id).order('created_at', { ascending: false }).limit(TASK_LIST_LIMIT),
      silent ? Promise.resolve({ error: null }) : supabase.rpc('task_employee_stats'),
    ]);
    if (listRes.error) {
      if (isTaskModuleMissing(listRes.error)) setStatus('missing');
      else if (!silent) {
        setError(listRes.error);
        setStatus('error');
      }
      return;
    }
    if (probe.error && isTaskModuleMissing(probe.error)) {
      setStatus('upgrade');
      return;
    }
    setTasks(listRes.data ?? []);
    setStatus('ready');
  }, [employee?.id]);

  useEffect(() => {
    load();
  }, [load]);

  // Stay in sync with admin decisions and other devices of the same employee.
  useLiveReload(() => load({ silent: true }), {
    table: 'employee_tasks',
    filter: employee?.id ? `employee_id=eq.${employee.id}` : undefined,
    channel: 'my-tasks',
    pollMs: 60000,
    enabled: Boolean(employee?.id) && status === 'ready',
  });

  // Tell the employee what the admin changed since the last load.
  useEffect(() => {
    const before = previous.current;
    previous.current = new Map(tasks.map((t) => [t.id, t]));
    if (!before) return;
    for (const t of tasks) {
      const old = before.get(t.id);
      if (!old) continue;
      if (old.status === 'pending' && t.status === 'ongoing') toast.success(`“${t.title}” was approved and is now Ongoing.`, { title: 'Task approved' });
      else if (old.status === 'pending' && t.status === 'lineup') toast.info(`“${t.title}” was approved and added to Line Up.`, { title: 'Task approved' });
      else if (old.status === 'pending' && t.status === 'rejected') toast.warning(`“${t.title}” was not approved.${t.admin_note ? ` Reason: ${t.admin_note}` : ''}`, { title: 'Task rejected', duration: 9000 });
      else if (old.status === 'lineup' && t.status === 'ongoing') toast.info(`“${t.title}” moved from Line Up to Ongoing.`);
      else if (old.status === t.status && old.deadline && t.deadline && old.deadline !== t.deadline) {
        toast.info(`New deadline for “${t.title}”: ${formatDateKey(t.deadline)}.`, { title: 'Deadline changed' });
      } else if (old.status === t.status && t.admin_note && old.admin_note !== t.admin_note) {
        toast.info(t.admin_note, { title: `Admin comment on “${t.title}”`, duration: 8000 });
      }
    }
  }, [tasks, toast]);

  const counts = useMemo(() => summarizeTasks(tasks, today), [tasks, today]);
  const ongoing = useMemo(() => ongoingOrder(tasks, today), [tasks, today]);
  const lists = useMemo(() => ({
    lineup: lineupQueue(tasks),
    pending: tasks.filter((t) => t.status === 'pending').sort(byNewest('created_at')),
    completed: tasks.filter((t) => t.status === 'completed').sort(byNewest('completed_at')),
    rejected: tasks.filter((t) => t.status === 'rejected').sort(byNewest('rejected_at')),
  }), [tasks]);

  // First visit: open the first section that has something in it.
  const activeTab = tab ?? (['lineup', 'pending', 'completed'].find((k) => lists[k].length) || 'pending');
  const tabs = [
    { value: 'lineup', label: 'Line Up', count: counts.lineup },
    { value: 'pending', label: 'Pending approval', count: counts.pending },
    { value: 'completed', label: 'Completed', count: counts.completed },
    ...(counts.rejected || activeTab === 'rejected' ? [{ value: 'rejected', label: 'Rejected', count: counts.rejected }] : []),
  ];
  const visible = lists[activeTab] ?? [];

  const applyTask = (task) => setTasks((list) => {
    const i = list.findIndex((t) => t.id === task.id);
    if (i === -1) return [task, ...list];
    const next = [...list];
    next[i] = task;
    return next;
  });

  const showError = (err) => {
    if (err instanceof TaskActionError) {
      toast.error(err.message);
      if (err.task) applyTask(err.task);
    } else {
      toast.error(errorMessage(err));
    }
    load({ silent: true });
  };

  const confirmAction = async () => {
    if (!confirm) return;
    const { kind, task } = confirm;
    setBusy({ id: task.id, action: kind });
    try {
      if (kind === 'complete') {
        const res = await taskApi.complete(task.id);
        applyTask(res.task);
        for (const p of res.promoted ?? []) applyTask(p);
        const timing = deadlineInfo(res.task);
        // (A task promoted from Line Up is announced by the change notifier above.)
        toast.success(
          `“${res.task.title}” completed${timing ? ` · ${timing.onTime ? 'on time' : timing.label.toLowerCase()}` : ''}.`,
          { title: 'Task completed' },
        );
      } else {
        await taskApi.remove(task.id);
        setTasks((list) => list.filter((t) => t.id !== task.id));
        toast.success('Task withdrawn.');
      }
      setConfirm(null);
    } catch (err) {
      setConfirm(null);
      showError(err);
    } finally {
      setBusy(null);
    }
  };

  const onSaved = (task) => {
    const editing = Boolean(form?.task);
    applyTask(task);
    setForm(null);
    if (editing) toast.success('Task updated.');
    else {
      toast.success('The admin will review it and set the deadline.', { title: 'Task submitted for approval' });
      setTab('pending');
    }
  };

  if (status === 'loading') return <PageLoader />;

  const nextUp = lists.lineup[0];
  const completeTiming = confirm?.kind === 'complete' && confirm.task?.deadline ? deadlineInfo({ ...confirm.task, status: 'completed', completed_at: now().toISOString() }) : null;

  return (
    <div>
      <PageHeader
        eyebrow="Work"
        title="My Tasks"
        subtitle={`Submit tasks for approval. The admin sets every deadline. Up to ${MAX_ONGOING} tasks run at the same time; approved tasks wait in Line Up until a slot is free.`}
        actions={status === 'ready' && <Button icon={Plus} onClick={() => setForm({})}>New task</Button>}
      />

      {status === 'missing' || status === 'upgrade' ? (
        <TaskModuleMissing upgrade={status === 'upgrade'} />
      ) : status === 'error' ? (
        <Card><ErrorState error={error} onRetry={() => load()} /></Card>
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <StatCard
              label="Ongoing"
              value={`${counts.ongoing}/${MAX_ONGOING}`}
              hint={counts.overdue ? <span className="font-semibold text-rose-600">{counts.overdue} overdue</span> : counts.ongoing >= MAX_ONGOING ? 'All slots in use' : 'In progress'}
              icon={Timer}
              tone="green"
            />
            <StatCard label="Line Up" value={counts.lineup} hint="Approved, waiting" icon={ListOrdered} tone="sky" onClick={() => setTab('lineup')} active={activeTab === 'lineup'} />
            <StatCard label="Pending approval" value={counts.pending} hint="Waiting for admin" icon={Hourglass} tone="amber" onClick={() => setTab('pending')} active={activeTab === 'pending'} wrapLabel />
            <StatCard
              label="Completed"
              value={counts.completed}
              hint={counts.onTime + counts.late ? `${counts.onTime} on time · ${counts.late} late` : 'Saved permanently'}
              icon={CheckCircle2}
              tone="slate"
              onClick={() => setTab('completed')}
              active={activeTab === 'completed'}
            />
          </div>

          <Card className="p-4 sm:p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-navy-950">Ongoing</h2>
                <p className="text-xs text-slate-500">Maximum {MAX_ONGOING} at a time. Complete one and the next Line Up task starts automatically.</p>
              </div>
              <OngoingMeter count={counts.ongoing} />
            </div>
            {counts.overdue > 0 && (
              <Alert tone="error" icon={TriangleAlert} className="mb-4">
                {counts.overdue === 1 ? 'One task is' : `${counts.overdue} tasks are`} past the deadline. Complete {counts.overdue === 1 ? 'it' : 'them'} as soon as possible or ask the admin for more time.
              </Alert>
            )}
            <div className="grid gap-3 sm:gap-4 md:grid-cols-2 xl:grid-cols-3">
              {ongoing.map((t) => (
                <OngoingCard
                  key={t.id}
                  task={t}
                  today={today}
                  busy={busy?.id === t.id && busy?.action === 'complete'}
                  onComplete={(task) => setConfirm({ kind: 'complete', task })}
                  onHistory={setHistoryTask}
                />
              ))}
              {Array.from({ length: Math.max(0, MAX_ONGOING - ongoing.length) }, (_, i) => <FreeSlot key={i} index={ongoing.length + i + 1} />)}
            </div>
          </Card>

          <Card>
            <div className="border-b border-slate-100 p-3 sm:p-4">
              <SegmentedControl value={activeTab} onChange={setTab} options={tabs} size="sm" full />
            </div>
            {activeTab === 'lineup' && lists.lineup.length > 0 && (
              <div className="border-b border-slate-100 px-4 py-3 sm:px-5">
                <Alert tone="info" icon={ListOrdered}>
                  These tasks are approved and waiting because you already have {MAX_ONGOING} ongoing tasks. When you complete one, <b>{nextUp?.title}</b> starts automatically. Order: priority, then nearest deadline.
                </Alert>
              </div>
            )}
            {visible.length === 0 ? (
              <EmptyState
                icon={EMPTY[activeTab]?.icon ?? ListTodo}
                title={EMPTY[activeTab]?.title}
                description={EMPTY[activeTab]?.description}
                action={activeTab === 'pending' && <Button icon={Send} onClick={() => setForm({})}>Submit a task</Button>}
              />
            ) : (
              <ul className="divide-y divide-slate-100">
                {visible.map((task, i) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    position={i + 1}
                    busy={busy}
                    onEdit={(t) => setForm({ task: t })}
                    onDelete={(t) => setConfirm({ kind: 'delete', task: t })}
                    onHistory={setHistoryTask}
                  />
                ))}
              </ul>
            )}
            {tasks.length >= TASK_LIST_LIMIT && (
              <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-400">Showing your latest {TASK_LIST_LIMIT} tasks.</p>
            )}
          </Card>
        </div>
      )}

      <TaskFormModal open={Boolean(form)} task={form?.task} onClose={() => setForm(null)} onSaved={onSaved} />
      <TaskHistoryModal open={Boolean(historyTask)} task={historyTask && (tasks.find((t) => t.id === historyTask.id) ?? historyTask)} onClose={() => setHistoryTask(null)} />

      <ConfirmModal
        open={confirm?.kind === 'complete'}
        icon={CheckCircle2}
        title="Mark this task complete?"
        description="The completion time is recorded by the server when you confirm."
        confirmLabel="Mark complete"
        confirmVariant="success"
        confirmIcon={CheckCircle2}
        loading={busy?.action === 'complete'}
        onConfirm={confirmAction}
        onClose={() => setConfirm(null)}
      >
        {confirm?.task && (
          <div className="space-y-3">
            <div className="rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200/60">
              <p className="font-semibold break-words text-navy-950">{confirm.task.title}</p>
              <p className="mt-1 text-sm text-slate-500">
                In progress: <b className="text-navy-950"><TaskTime task={confirm.task} /></b>
                {completeTiming && (
                  <> · <b className={completeTiming.onTime ? 'text-emerald-700' : 'text-rose-600'}>{completeTiming.onTime ? 'On time' : completeTiming.label}</b></>
                )}
              </p>
            </div>
            {nextUp && <p className="text-sm text-slate-600">Next from Line Up: <b className="text-navy-950">{nextUp.title}</b> will start automatically.</p>}
          </div>
        )}
      </ConfirmModal>

      <ConfirmModal
        open={confirm?.kind === 'delete'}
        icon={Trash2}
        title="Withdraw this task?"
        description="The task has not been reviewed yet, so it is removed completely. This cannot be undone."
        confirmLabel="Withdraw task"
        confirmVariant="danger"
        confirmIcon={Undo2}
        loading={busy?.action === 'delete'}
        onConfirm={confirmAction}
        onClose={() => setConfirm(null)}
      >
        {confirm?.task && <p className="rounded-2xl bg-slate-50 p-4 font-semibold break-words text-navy-950 ring-1 ring-slate-200/60">{confirm.task.title}</p>}
      </ConfirmModal>
    </div>
  );
}

