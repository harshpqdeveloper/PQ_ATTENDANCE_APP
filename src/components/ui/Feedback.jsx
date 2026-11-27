import { AlertTriangle, Inbox, Loader2, RefreshCw } from 'lucide-react';
import { Button } from './Button';
import { LogoMark } from '../Logo';
import { errorMessage } from '../../lib/errors';

export function Spinner({ className = 'size-5' }) {
  return <Loader2 className={`animate-spin text-brand-500 ${className}`} aria-hidden="true" />;
}

/** Skeleton placeholder shown while a page loads. */
export function PageLoader({ label = 'Loading…' }) {
  return (
    <div className="space-y-5" role="status" aria-label={label}>
      <div className="space-y-2">
        <div className="skeleton h-4 w-32" />
        <div className="skeleton h-8 w-64" />
      </div>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton h-28 rounded-2xl" />
        ))}
      </div>
      <div className="skeleton h-72 rounded-2xl" />
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function InlineLoader({ label = 'Loading…' }) {
  return (
    <div className="flex items-center justify-center gap-3 py-16 text-sm text-slate-500" role="status">
      <Spinner />
      {label}
    </div>
  );
}

export function FullScreenLoader() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-canvas" role="status" aria-label="Loading">
      <div className="flex flex-col items-center gap-5">
        <div className="relative">
          <span className="absolute inset-0 animate-pulse-ring rounded-[22px] bg-brand-400/40" />
          <LogoMark className="relative size-16 drop-shadow-xl" />
        </div>
        <div className="text-center">
          <p className="font-display text-sm font-bold tracking-[0.14em] text-navy-950">PQ ATTENDANCE</p>
          <p className="mt-1 text-xs text-slate-500">Preparing your workspace…</p>
        </div>
      </div>
    </div>
  );
}

export function EmptyState({ icon: Icon = Inbox, title, description, action, className = '' }) {
  return (
    <div className={`flex flex-col items-center justify-center px-6 py-14 text-center ${className}`}>
      <span className="relative mb-4 flex size-14 items-center justify-center">
        <span className="absolute inset-0 rotate-6 rounded-2xl bg-brand-100/70" />
        <span className="relative flex size-14 items-center justify-center rounded-2xl bg-white text-brand-600 shadow-card ring-1 ring-slate-200/70">
          <Icon className="size-6" />
        </span>
      </span>
      <p className="font-display text-[15px] font-bold text-navy-950">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-slate-500">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, className = '' }) {
  return (
    <div className={`flex flex-col items-center justify-center px-6 py-14 text-center ${className}`} role="alert">
      <span className="mb-4 flex size-14 items-center justify-center rounded-2xl bg-rose-50 text-rose-600 ring-1 ring-rose-100">
        <AlertTriangle className="size-6" />
      </span>
      <p className="font-display text-[15px] font-bold text-navy-950">Could not load data</p>
      <p className="mt-1 max-w-md text-sm text-slate-500">{errorMessage(error)}</p>
      {onRetry && (
        <Button variant="secondary" size="sm" icon={RefreshCw} onClick={onRetry} className="mt-5">
          Try again
        </Button>
      )}
    </div>
  );
}

export function Alert({ tone = 'info', icon: Icon, title, children, className = '' }) {
  const tones = {
    info: 'bg-brand-50/80 text-navy-800 ring-brand-200/70 [&_svg]:text-brand-600',
    success: 'bg-emerald-50/80 text-emerald-900 ring-emerald-200/70 [&_svg]:text-emerald-600',
    warning: 'bg-amber-50/80 text-amber-900 ring-amber-200/80 [&_svg]:text-amber-600',
    error: 'bg-rose-50/80 text-rose-900 ring-rose-200/70 [&_svg]:text-rose-600',
  };
  return (
    <div className={`flex gap-3 rounded-2xl px-4 py-3 text-sm ring-1 ring-inset ${tones[tone]} ${className}`} role={tone === 'error' ? 'alert' : undefined}>
      {Icon && <Icon className="mt-0.5 size-[18px] shrink-0" />}
      <div className="min-w-0">
        {title && <p className="font-semibold">{title}</p>}
        <div className={title ? 'mt-0.5 opacity-90' : ''}>{children}</div>
      </div>
    </div>
  );
}
