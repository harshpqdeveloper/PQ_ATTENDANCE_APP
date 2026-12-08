// Task Management helpers. Pure functions (no browser / env access) so they
// can be unit-tested in Node. Times are server timestamps; the live timer is
// "server-synchronised now − started_at", so it is right after a refresh,
// on another device, or after logging out and back in.

export const TITLE_MAX = 150;
export const DESCRIPTION_MAX = 2000;
/** Most rows a task list loads at once (summary numbers are always complete). */
export const TASK_LIST_LIMIT = 500;

export const TASK_STATUS_ORDER = ['lineup', 'ongoing', 'completed'];

// Lineup = blue, Ongoing = green, Completed = grey.
export const TASK_STATUS = {
  lineup: {
    label: 'Lineup',
    hint: 'Not started',
    badge: 'bg-blue-50 text-blue-700 ring-blue-600/20',
    dot: 'bg-blue-500',
    icon: 'bg-blue-50 text-blue-600 ring-blue-100',
    bar: 'bg-blue-500',
  },
  ongoing: {
    label: 'Ongoing',
    hint: 'Timer running',
    badge: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
    dot: 'bg-emerald-500',
    icon: 'bg-emerald-50 text-emerald-600 ring-emerald-100',
    bar: 'bg-emerald-500',
  },
  completed: {
    label: 'Completed',
    hint: 'Done',
    badge: 'bg-slate-100 text-slate-600 ring-slate-500/20',
    dot: 'bg-slate-400',
    icon: 'bg-slate-100 text-slate-500 ring-slate-200',
    bar: 'bg-slate-300',
  },
};

const toMs = (v) => (v ? new Date(v).getTime() : NaN);

/** Seconds worked on a task at `nowMs` (pass the server-synchronised clock). Lineup → 0. */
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

/** 3725 → '1h 02m', 125 → '2m 05s', 45 → '45s'. */
export function formatSpent(totalSeconds) {
  if (totalSeconds === null || totalSeconds === undefined || Number.isNaN(Number(totalSeconds))) return '—';
  const s = Math.max(0, Math.floor(Number(totalSeconds)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${s}s`;
}

/** Time to show for a task: '—' while in Lineup, otherwise time spent. */
export function taskSpentLabel(task, nowMs) {
  return task?.started_at ? formatSpent(taskElapsedSeconds(task, nowMs)) : '—';
}

/** UTC ISO bounds [from, to) of an IST calendar day 'YYYY-MM-DD'. */
export function istDayBounds(dateKey) {
  const from = new Date(`${dateKey}T00:00:00+05:30`);
  return { from: from.toISOString(), to: new Date(from.getTime() + 86_400_000).toISOString() };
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

/** Most recent moment something happened to the task. */
export function lastActivityMs(task) {
  return Math.max(toMs(task.completed_at) || 0, toMs(task.started_at) || 0, toMs(task.created_at) || 0);
}

/** Ongoing first, then the most recently active. */
export function sortTasks(list) {
  return [...list].sort((a, b) => {
    const ra = a.status === 'ongoing' ? 0 : 1;
    const rb = b.status === 'ongoing' ? 0 : 1;
    return ra - rb || lastActivityMs(b) - lastActivityMs(a);
  });
}

/** Counts per status + total time (completed durations + live ongoing time). */
export function summarizeTasks(list, nowMs = Date.now()) {
  const out = { total: list.length, lineup: 0, ongoing: 0, completed: 0, seconds: 0 };
  for (const t of list) {
    if (out[t.status] !== undefined) out[t.status] += 1;
    out.seconds += taskElapsedSeconds(t, nowMs);
  }
  return out;
}

/** Seconds of work that finished (or is running) on the IST day `dateKey`. */
export function secondsForDay(list, dateKey, dayKeyOf, nowMs = Date.now()) {
  let total = 0;
  for (const t of list) {
    if (t.status === 'completed' && dayKeyOf(t.completed_at) === dateKey) total += taskElapsedSeconds(t, nowMs);
    else if (t.status === 'ongoing') total += taskElapsedSeconds(t, nowMs);
  }
  return total;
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
