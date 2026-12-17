// Important in-app notices sent by the server (table employee_notices), e.g.
// "Important Attendance Notice!" when all late punch-in allowances of the
// month are used. Shown on the employee dashboard until the employee taps
// "I understand"; the server records when it was first seen and acknowledged.
// Only imports plain helpers, so Node can test this file.
import { allowanceView, onTimeUntil } from './latePunch.js';

/** Paragraphs of a notice message (separated by a blank line). */
export function noticeParagraphs(message) {
  return String(message ?? '')
    .split(/\r?\n[ \t]*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** Valid notices from my_notices (anything else → empty list). */
export function noticeList(data) {
  return Array.isArray(data) ? data.filter((n) => n && typeof n.id === 'string' && n.title && n.message) : [];
}

/** Toast shown when a notice is delivered for the first time: title + first paragraph. */
export function noticeToast(notice) {
  return { title: notice?.title || 'Notice', message: noticeParagraphs(notice?.message)[0] ?? '' };
}

/** Delivery state of one notice, for the administrator. */
export function noticeDelivery(notice) {
  if (notice?.acknowledged_at) return { key: 'acknowledged', label: 'Acknowledged', tone: 'green' };
  if (notice?.seen_at) return { key: 'seen', label: 'Seen', tone: 'blue' };
  return { key: 'sent', label: 'Not opened yet', tone: 'amber' };
}

/** Sent / seen / acknowledged counts (acknowledged notices also count as seen). */
export function deliveryCounts(rows) {
  const counts = { sent: 0, seen: 0, acknowledged: 0 };
  for (const n of Array.isArray(rows) ? rows : []) {
    counts.sent += 1;
    if (n.seen_at || n.acknowledged_at) counts.seen += 1;
    if (n.acknowledged_at) counts.acknowledged += 1;
  }
  return counts;
}

export const NOTICE_KIND_LABEL = {
  late_allowance_used: 'All late punch-in allowances used',
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-12-01" → "December". */
export function monthName(monthDate) {
  return MONTHS[Number(String(monthDate ?? '').slice(5, 7)) - 1] ?? '';
}

/**
 * Small box at the top of the employee dashboard. It stays all month while
 * every late punch-in allowance of the current month is used (from
 * my_late_punch_summary). While the one-time "all late allowances used"
 * notice is not acknowledged yet, the big notice card is shown instead; after
 * "I understand" this box takes its place. Returns null when there is nothing to show.
 */
export function lateLimitBanner(summary, notices) {
  if (noticeList(notices).some((n) => n.kind === 'late_allowance_used' && !n.acknowledged_at)) return null;
  if (!summary || summary.is_current_month === false) return null;
  const view = allowanceView(summary);
  if (!view.exhausted) return null;
  return {
    title: 'Late punch-in limit reached',
    lead: `You have already used all ${view.allowance} permitted late punch-in allowances for ${monthName(summary.month)}.`,
    hint: `Punch in by ${onTimeUntil(summary.work_start_time, summary.late_grace_minutes)}. Your next late punch-in needs admin approval.`,
    count: `${view.counted}/${view.allowance}`,
  };
}
