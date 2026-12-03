import { useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, BadgeCheck, Clock3, Fingerprint, Lock, MapPin, ShieldCheck } from 'lucide-react';
import { Logo } from '../../components/Logo';
import { APP_NAME, OFFICE_ADDRESS } from '../../lib/config';

const FEATURES = [
  { icon: MapPin, text: '100 m office geofence' },
  { icon: ShieldCheck, text: 'Verified on the server' },
  { icon: Clock3, text: 'Accurate IST timestamps' },
];

/** Illustrative product preview shown on the brand panel (not live data). */
function PreviewCard() {
  return (
    <div className="relative w-full max-w-[380px] animate-float">
      <div className="absolute -inset-6 rounded-[36px] bg-brand-500/15 blur-3xl" />
      <div className="glass relative overflow-hidden rounded-3xl p-5 shadow-glow">
        <div className="flex items-center justify-between">
          <p className="text-xs font-semibold tracking-wide text-slate-400 uppercase">Today</p>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-400/25">
            <span className="size-1.5 rounded-full bg-emerald-400" /> Inside office zone
          </span>
        </div>
        <div className="mt-4 flex items-center gap-4">
          <span className="relative flex size-16 shrink-0 items-center justify-center rounded-full bg-linear-to-br from-emerald-400 to-emerald-600 shadow-[0_10px_30px_-8px_rgb(16_185_129/0.7)]">
            <span className="absolute inset-0 animate-pulse-ring rounded-full bg-emerald-400/50" />
            <Fingerprint className="relative size-8 text-white" />
          </span>
          <div>
            <p className="font-display text-2xl font-extrabold text-white tabular-nums">09:42 AM</p>
            <p className="text-sm text-slate-400">Punch in recorded</p>
          </div>
        </div>
        <div className="mt-5 grid grid-cols-3 gap-2 text-center">
          {[
            ['Distance', '24 m'],
            ['Accuracy', '±8 m'],
            ['Status', 'On time'],
          ].map(([k, v]) => (
            <div key={k} className="rounded-2xl bg-white/[0.04] px-2 py-2.5 ring-1 ring-white/10">
              <p className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">{k}</p>
              <p className="mt-0.5 text-sm font-bold text-white">{v}</p>
            </div>
          ))}
        </div>
        <p className="mt-4 flex items-center gap-1.5 text-[11px] text-slate-400">
          <BadgeCheck className="size-3.5 text-brand-400" /> Location & time verified by server
        </p>
      </div>
    </div>
  );
}

/**
 * The admin login is not linked anywhere on the employee screen.
 * Double-click (or double-tap) the lock icon in the footer to open it.
 * This only hides the entry point; access is still enforced by the admin
 * password and the server-side admin check.
 */
function useHiddenAdminEntry(enabled) {
  const navigate = useNavigate();
  const lastTap = useRef(0);
  return () => {
    if (!enabled) return;
    const now = Date.now();
    if (now - lastTap.current < 450) {
      lastTap.current = 0;
      navigate('/admin/login');
    } else {
      lastTap.current = now;
    }
  };
}

export function AuthLayout({ portal = 'employee', title, subtitle, children, footer }) {
  const onLockTap = useHiddenAdminEntry(portal === 'employee');
  return (
    <div className="auth-dark min-h-dvh bg-navy-950 lg:grid lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      {/* ── Brand panel (desktop) ─────────────────────────────────────── */}
      <aside className="bg-hero relative hidden overflow-hidden border-r border-white/[0.06] lg:flex lg:flex-col">
        <div className="bg-circuit pointer-events-none absolute inset-0 opacity-25 [mask-image:radial-gradient(ellipse_at_75%_35%,black_15%,transparent_70%)]" />
        <div className="pointer-events-none absolute top-1/2 -right-40 size-[34rem] -translate-y-1/2 rounded-full border border-white/[0.06]" />
        <div className="pointer-events-none absolute top-1/2 -right-16 size-[22rem] -translate-y-1/2 rounded-full border border-brand-400/15" />

        <div className="relative z-10 flex flex-1 flex-col justify-between gap-10 p-12 xl:p-16">
          <Logo light size="lg" />
          <div className="flex flex-col gap-10">
            <div className="max-w-xl">
              <p className="mb-5 inline-flex items-center gap-2 rounded-full bg-brand-400/10 px-3 py-1 text-xs font-semibold text-brand-300 ring-1 ring-brand-400/20">
                <span className="size-1.5 rounded-full bg-brand-400" /> GPS-verified attendance
              </p>
              <h1 className="text-[44px] leading-[0.95] font-black tracking-[-0.02em] text-white uppercase xl:text-[56px]">
                Every punch.
                <br />
                <span className="text-brand-500">Verified on location.</span>
              </h1>
              <p className="mt-6 text-base leading-relaxed text-slate-400">
                <span className="font-semibold text-white">Smart, GPS-verified attendance for your whole team.</span>
                <br />
                Simple for employees, powerful for administrators.
              </p>
              <ul className="mt-8 flex flex-wrap gap-2.5">
                {FEATURES.map(({ icon: Icon, text }) => (
                  <li key={text} className="inline-flex items-center gap-2 rounded-full bg-white/[0.05] px-3.5 py-2 text-[13px] font-medium text-slate-200 ring-1 ring-white/10">
                    <Icon className="size-4 text-brand-400" /> {text}
                  </li>
                ))}
              </ul>
            </div>
            <div className="hidden [@media(min-height:980px)]:xl:block">
              <PreviewCard />
            </div>
          </div>
          <p className="flex items-center gap-2 text-xs text-slate-500">
            <MapPin className="size-3.5 text-brand-500" /> {OFFICE_ADDRESS}
          </p>
        </div>
      </aside>

      {/* ── Form side ─────────────────────────────────────────────────── */}
      <main className="relative flex min-h-dvh flex-col bg-navy-950">
        {/* Mobile hero */}
        <div className="bg-hero relative overflow-hidden px-6 pt-[max(2rem,env(safe-area-inset-top))] pb-16 lg:hidden">
          <div className="bg-circuit pointer-events-none absolute inset-0 opacity-25 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
          <div className="pointer-events-none absolute -top-10 -right-16 size-56 rounded-full border border-white/10" />
          <div className="pointer-events-none absolute top-6 -right-4 size-28 rounded-full border border-brand-400/20" />
          <div className="relative">
            <Logo light />
            <h1 className="mt-7 text-[32px] leading-[0.95] font-black tracking-[-0.02em] text-white uppercase">
              Every punch.
              <br />
              <span className="text-brand-500">Verified on location.</span>
            </h1>
          </div>
        </div>

        <div className="relative -mt-8 flex flex-1 flex-col rounded-t-[28px] border-t border-white/10 bg-navy-950 px-6 pt-7 pb-6 lg:mt-0 lg:items-center lg:justify-center lg:rounded-none lg:border-t-0 lg:px-12">
          <div className="mx-auto w-full max-w-[400px]">
            {portal === 'admin' && (
              <Link to="/login" className="mb-6 inline-flex items-center gap-1.5 text-[13px] font-semibold text-slate-400 transition hover:text-white">
                <ArrowLeft className="size-4" /> Employee login
              </Link>
            )}
            <h2 className="text-[26px] font-extrabold tracking-tight text-white sm:text-[30px]">{title}</h2>
            {subtitle && <p className="mt-1.5 text-sm leading-relaxed text-slate-400">{subtitle}</p>}
            <div className="mt-7">{children}</div>
            {footer && <div className="mt-7 border-t border-white/10 pt-5">{footer}</div>}
          </div>
        </div>

        <p className="flex items-center justify-center gap-1.5 px-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-center text-xs text-slate-500">
          {/* Hidden admin entry: double-click / double-tap the lock (enlarged hit area, no visual change). */}
          <span onClick={onLockTap} className="-m-2 inline-flex cursor-default p-2 select-none [touch-action:manipulation]">
            <Lock className="size-3" />
          </span>
          Secured connection · © {new Date().getFullYear()} {APP_NAME}
        </p>
      </main>
    </div>
  );
}
