import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlarmClock, CalendarCheck2, CalendarDays, CalendarX2, Hourglass, ListChecks, MapPin, MapPinned, Percent } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useOffice } from '../../context/OfficeContext';
import { Card, CardHeader } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { PageHeader, StatCard } from '../../components/ui/Layout';
import { MonthPicker } from '../../components/attendance/MonthPicker';
import { DayRow, DayStatusBadges } from '../../components/attendance/StatusBadges';
import { buildMonthDays, RESULT_LABELS, summarizeDays } from '../../lib/attendance';
import { formatDistance } from '../../lib/geo';
import { WEEKDAY_SHORT } from '../../lib/config';
import { formatDateKey, formatDateTime, formatDuration, formatMinutesOfDay, formatTime, monthLabel, monthRange, weekdayOfKey } from '../../lib/time';

const CELL_STYLES = {
  present: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  working: 'bg-brand-50 text-brand-700 ring-brand-200',
  late: 'bg-amber-50 text-amber-700 ring-amber-200',
  absent: 'bg-rose-50 text-rose-700 ring-rose-200',
  holiday: 'bg-violet-50 text-violet-700 ring-violet-200',
  weekly_off: 'bg-slate-100 text-slate-500 ring-slate-200',
  pending: 'bg-white text-navy-900 ring-slate-300',
  upcoming: 'bg-white text-slate-300 ring-slate-100',
  not_joined: 'bg-white text-slate-300 ring-slate-100',
};

const LEGEND = [
  ['present', 'Present'],
  ['late', 'Late'],
  ['absent', 'Absent'],
  ['holiday', 'Holiday'],
  ['weekly_off', 'Weekly off'],
];

function MonthCalendar({ days, selected, onSelect, today }) {
  const lead = days.length ? weekdayOfKey(days[0].dateKey) : 0;
  return (
    <div>
      <div className="mb-2 grid grid-cols-7 gap-1.5 text-center sm:gap-2">
        {WEEKDAY_SHORT.map((d) => (
          <span key={d} className="text-[10.5px] font-bold tracking-wider text-slate-400 uppercase">{d.slice(0, 2)}</span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1.5 sm:gap-2">
        {Array.from({ length: lead }, (_, i) => <span key={`pad-${i}`} />)}
        {days.map((d) => {
          const style = CELL_STYLES[d.status] ?? CELL_STYLES.upcoming;
          const isSel = selected === d.dateKey;
          const clickable = d.status !== 'upcoming';
          return (
            <button
              key={d.dateKey}
              type="button"
              disabled={!clickable}
              onClick={() => onSelect(d.dateKey)}
              aria-pressed={isSel}
              aria-label={`${formatDateKey(d.dateKey)}: ${d.status.replace('_', ' ')}`}
              className={`relative flex aspect-square flex-col items-center justify-center rounded-xl text-sm font-bold ring-1 ring-inset transition tabular-nums sm:rounded-2xl ${style} ${
                isSel ? 'scale-[1.06] shadow-lift ring-2 !ring-navy-900' : clickable ? 'hover:scale-[1.04]' : ''
              }`}
            >
              {Number(d.dateKey.slice(8))}
              {d.dateKey === today && <span className="absolute bottom-1 size-1 rounded-full bg-navy-900" />}
              {d.missingPunchOut && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-rose-500" />}
            </button>
          );
        })}
      </div>
      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2">
        {LEGEND.map(([k, label]) => (
          <span key={k} className="flex items-center gap-1.5 text-xs text-slate-500">
            <span className={`size-3 rounded-[5px] ring-1 ring-inset ${CELL_STYLES[k]}`} /> {label}
          </span>
        ))}
      </div>
    </div>
  );
}

function DayDetail({ day }) {
  if (!day) return null;
  const r = day.record;
  return (
    <div className="rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-display text-[15px] font-bold text-navy-950">{formatDateKey(day.dateKey)}</p>
        <DayStatusBadges day={day} />
      </div>
      {r?.punch_in_at ? (
        <div className="mt-3 grid grid-cols-3 gap-2">
          {[
            ['Punch In', formatTime(r.punch_in_at)],
            ['Punch Out', formatTime(r.punch_out_at)],
            ['Worked', r.work_minutes != null ? formatDuration(r.work_minutes) : '—'],
          ].map(([k, v]) => (
            <div key={k} className="rounded-xl bg-white px-3 py-2.5 ring-1 ring-slate-200/60">
              <p className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">{k}</p>
              <p className="mt-0.5 font-display text-sm font-bold text-navy-950 tabular-nums sm:text-base">{v}</p>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-sm text-slate-500">
          {day.status === 'absent' ? 'No punch was recorded on this working day.' : day.holidayName ? `Holiday — ${day.holidayName}` : day.isWeeklyOff ? 'Weekly off.' : 'No attendance yet.'}
        </p>
      )}
      {r?.punch_in_distance_m != null && (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500">
          <MapPin className="size-3.5 text-brand-500" /> Punched in {formatDistance(r.punch_in_distance_m)} from office
          {r.punch_in_accuracy_m != null && ` (±${Math.round(r.punch_in_accuracy_m)} m)`}
        </p>
      )}
      {r?.remarks && <p className="mt-2 text-xs text-slate-600"><b>Remarks:</b> {r.remarks}</p>}
    </div>
  );
}

export default function EmployeeHistory() {
  const { employee } = useAuth();
  const { settings, holidays, todayKey } = useOffice();
  const today = todayKey();
  const [monthKey, setMonthKey] = useState(today.slice(0, 7));
  const [records, setRecords] = useState([]);
  const [attempts, setAttempts] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null);

  const load = useCallback(async () => {
    setStatus('loading');
    const { start, end } = monthRange(monthKey);
    try {
      const [att, logs] = await Promise.all([
        supabase.from('attendance').select('*').eq('employee_id', employee.id).gte('attendance_date', start).lte('attendance_date', end),
        supabase
          .from('attendance_location_logs')
          .select('id, action, accepted, result_code, distance_m, accuracy_m, server_time')
          .eq('employee_id', employee.id)
          .gte('server_time', `${start}T00:00:00+05:30`)
          .lte('server_time', `${end}T23:59:59.999+05:30`)
          .order('server_time', { ascending: false })
          .limit(50),
      ]);
      if (att.error) throw att.error;
      if (logs.error) throw logs.error;
      setRecords(att.data ?? []);
      setAttempts(logs.data ?? []);
      setStatus('ready');
    } catch (e) {
      setError(e);
      setStatus('error');
    }
  }, [employee.id, monthKey]);

  useEffect(() => {
    load();
  }, [load]);

  const days = useMemo(
    () => buildMonthDays({ monthKey, todayKey: today, records, settings, holidays, employee }),
    [monthKey, today, records, settings, holidays, employee],
  );
  const summary = useMemo(() => summarizeDays(days), [days]);
  const visibleDays = useMemo(() => days.filter((d) => d.status !== 'upcoming' && d.status !== 'not_joined').reverse(), [days]);

  useEffect(() => {
    setSelected(monthKey === today.slice(0, 7) ? today : visibleDays[0]?.dateKey ?? null);
  }, [monthKey, today, visibleDays]);

  const selectedDay = days.find((d) => d.dateKey === selected);

  return (
    <div>
      <PageHeader
        eyebrow="My attendance"
        title="Attendance history"
        subtitle={`Day-by-day record for ${monthLabel(monthKey)}.`}
        actions={<MonthPicker value={monthKey} onChange={setMonthKey} max={today.slice(0, 7)} className="w-full sm:w-auto" />}
      />

      {status === 'error' ? (
        <Card><ErrorState error={error} onRetry={load} /></Card>
      ) : status === 'loading' ? (
        <PageLoader />
      ) : (
        <div className="space-y-5 sm:space-y-6">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-5">
            <StatCard label="Present" value={summary.present} icon={CalendarCheck2} tone="green" hint={`${summary.workingDays} working days`} />
            <StatCard label="Absent" value={summary.absent} icon={CalendarX2} tone="red" hint="Working days missed" />
            <StatCard label="Late" value={summary.late} icon={AlarmClock} tone="amber" hint={`Avg in ${formatMinutesOfDay(summary.avgPunchIn)}`} />
            <StatCard label="Total hours" value={formatDuration(summary.totalMinutes)} icon={Hourglass} tone="blue" hint={summary.avgMinutes != null ? `Avg ${formatDuration(summary.avgMinutes)}/day` : 'No completed days'} />
            <div className="col-span-2 sm:col-span-1">
              <StatCard label="Attendance" value={summary.attendancePct != null ? `${summary.attendancePct}%` : '—'} icon={Percent} tone="navy" hint={`Avg out ${formatMinutesOfDay(summary.avgPunchOut)}`} />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 sm:gap-6 lg:grid-cols-12">
            <Card className="lg:col-span-5">
              <CardHeader title="Calendar" subtitle="Tap a day to see details" icon={CalendarDays} />
              <div className="space-y-5 p-4 sm:p-5">
                <MonthCalendar days={days} selected={selected} onSelect={setSelected} today={today} />
                <DayDetail day={selectedDay} />
              </div>
            </Card>

            <Card className="lg:col-span-7">
              <CardHeader title="All days" subtitle={`${visibleDays.length} days in ${monthLabel(monthKey)}`} icon={ListChecks} tone="emerald" />
              {visibleDays.length === 0 ? (
                <EmptyState title="No days to show" description="There is no attendance data for this month yet." />
              ) : (
                <div className="scrollbar-thin max-h-[640px] divide-y divide-slate-100 overflow-y-auto">
                  {visibleDays.map((d) => (
                    <DayRow key={d.dateKey} day={d} todayKey={today} onClick={() => setSelected(d.dateKey)} />
                  ))}
                </div>
              )}
            </Card>
          </div>

          <Card>
            <CardHeader title="My punch attempts" subtitle="Every Punch In / Punch Out attempt is verified and logged" icon={MapPinned} tone="violet" />
            {attempts.length === 0 ? (
              <EmptyState title="No attempts this month" icon={MapPinned} />
            ) : (
              <ul className="divide-y divide-slate-100">
                {attempts.map((a) => (
                  <li key={a.id} className="flex items-center gap-3.5 px-4 py-3 sm:px-5">
                    <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset ${a.accepted ? 'bg-emerald-50 text-emerald-600 ring-emerald-100' : 'bg-rose-50 text-rose-600 ring-rose-100'}`}>
                      <MapPin className="size-[18px]" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-navy-950">
                        {a.action === 'in' ? 'Punch In' : 'Punch Out'}
                        <span className="ml-2 text-xs font-normal text-slate-500">{formatDateTime(a.server_time)}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                        {formatDistance(a.distance_m)} from office{a.accuracy_m != null ? ` · ±${Math.round(a.accuracy_m)} m` : ''}
                      </p>
                    </div>
                    <Badge tone={a.accepted ? 'green' : 'red'} dot>{RESULT_LABELS[a.result_code] ?? a.result_code}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
