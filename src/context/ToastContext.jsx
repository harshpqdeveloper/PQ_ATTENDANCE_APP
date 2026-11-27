import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

const ToastContext = createContext(null);

const STYLES = {
  success: { icon: CheckCircle2, iconWrap: 'bg-emerald-50 text-emerald-600 ring-emerald-100', bar: 'bg-emerald-500' },
  error: { icon: XCircle, iconWrap: 'bg-rose-50 text-rose-600 ring-rose-100', bar: 'bg-rose-500' },
  warning: { icon: AlertTriangle, iconWrap: 'bg-amber-50 text-amber-600 ring-amber-100', bar: 'bg-amber-500' },
  info: { icon: Info, iconWrap: 'bg-brand-50 text-brand-600 ring-brand-100', bar: 'bg-brand-500' },
};

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const idRef = useRef(0);

  const dismiss = useCallback((id) => setToasts((list) => list.filter((t) => t.id !== id)), []);

  const push = useCallback((type, message, { title, duration } = {}) => {
    idRef.current += 1;
    const id = idRef.current;
    const ms = duration ?? (type === 'error' ? 7000 : 4500);
    setToasts((list) => [...list.slice(-2), { id, type, title, message, ms }]);
    if (ms > 0) setTimeout(() => dismiss(id), ms);
    return id;
  }, [dismiss]);

  const api = useMemo(() => ({
    success: (m, o) => push('success', m, o),
    error: (m, o) => push('error', m, o),
    warning: (m, o) => push('warning', m, o),
    info: (m, o) => push('info', m, o),
    dismiss,
  }), [push, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 top-0 z-[100] flex flex-col items-center gap-2.5 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:items-end sm:px-6 sm:pt-6"
      >
        {toasts.map((t) => {
          const s = STYLES[t.type] ?? STYLES.info;
          const Icon = s.icon;
          return (
            <div
              key={t.id}
              role={t.type === 'error' ? 'alert' : 'status'}
              className="pointer-events-auto relative w-full max-w-[400px] overflow-hidden rounded-2xl bg-white/95 shadow-elevated ring-1 ring-slate-200/80 backdrop-blur-xl animate-toast-in"
            >
              <div className="flex items-start gap-3 p-3.5">
                <span className={`flex size-9 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset ${s.iconWrap}`}>
                  <Icon className="size-[18px]" />
                </span>
                <div className="min-w-0 flex-1 pt-0.5">
                  {t.title && <p className="text-sm font-bold text-navy-950">{t.title}</p>}
                  <p className="text-[13px] leading-snug text-slate-600">{t.message}</p>
                </div>
                <button
                  type="button"
                  onClick={() => dismiss(t.id)}
                  className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
                  aria-label="Dismiss notification"
                >
                  <X className="size-4" />
                </button>
              </div>
              {t.ms > 0 && (
                <span
                  className={`absolute bottom-0 left-0 h-0.5 ${s.bar} opacity-70`}
                  style={{ width: '100%', animation: `toast-progress ${t.ms}ms linear forwards` }}
                />
              )}
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>');
  return ctx;
}
