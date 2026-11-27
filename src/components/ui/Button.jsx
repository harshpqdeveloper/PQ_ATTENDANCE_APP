import { forwardRef } from 'react';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';

const VARIANTS = {
  primary:
    'bg-linear-to-b from-navy-800 to-navy-950 text-white shadow-[0_1px_0_rgb(255_255_255/0.12)_inset,0_8px_20px_-8px_rgb(8_18_43/0.6)] hover:from-navy-700 hover:to-navy-900 active:scale-[0.98] disabled:from-navy-300 disabled:to-navy-300 disabled:shadow-none',
  accent:
    'bg-linear-to-b from-brand-500 to-brand-600 text-white shadow-[0_1px_0_rgb(255_255_255/0.2)_inset,0_8px_20px_-8px_rgb(37_99_235/0.7)] hover:from-brand-500 hover:to-brand-700 active:scale-[0.98] disabled:from-brand-300 disabled:to-brand-300 disabled:shadow-none',
  secondary:
    'bg-white text-navy-900 shadow-soft ring-1 ring-inset ring-slate-200 hover:bg-slate-50 hover:ring-slate-300 active:scale-[0.98] disabled:text-slate-400',
  soft: 'bg-brand-50 text-brand-700 hover:bg-brand-100 active:scale-[0.98] disabled:text-slate-400',
  danger:
    'bg-linear-to-b from-rose-500 to-rose-600 text-white shadow-[0_8px_20px_-8px_rgb(225_29_72/0.6)] hover:to-rose-700 active:scale-[0.98] disabled:from-rose-300 disabled:to-rose-300 disabled:shadow-none',
  success:
    'bg-linear-to-b from-emerald-500 to-emerald-600 text-white shadow-[0_8px_20px_-8px_rgb(5_150_105/0.6)] hover:to-emerald-700 active:scale-[0.98] disabled:from-emerald-300 disabled:to-emerald-300 disabled:shadow-none',
  ghost: 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:text-slate-300',
  glass: 'bg-white/10 text-white ring-1 ring-inset ring-white/15 backdrop-blur hover:bg-white/15 disabled:opacity-50',
};

const SIZES = {
  xs: 'h-8 gap-1.5 rounded-lg px-2.5 text-xs',
  sm: 'h-9 gap-1.5 rounded-xl px-3.5 text-sm',
  md: 'h-11 gap-2 rounded-xl px-4.5 text-sm sm:h-10',
  lg: 'h-12 gap-2 rounded-2xl px-6 text-[15px]',
  icon: 'size-10 rounded-xl sm:size-9',
};

export function buttonClasses(variant = 'primary', size = 'md', className = '') {
  return `inline-flex shrink-0 items-center justify-center font-semibold whitespace-nowrap transition-all duration-150 select-none disabled:cursor-not-allowed ${VARIANTS[variant]} ${SIZES[size]} ${className}`;
}

export const Button = forwardRef(function Button(
  { variant = 'primary', size = 'md', loading = false, icon: Icon, iconRight: IconRight, className = '', children, disabled, type = 'button', ...props },
  ref,
) {
  const iconSize = size === 'lg' ? 'size-5' : 'size-4';
  return (
    <button ref={ref} type={type} disabled={disabled || loading} className={buttonClasses(variant, size, className)} {...props}>
      {loading ? <Loader2 className={`${iconSize} animate-spin`} /> : Icon ? <Icon className={iconSize} /> : null}
      {children}
      {!loading && IconRight ? <IconRight className={iconSize} /> : null}
    </button>
  );
});

/** A router link styled as a button (valid HTML: no <button> inside <a>). */
export function LinkButton({ to, variant = 'primary', size = 'md', icon: Icon, iconRight: IconRight, className = '', children, ...props }) {
  const iconSize = size === 'lg' ? 'size-5' : 'size-4';
  return (
    <Link to={to} className={buttonClasses(variant, size, className)} {...props}>
      {Icon && <Icon className={iconSize} />}
      {children}
      {IconRight && <IconRight className={iconSize} />}
    </Link>
  );
}

/** Compact square icon button with an accessible label. */
export function IconButton({ icon: Icon, label, tone = 'default', className = '', ...props }) {
  const tones = {
    default: 'text-slate-500 hover:bg-slate-100 hover:text-navy-900',
    danger: 'text-rose-500 hover:bg-rose-50 hover:text-rose-600',
    success: 'text-emerald-600 hover:bg-emerald-50 hover:text-emerald-700',
    brand: 'text-brand-600 hover:bg-brand-50 hover:text-brand-700',
  };
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`inline-flex size-9 items-center justify-center rounded-xl transition disabled:opacity-40 ${tones[tone]} ${className}`}
      {...props}
    >
      <Icon className="size-[18px]" />
    </button>
  );
}
