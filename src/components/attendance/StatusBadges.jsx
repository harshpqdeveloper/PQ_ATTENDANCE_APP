import { Badge } from '../ui/Badge';
import { DAY_STATUS } from '../../lib/attendance';
import { formatDuration, formatTime, weekdayShort } from '../../lib/time';

/** Badges describing one day (status + extra markers). */
export function DayStatusBadges({ day, compact = false }) {
  const meta = DAY_STATUS[day.status] ?? DAY_STATUS.upcoming;
  if (day.status === 'upcoming') return <span className="text-slate-300">—</span>;
  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${compact ? 'justify-end' : ''}`}>
      <Badge tone={meta.tone} dot pulse={day.status === 'working'}>
        {day.status === 'holiday' && day.holidayName ? day.holidayName : meta.label}
      </Badge>
      {day.record?.punch_in_at && day.isLate && day.status !== 'late' && <Badge tone="amber">Late</Badge>}
      {day.missingPunchOut && <Badge tone="red">No punch out</Badge>}
      {day.record?.is_corrected && <Badge tone="violet">Corrected</Badge>}
      {!compact && day.record?.punch_in_at && (day.holidayName || day.isWeeklyOff) && (
        <Badge tone="slate">{day.holidayName ? 'On holiday' : 'On weekly off'}</Badge>
      )}
    </div>
  );
}

export function SourceTag({ source }) {
  if (source === 'desktop') {
    return (
      <span className="ml-1.5 rounded-md bg-brand-50 px-1.5 py-0.5 align-middle text-[9px] font-bold tracking-wider text-brand-700 uppercase ring-1 ring-brand-200" title="Office desktop: registered device + office network verified">
        Desktop
      </span>
    );
  }
  if (source === 'photo') {
    return (
      <span className="ml-1.5 rounded-md bg-amber-50 px-1.5 py-0.5 align-middle text-[9px] font-bold tracking-wider text-amber-700 uppercase ring-1 ring-amber-200" title="GPS verification failed: live photo request approved by an administrator">
        Photo
      </span>
    );
  }
  if (source !== 'admin') return null;
  return (
    <span className="ml-1.5 rounded-md bg-violet-50 px-1.5 py-0.5 align-middle text-[9px] font-bold tracking-wider text-violet-600 uppercase ring-1 ring-violet-200">
      Manual
    </span>
  );
}

/** Calendar-style date block: "27 / Fri". */
export function DateBlock({ dateKey, highlight = false }) {
  return (
    <div
      className={`flex size-12 shrink-0 flex-col items-center justify-center rounded-2xl ring-1 ring-inset ${
        highlight ? 'bg-navy-900 text-white ring-navy-900' : 'bg-slate-50 text-navy-950 ring-slate-200/70'
      }`}
    >
      <span className="font-display text-[17px] leading-none font-extrabold tabular-nums">{Number(dateKey.slice(8, 10))}</span>
      <span className={`mt-0.5 text-[10px] font-semibold uppercase ${highlight ? 'text-brand-300' : 'text-slate-400'}`}>{weekdayShort(dateKey)}</span>
    </div>
  );
}

/** One day of attendance as a responsive list row. */
export function DayRow({ day, todayKey, onClick, live }) {
  const r = day.record;
  const Comp = onClick ? 'button' : 'div';
  return (
    <Comp
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`flex w-full items-center gap-3.5 px-4 py-3.5 text-left sm:px-5 ${onClick ? 'transition hover:bg-slate-50' : ''} ${day.status === 'absent' ? 'bg-rose-50/30' : ''}`}
    >
      <DateBlock dateKey={day.dateKey} highlight={day.dateKey === todayKey} />
      <div className="min-w-0 flex-1">
        {r?.punch_in_at ? (
          <>
            <p className="truncate text-sm font-semibold text-navy-950 tabular-nums">
              {formatTime(r.punch_in_at)}
              <SourceTag source={r.punch_in_source} />
              <span className="mx-1.5 text-slate-300">→</span>
              {r.punch_out_at ? formatTime(r.punch_out_at) : <span className="text-slate-400">—</span>}
              <SourceTag source={r.punch_out_source} />
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              {r.work_minutes != null ? `Worked ${formatDuration(r.work_minutes)}` : live ?? (day.status === 'working' ? 'In progress' : 'Punch out missing')}
            </p>
          </>
        ) : (
          <>
            <p className="text-sm font-semibold text-slate-500">
              {day.status === 'absent' ? 'No punch recorded' : day.status === 'pending' ? 'Not punched in yet' : day.holidayName ? day.holidayName : day.isWeeklyOff ? 'Weekly off' : '—'}
            </p>
            <p className="mt-0.5 text-xs text-slate-400">{day.dateKey === todayKey ? 'Today' : ''}</p>
          </>
        )}
      </div>
      <DayStatusBadges day={day} compact />
    </Comp>
  );
}
