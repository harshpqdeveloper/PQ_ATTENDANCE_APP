import { TriangleAlert } from 'lucide-react';

/**
 * Employee: small box at the top of the dashboard while every late punch-in
 * allowance of the current month is used (see lateLimitBanner). It cannot be
 * closed; it disappears by itself when a new month starts.
 */
export function LateLimitBanner({ banner }) {
  return (
    <section
      aria-labelledby="late-limit-title"
      className="flex items-start gap-3 rounded-2xl bg-rose-50 px-3.5 py-3 ring-1 ring-rose-200 ring-inset sm:px-4"
    >
      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-rose-100 text-rose-600">
        <TriangleAlert className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <h2 id="late-limit-title" className="text-sm font-bold text-rose-950">{banner.title}</h2>
          <span className="shrink-0 rounded-full bg-rose-600 px-2 py-0.5 text-[11px] font-bold text-white tabular-nums" aria-label={`${banner.count} late days used`}>
            {banner.count}
          </span>
        </div>
        <p className="mt-0.5 text-[13px] text-rose-900">{banner.lead}</p>
        <p className="mt-0.5 text-xs text-rose-800/80">{banner.hint}</p>
      </div>
    </section>
  );
}
