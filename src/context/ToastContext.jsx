import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

const ToastContext = createContext(null);

const STYLES = {
  success: { icon: CheckCircle2, ring: 'ring-emerald-200', iconCls: 'text-emerald-600', bar: 'bg-emerald-500' },
  error: { icon: XCircle, ring: 'ring-rose-200', iconCls: 'text-rose-600', bar: 'bg-rose-500' },
  warning: { icon: AlertTriangle, ring: 'ring-amber-200', iconCls: 'text-amber-600', bar: 'bg-amber-500' },
  info: { icon: Info, ring: 'ring-brand-200', iconCls: 'text-brand-600', bar: 'bg-brand-500' },
};

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const idRef = useRef(0);

  const dismiss = useCallback((id) => setToasts((list) => list.filter((t) => t.id !== id)), []);

  const push = useCallback((type, message, { title, duration } = {}) => {
    idRef.current += 1;
    const id = idRef.current;
    setToasts((list) => [...list.slice(-3), { id, type, title, message }]);
    const ms = duration ?? (type === 'error' ? 7000 : 4500);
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
        className="pointer-events-none fixed inset-x-0 top-0 z-[100] flex flex-col items-center gap-2 p-3 sm:items-end sm:p-5"
      >
        {toasts.map((t) => {
          const s = STYLES[t.type] ?? STYLES.info;
          const Icon = s.icon;
          return (
            <div
              key={t.id}
              role={t.type === 'error' ? 'alert' : 'status'}
              className={`pointer-events-auto relative w-full max-w-sm overflow-hidden rounded-2xl bg-white shadow-elevated ring-1 ${s.ring} animate-toast-in`}
            >
              <span className={`absolute inset-y-0 left-0 w-1 ${s.bar}`} />
              <div className="flex items-start gap-3 py-3.5 pr-3 pl-4">
                <Icon className={`mt-0.5 size-5 shrink-0 ${s.iconCls}`} />
                <div className="min-w-0 flex-1">
                  {t.title && <p className="text-sm font-semibold text-slate-900">{t.title}</p>}
                  <p className="text-sm leading-snug text-slate-600">{t.message}</p>
                </div>
                <button
                  type="button"
                  onClick={() => dismiss(t.id)}
                  className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
                  aria-label="Dismiss notification"
                >
                  <X className="size-4" />
                </button>
              </div>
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
