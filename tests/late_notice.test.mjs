// Helpers of the in-app notices (src/lib/notices.js): paragraphs, toast text,
// delivery state for the administrator.
import { deliveryCounts, lateLimitBanner, monthName, noticeDelivery, noticeList, noticeParagraphs, noticeToast } from '../src/lib/notices.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label, extra !== undefined ? JSON.stringify(extra) : ''); }
};

const MESSAGE = [
  'You have already used all 3 permitted late punch-in allowances for December.',
  'Please ensure that you report to the office on time (before 10:15 AM).',
  'From your next late punch-in onwards, admin approval will be mandatory. Your attendance will not be recorded until the administrator approves your request.',
  'Please maintain punctuality to avoid attendance approval issues.',
].join('\n\n');
const NOTICE = { id: 'a1b2', title: 'Important Attendance Notice!', message: MESSAGE, created_at: '2026-12-17T06:00:00Z', seen_at: null };

console.log('Paragraphs');
const paras = noticeParagraphs(MESSAGE);
ok(paras.length === 4 && paras[0].startsWith('You have already used all 3') && paras[3].startsWith('Please maintain'), 'four paragraphs, in order');
ok(noticeParagraphs('One\r\n\r\nTwo\n \nThree').length === 3, 'Windows line breaks and blank lines with spaces');
ok(noticeParagraphs('Line one\nstill one').length === 1, 'a single line break stays in the paragraph');
ok(noticeParagraphs(null).length === 0 && noticeParagraphs('').length === 0, 'empty message → no paragraphs');

console.log('\nList from the server');
ok(noticeList([NOTICE]).length === 1, 'valid notice kept');
ok(noticeList(null).length === 0 && noticeList({}).length === 0 && noticeList('x').length === 0, 'anything but a list → empty');
ok(noticeList([null, { id: 5, title: 't', message: 'm' }, { id: 'x', title: '', message: 'm' }, NOTICE]).length === 1, 'incomplete entries dropped');

console.log('\nToast on first delivery');
const t = noticeToast(NOTICE);
ok(t.title === 'Important Attendance Notice!' && t.message === 'You have already used all 3 permitted late punch-in allowances for December.',
  'title + first paragraph', t);
ok(noticeToast({}).title === 'Notice' && noticeToast(null).message === '', 'safe defaults');

console.log('\nDelivery (administrator)');
ok(noticeDelivery({ ...NOTICE }).key === 'sent' && noticeDelivery({}).label === 'Not opened yet', 'not seen yet');
ok(noticeDelivery({ ...NOTICE, seen_at: '2026-12-17T07:00:00Z' }).key === 'seen', 'seen');
ok(noticeDelivery({ ...NOTICE, seen_at: '2026-12-17T07:00:00Z', acknowledged_at: '2026-12-17T07:01:00Z' }).key === 'acknowledged', 'acknowledged');
const c = deliveryCounts([
  NOTICE,
  { ...NOTICE, seen_at: 'x' },
  { ...NOTICE, seen_at: 'x', acknowledged_at: 'y' },
  { ...NOTICE, acknowledged_at: 'y' },
]);
ok(c.sent === 4 && c.seen === 3 && c.acknowledged === 2, 'counts: 4 sent, 3 seen (acknowledged included), 2 acknowledged', c);
ok(JSON.stringify(deliveryCounts(null)) === JSON.stringify({ sent: 0, seen: 0, acknowledged: 0 }), 'no rows → zeros');

console.log('\nSmall box after the notice (stays all month at 3/3)');
const sum = (used, extra = {}) => ({ month: '2026-12-01', is_current_month: true, allowance: 3, used, work_start_time: '10:00:00', late_grace_minutes: 15, ...extra });
ok(monthName('2026-12-01') === 'December' && monthName('2027-01-01') === 'January' && monthName(null) === '', 'month names');
ok(lateLimitBanner(sum(2), []) === null && lateLimitBanner(sum(0), []) === null, 'fewer than 3 late days → no box');
const b3 = lateLimitBanner(sum(3), []);
ok(b3 && b3.title === 'Late punch-in limit reached' && b3.count === '3/3'
  && b3.lead === 'You have already used all 3 permitted late punch-in allowances for December.'
  && b3.hint === 'Punch in by 10:15 AM. Your next late punch-in needs admin approval.', '3/3 → box with month, time and rule', b3);
ok(lateLimitBanner(sum(4), [])?.count === '3/3', '4 late days → still "3/3"');
ok(lateLimitBanner(sum(3), [{ ...NOTICE, kind: 'late_allowance_used' }]) === null, 'notice not acknowledged yet → the notice card first, no box');
ok(lateLimitBanner(sum(3), [NOTICE]) !== null, 'a notice of another kind does not hide the box');
ok(lateLimitBanner(sum(3), [{ ...NOTICE, kind: 'late_allowance_used', acknowledged_at: 'x' }]) !== null
  && lateLimitBanner(sum(3), [{ ...NOTICE, kind: 'late_allowance_used' }]) === null, 'after "I understand" → the box');
ok(lateLimitBanner(sum(3, { is_current_month: false }), []) === null && lateLimitBanner(null, []) === null, 'other month / no summary → no box');
ok(lateLimitBanner(sum(3, { work_start_time: '09:30:00', late_grace_minutes: 10 }), []).hint.startsWith('Punch in by 09:40 AM'), 'time follows the settings');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
