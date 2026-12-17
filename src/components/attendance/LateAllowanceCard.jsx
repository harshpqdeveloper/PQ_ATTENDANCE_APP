import { useEffect, useState } from 'react';
import { AlarmClock, ChevronLeft, ChevronRight, Hourglass, TriangleAlert } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { Card, CardHeader } from '../ui/Card';
import { Badge } from '../ui/Badge';
import { Alert, InlineLoader } from '../ui/Feedback';
import { allowanceView, formatLateBy, HISTORY_KIND, lateHistory, onTimeUntil, ordinal, summaryMonthKey } from '../../lib/latePunch';
import { formatClockTime, formatDateKey, formatTime, monthLabel, shiftMonth } from '../../lib/time';

const SEGMENT = { ok: 'bg-emerald-500', warning: 'bg-amber-500', final: 'bg-rose-500', over: 'bg-rose-500' };
const NUMBER = { ok: 'text-emerald-600', warning: 'text-amber-600', final: 'text-rose-600', over: 'text-rose-600' };

/**
 * Employee: late punch-ins of a calendar month against the monthly allowance
 * (3 late dates; from the 4th the administrator must approve). `current` is the
 * current month's my_late_punch_summary (loaded by the dashboard); earlier
 * months are loaded here. Renders nothing until the server sends a summary.
 */
export function LateAllowanceCard({ current }) {
  const currentKey = summaryMonthKey(current);
  const [monthKey, setMonthKey] = useState(null); // null = current month
  const [other, setOther] = useState({ status: 'idle', data: null });

  const viewing = monthKey && monthKey !== currentKey ? monthKey : null;
  useEffect(() => {
    if (!viewing) return undefined;
    let active = true;
    setOther({ status: 'loading', data: null });
    supabase.rpc('my_late_punch_summary', { p_month: `${viewing}-01` }).then(({ data, error }) => {
      if (active) setOther(error ? { status: 'error', data: null } : { status: 'ready', data });
    });
    return () => {
      active = false;
    };
  }, [viewing]);

  if (!current) return null;
  const summary = viewing ? other.data : current;
  const key = viewing ?? currentKey;
  const isCurrent = !viewing;
  const v = allowanceView(summary ?? current);
  const history = lateHistory(summary);
  const pending = history.filter((h) => h.kind === 'pending');
  const oldest = shiftMonth(currentKey, -11);

  const nav = (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => setMonthKey(shiftMonth(key, -1))}
        disabled={key <= oldest}
        className="flex size-8 items-center justify-center rounded-lg text-slate-500 ring-1 ring-slate-200 hover:bg-slate-50 disabled:opacity-40"
        aria-label="Previous month"
      >
        <ChevronLeft className="size-4" />
      </button>
      <button
        type="button"
        onClick={() => setMonthKey(shiftMonth(key, 1) >= currentKey ? null : shiftMonth(key, 1))}
        disabled={isCurrent}
        className="flex size-8 items-center justify-center rounded-lg text-slate-500 ring-1 ring-slate-200 hover:bg-slate-50 disabled:opacity-40"
        aria-label="Next month"
      >
        <ChevronRight className="size-4" />
      </button>
    </div>
  );

  return (
    <Card>
      <CardHeader
        title="Late Punch-in Allowance"
        subtitle={`${monthLabel(key)}${isCurrent ? ' · current month' : ''}`}
        icon={AlarmClock}
        tone={isCurrent && v.exhausted ? 'rose' : 'amber'}
        actions={nav}
      />
      {viewing && other.status !== 'ready' ? (
        other.status === 'error'
          ? <p className="p-5 text-sm text-slate-500">Could not load {monthLabel(key)}. Please try again.</p>
          : <InlineLoader />
      ) : (
        <div className="space-y-4 p-4 sm:p-5">
          <div className="flex items-end justify-between gap-4">
            <div>
              <p className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">Late days used</p>
              <p className="mt-0.5 font-display text-3xl font-extrabold tracking-tight tabular-nums">
                <span className={NUMBER[v.level]}>{v.counted}</span>
                <span className="text-slate-300"> / {v.allowance}</span>
              </p>
            </div>
            <div className="text-right">
              <p className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">Remaining</p>
              <p className={`mt-0.5 font-display text-xl font-extrabold tabular-nums ${v.remaining ? 'text-navy-950' : 'text-rose-600'}`}>{v.remaining}</p>
            </div>
          </div>

          <div
            className="flex gap-1.5"
            role="meter"
            aria-label="Late allowance used this month"
            aria-valuemin={0}
            aria-valuemax={v.allowance}
            aria-valuenow={v.counted}
            aria-valuetext={`${v.counted} of ${v.allowance} late days used, ${v.remaining} remaining`}
          >
            {Array.from({ length: v.allowance }, (_, i) => (
              <span key={i} className={`h-2 flex-1 rounded-full ${i < v.counted ? SEGMENT[v.level] : 'bg-slate-100'}`} />
            ))}
          </div>

          <p className="text-xs leading-relaxed text-slate-500">
            On time until <b className="text-slate-700">{onTimeUntil(summary?.work_start_time, summary?.late_grace_minutes)}</b> ({formatClockTime(summary?.work_start_time)} + {summary?.late_grace_minutes ?? 0} min grace).
            {' '}{v.allowance} late days per month are allowed; from the {ordinal(v.allowance + 1)}, admin approval is needed. The count starts again on the 1st of every month.
          </p>

          {v.beyond > 0 && (
            <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600 ring-1 ring-slate-200/60">
              +{v.beyond} more late {v.beyond === 1 ? 'day' : 'days'} this month, recorded after administrator approval.
            </p>
          )}

          {isCurrent && v.exhausted && (
            <Alert tone="error" icon={TriangleAlert} title={`All ${v.allowance} late allowances used`}>
              Any further late punch-in this month needs administrator approval before your attendance is recorded.
            </Alert>
          )}
          {isCurrent && v.level === 'warning' && (
            <Alert tone="warning" icon={TriangleAlert}>
              Only {v.remaining} late {v.remaining === 1 ? 'allowance remains' : 'allowances remain'} this month. Please report on time.
            </Alert>
          )}
          {pending.length > 0 && (
            <Alert tone="warning" icon={Hourglass} title="Waiting for administrator approval">
              {pending.map((p) => `${formatDateKey(p.date)} at ${formatTime(p.time)}`).join(', ')}. Attendance is recorded only after approval.
            </Alert>
          )}

          <div>
            <p className="mb-1 text-[11px] font-bold tracking-wider text-slate-400 uppercase">Late punch-in history</p>
            {history.length === 0 ? (
              <p className="py-2 text-sm text-slate-500">No late punch-ins in {monthLabel(key)}.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {history.map((h) => {
                  const kind = h.kind === 'allowance' && h.index > v.allowance ? { label: 'Beyond allowance', tone: 'red' } : HISTORY_KIND[h.kind];
                  return (
                    <li key={h.key} className="py-2.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-navy-950">
                            {formatDateKey(h.date)}
                            {h.index ? <span className="font-normal text-slate-500"> · late day {h.index}</span> : null}
                          </p>
                          <p className="text-xs text-slate-500 tabular-nums">
                            Punch in {formatTime(h.time)} · {formatLateBy(h.minutesLate)} late
                          </p>
                        </div>
                        <Badge tone={kind.tone} dot pulse={h.kind === 'pending'} className="shrink-0">{kind.label}</Badge>
                      </div>
                      {h.kind === 'rejected' && (
                        <p className="mt-1.5 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs text-rose-800 ring-1 ring-rose-100">
                          Rejected{h.decidedBy ? ` by ${h.decidedBy}` : ''} — no attendance recorded.{h.reason ? ` Reason: ${h.reason}` : ''}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
