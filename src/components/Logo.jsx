import { useId } from 'react';

export function LogoMark({ className = 'size-10' }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3b82f6" />
          <stop offset="0.55" stopColor="#1a3673" />
          <stop offset="1" stopColor="#08122b" />
        </linearGradient>
        <linearGradient id={`${id}-pin`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#bfdbfe" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="18" fill={`url(#${id}-bg)`} />
      <rect x="0.75" y="0.75" width="62.5" height="62.5" rx="17.25" fill="none" stroke="white" strokeOpacity="0.14" strokeWidth="1.5" />
      <circle cx="32" cy="45" r="11" fill="none" stroke="#93c5fd" strokeOpacity="0.45" strokeWidth="2" />
      <path
        d="M32 12c-7.7 0-14 6.1-14 13.7C18 35.6 32 48 32 48s14-12.4 14-22.3C46 18.1 39.7 12 32 12z"
        fill={`url(#${id}-pin)`}
      />
      <path d="M26 26.2l4.2 4.2 7.8-8" fill="none" stroke="#1d4ed8" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Logo({ light = false, subtitle = true, size = 'md' }) {
  return (
    <div className="flex items-center gap-3">
      <LogoMark className={`${size === 'sm' ? 'size-9' : 'size-10'} shrink-0 drop-shadow-md`} />
      <div className="leading-tight">
        <p className={`font-display text-[15px] font-extrabold tracking-[0.1em] ${light ? 'text-white' : 'text-navy-950'}`}>
          PQ <span className={light ? 'text-brand-300' : 'text-brand-600'}>ATTENDANCE</span>
        </p>
        {subtitle && (
          <p className={`mt-0.5 text-[11px] font-medium ${light ? 'text-navy-200' : 'text-slate-500'}`}>Employee Attendance System</p>
        )}
      </div>
    </div>
  );
}
