// Task Management helpers. Pure functions (no browser / env access) so they
// can be unit-tested in Node. Times are server timestamps; live values use the
// server-synchronised clock, so they are right after a refresh or on another device.
//
// Workflow: employee adds → PENDING → admin approves with a deadline → ONGOING
// (max 3 per employee) or LINE UP → COMPLETED. The admin can also REJECT.
// "Overdue" is derived: an Ongoing / Line Up task whose deadline (IST date) has passed.

export const TITLE_MAX = 150;
export const DESCRIPTION_MAX = 2000;
export const NOTE_MAX = 1000;
/** Most ongoing tasks an employee can have (the database enforces the same number). */
export const MAX_ONGOING = 3;
/** Most rows a task list loads at once (summary numbers are always complete). */
export const TASK_LIST_LIMIT = 500;

export const TASK_STATUS_ORDER = ['pending', 'ongoing', 'lineup', 'completed', 'rejected'];

export const TASK_STATUS = {
  pending: {
    label: 'Pending approval',
    short: 'Pending',
    hint: 'Waiting for admin approval',
    badge: 'bg-amber-50 text-amber-800 ring-amber-600/25',
    dot: 'bg-amber-500',
    icon: 'bg-amber-50 text-amber-600 ring-amber-100',
    text: 'text-amber-700',
  },
  ongoing: {
    label: 'Ongoing',
    short: 'Ongoing',
    hint: 'In progress',
    badge: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
    dot: 'bg-emerald-500',
    icon: 'bg-emerald-50 text-emerald-600 ring-emerald-100',
    text: 'text-emerald-700',
  },
  lineup: {
    label: 'Line Up',
    short: 'Line Up',
    hint: 'Approved · waiting for a free slot',
    badge: 'bg-blue-50 text-blue-700 ring-blue-600/20',
    dot: 'bg-blue-500',
    icon: 'bg-blue-50 text-blue-600 ring-blue-100',
    text: 'text-blue-700',
  },
  completed: {
    label: 'Completed',
    short: 'Completed',
    hint: 'Done',
    badge: 'bg-slate-100 text-slate-600 ring-slate-500/20',
    dot: 'bg-slate-400',
    icon: 'bg-slate-100 text-slate-500 ring-slate-200',
    text: 'text-slate-600',
  },
  rejected: {
    label: 'Rejected',
    short: 'Rejected',
    hint: 'Not approved by the admin',
    badge: 'bg-rose-50 text-rose-700 ring-rose-600/20',
    dot: 'bg-rose-500',
    icon: 'bg-rose-50 text-rose-600 ring-rose-100',
    text: 'text-rose-700',
  },
};

export const TASK_PRIORITY = {
  high: { label: 'High', rank: 3, badge: 'bg-rose-50 text-rose-700 ring-rose-600/20', dot: 'bg-rose-500' },
  medium: { label: 'Medium', rank: 2, badge: 'bg-amber-50 text-amber-800 ring-amber-600/20', dot: 'bg-amber-500' },
  low: { label: 'Low', rank: 1, badge: 'bg-slate-100 text-slate-600 ring-slate-500/20', dot: 'bg-slate-400' },
};
export const PRIORITY_OPTIONS = ['high', 'medium', 'low'];

const toMs = (v) => (v ? new Date(v).getTime() : NaN);
const DAY_MS = 86_400_000;
const IST_MS = 19_800_000; // India has no daylight saving: always UTC+05:30

/** 'YYYY-MM-DD' (IST) of a moment given in milliseconds. */
export const istKeyOf = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);
const keyMs = (key) => Date.parse(`${key}T00:00:00Z`);
/** Whole days from date key `from` to date key `to` (negative when `to` is earlier). */
export const daysBetween = (from, to) => Math.round((keyMs(to) - keyMs(from)) / DAY_MS);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** True when an Ongoing / Line Up task is past its deadline (IST date). */
export function isOverdue(task, todayKey) {
  return Boolean(task?.deadline) && (task.status === 'ongoing' || task.status === 'lineup') && task.deadline < todayKey;
}

/**
 * Deadline state for display, or null when the task has no deadline.
 * Open tasks:   { tone, label, days, overdue } — e.g. "3 days left", "Due today · 5h left", "Overdue by 2 days".
 * Completed:    { tone, label, onTime }        — "On time" / "Late by 1 day".
 */
export function deadlineInfo(task, nowMs = Date.now()) {
  if (!task?.deadline) return null;
  if (task.status === 'completed') {
    const doneMs = toMs(task.completed_at);
    if (!Number.isFinite(doneMs)) return null;
    const late = daysBetween(task.deadline, istKeyOf(doneMs));
    return late > 0
      ? { tone: 'red', label: `Late by ${plural(late, 'day')}`, onTime: false }
      : { tone: 'green', label: 'On time', onTime: true };
  }
  if (task.status === 'pending' || task.status === 'rejected') return null;
  const days = daysBetween(istKeyOf(nowMs), task.deadline);
  if (days < 0) return { tone: 'red', label: `Overdue by ${plural(-days, 'day')}`, days, overdue: true };
  if (days === 0) {
    const endOfDayMs = keyMs(task.deadline) + DAY_MS - IST_MS; // IST midnight
    const hours = Math.floor((endOfDayMs - nowMs) / 3_600_000);
    return { tone: 'amber', label: hours >= 1 ? `Due today · ${hours}h left` : 'Due today · under 1h left', days, overdue: false };
  }
  if (days === 1) return { tone: 'amber', label: 'Due tomorrow', days, overdue: false };
  return { tone: days <= 3 ? 'amber' : 'slate', label: `${days} days left`, days, overdue: false };
}

/** 'on_time' | 'late' | 'no_deadline' for completed tasks, otherwise null. */
export function completionTiming(task) {
  if (task?.status !== 'completed') return null;
  const info = deadlineInfo(task);
  if (!info) return 'no_deadline';
  return info.onTime ? 'on_time' : 'late';
}

/** Seconds a task has been (or was) in progress at `nowMs`. Not started → 0. */
export function taskElapsedSeconds(task, nowMs = Date.now()) {
  if (!task?.started_at) return 0;
  if (task.status === 'completed') {
    if (Number.isFinite(task.duration_seconds)) return Math.max(0, task.duration_seconds);
    const d = Math.floor((toMs(task.completed_at) - toMs(task.started_at)) / 1000);
    return Number.isFinite(d) ? Math.max(0, d) : 0;
  }
  const d = Math.floor((nowMs - toMs(task.started_at)) / 1000);
  return Number.isFinite(d) ? Math.max(0, d) : 0;
}

/** 3725 → '01:02:05' (hours keep counting past 24). */
export function formatClock(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [h, m, s % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

/** 3725 → '1h 02m', 125 → '2m 05s', 45 → '45s'; days for long-running tasks: '2d 03h'. */
export function formatSpent(totalSeconds) {
  if (totalSeconds === null || totalSeconds === undefined || Number.isNaN(Number(totalSeconds))) return '—';
  const s = Math.max(0, Math.floor(Number(totalSeconds)));
  const d = Math.floor(s / 86400);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${String(Math.floor((s % 86400) / 3600)).padStart(2, '0')}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${s}s`;
}

/** Time to show for a task: '—' until it starts, otherwise time in progress. */
export function taskSpentLabel(task, nowMs) {
  return task?.started_at ? formatSpent(taskElapsedSeconds(task, nowMs)) : '—';
}

/** UTC ISO bounds [from, to) of an IST calendar day 'YYYY-MM-DD'. */
export function istDayBounds(dateKey) {
  const from = new Date(`${dateKey}T00:00:00+05:30`);
  return { from: from.toISOString(), to: new Date(from.getTime() + DAY_MS).toISOString() };
}

/** PostgREST `or` filter: task created, started or completed during that IST day. */
export function activeOnDateFilter(dateKey) {
  const { from, to } = istDayBounds(dateKey);
  return ['created_at', 'started_at', 'completed_at']
    .map((c) => `and(${c}.gte."${from}",${c}.lt."${to}")`)
    .join(',');
}

/** ILIKE pattern for a "contains" search, with % _ \ escaped. */
export function likePattern(query) {
  return `%${String(query ?? '').trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Client-side form check (the database validates again). */
export function validateTaskInput({ title, description }) {
  const errors = {};
  const t = String(title ?? '').trim();
  if (!t) errors.title = 'Enter a task title.';
  else if (t.length > TITLE_MAX) errors.title = `Keep the title within ${TITLE_MAX} characters.`;
  if (String(description ?? '').trim().length > DESCRIPTION_MAX) {
    errors.description = `Keep the description within ${DESCRIPTION_MAX} characters.`;
  }
  return errors;
}

/** Admin deadline check: required, not before today (IST), within 2 years. Returns an error or ''. */
export function validateDeadline(deadline, todayKey) {
  if (!deadline) return 'Choose a deadline.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline)) return 'Choose a valid date.';
  if (deadline < todayKey) return 'The deadline cannot be in the past.';
  if (daysBetween(todayKey, deadline) > 730) return 'Choose a deadline within the next 2 years.';
  return '';
}

/** Comment check. Returns an error or ''. */
export function validateNote(note, { required = false } = {}) {
  const n = String(note ?? '').trim();
  if (required && !n) return 'Write a comment first.';
  if (n.length > NOTE_MAX) return `Keep it within ${NOTE_MAX} characters.`;
  return '';
}

/** Most recent moment something happened to the task. */
export function lastActivityMs(task) {
  return Math.max(
    toMs(task.completed_at) || 0, toMs(task.started_at) || 0, toMs(task.approved_at) || 0,
    toMs(task.rejected_at) || 0, toMs(task.created_at) || 0,
  );
}

const statusRank = (s) => {
  const i = TASK_STATUS_ORDER.indexOf(s);
  return i === -1 ? TASK_STATUS_ORDER.length : i;
};

/** Pending first, then Ongoing, Line Up, Completed, Rejected; newest activity first within each. */
export function sortTasks(list) {
  return [...list].sort((a, b) => statusRank(a.status) - statusRank(b.status) || lastActivityMs(b) - lastActivityMs(a));
}

const priorityRank = (p) => TASK_PRIORITY[p]?.rank ?? 0;

/**
 * Line Up in the order the server promotes it: highest priority, nearest
 * deadline, approved first. (Same order as task_fill_slots in the database.)
 */
export function lineupQueue(list) {
  return list
    .filter((t) => t.status === 'lineup')
    .sort((a, b) => priorityRank(b.priority) - priorityRank(a.priority)
      || (a.deadline ?? '9999-12-31').localeCompare(b.deadline ?? '9999-12-31')
      || (toMs(a.approved_at) || 0) - (toMs(b.approved_at) || 0)
      || (toMs(a.created_at) || 0) - (toMs(b.created_at) || 0));
}

/** Ongoing tasks: overdue first, then nearest deadline, then started first. */
export function ongoingOrder(list, todayKey) {
  return list
    .filter((t) => t.status === 'ongoing')
    .sort((a, b) => Number(isOverdue(b, todayKey)) - Number(isOverdue(a, todayKey))
      || (a.deadline ?? '9999-12-31').localeCompare(b.deadline ?? '9999-12-31')
      || (toMs(a.started_at) || 0) - (toMs(b.started_at) || 0));
}

/** Counts per status + overdue + completed on time / late. */
export function summarizeTasks(list, todayKey) {
  const out = { total: list.length, pending: 0, ongoing: 0, lineup: 0, completed: 0, rejected: 0, overdue: 0, onTime: 0, late: 0 };
  for (const t of list) {
    if (out[t.status] !== undefined) out[t.status] += 1;
    if (todayKey && isOverdue(t, todayKey)) out.overdue += 1;
    const timing = completionTiming(t);
    if (timing === 'on_time') out.onTime += 1;
    else if (timing === 'late') out.late += 1;
  }
  return out;
}

/** True when the Task Management migration has not been installed yet. */
export function isTaskModuleMissing(err) {
  if (!err) return false;
  if (['PGRST205', 'PGRST202', '42P01', '42883'].includes(err.code)) return true;
  const msg = String(err.message ?? '');
  return /employee_tasks|task_[a-z_]+/.test(msg) && /schema cache|does not exist/i.test(msg);
}

/** A task function answered {ok:false, code, message}. */
export class TaskActionError extends Error {
  constructor(result) {
    super(result?.message || 'Could not update the task. Please try again.');
    this.name = 'TaskActionError';
    this.code = result?.code ?? 'UNKNOWN';
    this.task = result?.task ?? null;
  }
}
