import { useEffect, useId, useState } from 'react';
import {
  CalendarClock, CheckCircle2, CircleCheck, CircleX, Database, Flag, History, Hourglass, ListTodo, MessageSquareText, Pencil, Play,
  Save, Send, Timer, TriangleAlert,
} from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Input, Textarea } from '../ui/Field';
import { Alert, EmptyState, InlineLoader } from '../ui/Feedback';
import { Card } from '../ui/Card';
import { useNow } from '../../hooks/useNow';
import { taskApi } from '../../lib/taskApi';
import { errorMessage } from '../../lib/errors';
import { formatDateKey, formatDateTime, formatTime, istDateKey } from '../../lib/time';
import {
  DESCRIPTION_MAX, MAX_ONGOING, PRIORITY_OPTIONS, TASK_PRIORITY, TASK_STATUS, TITLE_MAX, TaskActionError, deadlineInfo, formatClock,
  formatSpent, taskElapsedSeconds, validateTaskInput,
} from '../../lib/tasks';

const STATUS_ICONS = { pending: Hourglass, lineup: ListTodo, ongoing: Timer, completed: CheckCircle2, rejected: CircleX };
const TONE_TEXT = { red: 'text-rose-600', amber: 'text-amber-700', green: 'text-emerald-700', slate: 'text-slate-500' };
const pill = 'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] leading-none font-semibold whitespace-nowrap ring-1 ring-inset';

export function TaskStatusBadge({ status, className = '', short = false }) {
  const meta = TASK_STATUS[status] ?? TASK_STATUS.pending;
  return (
    <span className={`${pill} ${meta.badge} ${className}`}>
      <span className="relative flex size-1.5">
        {status === 'ongoing' && <span className={`absolute inline-flex size-full animate-ping rounded-full opacity-75 ${meta.dot}`} />}
        <span className={`relative inline-flex size-1.5 rounded-full ${meta.dot}`} />
      </span>
      {short ? meta.short : meta.label}
    </span>
  );
}

export function OverdueBadge({ className = '' }) {
  return (
    <span className={`${pill} bg-rose-600 text-white ring-rose-600 ${className}`}>
      <TriangleAlert className="size-3" />
      Overdue
    </span>
  );
}

export function PriorityBadge({ priority, className = '' }) {
  const meta = TASK_PRIORITY[priority] ?? TASK_PRIORITY.medium;
  return (
    <span className={`${pill} ${meta.badge} ${className}`} title={`${meta.label} priority`}>
      <Flag className="size-3" />
      {meta.label}
    </span>
  );
}

export function TaskStatusIcon({ status, className = '' }) {
  const meta = TASK_STATUS[status] ?? TASK_STATUS.pending;
  const Icon = STATUS_ICONS[status] ?? ListTodo;
  return (
    <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset ${meta.icon} ${className}`}>
      <Icon className="size-[18px]" />
    </span>
  );
}

/** "x/3" with one bar per slot. */
export function OngoingMeter({ count = 0, max = MAX_ONGOING, label = true, className = '' }) {
  const full = count >= max;
  return (
    <span className={`inline-flex items-center gap-2 ${className}`} title={`${count} of ${max} ongoing tasks`} aria-label={`${count} of ${max} ongoing tasks`}>
      <span className="flex gap-1" aria-hidden="true">
        {Array.from({ length: max }, (_, i) => (
          <span key={i} className={`h-2 w-4 rounded-full sm:w-5 ${i < count ? (full ? 'bg-amber-500' : 'bg-emerald-500') : 'bg-slate-200'}`} />
        ))}
      </span>
      {label && <span className={`text-xs font-bold tabular-nums ${full ? 'text-amber-700' : 'text-slate-700'}`}>{Math.min(count, 99)}/{max}</span>}
    </span>
  );
}

/** Live counter for a running task (server-synchronised clock). */
function RunningTime({ task, clock }) {
  const now = useNow(1000);
  const seconds = taskElapsedSeconds(task, now.getTime());
  return <span className="tabular-nums">{clock ? formatClock(seconds) : formatSpent(seconds)}</span>;
}

/** Time in progress: live while Ongoing, final once Completed, '—' before it starts. */
export function TaskTime({ task, clock = false }) {
  if (task?.status === 'ongoing') return <RunningTime task={task} clock={clock} />;
  if (!task?.started_at) return <span className="text-slate-400">—</span>;
  const seconds = taskElapsedSeconds(task);
  return <span className="tabular-nums">{clock ? formatClock(seconds) : formatSpent(seconds)}</span>;
}

/** IST date on one line, time below — fits narrow cards and table cells. */
export function WhenText({ value }) {
  if (!value) return <span className="text-slate-400">—</span>;
  return (
    <>
      <span className="block truncate">{formatDateKey(istDateKey(value))}</span>
      <span className="block truncate text-xs font-medium text-slate-500">{formatTime(value)}</span>
    </>
  );
}

/** Deadline date with the countdown / overdue / on-time label below it. */
export function DeadlineText({ task }) {
  const now = useNow(60_000);
  if (!task?.deadline) {
    return (
      <span className="block truncate text-slate-400">
        {task?.status === 'pending' ? 'Set at approval' : task?.status === 'rejected' ? '—' : 'No deadline'}
      </span>
    );
  }
  const info = deadlineInfo(task, now.getTime());
  return (
    <>
      <span className="block truncate">{formatDateKey(task.deadline)}</span>
      {info && <span className={`block truncate text-xs font-semibold ${TONE_TEXT[info.tone] ?? TONE_TEXT.slate}`}>{info.label}</span>}
    </>
  );
}

/** Latest admin instruction / comment / rejection reason. */
export function AdminNote({ note, label = 'Admin note', className = '' }) {
  if (!note) return null;
  return (
    <div className={`flex gap-2 rounded-xl bg-violet-50/70 px-3 py-2 text-[13px] text-violet-950 ring-1 ring-violet-200/70 ring-inset ${className}`}>
      <MessageSquareText className="mt-0.5 size-4 shrink-0 text-violet-500" />
      <p className="min-w-0 break-words whitespace-pre-line">
        <span className="font-semibold">{label}: </span>
        {note}
      </p>
    </div>
  );
}

/** Ticking total: fixed seconds + seconds of the running tasks. */
export function LiveTotal({ baseSeconds = 0, running = [], clock = false }) {
  const now = useNow(1000);
  const seconds = baseSeconds + running.reduce((s, t) => s + taskElapsedSeconds(t, now.getTime()), 0);
  return <span className="tabular-nums">{clock ? formatClock(seconds) : formatSpent(seconds)}</span>;
}

/** Low / Medium / High radio group. */
export function PriorityPicker({ value, onChange, name, disabled = false }) {
  return (
    <fieldset disabled={disabled}>
      <legend className="mb-1.5 block text-[13px] font-semibold text-slate-700">Priority</legend>
      <div className="grid grid-cols-3 gap-2">
        {PRIORITY_OPTIONS.map((p) => {
          const meta = TASK_PRIORITY[p];
          const checked = value === p;
          return (
            <label
              key={p}
              className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-sm font-semibold ring-1 transition ring-inset ${
                checked ? 'bg-white text-navy-950 ring-2 ring-brand-500' : 'bg-white text-slate-600 ring-slate-200 hover:ring-slate-300'
              }`}
            >
              <input type="radio" name={name} value={p} checked={checked} onChange={() => onChange(p)} className="sr-only" />
              <span className={`size-2 rounded-full ${meta.dot}`} />
              {meta.label}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Employee: submit a task for approval, or edit one that is still pending. No deadline field. */
export function TaskFormModal({ open, task, onClose, onSaved }) {
  const editing = Boolean(task);
  const formId = useId();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState('medium');
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle(task?.title ?? '');
    setDescription(task?.description ?? '');
    setPriority(task?.priority ?? 'medium');
    setErrors({});
    setServerError(null);
  }, [open, task]);

  const submit = async (e) => {
    e.preventDefault();
    if (saving) return;
    const v = validateTaskInput({ title, description });
    setErrors(v);
    if (Object.keys(v).length) return;
    setSaving(true);
    setServerError(null);
    try {
      const res = editing
        ? await taskApi.update(task.id, { title, description, priority })
        : await taskApi.create({ title, description, priority });
      onSaved(res.task, res.code);
    } catch (err) {
      setServerError(err instanceof TaskActionError ? err.message : errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={saving ? undefined : onClose}
      dismissible={!saving}
      icon={editing ? Save : Send}
      title={editing ? 'Edit task' : 'New task'}
      description={editing ? 'You can edit a task until the admin reviews it.' : 'The admin reviews the task, sets the deadline and approves it.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form={formId} loading={saving} icon={editing ? Save : Send}>
            {editing ? 'Save changes' : 'Submit for approval'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-4" noValidate>
        {serverError && <Alert tone="error">{serverError}</Alert>}
        <Input
          label="Task title"
          required
          value={title}
          maxLength={TITLE_MAX + 20}
          onChange={(e) => {
            setTitle(e.target.value);
            if (errors.title) setErrors((x) => ({ ...x, title: '' }));
          }}
          placeholder="e.g. Prepare monthly stock report"
          error={errors.title}
          hint={`${title.trim().length}/${TITLE_MAX}`}
        />
        <Textarea
          label="Description (optional)"
          value={description}
          maxLength={DESCRIPTION_MAX + 50}
          onChange={(e) => {
            setDescription(e.target.value);
            if (errors.description) setErrors((x) => ({ ...x, description: '' }));
          }}
          placeholder="Details, links or notes for this task"
          rows={4}
          error={errors.description}
          hint={`${description.trim().length}/${DESCRIPTION_MAX}`}
        />
        <PriorityPicker name={`${formId}-priority`} value={priority} onChange={setPriority} />
        {!editing && (
          <Alert tone="info" icon={CalendarClock}>
            The <b>deadline is set by the admin</b> when the task is approved. Approved tasks start automatically; you can have up to {MAX_ONGOING} ongoing tasks, the rest wait in Line Up.
          </Alert>
        )}
      </form>
    </Modal>
  );
}

export function ConfirmModal({ open, title, description, icon, confirmLabel, confirmVariant = 'primary', confirmIcon, loading, onConfirm, onClose, children }) {
  return (
    <Modal
      open={open}
      onClose={loading ? undefined : onClose}
      dismissible={!loading}
      icon={icon}
      title={title}
      description={description}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={loading}>Cancel</Button>
          <Button variant={confirmVariant} icon={confirmIcon} loading={loading} onClick={onConfirm} data-autofocus>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Modal>
  );
}

export function TaskModuleMissing({ admin = false, upgrade = false }) {
  const file = upgrade ? '20261210000000_task_approval_workflow.sql' : '20261208000000_task_management.sql';
  return (
    <Card>
      <EmptyState
        icon={Database}
        title={upgrade ? 'The task approval update is not installed yet' : 'Task Management is not set up yet'}
        description={
          admin
            ? `Run supabase/migrations/${file} in the Supabase SQL Editor, then reload this page.`
            : 'Tasks will be available soon. Please contact the administrator.'
        }
      />
    </Card>
  );
}

// ── History timeline ─────────────────────────────────────────────────────────
const EVENT_META = {
  submitted: { icon: Send, cls: 'bg-amber-50 text-amber-600 ring-amber-100' },
  edited: { icon: Pencil, cls: 'bg-slate-100 text-slate-500 ring-slate-200' },
  approved: { icon: CircleCheck, cls: 'bg-emerald-50 text-emerald-600 ring-emerald-100' },
  rejected: { icon: CircleX, cls: 'bg-rose-50 text-rose-600 ring-rose-100' },
  deadline_changed: { icon: CalendarClock, cls: 'bg-blue-50 text-blue-600 ring-blue-100' },
  priority_changed: { icon: Flag, cls: 'bg-amber-50 text-amber-600 ring-amber-100' },
  comment: { icon: MessageSquareText, cls: 'bg-violet-50 text-violet-600 ring-violet-100' },
  started: { icon: Play, cls: 'bg-emerald-50 text-emerald-600 ring-emerald-100' },
  completed: { icon: CheckCircle2, cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
  migrated: { icon: History, cls: 'bg-slate-100 text-slate-500 ring-slate-200' },
};

const statusName = (s) => TASK_STATUS[s]?.label ?? s;

function eventText(e) {
  const who = e.actor_name || (e.actor_role === 'admin' ? 'Admin' : e.actor_role === 'employee' ? 'Employee' : 'System');
  switch (e.event) {
    case 'submitted': return `${who} submitted the task for approval`;
    case 'edited': return `${who} edited the task`;
    case 'approved':
      return `${who} approved the task${e.new_deadline ? ` with deadline ${formatDateKey(e.new_deadline)}` : ''} → ${statusName(e.to_status)}`;
    case 'rejected': return `${who} rejected the task`;
    case 'deadline_changed':
      return `${who} changed the deadline ${e.old_deadline ? `from ${formatDateKey(e.old_deadline)} ` : ''}to ${formatDateKey(e.new_deadline)}`;
    case 'priority_changed': return `${who} changed the priority`;
    case 'comment': return `${who} added a comment`;
    case 'started': return e.actor_role === 'system' ? 'Moved from Line Up to Ongoing automatically' : 'Started';
    case 'completed': return `${who} completed the task`;
    case 'migrated': return 'Workflow update';
    default: return e.event;
  }
}

/** Every change to a task: approvals, deadline changes, comments, starts, completion. */
export function TaskHistoryModal({ open, task, onClose }) {
  const [state, setState] = useState({ status: 'idle', events: [], error: null });
  const taskId = task?.id;
  const version = task?.updated_at;

  useEffect(() => {
    if (!open || !taskId) return undefined;
    let alive = true;
    setState((s) => ({ ...s, status: s.events.length && s.taskId === taskId ? 'refreshing' : 'loading', error: null }));
    taskApi.history(taskId)
      .then((events) => alive && setState({ status: 'ready', events, error: null, taskId }))
      .catch((error) => alive && setState({ status: 'error', events: [], error, taskId }));
    return () => {
      alive = false;
    };
  }, [open, taskId, version]);

  return (
    <Modal open={open} onClose={onClose} icon={History} title="Task history" description={task?.title} size="md">
      {state.status === 'loading' ? (
        <InlineLoader />
      ) : state.status === 'error' ? (
        <Alert tone="error">{errorMessage(state.error)}</Alert>
      ) : state.events.length === 0 ? (
        <p className="text-sm text-slate-500">No history recorded for this task yet.</p>
      ) : (
        <ol className="relative space-y-4 before:absolute before:top-2 before:bottom-2 before:left-[17px] before:w-px before:bg-slate-200">
          {state.events.map((e) => {
            const meta = EVENT_META[e.event] ?? EVENT_META.migrated;
            const Icon = meta.icon;
            return (
              <li key={e.id} className="relative flex gap-3">
                <span className={`relative z-10 flex size-9 shrink-0 items-center justify-center rounded-xl bg-white ring-1 ring-inset ${meta.cls}`}>
                  <Icon className="size-4" />
                </span>
                <div className="min-w-0 flex-1 pt-0.5">
                  <p className="text-sm font-semibold break-words text-navy-950">{eventText(e)}</p>
                  <p className="text-xs text-slate-500">{formatDateTime(e.created_at)} IST</p>
                  {e.note && <p className="mt-1.5 rounded-xl bg-slate-50 px-3 py-2 text-[13px] break-words whitespace-pre-line text-slate-700 ring-1 ring-slate-200/70">{e.note}</p>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Modal>
  );
}
