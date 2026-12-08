// Unit tests for the Task Management helpers (deadlines, overdue, Line Up
// order, timer maths, formatting, filters, validation).
import {
  MAX_ONGOING, TaskActionError, activeOnDateFilter, completionTiming, daysBetween, deadlineInfo, formatClock, formatSpent, isOverdue,
  isTaskModuleMissing, istDayBounds, istKeyOf, likePattern, lineupQueue, ongoingOrder, sortTasks, summarizeTasks, taskElapsedSeconds,
  taskSpentLabel, validateDeadline, validateNote, validateTaskInput,
} from '../src/lib/tasks.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label, extra !== undefined ? JSON.stringify(extra) : ''); }
};

const T0 = Date.parse('2026-12-08T04:30:00Z'); // 10:00 AM IST, 8 Dec 2026
const iso = (ms) => new Date(ms).toISOString();
const H = 3_600_000, D = 86_400_000;
const task = (o) => ({ id: o.id, status: 'ongoing', priority: 'medium', deadline: null, created_at: iso(T0 - 9 * H), approved_at: null, started_at: null, completed_at: null, duration_seconds: null, ...o });

console.log('IST dates');
ok(MAX_ONGOING === 3, 'maximum 3 ongoing tasks');
ok(istKeyOf(T0) === '2026-12-08', 'IST date of 10:00 AM IST');
ok(istKeyOf(Date.parse('2026-12-08T19:00:00Z')) === '2026-12-09', '00:30 IST is already the next day');
ok(daysBetween('2026-12-08', '2026-12-11') === 3 && daysBetween('2026-12-08', '2026-12-06') === -2, 'days between date keys');
ok(daysBetween('2026-12-30', '2027-01-02') === 3, 'across the year end');

console.log('\nDeadlines');
const running = (deadline) => task({ id: 'r', status: 'ongoing', deadline, started_at: iso(T0 - H) });
ok(deadlineInfo(running('2026-12-15'), T0).label === '7 days left' && deadlineInfo(running('2026-12-15'), T0).tone === 'slate', '7 days left');
ok(deadlineInfo(running('2026-12-11'), T0).tone === 'amber', '3 days or less → amber');
ok(deadlineInfo(running('2026-12-09'), T0).label === 'Due tomorrow', 'due tomorrow');
const today = deadlineInfo(running('2026-12-08'), T0);
ok(today.label === 'Due today · 14h left' && !today.overdue, 'due today shows hours left until IST midnight', today);
ok(deadlineInfo(running('2026-12-08'), Date.parse('2026-12-08T18:10:00Z')).label === 'Due today · under 1h left', 'last hour of the day');
const late = deadlineInfo(running('2026-12-06'), T0);
ok(late.overdue && late.tone === 'red' && late.label === 'Overdue by 2 days', 'overdue by 2 days', late);
ok(deadlineInfo(running('2026-12-07'), T0).label === 'Overdue by 1 day', 'singular day');
ok(deadlineInfo(running(null), T0) === null, 'no deadline → null (old tasks)');
ok(deadlineInfo(task({ id: 'p', status: 'pending', deadline: null }), T0) === null, 'pending task has no deadline yet');
const doneOnTime = task({ id: 'c1', status: 'completed', deadline: '2026-12-08', started_at: iso(T0 - 5 * H), completed_at: iso(Date.parse('2026-12-08T18:00:00Z')), duration_seconds: 3600 });
ok(deadlineInfo(doneOnTime).onTime && completionTiming(doneOnTime) === 'on_time', 'completed 11:30 PM IST on the deadline day → on time');
const doneLate = { ...doneOnTime, id: 'c2', completed_at: iso(Date.parse('2026-12-08T18:31:00Z')) };
ok(!deadlineInfo(doneLate).onTime && deadlineInfo(doneLate).label === 'Late by 1 day' && completionTiming(doneLate) === 'late', 'completed 00:01 AM IST next day → late by 1 day');
ok(completionTiming({ ...doneOnTime, deadline: null }) === 'no_deadline' && completionTiming(running('2026-12-09')) === null, 'no deadline / not completed');

console.log('\nOverdue');
ok(isOverdue(running('2026-12-07'), '2026-12-08'), 'ongoing past deadline → overdue');
ok(!isOverdue(running('2026-12-08'), '2026-12-08'), 'deadline today → not overdue yet');
ok(isOverdue({ ...running('2026-12-01'), status: 'lineup' }, '2026-12-08'), 'Line Up task can be overdue too');
ok(!isOverdue({ ...doneLate, deadline: '2026-12-01' }, '2026-12-08'), 'completed tasks are never overdue');
ok(!isOverdue(running(null), '2026-12-08'), 'no deadline → never overdue');

console.log('\nLine Up order (same as the database)');
const lu = (id, priority, deadline, approvedOffset) => task({ id, status: 'lineup', priority, deadline, approved_at: iso(T0 + approvedOffset) });
const queue = lineupQueue([
  lu('low-soon', 'low', '2026-12-09', 0),
  lu('med-late', 'medium', '2026-12-20', 1000),
  lu('high', 'high', '2026-12-25', 5000),
  lu('med-soon-later-approved', 'medium', '2026-12-10', 9000),
  lu('med-soon-first-approved', 'medium', '2026-12-10', 2000),
  task({ id: 'not-lineup', status: 'ongoing' }),
]);
ok(queue.map((t) => t.id).join() === 'high,med-soon-first-approved,med-soon-later-approved,med-late,low-soon',
  'priority → nearest deadline → approved first; other statuses excluded', queue.map((t) => t.id));
const og = ongoingOrder([
  task({ id: 'a', status: 'ongoing', deadline: '2026-12-20', started_at: iso(T0) }),
  task({ id: 'b', status: 'ongoing', deadline: '2026-12-05', started_at: iso(T0) }),
  task({ id: 'c', status: 'ongoing', deadline: null, started_at: iso(T0 - H) }),
  task({ id: 'd', status: 'ongoing', deadline: '2026-12-10', started_at: iso(T0) }),
], '2026-12-08');
ok(og.map((t) => t.id).join() === 'b,d,a,c', 'ongoing: overdue first, then nearest deadline, no deadline last', og.map((t) => t.id));

console.log('\nSorting and summary');
const list = [
  task({ id: 'done', status: 'completed', deadline: '2026-12-08', started_at: iso(T0 - 5 * H), completed_at: iso(T0 - H), duration_seconds: 4 * 3600 }),
  task({ id: 'rej', status: 'rejected', rejected_at: iso(T0 - 2 * H) }),
  task({ id: 'pend', status: 'pending' }),
  task({ id: 'run', status: 'ongoing', deadline: '2026-12-01', started_at: iso(T0 - 3 * H) }),
  task({ id: 'wait', status: 'lineup', deadline: '2026-12-20', approved_at: iso(T0 - 4 * H) }),
  task({ id: 'lateDone', status: 'completed', deadline: '2026-12-01', started_at: iso(T0 - 50 * H), completed_at: iso(T0 - 2 * D), duration_seconds: 10 }),
];
ok(sortTasks(list).map((t) => t.id).join() === 'pend,run,wait,done,lateDone,rej', 'pending → ongoing → line up → completed → rejected', sortTasks(list).map((t) => t.id));
const s = summarizeTasks(list, '2026-12-08');
ok(s.total === 6 && s.pending === 1 && s.ongoing === 1 && s.lineup === 1 && s.completed === 2 && s.rejected === 1, 'counts per status', s);
ok(s.overdue === 1 && s.onTime === 1 && s.late === 1, 'overdue + completed on time / late', s);

console.log('\nTimer');
const ongoing = task({ id: 'b', status: 'ongoing', started_at: iso(T0) });
ok(taskElapsedSeconds(task({ id: 'x', status: 'pending' }), T0 + 5_000_000) === 0, 'not started → 0');
ok(taskElapsedSeconds(ongoing, T0 + 3_725_000) === 3725, 'ongoing = now − server start');
ok(taskElapsedSeconds(ongoing, T0 - 10_000) === 0, 'never negative if the clock is slightly behind');
ok(taskElapsedSeconds(list[0], T0 + 99 * D) === 14400, 'completed uses the stored duration');
ok(taskElapsedSeconds({ status: 'ongoing', started_at: 'garbage' }, T0) === 0 && taskElapsedSeconds(null) === 0, 'bad input → 0');

console.log('\nFormatting');
ok(formatClock(0) === '00:00:00' && formatClock(3725) === '01:02:05' && formatClock(90_061) === '25:01:01', 'clock HH:MM:SS');
ok(formatSpent(45) === '45s' && formatSpent(125) === '2m 05s' && formatSpent(3725) === '1h 02m', 'spent: s / m s / h m');
ok(formatSpent(2 * 86400 + 3 * 3600) === '2d 03h', 'multi-day tasks shown in days');
ok(formatSpent(null) === '—' && taskSpentLabel(task({ id: 'p', status: 'pending' }), T0) === '—', 'missing → —');

console.log('\nIST dates and filters');
const b = istDayBounds('2026-12-08');
ok(b.from === '2026-12-07T18:30:00.000Z' && b.to === '2026-12-08T18:30:00.000Z', 'IST day → UTC bounds', b);
const f = activeOnDateFilter('2026-12-08');
ok(/^and\(created_at\.gte\."2026-12-07T18:30:00\.000Z",created_at\.lt\."2026-12-08T18:30:00\.000Z"\),and\(started_at/.test(f) && f.includes('completed_at.lt.'), 'date filter (quoted values)', f);
ok(likePattern(' 50%_off\\ ') === '%50\\%\\_off\\\\%', 'search wildcards escaped');

console.log('\nValidation');
ok(validateTaskInput({ title: '  ' }).title && validateTaskInput({ title: 'x'.repeat(151) }).title, 'blank / too long title rejected');
ok(Object.keys(validateTaskInput({ title: 'x'.repeat(150), description: 'y'.repeat(2000) })).length === 0, '150 / 2000 accepted');
ok(validateDeadline('', '2026-12-08') === 'Choose a deadline.', 'deadline required');
ok(/past/.test(validateDeadline('2026-12-07', '2026-12-08')), 'deadline in the past rejected');
ok(validateDeadline('2026-12-08', '2026-12-08') === '' && validateDeadline('2027-06-01', '2026-12-08') === '', 'today and future accepted');
ok(/2 years/.test(validateDeadline('2029-01-01', '2026-12-08')), 'more than 2 years away rejected');
ok(/valid/.test(validateDeadline('08/12/2026', '2026-12-08')), 'malformed date rejected');
ok(validateNote('', { required: true }) && !validateNote('') && validateNote('x'.repeat(1001)), 'comment rules');

console.log('\nErrors');
ok(isTaskModuleMissing({ code: 'PGRST205', message: "Could not find the table 'public.employee_tasks'" }), 'missing table detected');
ok(isTaskModuleMissing({ code: 'PGRST202', message: 'Could not find the function public.task_employee_stats' }), 'missing function (upgrade not installed) detected');
ok(!isTaskModuleMissing({ code: '42501', message: 'permission denied' }) && !isTaskModuleMissing(null), 'other errors are not "missing"');
const e = new TaskActionError({ ok: false, code: 'NOT_PENDING', message: 'This task was already approved.', task: { id: 'b' } });
ok(e instanceof Error && e.code === 'NOT_PENDING' && e.task.id === 'b' && /already approved/.test(e.message), 'server rejection carries code, message and task');
ok(new TaskActionError(null).message.length > 0, 'fallback message');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
