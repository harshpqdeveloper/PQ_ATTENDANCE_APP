import { useEffect, useId, useState } from 'react';
import { CheckCircle2, Database, ListTodo, Play, Save, Timer } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Input, Textarea } from '../ui/Field';
import { Alert, EmptyState } from '../ui/Feedback';
import { Card } from '../ui/Card';
import { useNow } from '../../hooks/useNow';
import { taskApi } from '../../lib/taskApi';
import { errorMessage } from '../../lib/errors';
import { formatDateKey, formatTime, istDateKey } from '../../lib/time';
import {
  DESCRIPTION_MAX, TASK_STATUS, TITLE_MAX, TaskActionError, formatClock, formatSpent, taskElapsedSeconds, validateTaskInput,
} from '../../lib/tasks';

const STATUS_ICONS = { lineup: ListTodo, ongoing: Timer, completed: CheckCircle2 };

export function TaskStatusBadge({ status, className = '' }) {
  const meta = TASK_STATUS[status] ?? TASK_STATUS.lineup;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] leading-none font-semibold whitespace-nowrap ring-1 ring-inset ${meta.badge} ${className}`}
    >
      <span className="relative flex size-1.5">
        {status === 'ongoing' && <span className={`absolute inline-flex size-full animate-ping rounded-full opacity-75 ${meta.dot}`} />}
        <span className={`relative inline-flex size-1.5 rounded-full ${meta.dot}`} />
      </span>
      {meta.label}
    </span>
  );
}

export function TaskStatusIcon({ status, className = '' }) {
  const meta = TASK_STATUS[status] ?? TASK_STATUS.lineup;
  const Icon = STATUS_ICONS[status] ?? ListTodo;
  return (
    <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset ${meta.icon} ${className}`}>
      <Icon className="size-[18px]" />
    </span>
  );
}

/** Live counter for a running task (server-synchronised clock). */
function RunningTime({ task, clock }) {
  const now = useNow(1000);
  const seconds = taskElapsedSeconds(task, now.getTime());
  return <span className="tabular-nums">{clock ? formatClock(seconds) : formatSpent(seconds)}</span>;
}

/** Time spent on a task: live while Ongoing, final once Completed, '—' in Lineup. */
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

/** Ticking total: fixed seconds + seconds of the running tasks. */
export function LiveTotal({ baseSeconds = 0, running = [], clock = false }) {
  const now = useNow(1000);
  const seconds = baseSeconds + running.reduce((s, t) => s + taskElapsedSeconds(t, now.getTime()), 0);
  return <span className="tabular-nums">{clock ? formatClock(seconds) : formatSpent(seconds)}</span>;
}

function StatusOption({ name, checked, disabled, onSelect, status, title, text }) {
  const meta = TASK_STATUS[status];
  return (
    <label
      className={`flex cursor-pointer gap-3 rounded-2xl p-3.5 ring-1 transition ring-inset ${
        disabled ? 'cursor-not-allowed bg-slate-50 opacity-60 ring-slate-200' : checked ? 'bg-white ring-2 ring-brand-500' : 'bg-white ring-slate-200 hover:ring-slate-300'
      }`}
    >
      <input type="radio" name={name} className="sr-only" checked={checked} disabled={disabled} onChange={onSelect} />
      <span className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full ring-2 ring-inset ${checked ? 'ring-brand-600' : 'ring-slate-300'}`}>
        {checked && <span className="size-2 rounded-full bg-brand-600" />}
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-2 text-sm font-semibold text-navy-950">
          <span className={`size-2 rounded-full ${meta.dot}`} />
          {title}
        </span>
        <span className="mt-0.5 block text-xs text-slate-500">{text}</span>
      </span>
    </label>
  );
}

/** Add a task (Lineup or start now) or edit a Lineup task. */
export function TaskFormModal({ open, task, ongoingTask, onClose, onSaved }) {
  const editing = Boolean(task);
  const formId = useId();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [startNow, setStartNow] = useState(false);
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle(task?.title ?? '');
    setDescription(task?.description ?? '');
    setStartNow(false);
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
        ? await taskApi.update(task.id, { title, description })
        : await taskApi.create({ title, description, start: startNow && !ongoingTask });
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
      icon={editing ? Save : ListTodo}
      title={editing ? 'Edit task' : 'New task'}
      description={editing ? 'Only Lineup tasks can be edited.' : 'Creation date and time are recorded automatically by the server (IST).'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form={formId} loading={saving} icon={editing ? Save : startNow && !ongoingTask ? Play : ListTodo}>
            {editing ? 'Save changes' : startNow && !ongoingTask ? 'Add & start timer' : 'Add to Lineup'}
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
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. Prepare monthly stock report"
          error={errors.title}
          hint={`${title.trim().length}/${TITLE_MAX}`}
        />
        <Textarea
          label="Description (optional)"
          value={description}
          maxLength={DESCRIPTION_MAX + 50}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Details, links or notes for this task"
          rows={4}
          error={errors.description}
          hint={`${description.trim().length}/${DESCRIPTION_MAX}`}
        />
        {!editing && (
          <fieldset>
            <legend className="mb-1.5 block text-[13px] font-semibold text-slate-700">Status</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <StatusOption
                name={`${formId}-status`}
                status="lineup"
                title="Lineup"
                text="Add to my list. No time is counted until I start it."
                checked={!startNow || Boolean(ongoingTask)}
                onSelect={() => setStartNow(false)}
              />
              <StatusOption
                name={`${formId}-status`}
                status="ongoing"
                title="Ongoing — start now"
                text={ongoingTask ? `Complete “${ongoingTask.title}” first.` : 'Start the timer immediately.'}
                checked={startNow && !ongoingTask}
                disabled={Boolean(ongoingTask)}
                onSelect={() => setStartNow(true)}
              />
            </div>
          </fieldset>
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

export function TaskModuleMissing({ admin = false }) {
  return (
    <Card>
      <EmptyState
        icon={Database}
        title="Task Management is not set up yet"
        description={
          admin
            ? 'Run supabase/migrations/20261208000000_task_management.sql in the Supabase SQL Editor, then reload this page.'
            : 'Tasks will be available soon. Please contact the administrator.'
        }
      />
    </Card>
  );
}
