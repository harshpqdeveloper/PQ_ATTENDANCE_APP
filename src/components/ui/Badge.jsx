const TONES = {
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-600/15',
  red: 'bg-rose-50 text-rose-700 ring-rose-600/15',
  amber: 'bg-amber-50 text-amber-700 ring-amber-600/20',
  blue: 'bg-brand-50 text-brand-700 ring-brand-600/20',
  navy: 'bg-navy-900 text-white ring-navy-900',
  violet: 'bg-violet-50 text-violet-700 ring-violet-600/15',
  slate: 'bg-slate-100 text-slate-600 ring-slate-500/15',
  glass: 'bg-white/10 text-white ring-white/20 backdrop-blur',
  none: 'bg-transparent text-slate-400 ring-transparent',
};

const DOTS = {
  green: 'bg-emerald-500',
  red: 'bg-rose-500',
  amber: 'bg-amber-500',
  blue: 'bg-brand-500',
  navy: 'bg-brand-300',
  violet: 'bg-violet-500',
  slate: 'bg-slate-400',
  glass: 'bg-emerald-400',
  none: 'bg-slate-300',
};

export function Badge({ tone = 'slate', dot = false, pulse = false, className = '', children }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] leading-none font-semibold whitespace-nowrap ring-1 ring-inset ${TONES[tone] ?? TONES.slate} ${className}`}
    >
      {dot && (
        <span className="relative flex size-1.5">
          {pulse && <span className={`absolute inline-flex size-full animate-ping rounded-full opacity-75 ${DOTS[tone]}`} />}
          <span className={`relative inline-flex size-1.5 rounded-full ${DOTS[tone]}`} />
        </span>
      )}
      {children}
    </span>
  );
}
