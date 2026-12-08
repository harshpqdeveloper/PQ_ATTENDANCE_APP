import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Clock3, ListTodo, Pencil, Play, Plus, Square, Timer, Trash2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { useLiveReload } from '../../hooks/useLiveReload';
import { Card } from '../../components/ui/Card';
import { Button, IconButton } from '../../components/ui/Button';
import { EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { Meta, PageHeader, SegmentedControl, StatCard } from '../../components/ui/Layout';
import {
  ConfirmModal, LiveTotal, TaskFormModal, TaskModuleMissing, TaskStatusBadge, TaskStatusIcon, TaskTime, WhenText,
} from '../../components/tasks/TaskUI';
import { taskApi } from '../../lib/taskApi';
import { errorMessage } from '../../lib/errors';
import { formatDateTime, istDateKey } from '../../lib/time';
import {
  TASK_LIST_LIMIT, TaskActionError, formatSpent, isTaskModuleMissing, sortTasks, taskElapsedSeconds,
} from '../../lib/tasks';

const TABS = [
  { value: 'lineup', label: 'Lineup' },
  { value: 'ongoing', label: 'Ongoing' },
  { value: 'completed', label: 'Completed' },
  { value: 'all', label: 'All' },
];

const EMPTY = {
  lineup: { title: 'No Lineup tasks', description: 'Add tasks you plan to work on. Start one when you are ready — time is counted only after you start.' },
  ongoing: { title: 'No task running', description: 'Start a Lineup task to begin tracking time.' },
  completed: { title: 'No completed tasks yet', description: 'Completed tasks and the time you spent on them appear here permanently.' },
  all: { title: 'No tasks yet', description: 'Add your first task to start tracking your work.' },
};

/** Dark card for the running task with a large live timer. */
function CurrentTask({ task, busy, onComplete, onAdd }) {
  if (!task) {
    return (
      <Card className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:p-6">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-100 ring-inset">
          <Timer className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-display text-[15px] font-bold text-navy-950">No task running</p>
          <p className="mt-0.5 text-sm text-slate-500">Start a task from your Lineup, or add a new one and start it right away.</p>
        </div>
        <Button variant="secondary" icon={Plus} onClick={onAdd}>New task</Button>
      </Card>
    );
  }
  return (
    <div className="bg-hero relative overflow-hidden rounded-[28px] p-5 text-white shadow-elevated sm:p-7">
      <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-300/30 ring-inset">
              <span className="relative flex size-1.5">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex size-1.5 rounded-full bg-emerald-400" />
              </span>
              Ongoing · timer running
            </span>
          </div>
          <h2 className="mt-3 font-display text-xl font-extrabold tracking-tight break-words sm:text-2xl">{task.title}</h2>
          {task.description && <p className="mt-1.5 line-clamp-3 max-w-2xl text-sm break-words whitespace-pre-line text-slate-300">{task.description}</p>}
          <p className="mt-3 text-xs text-slate-400">
            Started {formatDateTime(task.started_at)} IST · keeps running even if you close the app or log out
          </p>
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center lg:flex-col lg:items-end">
          <p className="font-display text-[44px] leading-none font-extrabold tracking-tight sm:text-5xl" aria-live="off">
            <TaskTime task={task} clock />
          </p>
          <Button variant="success" size="lg" icon={Square} loading={busy} onClick={onComplete} className="sm:ml-auto lg:ml-0">
            Complete task
          </Button>
        </div>
      </div>
    </div>
  );
}

function TaskItem({ task, busy, onStart, onComplete, onEdit, onDelete }) {
  const working = busy?.id === task.id;
  return (
    <li className="px-4 py-4 sm:px-5">
      <div className="flex items-start gap-3">
        <TaskStatusIcon status={task.status} className="hidden sm:flex" />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <p className="min-w-0 font-semibold break-words text-navy-950">{task.title}</p>
            <TaskStatusBadge status={task.status} className="shrink-0" />
          </div>
          {task.description && <p className="mt-1 line-clamp-3 text-sm break-words whitespace-pre-line text-slate-600">{task.description}</p>}
          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl bg-slate-50 px-3 py-2.5 ring-1 ring-slate-200/60 sm:grid-cols-4">
            <Meta label="Created"><WhenText value={task.created_at} /></Meta>
            <Meta label="Started"><WhenText value={task.started_at} /></Meta>
            <Meta label="Completed"><WhenText value={task.completed_at} /></Meta>
            <Meta label="Time spent"><TaskTime task={task} /></Meta>
          </div>
          {task.status !== 'completed' && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {task.status === 'lineup' && (
                <>
                  <Button size="sm" icon={Play} loading={working && busy.action === 'start'} disabled={Boolean(busy)} onClick={() => onStart(task)}>
                    Start task
                  </Button>
                  <Button variant="secondary" size="sm" icon={Pencil} disabled={Boolean(busy)} onClick={() => onEdit(task)}>Edit</Button>
                  <IconButton icon={Trash2} label="Delete task" tone="danger" disabled={Boolean(busy)} onClick={() => onDelete(task)} />
                </>
              )}
              {task.status === 'ongoing' && (
                <Button variant="success" size="sm" icon={Square} loading={working && busy.action === 'complete'} disabled={Boolean(busy)} onClick={() => onComplete(task)}>
                  Complete task
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

export default function EmployeeTasks() {
  const { employee } = useAuth();
  const { todayKey } = useOffice();
  const toast = useToast();
  const today = todayKey();

  const [tasks, setTasks] = useState([]);
  const [status, setStatus] = useState('loading'); // loading | ready | error | missing
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('lineup');
  const [form, setForm] = useState(null); // { task? }
  const [confirm, setConfirm] = useState(null); // { kind: 'complete' | 'delete', task }
  const [busy, setBusy] = useState(null); // { id, action }

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!employee?.id) return;
    if (!silent) setStatus('loading');
    const { data, error: err } = await supabase
      .from('employee_tasks')
      .select('*')
      .eq('employee_id', employee.id)
      .order('created_at', { ascending: false })
      .limit(TASK_LIST_LIMIT);
    if (err) {
      if (isTaskModuleMissing(err)) setStatus('missing');
      else if (!silent) {
        setError(err);
        setStatus('error');
      }
      return;
    }
    setTasks(data ?? []);
    setStatus('ready');
  }, [employee?.id]);

  useEffect(() => {
    load();
  }, [load]);

  // Stay in sync with other devices / tabs of the same employee.
  useLiveReload(() => load({ silent: true }), {
    table: 'employee_tasks',
    filter: employee?.id ? `employee_id=eq.${employee.id}` : undefined,
    channel: 'my-tasks',
    pollMs: 60000,
    enabled: Boolean(employee?.id) && status !== 'missing',
  });

  const sorted = useMemo(() => sortTasks(tasks), [tasks]);
  const ongoing = useMemo(() => tasks.find((t) => t.status === 'ongoing') ?? null, [tasks]);
  const counts = useMemo(() => ({
    lineup: tasks.filter((t) => t.status === 'lineup').length,
    ongoing: tasks.filter((t) => t.status === 'ongoing').length,
    completed: tasks.filter((t) => t.status === 'completed').length,
    all: tasks.length,
  }), [tasks]);
  const todayDoneSeconds = useMemo(
    () => tasks.filter((t) => t.status === 'completed' && istDateKey(t.completed_at) === today).reduce((s, t) => s + taskElapsedSeconds(t), 0),
    [tasks, today],
  );
  const visible = tab === 'all' ? sorted : sorted.filter((t) => t.status === tab);

  const applyTask = (task) => setTasks((list) => {
    const i = list.findIndex((t) => t.id === task.id);
    if (i === -1) return [task, ...list];
    const next = [...list];
    next[i] = task;
    return next;
  });

  const showError = (err) => {
    if (err instanceof TaskActionError) {
      if (err.code === 'ONGOING_EXISTS') toast.warning(err.message, { title: 'One task at a time' });
      else toast.error(err.message);
      if (err.task) applyTask(err.task);
    } else {
      toast.error(errorMessage(err));
    }
    load({ silent: true });
  };

  const startTask = async (task) => {
    if (ongoing && ongoing.id !== task.id) {
      toast.warning(`Complete your current task “${ongoing.title}” before starting another one.`, { title: 'One task at a time' });
      return;
    }
    setBusy({ id: task.id, action: 'start' });
    try {
      const res = await taskApi.start(task.id);
      applyTask(res.task);
      toast.success(`Timer started for “${res.task.title}”.`);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(null);
    }
  };

  const confirmAction = async () => {
    if (!confirm) return;
    const { kind, task } = confirm;
    setBusy({ id: task.id, action: kind });
    try {
      if (kind === 'complete') {
        const res = await taskApi.complete(task.id);
        applyTask(res.task);
        toast.success(`“${res.task.title}” completed in ${formatSpent(res.task.duration_seconds)}.`, { title: 'Task completed' });
      } else {
        await taskApi.remove(task.id);
        setTasks((list) => list.filter((t) => t.id !== task.id));
        toast.success('Task deleted.');
      }
      setConfirm(null);
    } catch (err) {
      setConfirm(null);
      showError(err);
    } finally {
      setBusy(null);
    }
  };

  const onSaved = (task, code) => {
    const editing = Boolean(form?.task);
    applyTask(task);
    setForm(null);
    if (editing) toast.success('Task updated.');
    else if (code === 'STARTED') {
      toast.success(`Timer started for “${task.title}”.`, { title: 'Task added' });
      setTab('ongoing');
    } else {
      toast.success('Task added to your Lineup.');
      setTab('lineup');
    }
  };

  if (status === 'loading') return <PageLoader />;

  return (
    <div>
      <PageHeader
        eyebrow="Work"
        title="My Tasks"
        subtitle="Add your tasks, start the timer when you begin and complete them when done. Times are recorded by the server in IST."
        actions={status !== 'missing' && <Button icon={Plus} onClick={() => setForm({})}>New task</Button>}
      />

      {status === 'missing' ? (
        <TaskModuleMissing />
      ) : status === 'error' ? (
        <Card><ErrorState error={error} onRetry={() => load()} /></Card>
      ) : (
        <div className="space-y-5">
          <CurrentTask
            task={ongoing}
            busy={busy?.id === ongoing?.id && busy?.action === 'complete'}
            onComplete={() => setConfirm({ kind: 'complete', task: ongoing })}
            onAdd={() => setForm({})}
          />

          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <StatCard label="Lineup" value={counts.lineup} hint="Waiting to start" icon={ListTodo} tone="sky" onClick={() => setTab('lineup')} active={tab === 'lineup'} />
            <StatCard label="Ongoing" value={counts.ongoing} hint={ongoing ? 'Timer running' : 'Nothing running'} icon={Timer} tone="green" onClick={() => setTab('ongoing')} active={tab === 'ongoing'} />
            <StatCard label="Completed" value={counts.completed} hint="Saved permanently" icon={CheckCircle2} tone="slate" onClick={() => setTab('completed')} active={tab === 'completed'} />
            <StatCard
              label="Time today"
              value={<LiveTotal baseSeconds={todayDoneSeconds} running={ongoing ? [ongoing] : []} />}
              hint="Completed today + running"
              icon={Clock3}
              tone="navy"
            />
          </div>

          <Card>
            <div className="border-b border-slate-100 p-3 sm:p-4">
              <SegmentedControl value={tab} onChange={setTab} options={TABS.map((t) => ({ ...t, count: t.value === 'all' ? undefined : counts[t.value] }))} size="sm" full />
            </div>
            {visible.length === 0 ? (
              <EmptyState
                icon={tab === 'completed' ? CheckCircle2 : tab === 'ongoing' ? Timer : ListTodo}
                title={EMPTY[tab].title}
                description={EMPTY[tab].description}
                action={tab !== 'completed' && tab !== 'ongoing' && <Button icon={Plus} onClick={() => setForm({})}>New task</Button>}
              />
            ) : (
              <ul className="divide-y divide-slate-100">
                {visible.map((task) => (
                  <TaskItem
                    key={task.id}
                    task={task}
                    busy={busy}
                    onStart={startTask}
                    onComplete={(t) => setConfirm({ kind: 'complete', task: t })}
                    onEdit={(t) => setForm({ task: t })}
                    onDelete={(t) => setConfirm({ kind: 'delete', task: t })}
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

      <TaskFormModal open={Boolean(form)} task={form?.task} ongoingTask={ongoing} onClose={() => setForm(null)} onSaved={onSaved} />

      <ConfirmModal
        open={confirm?.kind === 'complete'}
        icon={CheckCircle2}
        title="Complete this task?"
        description="The timer stops at the server time when you confirm."
        confirmLabel="Complete task"
        confirmVariant="success"
        confirmIcon={Square}
        loading={busy?.action === 'complete'}
        onConfirm={confirmAction}
        onClose={() => setConfirm(null)}
      >
        {confirm?.task && (
          <div className="rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200/60">
            <p className="font-semibold break-words text-navy-950">{confirm.task.title}</p>
            <p className="mt-1 text-sm text-slate-500">
              Time spent so far: <b className="text-navy-950"><TaskTime task={confirm.task} /></b>
            </p>
          </div>
        )}
      </ConfirmModal>

      <ConfirmModal
        open={confirm?.kind === 'delete'}
        icon={Trash2}
        title="Delete this task?"
        description="This Lineup task has not been started, so no time is lost. This cannot be undone."
        confirmLabel="Delete task"
        confirmVariant="danger"
        confirmIcon={Trash2}
        loading={busy?.action === 'delete'}
        onConfirm={confirmAction}
        onClose={() => setConfirm(null)}
      >
        {confirm?.task && <p className="rounded-2xl bg-slate-50 p-4 font-semibold break-words text-navy-950 ring-1 ring-slate-200/60">{confirm.task.title}</p>}
      </ConfirmModal>
    </div>
  );
}
