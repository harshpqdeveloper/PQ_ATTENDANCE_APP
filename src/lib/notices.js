// Important in-app notices sent by the server (table employee_notices), e.g.
// "Important Attendance Notice!" when all late punch-in allowances of the
// month are used. Shown on the employee dashboard until the employee taps
// "I understand"; the server records when it was first seen and acknowledged.
// No imports, so plain Node can test this file.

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
