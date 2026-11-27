export function LogoMark({ className = 'size-10' }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="pq-logo-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#2f56a6" />
          <stop offset="1" stopColor="#0d1f45" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="url(#pq-logo-g)" />
      <circle cx="32" cy="28" r="13" fill="none" stroke="#9cc6ff" strokeWidth="4" />
      <circle cx="32" cy="28" r="4.5" fill="#fff" />
      <path d="M32 41 L32 52" stroke="#9cc6ff" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

export function Logo({ light = false, subtitle = true }) {
  return (
    <div className="flex items-center gap-3">
      <LogoMark className="size-10 shrink-0 drop-shadow-sm" />
      <div className="leading-tight">
        <p className={`text-[15px] font-extrabold tracking-[0.08em] ${light ? 'text-white' : 'text-navy-950'}`}>
          PQ <span className={light ? 'text-brand-300' : 'text-brand-600'}>ATTENDANCE</span>
        </p>
        {subtitle && (
          <p className={`text-[11px] font-medium ${light ? 'text-navy-200' : 'text-slate-500'}`}>M. Suresh Jewellery Pvt. Ltd.</p>
        )}
      </div>
    </div>
  );
}
