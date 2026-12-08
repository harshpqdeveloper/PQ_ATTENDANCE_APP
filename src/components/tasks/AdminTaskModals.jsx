import { useEffect, useId, useState } from 'react';
import { ArrowRight, CalendarClock, CircleCheck, CircleX, MessageSquarePlus, Save, Undo2 } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Input, Textarea } from '../ui/Field';
import { Alert } from '../ui/Feedback';
import { EmployeeCell } from '../ui/Layout';
import { DeadlineText, OngoingMeter, PriorityPicker, TaskStatusBadge } from './TaskUI';
import { taskApi } from '../../lib/taskApi';
import { errorMessage } from '../../lib/errors';
import { addDays, formatDateKey, formatDateTime } from '../../lib/time';
import { MAX_ONGOING, NOTE_MAX, TaskActionError, validateDeadline, validateNote } from '../../lib/tasks';

const messageOf = (err) => (err instanceof TaskActionError ? err.message : errorMessage(err));

/** Quick picks for the deadline date input. */
function DeadlineChips({ base, today, value, onPick, options }) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {options.map(({ label, days }) => {
        const key = addDays(base, days);
        const disabled = key < today;
        return (
          <button
            key={label}
            type="button"
            disabled={disabled}
            onClick={() => onPick(key)}
            className={`rounded-full px-3 py-1 text-xs font-semibold ring-1 transition ring-inset disabled:opacity-40 ${
              value === key ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50'
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

function TaskSummary({ task, employee }) {
  return (
    <div className="space-y-3 rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <EmployeeCell employee={employee} />
        <TaskStatusBadge status={task.status} />
      </div>
      <div>
        <p className="font-semibold break-words text-navy-950">{task.title}</p>
        {task.description
          ? <p className="mt-1 max-h-32 overflow-y-auto text-sm break-words whitespace-pre-line text-slate-600">{task.description}</p>
          : <p className="mt-1 text-sm text-slate-400">No description.</p>}
      </div>
      <p className="text-xs text-slate-500">Submitted {formatDateTime(task.created_at)} IST</p>
    </div>
  );
}

/** Pending task: choose the deadline (required), adjust priority, add instructions, approve or reject. */
export function ReviewTaskModal({ open, task, employee, ongoingCount = 0, today, onClose, onDone }) {
  const formId = useId();
  const [deadline, setDeadline] = useState('');
  const [priority, setPriority] = useState('medium');
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState(null);
  const [saving, setSaving] = useState(null); // 'approve' | 'reject'

  useEffect(() => {
    if (!open) return;
    setDeadline('');
    setPriority(task?.priority ?? 'medium');
    setNote('');
    setRejecting(false);
    setErrors({});
    setServerError(null);
  }, [open, task?.id, task?.priority]);

  if (!task) return null;
  const full = ongoingCount >= MAX_ONGOING;
  const pickDeadline = (value) => {
    setDeadline(value);
    setErrors((e) => ({ ...e, deadline: '' }));
  };

  const run = async (kind) => {
    if (saving) return;
    const next = { note: validateNote(note) };
    if (kind === 'approve') next.deadline = validateDeadline(deadline, today);
    setErrors(next);
    if (next.note || next.deadline) return;
    setSaving(kind);
    setServerError(null);
    try {
      const res = kind === 'approve'
        ? await taskApi.approve(task.id, { deadline, note, priority })
        : await taskApi.reject(task.id, { reason: note });
      onDone(res, kind);
    } catch (err) {
      setServerError(messageOf(err));
    } finally {
      setSaving(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={saving ? undefined : onClose}
      dismissible={!saving}
      icon={rejecting ? CircleX : CircleCheck}
      title={rejecting ? 'Reject this task?' : 'Review task'}
      description={rejecting ? 'The employee sees the task as Rejected, with your reason.' : 'Set the deadline and approve, or reject the task.'}
      size="lg"
      footer={rejecting ? (
        <>
          <Button variant="secondary" icon={Undo2} onClick={() => setRejecting(false)} disabled={Boolean(saving)}>Back</Button>
          <Button variant="danger" icon={CircleX} loading={saving === 'reject'} onClick={() => run('reject')}>Reject task</Button>
        </>
      ) : (
        <>
          <Button variant="ghost" icon={CircleX} onClick={() => setRejecting(true)} disabled={Boolean(saving)} className="text-rose-600 hover:bg-rose-50 hover:text-rose-700 sm:mr-auto">
            Reject
          </Button>
          <Button variant="secondary" onClick={onClose} disabled={Boolean(saving)}>Cancel</Button>
          <Button type="submit" form={formId} icon={CircleCheck} loading={saving === 'approve'}>Approve task</Button>
        </>
      )}
    >
      <form
        id={formId}
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          run('approve');
        }}
      >
        {serverError && <Alert tone="error">{serverError}</Alert>}
        <TaskSummary task={task} employee={employee} />

        {!rejecting && (
          <>
            <div>
              <Input
                type="date"
                label="Deadline"
                required
                value={deadline}
                min={today}
                max={addDays(today, 730)}
                onChange={(e) => pickDeadline(e.target.value)}
                error={errors.deadline}
                icon={CalendarClock}
                hint={deadline ? `Due ${formatDateKey(deadline)} (end of day, IST). Only admins can set or change deadlines.` : 'Only admins can set or change deadlines.'}
              />
              <DeadlineChips
                base={today}
                today={today}
                value={deadline}
                onPick={pickDeadline}
                options={[{ label: 'Today', days: 0 }, { label: 'Tomorrow', days: 1 }, { label: 'In 3 days', days: 3 }, { label: 'In 1 week', days: 7 }, { label: 'In 2 weeks', days: 14 }]}
              />
            </div>
            <PriorityPicker name={`${formId}-priority`} value={priority} onChange={setPriority} />
          </>
        )}

        <Textarea
          label={rejecting ? 'Reason (shown to the employee)' : 'Instructions or comment for the employee (optional)'}
          value={note}
          rows={3}
          maxLength={NOTE_MAX + 50}
          onChange={(e) => {
            setNote(e.target.value);
            if (errors.note) setErrors((x) => ({ ...x, note: '' }));
          }}
          placeholder={rejecting ? 'e.g. Not needed this month' : 'e.g. Share the first draft by Wednesday'}
          error={errors.note}
          hint={`${note.trim().length}/${NOTE_MAX}`}
        />

        {!rejecting && (
          <div className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl px-4 py-3 text-sm ring-1 ring-inset ${full ? 'bg-blue-50/70 text-blue-900 ring-blue-200/70' : 'bg-emerald-50/70 text-emerald-900 ring-emerald-200/70'}`}>
            <span className="font-semibold">{employee?.full_name ?? 'Employee'}</span>
            <OngoingMeter count={ongoingCount} />
            <ArrowRight className="size-4 opacity-60" />
            <span>
              {full
                ? <>All {MAX_ONGOING} slots are busy, so this task goes to <b>Line Up</b> and starts when a slot is free.</>
                : <>A slot is free, so this task starts <b>right away</b> (Ongoing).</>}
            </span>
          </div>
        )}
      </form>
    </Modal>
  );
}

/** Ongoing / Line Up task: change the deadline and / or priority, with a reason kept in the history. */
export function EditTaskModal({ open, task, employee, today, onClose, onDone }) {
  const formId = useId();
  const [deadline, setDeadline] = useState('');
  const [priority, setPriority] = useState('medium');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDeadline(task?.deadline ?? '');
    setPriority(task?.priority ?? 'medium');
    setReason('');
    setErrors({});
    setServerError(null);
  }, [open, task?.id, task?.deadline, task?.priority]);

  if (!task) return null;
  const deadlineChanged = deadline !== (task.deadline ?? '');
  const changed = deadlineChanged || priority !== task.priority;

  const submit = async (e) => {
    e.preventDefault();
    if (saving) return;
    const next = { reason: validateNote(reason), deadline: deadlineChanged ? validateDeadline(deadline, today) : '' };
    setErrors(next);
    if (next.reason || next.deadline || !changed) return;
    setSaving(true);
    setServerError(null);
    try {
      const res = await taskApi.adminUpdate(task.id, { deadline: deadlineChanged ? deadline : null, priority, reason });
      onDone(res);
    } catch (err) {
      setServerError(messageOf(err));
    } finally {
      setSaving(false);
    }
  };

  const base = task.deadline && task.deadline >= today ? task.deadline : today;
  const pickDeadline = (value) => {
    setDeadline(value);
    setErrors((e) => ({ ...e, deadline: '' }));
  };
  return (
    <Modal
      open={open}
      onClose={saving ? undefined : onClose}
      dismissible={!saving}
      icon={CalendarClock}
      title="Change deadline or priority"
      description="The change and your reason are recorded in the task history and shown to the employee."
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form={formId} icon={Save} loading={saving} disabled={!changed}>Save changes</Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-4">
        {serverError && <Alert tone="error">{serverError}</Alert>}
        <TaskSummary task={task} employee={employee} />
        <div className="grid gap-3 rounded-2xl px-4 py-3 ring-1 ring-slate-200/70 ring-inset sm:grid-cols-2">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold tracking-[0.08em] text-slate-400 uppercase">Current deadline</p>
            <div className="mt-0.5 text-sm font-semibold text-slate-800"><DeadlineText task={task} /></div>
          </div>
          {deadlineChanged && deadline && (
            <div className="min-w-0">
              <p className="text-[10px] font-semibold tracking-[0.08em] text-slate-400 uppercase">New deadline</p>
              <p className="mt-0.5 text-sm font-semibold text-brand-700">{formatDateKey(deadline)}</p>
            </div>
          )}
        </div>
        <div>
          <Input
            type="date"
            label="Deadline"
            value={deadline}
            min={today}
            max={addDays(today, 730)}
            onChange={(e) => pickDeadline(e.target.value)}
            error={errors.deadline}
            icon={CalendarClock}
          />
          <DeadlineChips
            base={base}
            today={today}
            value={deadline}
            onPick={pickDeadline}
            options={[{ label: '+1 day', days: 1 }, { label: '+3 days', days: 3 }, { label: '+1 week', days: 7 }, { label: '+2 weeks', days: 14 }]}
          />
        </div>
        <PriorityPicker name={`${formId}-priority`} value={priority} onChange={setPriority} />
        <Textarea
          label="Reason (optional, saved in the history)"
          value={reason}
          rows={2}
          maxLength={NOTE_MAX + 50}
          onChange={(e) => {
            setReason(e.target.value);
            if (errors.reason) setErrors((x) => ({ ...x, reason: '' }));
          }}
          placeholder="e.g. Waiting for the client's data"
          error={errors.reason}
        />
      </form>
    </Modal>
  );
}

/** Add a comment / instruction to any task. */
export function CommentModal({ open, task, employee, onClose, onDone }) {
  const formId = useId();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [serverError, setServerError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setNote('');
    setError('');
    setServerError(null);
  }, [open, task?.id]);

  if (!task) return null;
  const submit = async (e) => {
    e.preventDefault();
    if (saving) return;
    const v = validateNote(note, { required: true });
    setError(v);
    if (v) return;
    setSaving(true);
    setServerError(null);
    try {
      onDone(await taskApi.comment(task.id, note.trim()));
    } catch (err) {
      setServerError(messageOf(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={saving ? undefined : onClose}
      dismissible={!saving}
      icon={MessageSquarePlus}
      title="Add comment"
      description="The employee sees your latest comment on the task card. All comments stay in the history."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form={formId} icon={MessageSquarePlus} loading={saving}>Add comment</Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-4">
        {serverError && <Alert tone="error">{serverError}</Alert>}
        <TaskSummary task={task} employee={employee} />
        <Textarea
          label="Comment or instruction"
          required
          value={note}
          rows={4}
          maxLength={NOTE_MAX + 50}
          onChange={(e) => {
            setNote(e.target.value);
            if (error) setError('');
          }}
          placeholder="e.g. Please add the sales figures for November"
          error={error}
          hint={`${note.trim().length}/${NOTE_MAX}`}
        />
      </form>
    </Modal>
  );
}
