export function Card({ className = '', children, ...props }) {
  return (
    <div className={`rounded-2xl border border-slate-200/70 bg-white shadow-card ${className}`} {...props}>
      {children}
    </div>
  );
}

export function CardHeader({ title, subtitle, icon: Icon, actions, className = '', tone = 'brand' }) {
  const tones = {
    brand: 'bg-brand-50 text-brand-600 ring-brand-100',
    navy: 'bg-navy-900 text-white ring-navy-900',
    amber: 'bg-amber-50 text-amber-600 ring-amber-100',
    rose: 'bg-rose-50 text-rose-600 ring-rose-100',
    emerald: 'bg-emerald-50 text-emerald-600 ring-emerald-100',
    violet: 'bg-violet-50 text-violet-600 ring-violet-100',
  };
  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-5 ${className}`}>
      <div className="flex min-w-0 items-center gap-3">
        {Icon && (
          <span className={`flex size-9 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset ${tones[tone] ?? tones.brand}`}>
            <Icon className="size-[18px]" />
          </span>
        )}
        <div className="min-w-0">
          <h2 className="truncate text-[15px] font-bold tracking-tight text-navy-950">{title}</h2>
          {subtitle && <p className="mt-0.5 truncate text-xs text-slate-500">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
