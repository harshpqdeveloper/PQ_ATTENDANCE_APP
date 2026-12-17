// Monthly late punch-in control — client helpers (what the employee and the
// administrator see). The rule itself is enforced on the server and tested in
// tests/late_punch.db.test.mjs.
//   node tests/late_punch.test.mjs
import {
  allowanceView, APPROVAL_REQUIRED_TITLE, decisionText, formatLateBy, isLateCode, LATE_CODES, lateHistory, lateRequestState,
  onTimeUntil, ordinal, summaryMonthKey, takeUnseenDecisions,
} from '../src/lib/latePunch.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label, extra !== undefined ? JSON.stringify(extra) : ''); }
};

console.log('Texts and rule labels');
ok(APPROVAL_REQUIRED_TITLE === 'Late Punch-in Approval Required!', 'approval title');
ok(onTimeUntil('10:00:00', 15) === '10:15 AM', 'on time until 10:15 AM (10:00 + 15)');
ok(onTimeUntil('09:30', 45) === '10:15 AM' && onTimeUntil('11:50', 15) === '12:05 PM', 'other shift times');
ok(onTimeUntil('23:30', 240) === '11:59 PM', 'grace past midnight is capped');
ok(formatLateBy(1) === '1 min' && formatLateBy(23) === '23 min' && formatLateBy(60) === '1 h' && formatLateBy(135) === '2 h 15 min', 'minutes late');
ok(ordinal(1) === '1st' && ordinal(2) === '2nd' && ordinal(3) === '3rd' && ordinal(4) === '4th' && ordinal(11) === '11th' && ordinal(22) === '22nd', 'ordinals');
ok(LATE_CODES.every(isLateCode) && !isLateCode('SUCCESS') && !isLateCode('OUTSIDE_RADIUS'), 'late codes recognised');

console.log('\nAllowance meter');
let v = allowanceView({ used: 0, allowance: 3 });
ok(v.counted === 0 && v.remaining === 3 && v.level === 'ok' && !v.exhausted, '0/3 → ok, 3 remaining', v);
v = allowanceView({ used: 1, allowance: 3 });
ok(v.remaining === 2 && v.level === 'warning', '1/3 → warning');
v = allowanceView({ used: 2, allowance: 3 });
ok(v.remaining === 1 && v.level === 'warning', '2/3 → warning, 1 remaining');
v = allowanceView({ used: 3, allowance: 3 });
ok(v.remaining === 0 && v.level === 'final' && v.exhausted && v.beyond === 0, '3/3 → final warning, exhausted');
v = allowanceView({ used: 5, allowance: 3 });
ok(v.counted === 3 && v.beyond === 2 && v.level === 'over' && v.remaining === 0, '5 late days → 3/3 + 2 approved beyond');
v = allowanceView(null);
ok(v.allowance === 3 && v.used === 0, 'no summary → 0 / 3');

console.log('\nToday’s request state (drives the punch button)');
const S = (requests) => ({ requests });
let st = lateRequestState(null, S([{ attendance_date: '2026-12-17', status: 'pending', requested_at: 'x' }]), '2026-12-17');
ok(st.awaitingIn && !st.punchOutSaved && !st.rejectedToday, 'pending, no attendance → awaiting (Punch Out allowed)');
st = lateRequestState(null, S([{ attendance_date: '2026-12-17', status: 'pending', punch_out_at: 'y' }]), '2026-12-17');
ok(st.awaitingIn && st.punchOutSaved, 'pending with saved Punch Out → waiting (button done)');
st = lateRequestState(null, S([{ attendance_date: '2026-12-17', status: 'rejected' }]), '2026-12-17');
ok(!st.awaitingIn && st.rejectedToday, 'rejected today → not recorded');
st = lateRequestState({ punch_in_at: 'z' }, S([{ attendance_date: '2026-12-17', status: 'approved' }]), '2026-12-17');
ok(!st.awaitingIn && !st.rejectedToday && !st.punchOutSaved, 'approved + attendance → normal day');
st = lateRequestState(null, S([{ attendance_date: '2026-12-16', status: 'pending' }]), '2026-12-17');
ok(!st.awaitingIn, 'yesterday’s pending request does not block today');
st = lateRequestState(null, null, '2026-12-17');
ok(!st.awaitingIn && !st.rejectedToday, 'no summary (database update not installed) → normal');

console.log('\nHistory list');
const summary = {
  month: '2026-12-01',
  days: [
    { date: '2026-12-09', punch_in_at: 'c', minutes_late: 30, approved: false },
    { date: '2026-12-02', punch_in_at: 'a', minutes_late: 20, approved: false },
    { date: '2026-12-05', punch_in_at: 'b', minutes_late: 17, approved: false },
    { date: '2026-12-14', punch_in_at: 'd', minutes_late: 45, approved: true },
  ],
  requests: [
    { id: 'r1', attendance_date: '2026-12-14', status: 'approved', requested_at: 'd', minutes_late: 45 },
    { id: 'r2', attendance_date: '2026-12-15', status: 'rejected', requested_at: 'e', minutes_late: 50, decision_reason: 'No' },
    { id: 'r3', attendance_date: '2026-12-17', status: 'pending', requested_at: 'f', minutes_late: 12 },
  ],
};
const h = lateHistory(summary);
ok(h.map((x) => x.date).join() === '2026-12-17,2026-12-15,2026-12-14,2026-12-09,2026-12-05,2026-12-02', 'newest first, approved request not listed twice', h.map((x) => x.date));
ok(h.find((x) => x.date === '2026-12-02').index === 1 && h.find((x) => x.date === '2026-12-09').index === 3 && h.find((x) => x.date === '2026-12-14').index === 4, 'late days numbered in date order');
ok(h.find((x) => x.date === '2026-12-14').kind === 'approved' && h.find((x) => x.date === '2026-12-15').kind === 'rejected' && h.find((x) => x.date === '2026-12-17').kind === 'pending', 'kinds: approved / rejected / pending');
ok(h.find((x) => x.date === '2026-12-15').reason === 'No', 'rejection reason kept');
ok(summaryMonthKey(summary) === '2026-12' && summaryMonthKey(null) === null, 'month key');

console.log('\nDecision notifications (in-app, once per device)');
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
const reqs = [
  { id: 'a', status: 'approved', decided_at: 't', attendance_date: '2026-12-14', requested_at: 'x', decided_by_name: 'Head Admin' },
  { id: 'b', status: 'rejected', decided_at: 't', attendance_date: '2026-12-15', requested_at: 'y', decision_reason: 'Repeated' },
  { id: 'c', status: 'pending', decided_at: null, attendance_date: '2026-12-17', requested_at: 'z' },
];
let fresh = takeUnseenDecisions('emp1', reqs);
ok(fresh.length === 2, 'first load: 2 decisions to show (pending is not a decision)');
fresh = takeUnseenDecisions('emp1', reqs);
ok(fresh.length === 0, 'second load (refresh / re-login): not shown again');
ok(takeUnseenDecisions('emp2', reqs).length === 2, 'per employee');
const fmt = (s) => s;
let n = decisionText(reqs[0], fmt, fmt);
ok(n.tone === 'success' && n.title === 'Late punch-in approved' && /Head Admin/.test(n.message) && /recorded/.test(n.message), 'approved text', n);
n = decisionText(reqs[1], fmt, fmt);
ok(n.tone === 'error' && n.title === 'Late punch-in rejected' && /No attendance was recorded/.test(n.message) && /Repeated/.test(n.message), 'rejected text with reason', n);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
