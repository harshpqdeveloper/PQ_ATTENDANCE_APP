import { ChevronLeft, ChevronRight } from 'lucide-react';
import { monthLabel, shiftMonth } from '../../lib/time';

export function MonthPicker({ value, onChange, max, className = '' }) {
  const canNext = !max || shiftMonth(value, 1) <= max;
  return (
    <div className={`inline-flex h-11 items-center justify-between gap-1 rounded-xl bg-white p-1 shadow-soft ring-1 ring-slate-200 sm:h-10 ${className}`}>
      <button
        type="button"
        onClick={() => onChange(shiftMonth(value, -1))}
        className="flex size-9 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-navy-900 sm:size-8"
        aria-label="Previous month"
      >
        <ChevronLeft className="size-4" />
      </button>
      <label className="relative min-w-[140px] cursor-pointer px-2 text-center text-sm font-bold text-navy-950">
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
        className="flex size-9 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-navy-900 disabled:opacity-30 disabled:hover:bg-transparent sm:size-8"
        aria-label="Next month"
      >
        <ChevronRight className="size-4" />
      </button>
    </div>
  );
}
