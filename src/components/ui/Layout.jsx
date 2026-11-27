export function PageHeader({ title, subtitle, actions, eyebrow }) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow && <p className="mb-1 text-xs font-semibold tracking-wider text-brand-600 uppercase">{eyebrow}</p>}
        <h1 className="text-2xl font-bold tracking-tight text-navy-950 sm:text-[26px]">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

const STAT_TONES = {
  navy: { icon: 'bg-navy-900 text-white', accent: 'from-navy-50' },
  blue: { icon: 'bg-brand-100 text-brand-700', accent: 'from-brand-50' },
  green: { icon: 'bg-emerald-100 text-emerald-700', accent: 'from-emerald-50' },
  amber: { icon: 'bg-amber-100 text-amber-700', accent: 'from-amber-50' },
  red: { icon: 'bg-rose-100 text-rose-700', accent: 'from-rose-50' },
  violet: { icon: 'bg-violet-100 text-violet-700', accent: 'from-violet-50' },
};

export function StatCard({ label, value, hint, icon: Icon, tone = 'blue', onClick, active = false }) {
  const t = STAT_TONES[tone] ?? STAT_TONES.blue;
  const Comp = onClick ? 'button' : 'div';
  return (
    <Comp
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`group relative overflow-hidden rounded-2xl border bg-white p-4 text-left shadow-card transition sm:p-5 ${
        active ? 'border-brand-400 ring-4 ring-brand-100' : 'border-slate-200/80'
      } ${onClick ? 'cursor-pointer hover:-translate-y-0.5 hover:border-brand-300' : ''}`}
    >
      <div className={`pointer-events-none absolute inset-0 bg-linear-to-br ${t.accent} to-transparent to-60% opacity-60`} />
      <div className="relative flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">{label}</p>
          <p className="mt-2 text-xl font-bold tracking-tight whitespace-nowrap text-navy-950 tabular-nums sm:text-2xl lg:text-[28px]">{value}</p>
          {hint && <p className="mt-1 truncate text-xs text-slate-500">{hint}</p>}
        </div>
        {Icon && (
          <span className={`flex size-8 shrink-0 items-center justify-center rounded-xl sm:size-10 ${t.icon}`}>
            <Icon className="size-4 sm:size-5" />
          </span>
        )}
      </div>
    </Comp>
  );
}

export function SegmentedControl({ value, onChange, options, className = '', size = 'md' }) {
  return (
    <div className={`inline-flex rounded-xl bg-slate-100 p-1 ${className}`} role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-lg font-medium whitespace-nowrap transition ${size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3.5 py-1.5 text-sm'} ${
            value === o.value ? 'bg-white text-navy-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'
          }`}
        >
          {o.label}
          {o.count !== undefined && (
            <span className={`ml-1.5 rounded-md px-1.5 py-px text-[11px] tabular-nums ${value === o.value ? 'bg-brand-100 text-brand-700' : 'bg-slate-200 text-slate-500'}`}>
              {o.count}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

export function TableWrap({ children, className = '' }) {
  return <div className={`scrollbar-thin overflow-x-auto ${className}`}>{children}</div>;
}

export function Avatar({ name, size = 'md' }) {
  const initials = String(name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');
  const sizes = { sm: 'size-8 text-xs', md: 'size-9 text-sm', lg: 'size-12 text-base' };
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-full bg-linear-to-br from-brand-100 to-brand-200 font-semibold text-navy-800 ${sizes[size]}`}>
      {initials || '?'}
    </span>
  );
}

export function EmployeeCell({ employee }) {
  if (!employee) return <span className="text-slate-400">Unknown</span>;
  return (
    <div className="flex items-center gap-3">
      <Avatar name={employee.full_name} size="sm" />
      <div className="min-w-0">
        <p className="truncate font-medium text-slate-900">{employee.full_name}</p>
        <p className="font-mono text-xs text-slate-500">{employee.employee_code}</p>
      </div>
    </div>
  );
}
