import { Badge } from '../ui/Badge';
import { DAY_STATUS } from '../../lib/attendance';

/** Badges describing one day (status + extra markers). */
export function DayStatusBadges({ day }) {
  const meta = DAY_STATUS[day.status] ?? DAY_STATUS.upcoming;
  if (day.status === 'upcoming') return <span className="text-slate-300">—</span>;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge tone={meta.tone} dot pulse={day.status === 'working'}>
        {day.status === 'holiday' && day.holidayName ? day.holidayName : meta.label}
      </Badge>
      {day.record?.punch_in_at && day.isLate && day.status !== 'late' && <Badge tone="amber">Late</Badge>}
      {day.missingPunchOut && <Badge tone="red">No punch out</Badge>}
      {day.record?.is_corrected && <Badge tone="violet">Corrected</Badge>}
      {day.record?.punch_in_at && (day.holidayName || day.isWeeklyOff) && (
        <Badge tone="slate">{day.holidayName ? 'On holiday' : 'On weekly off'}</Badge>
      )}
    </div>
  );
}

export function SourceTag({ source }) {
  if (source !== 'admin') return null;
  return (
    <span className="ml-1.5 rounded bg-violet-50 px-1 py-px text-[10px] font-semibold tracking-wide text-violet-600 uppercase ring-1 ring-violet-200">
      Manual
    </span>
  );
}
