// Unit tests for the Task Management helpers (timer maths, formatting, filters).
import {
  TaskActionError, activeOnDateFilter, formatClock, formatSpent, isTaskModuleMissing, istDayBounds, likePattern,
  secondsForDay, sortTasks, summarizeTasks, taskElapsedSeconds, taskSpentLabel, validateTaskInput,
} from '../src/lib/tasks.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  PASS', label); }
  else { fail++; console.log('  FAIL', label, extra !== undefined ? JSON.stringify(extra) : ''); }
};

const T0 = Date.parse('2026-12-08T04:30:00Z'); // 10:00 AM IST
const iso = (ms) => new Date(ms).toISOString();
const lineup = { id: 'a', status: 'lineup', created_at: iso(T0 - 3_600_000), started_at: null, completed_at: null, duration_seconds: null };
const ongoing = { id: 'b', status: 'ongoing', created_at: iso(T0 - 7_200_000), started_at: iso(T0), completed_at: null, duration_seconds: null };
const done = { id: 'c', status: 'completed', created_at: iso(T0 - 9_000_000), started_at: iso(T0 - 8_000_000), completed_at: iso(T0 - 4_400_000), duration_seconds: 3600 };

console.log('Timer');
ok(taskElapsedSeconds(lineup, T0 + 5_000_000) === 0, 'Lineup counts no time, however long it waits');
ok(taskElapsedSeconds(ongoing, T0 + 3_725_000) === 3725, 'Ongoing = now − server start (1h 02m 05s)');
ok(taskElapsedSeconds(ongoing, T0 + 3_725_000) === taskElapsedSeconds({ ...ongoing }, T0 + 3_725_000), 'same result after a reload (derived only from started_at)');
ok(taskElapsedSeconds(ongoing, T0 - 10_000) === 0, 'never negative if the clock is slightly behind');
ok(taskElapsedSeconds(done, T0 + 99_999_999) === 3600, 'Completed uses the stored server duration');
ok(taskElapsedSeconds({ ...done, duration_seconds: null }) === 3600, 'Completed falls back to completion − start');
ok(taskElapsedSeconds({ status: 'ongoing', started_at: 'garbage' }, T0) === 0, 'bad timestamp → 0, no NaN');
ok(taskElapsedSeconds(null) === 0, 'missing task → 0');

console.log('\nFormatting');
ok(formatClock(0) === '00:00:00' && formatClock(3725) === '01:02:05', 'clock HH:MM:SS');
ok(formatClock(90_061) === '25:01:01', 'clock keeps counting past 24 h');
ok(formatSpent(45) === '45s' && formatSpent(125) === '2m 05s' && formatSpent(3725) === '1h 02m', 'spent: s / m s / h m');
ok(formatSpent(null) === '—' && formatSpent(undefined) === '—', 'spent: missing → —');
ok(taskSpentLabel(lineup, T0) === '—' && taskSpentLabel(done) === '1h 00m', 'Lineup shows —, Completed shows its time');

console.log('\nIST dates and filters');
const b = istDayBounds('2026-12-08');
ok(b.from === '2026-12-07T18:30:00.000Z' && b.to === '2026-12-08T18:30:00.000Z', 'IST day → UTC bounds', b);
const f = activeOnDateFilter('2026-12-08');
ok(/^and\(created_at\.gte\."2026-12-07T18:30:00\.000Z",created_at\.lt\."2026-12-08T18:30:00\.000Z"\),and\(started_at/.test(f) && f.includes('completed_at.lt.'),
  'date filter matches created, started or completed (quoted values)', f);
ok(likePattern(' 50%_off\\ ') === '%50\\%\\_off\\\\%', 'search wildcards escaped', likePattern(' 50%_off\\ '));

console.log('\nValidation');
ok(validateTaskInput({ title: '  ' }).title, 'blank title rejected');
ok(validateTaskInput({ title: 'x'.repeat(151) }).title, 'title over 150 rejected');
ok(Object.keys(validateTaskInput({ title: 'x'.repeat(150), description: 'y'.repeat(2000) })).length === 0, '150 / 2000 accepted');
ok(validateTaskInput({ title: 'ok', description: 'y'.repeat(2001) }).description, 'description over 2000 rejected');

console.log('\nLists and totals');
const sorted = sortTasks([done, lineup, ongoing]);
ok(sorted[0].id === 'b', 'Ongoing first');
ok(sorted.map((t) => t.id).join() === 'b,a,c', 'then latest activity', sorted.map((t) => t.id));
const s = summarizeTasks([done, lineup, ongoing], T0 + 600_000);
ok(s.total === 3 && s.lineup === 1 && s.ongoing === 1 && s.completed === 1 && s.seconds === 3600 + 600, 'summary counts + live total', s);
const dayKey = (v) => new Date(new Date(v).getTime() + 19_800_000).toISOString().slice(0, 10);
ok(secondsForDay([done, lineup, ongoing], '2026-12-08', dayKey, T0 + 60_000) === 3660, 'time today = completed today + running');
ok(secondsForDay([done], '2026-12-07', dayKey) === 0, 'other days not counted');

console.log('\nErrors');
ok(isTaskModuleMissing({ code: 'PGRST205', message: "Could not find the table 'public.employee_tasks'" }), 'missing table detected');
ok(isTaskModuleMissing({ code: 'PGRST202', message: 'Could not find the function public.task_create' }), 'missing function detected');
ok(!isTaskModuleMissing({ code: '42501', message: 'permission denied' }) && !isTaskModuleMissing(null), 'other errors are not "missing"');
const e = new TaskActionError({ ok: false, code: 'ONGOING_EXISTS', message: 'Complete your current task "X" first.', task: { id: 'b' } });
ok(e instanceof Error && e.code === 'ONGOING_EXISTS' && e.task.id === 'b' && /Complete/.test(e.message), 'server rejection carries code, message and task');
ok(new TaskActionError(null).message.length > 0, 'fallback message');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
