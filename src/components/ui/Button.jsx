import { forwardRef } from 'react';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';

const VARIANTS = {
  primary:
    'bg-navy-900 text-white shadow-sm shadow-navy-900/20 hover:bg-navy-800 active:bg-navy-950 disabled:bg-navy-300',
  accent:
    'bg-brand-500 text-white shadow-sm shadow-brand-500/30 hover:bg-brand-600 active:bg-brand-700 disabled:bg-brand-300',
  secondary:
    'bg-white text-navy-900 ring-1 ring-inset ring-slate-200 hover:bg-slate-50 hover:ring-slate-300 disabled:text-slate-400',
  soft: 'bg-brand-50 text-navy-800 hover:bg-brand-100 disabled:text-slate-400',
  danger: 'bg-rose-600 text-white shadow-sm shadow-rose-600/20 hover:bg-rose-700 disabled:bg-rose-300',
  success: 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/20 hover:bg-emerald-700 disabled:bg-emerald-300',
  ghost: 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:text-slate-300',
};

const SIZES = {
  xs: 'h-7 gap-1 rounded-lg px-2 text-xs',
  sm: 'h-9 gap-1.5 rounded-xl px-3 text-sm',
  md: 'h-10 gap-2 rounded-xl px-4 text-sm',
  lg: 'h-12 gap-2 rounded-2xl px-6 text-base',
  icon: 'size-9 rounded-xl',
};

export function buttonClasses(variant = 'primary', size = 'md', className = '') {
  return `inline-flex shrink-0 items-center justify-center font-semibold whitespace-nowrap transition duration-150 select-none disabled:cursor-not-allowed ${VARIANTS[variant]} ${SIZES[size]} ${className}`;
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
export function LinkButton({ to, variant = 'primary', size = 'md', icon: Icon, className = '', children, ...props }) {
  return (
    <Link to={to} className={buttonClasses(variant, size, className)} {...props}>
      {Icon && <Icon className={size === 'lg' ? 'size-5' : 'size-4'} />}
      {children}
    </Link>
  );
}
