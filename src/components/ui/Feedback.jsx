import { AlertTriangle, Inbox, Loader2, RefreshCw } from 'lucide-react';
import { Button } from './Button';
import { errorMessage } from '../../lib/errors';

export function Spinner({ className = 'size-5' }) {
  return <Loader2 className={`animate-spin text-brand-500 ${className}`} aria-hidden="true" />;
}

export function PageLoader({ label = 'Loading…' }) {
  return (
    <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-sm text-slate-500" role="status">
      <Spinner className="size-7" />
      {label}
    </div>
  );
}

export function FullScreenLoader() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-white" role="status" aria-label="Loading">
      <div className="flex flex-col items-center gap-4">
        <div className="relative flex size-14 items-center justify-center rounded-2xl bg-navy-900 shadow-elevated">
          <span className="absolute inset-0 animate-ping-slow rounded-2xl bg-brand-400/30" />
          <span className="text-lg font-bold tracking-tight text-white">PQ</span>
        </div>
        <p className="text-sm font-medium text-slate-500">Loading PQ ATTENDANCE…</p>
      </div>
    </div>
  );
}

export function EmptyState({ icon: Icon = Inbox, title, description, action, className = '' }) {
  return (
    <div className={`flex flex-col items-center justify-center px-6 py-12 text-center ${className}`}>
      <span className="mb-3 flex size-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-600">
        <Icon className="size-6" />
      </span>
      <p className="text-sm font-semibold text-slate-800">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-slate-500">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, className = '' }) {
  return (
    <div className={`flex flex-col items-center justify-center px-6 py-12 text-center ${className}`} role="alert">
      <span className="mb-3 flex size-12 items-center justify-center rounded-2xl bg-rose-50 text-rose-600">
        <AlertTriangle className="size-6" />
      </span>
      <p className="text-sm font-semibold text-slate-800">Could not load data</p>
      <p className="mt-1 max-w-md text-sm text-slate-500">{errorMessage(error)}</p>
      {onRetry && (
        <Button variant="secondary" size="sm" icon={RefreshCw} onClick={onRetry} className="mt-4">
          Try again
        </Button>
      )}
    </div>
  );
}

export function Alert({ tone = 'info', icon: Icon, title, children, className = '' }) {
  const tones = {
    info: 'bg-brand-50 text-navy-800 ring-brand-200',
    success: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
    warning: 'bg-amber-50 text-amber-900 ring-amber-200',
    error: 'bg-rose-50 text-rose-800 ring-rose-200',
  };
  return (
    <div className={`flex gap-3 rounded-2xl px-4 py-3 text-sm ring-1 ring-inset ${tones[tone]} ${className}`} role={tone === 'error' ? 'alert' : undefined}>
      {Icon && <Icon className="mt-0.5 size-4 shrink-0" />}
      <div className="min-w-0">
        {title && <p className="font-semibold">{title}</p>}
        <div className={title ? 'mt-0.5 opacity-90' : ''}>{children}</div>
      </div>
    </div>
  );
}
