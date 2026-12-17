// Monthly late punch-in control — client helpers.
// Every rule is decided on the server (record_punch, admin_decide_late_request,
// my_late_punch_summary); these helpers only shape what the server returned.
// No imports, so the rules can be tested with plain Node (tests/late_punch.test.mjs).

export const LATE_ALLOWANCE = 3; // display fallback; the server sends the real value

export const APPROVAL_REQUIRED_TITLE = 'Late Punch-in Approval Required!';

/** record_punch / submit_attendance_request codes of the late control. */
export const LATE_CODES = ['LATE_APPROVAL_REQUIRED', 'LATE_APPROVAL_PENDING', 'LATE_REQUEST_REJECTED', 'LATE_REQUEST_DECIDED', 'LATE_PUNCH_OUT_SAVED'];
export const isLateCode = (code) => LATE_CODES.includes(code);

/** Reporting time + grace as the last on-time minute: ('10:00:00', 15) → '10:15 AM'. */
export function onTimeUntil(workStart, graceMinutes) {
  if (!workStart) return '—';
  const [h, m] = String(workStart).split(':').map(Number);
  const total = Math.min(23 * 60 + 59, h * 60 + m + (Number(graceMinutes) || 0));
  const hh = Math.floor(total / 60);
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${String(h12).padStart(2, '0')}:${String(total % 60).padStart(2, '0')} ${hh >= 12 ? 'PM' : 'AM'}`;
}

/** 1 → '1st', 4 → '4th', 22 → '22nd'. */
export function ordinal(n) {
  const v = n % 100;
  const s = v >= 11 && v <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
  return `${n}${s}`;
}

/** 23 → '23 min', 75 → '1 h 15 min'. */
export function formatLateBy(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

/**
 * Allowance meter from my_late_punch_summary (or record_punch `late`):
 * used / allowance, remaining, how many approved days went beyond it, and a
 * level for the colours: ok (0 used) · warning (1–2) · final (all used) · over.
 */
export function allowanceView(summary) {
  const allowance = Number.isFinite(summary?.allowance) ? summary.allowance : LATE_ALLOWANCE;
  const used = Math.max(0, Number(summary?.used) || 0);
  const remaining = Math.max(0, allowance - used);
  const beyond = Math.max(0, used - allowance);
  const level = used === 0 ? 'ok' : used < allowance ? 'warning' : used === allowance ? 'final' : 'over';
  return { allowance, used, remaining, beyond, counted: Math.min(used, allowance), level, exhausted: used >= allowance };
}

export const LEVEL_TONE = { ok: 'green', warning: 'amber', final: 'red', over: 'red' };

/** Today's late punch-in request, from the summary's request list. */
export function lateRequestState(record, summary, dateKey) {
  const req = (summary?.requests ?? []).find((r) => r.attendance_date === dateKey) ?? null;
  const open = !record?.punch_in_at;
  const pending = req?.status === 'pending' ? req : null;
  return {
    request: req,
    pending,
    awaitingIn: open && Boolean(pending),
    punchOutSaved: open && Boolean(pending?.punch_out_at),
    rejectedToday: open && req?.status === 'rejected' ? req : null,
  };
}

/**
 * Late dates and requests of a month as one list (newest first):
 *   { key, date, time, minutesLate, kind: 'allowance' | 'approved' | 'pending' | 'rejected', index? }
 * `index` numbers the late dates in date order (1st, 2nd, 3rd = the allowance).
 */
export function lateHistory(summary) {
  const days = [...(summary?.days ?? [])].sort((a, b) => (a.date < b.date ? -1 : 1));
  const items = days.map((d, i) => ({
    key: `d-${d.date}`,
    date: d.date,
    time: d.punch_in_at,
    minutesLate: d.minutes_late,
    kind: d.approved ? 'approved' : 'allowance',
    index: i + 1,
  }));
  for (const r of summary?.requests ?? []) {
    if (r.status === 'approved') continue; // already in the late dates
    items.push({
      key: `r-${r.id}`,
      date: r.attendance_date,
      time: r.requested_at,
      minutesLate: r.minutes_late,
      kind: r.status,
      reason: r.decision_reason,
      decidedBy: r.decided_by_name,
      decidedAt: r.decided_at,
    });
  }
  return items.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));
}

export const HISTORY_KIND = {
  allowance: { label: 'Within allowance', tone: 'amber' },
  approved: { label: 'Approved by admin', tone: 'green' },
  pending: { label: 'Pending Approval', tone: 'amber' },
  rejected: { label: 'Rejected', tone: 'red' },
};

/** Month key (YYYY-MM) of a summary. */
export const summaryMonthKey = (summary) => (summary?.month ? String(summary.month).slice(0, 7) : null);

// ── Notifications of decisions (in-app, shown once per device) ──────────────
const seenKey = (employeeId) => `pq-late-decisions-seen:${employeeId}`;

function readSeen(employeeId) {
  try {
    return new Set(JSON.parse(localStorage.getItem(seenKey(employeeId)) || '[]'));
  } catch {
    return new Set();
  }
}

/** Decided requests (approved / rejected) not yet shown on this device. Marks them as shown. */
export function takeUnseenDecisions(employeeId, requests) {
  const seen = readSeen(employeeId);
  const fresh = (requests ?? []).filter((r) => r.status !== 'pending' && r.decided_at && !seen.has(`${r.id}:${r.status}`));
  if (fresh.length) {
    for (const r of fresh) seen.add(`${r.id}:${r.status}`);
    try {
      localStorage.setItem(seenKey(employeeId), JSON.stringify([...seen].slice(-100)));
    } catch {
      /* private mode: the toast may show again next time */
    }
  }
  return fresh;
}

/** Text of a decision notification. */
export function decisionText(r, formatDate, formatTimeFn) {
  const when = `${formatDate(r.attendance_date)} (${formatTimeFn(r.requested_at)})`;
  if (r.status === 'approved') {
    return {
      tone: 'success',
      title: 'Late punch-in approved',
      message: `Your late punch-in for ${when} was approved${r.decided_by_name ? ` by ${r.decided_by_name}` : ''}. Your attendance is recorded.`,
    };
  }
  return {
    tone: 'error',
    title: 'Late punch-in rejected',
    message: `Your late punch-in for ${when} was rejected${r.decided_by_name ? ` by ${r.decided_by_name}` : ''}. No attendance was recorded.${r.decision_reason ? ` Reason: ${r.decision_reason}` : ''}`,
  };
}
