import { ChevronLeft, ChevronRight } from 'lucide-react';
import { monthLabel, shiftMonth } from '../../lib/time';

export function MonthPicker({ value, onChange, max }) {
  const canNext = !max || shiftMonth(value, 1) <= max;
  return (
    <div className="inline-flex items-center gap-1 rounded-xl bg-white p-1 ring-1 ring-slate-200">
      <button
        type="button"
        onClick={() => onChange(shiftMonth(value, -1))}
        className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-navy-900"
        aria-label="Previous month"
      >
        <ChevronLeft className="size-4" />
      </button>
      <label className="relative cursor-pointer px-2 text-sm font-semibold text-navy-950">
        <span className="tabular-nums">{monthLabel(value)}</span>
        <input
          type="month"
          value={value}
          max={max}
          onChange={(e) => e.target.value && onChange(e.target.value)}
          className="absolute inset-0 cursor-pointer opacity-0"
          aria-label="Select month"
        />
      </label>
      <button
        type="button"
        onClick={() => canNext && onChange(shiftMonth(value, 1))}
        disabled={!canNext}
        className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-navy-900 disabled:opacity-30 disabled:hover:bg-transparent"
        aria-label="Next month"
      >
        <ChevronRight className="size-4" />
      </button>
    </div>
  );
}
