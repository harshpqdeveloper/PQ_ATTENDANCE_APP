export function PageHeader({ title, subtitle, actions, eyebrow }) {
  return (
    <div className="mb-5 flex flex-col gap-4 sm:mb-7 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        {eyebrow && <p className="mb-1.5 text-[11px] font-bold tracking-[0.12em] text-brand-600 uppercase">{eyebrow}</p>}
        <h1 className="text-[26px] leading-tight font-extrabold tracking-tight text-navy-950 sm:text-[30px]">{title}</h1>
        {subtitle && <p className="mt-1.5 max-w-2xl text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">{actions}</div>}
    </div>
  );
}

const STAT_TONES = {
  navy: 'bg-navy-900 text-white ring-navy-900',
  blue: 'bg-brand-50 text-brand-600 ring-brand-100',
  green: 'bg-emerald-50 text-emerald-600 ring-emerald-100',
  amber: 'bg-amber-50 text-amber-600 ring-amber-100',
  red: 'bg-rose-50 text-rose-600 ring-rose-100',
  violet: 'bg-violet-50 text-violet-600 ring-violet-100',
  sky: 'bg-blue-50 text-blue-600 ring-blue-100',
  slate: 'bg-slate-100 text-slate-500 ring-slate-200',
};

export function StatCard({ label, value, hint, icon: Icon, tone = 'blue', onClick, active = false, wrapLabel = false }) {
  const Comp = onClick ? 'button' : 'div';
  return (
    <Comp
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`group relative flex min-w-0 flex-col rounded-2xl border bg-white p-4 text-left shadow-card transition sm:p-5 ${
        active ? 'border-brand-300 ring-4 ring-brand-500/10' : 'border-slate-200/70'
      } ${onClick ? 'cursor-pointer hover:-translate-y-0.5 hover:shadow-lift' : ''}`}
    >
      <div className="flex items-center justify-between gap-2">
        <p className={`text-[12px] font-semibold text-slate-500 ${wrapLabel ? 'line-clamp-2 leading-snug' : 'truncate'}`}>{label}</p>
        {Icon && (
          <span className={`flex size-8 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset sm:size-9 ${STAT_TONES[tone] ?? STAT_TONES.blue}`}>
            <Icon className="size-4 sm:size-[18px]" />
          </span>
        )}
      </div>
      <p className="mt-2 font-display text-[26px] leading-none font-extrabold tracking-tight whitespace-nowrap text-navy-950 tabular-nums sm:mt-3 sm:text-[30px]">
        {value}
      </p>
      {hint && <p className="mt-2 truncate text-xs text-slate-500">{hint}</p>}
    </Comp>
  );
}

export function SegmentedControl({ value, onChange, options, className = '', size = 'md', full = false }) {
  return (
    <div className={`no-scrollbar max-w-full overflow-x-auto ${full ? 'w-full' : ''} ${className}`}>
      <div className={`inline-flex min-w-full rounded-xl bg-slate-100/90 p-1 ${full ? 'w-full' : ''}`} role="tablist">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="tab"
            aria-selected={value === o.value}
            onClick={() => onChange(o.value)}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg font-semibold whitespace-nowrap transition ${size === 'sm' ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-[13px]'} ${
              value === o.value ? 'bg-white text-navy-950 shadow-soft ring-1 ring-slate-200/60' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            {o.label}
            {o.count !== undefined && (
              <span className={`rounded-md px-1.5 py-px text-[11px] tabular-nums ${value === o.value ? 'bg-brand-50 text-brand-700' : 'bg-slate-200/80 text-slate-500'}`}>
                {o.count}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

export function TableWrap({ children, className = '' }) {
  return <div className={`scrollbar-thin overflow-x-auto ${className}`}>{children}</div>;
}

// On-brand mix: company teal leads, with a few neighbours so people stay distinguishable.
const AVATAR_GRADIENTS = [
  'from-brand-400 to-brand-700',
  'from-emerald-400 to-teal-700',
  'from-cyan-400 to-brand-600',
  'from-slate-500 to-navy-800',
  'from-amber-400 to-orange-600',
  'from-teal-500 to-navy-700',
];

export function Avatar({ name, size = 'md', className = '' }) {
  const text = String(name || '?');
  const initials = text
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');
  let hash = 0;
  for (const ch of text) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const sizes = { xs: 'size-7 text-[10px]', sm: 'size-9 text-xs', md: 'size-10 text-sm', lg: 'size-12 text-base', xl: 'size-16 text-xl' };
  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-full bg-linear-to-br font-bold text-white shadow-soft ring-2 ring-white ${AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length]} ${sizes[size]} ${className}`}
    >
      {initials || '?'}
    </span>
  );
}

export function EmployeeCell({ employee, size = 'sm' }) {
  if (!employee) return <span className="text-slate-400">Unknown</span>;
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar name={employee.full_name} size={size} />
      <div className="min-w-0">
        <p className="truncate font-semibold text-slate-900">{employee.full_name}</p>
        <p className="font-mono text-[11px] tracking-wide text-slate-500">{employee.employee_code}</p>
      </div>
    </div>
  );
}

/** Small label/value pair used inside mobile cards. */
export function Meta({ label, children, className = '' }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <p className="text-[10px] font-semibold tracking-[0.08em] text-slate-400 uppercase">{label}</p>
      <div className="mt-0.5 truncate text-sm font-semibold text-slate-800 tabular-nums">{children}</div>
    </div>
  );
}

/** Wrapper for a list rendered as cards on phones. */
export function MobileList({ children, className = '' }) {
  return <ul className={`divide-y divide-slate-100 md:hidden ${className}`}>{children}</ul>;
}
