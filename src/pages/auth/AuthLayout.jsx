import { Link } from 'react-router-dom';
import { BadgeCheck, Clock3, Fingerprint, Lock, MapPin, ShieldCheck } from 'lucide-react';
import { Logo, LogoMark } from '../../components/Logo';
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
      <div className="absolute -inset-6 rounded-[36px] bg-brand-500/20 blur-3xl" />
      <div className="glass relative overflow-hidden rounded-3xl p-5 shadow-glow">
        <div className="flex items-center justify-between">
          <p className="text-xs font-semibold tracking-wide text-navy-200 uppercase">Today</p>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-300/30">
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
            <p className="text-sm text-navy-200">Punch in recorded</p>
          </div>
        </div>
        <div className="mt-5 grid grid-cols-3 gap-2 text-center">
          {[
            ['Distance', '24 m'],
            ['Accuracy', '±8 m'],
            ['Status', 'On time'],
          ].map(([k, v]) => (
            <div key={k} className="rounded-2xl bg-white/[0.06] px-2 py-2.5 ring-1 ring-white/10">
              <p className="text-[10px] font-semibold tracking-wider text-navy-300 uppercase">{k}</p>
              <p className="mt-0.5 text-sm font-bold text-white">{v}</p>
            </div>
          ))}
        </div>
        <p className="mt-4 flex items-center gap-1.5 text-[11px] text-navy-300">
          <BadgeCheck className="size-3.5 text-brand-300" /> Location & time verified by server
        </p>
      </div>
    </div>
  );
}

function PortalSwitch({ portal }) {
  const base = 'flex-1 rounded-lg py-2 text-center text-[13px] font-semibold transition';
  return (
    <div className="flex rounded-xl bg-slate-100/90 p-1" role="tablist" aria-label="Choose portal">
      <Link to="/login" role="tab" aria-selected={portal === 'employee'} className={`${base} ${portal === 'employee' ? 'bg-white text-navy-950 shadow-soft ring-1 ring-slate-200/60' : 'text-slate-500 hover:text-slate-800'}`}>
        Employee
      </Link>
      <Link to="/admin/login" role="tab" aria-selected={portal === 'admin'} className={`${base} ${portal === 'admin' ? 'bg-white text-navy-950 shadow-soft ring-1 ring-slate-200/60' : 'text-slate-500 hover:text-slate-800'}`}>
        Administrator
      </Link>
    </div>
  );
}

export function AuthLayout({ portal = 'employee', title, subtitle, children, footer }) {
  return (
    <div className="min-h-dvh bg-white lg:grid lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      {/* ── Brand panel (desktop) ─────────────────────────────────────── */}
      <aside className="bg-hero relative hidden overflow-hidden lg:flex lg:flex-col">
        <div className="bg-grid pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_at_center,black_30%,transparent_75%)]" />
        <div className="pointer-events-none absolute top-1/2 -right-40 size-[34rem] -translate-y-1/2 rounded-full border border-white/[0.06]" />
        <div className="pointer-events-none absolute top-1/2 -right-16 size-[22rem] -translate-y-1/2 rounded-full border border-white/[0.08]" />

        <div className="relative z-10 flex flex-1 flex-col justify-between gap-10 p-12 xl:p-16">
          <Logo light />
          <div className="flex flex-col gap-10">
            <div className="max-w-xl">
              <p className="mb-4 inline-flex items-center gap-2 rounded-full bg-white/[0.07] px-3 py-1 text-xs font-semibold text-brand-200 ring-1 ring-white/10">
                <span className="size-1.5 rounded-full bg-brand-300" /> GPS-verified attendance
              </p>
              <h1 className="text-[40px] leading-[1.06] font-extrabold tracking-tight text-white xl:text-[48px]">
                Every punch.
                <br />
                <span className="text-gradient">Verified on location.</span>
              </h1>
              <p className="mt-5 text-base leading-relaxed text-navy-200">
                Smart, GPS-verified attendance for your whole team — simple for employees, powerful for administrators.
              </p>
              <ul className="mt-8 flex flex-wrap gap-2.5">
                {FEATURES.map(({ icon: Icon, text }) => (
                  <li key={text} className="glass inline-flex items-center gap-2 rounded-full px-3.5 py-2 text-[13px] font-medium text-white/90">
                    <Icon className="size-4 text-brand-300" /> {text}
                  </li>
                ))}
              </ul>
            </div>
            <div className="hidden [@media(min-height:820px)]:xl:block">
              <PreviewCard />
            </div>
          </div>
          <p className="flex items-center gap-2 text-xs text-navy-300">
            <MapPin className="size-3.5" /> {OFFICE_ADDRESS}
          </p>
        </div>
      </aside>

      {/* ── Form side ─────────────────────────────────────────────────── */}
      <main className="relative flex min-h-dvh flex-col bg-white">
        {/* Mobile hero */}
        <div className="bg-hero relative overflow-hidden px-6 pt-[max(2rem,env(safe-area-inset-top))] pb-16 lg:hidden">
          <div className="bg-grid pointer-events-none absolute inset-0 opacity-60 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
          <div className="pointer-events-none absolute -top-10 -right-16 size-56 rounded-full border border-white/10" />
          <div className="pointer-events-none absolute top-6 -right-4 size-28 rounded-full border border-white/10" />
          <div className="relative">
            <div className="flex items-center gap-3">
              <LogoMark className="size-11 drop-shadow-lg" />
              <div>
                <p className="font-display text-base font-extrabold tracking-[0.1em] text-white">
                  PQ <span className="text-brand-300">ATTENDANCE</span>
                </p>
                <p className="text-[11px] font-medium text-navy-200">Employee Attendance System</p>
              </div>
            </div>
            <h1 className="mt-7 text-[28px] leading-tight font-extrabold tracking-tight text-white">
              Every punch.
              <br />
              <span className="text-gradient">Verified on location.</span>
            </h1>
          </div>
        </div>

        <div className="relative -mt-8 flex flex-1 flex-col rounded-t-[28px] bg-white px-6 pt-7 pb-6 lg:mt-0 lg:items-center lg:justify-center lg:rounded-none lg:px-12">
          <div className="mx-auto w-full max-w-[400px]">
            <PortalSwitch portal={portal} />
            <h2 className="mt-7 text-[26px] font-extrabold tracking-tight text-navy-950 sm:text-[30px]">{title}</h2>
            {subtitle && <p className="mt-1.5 text-sm leading-relaxed text-slate-500">{subtitle}</p>}
            <div className="mt-7">{children}</div>
            {footer && <div className="mt-7 border-t border-slate-100 pt-5">{footer}</div>}
          </div>
        </div>

        <p className="flex items-center justify-center gap-1.5 px-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-center text-xs text-slate-400">
          <Lock className="size-3" /> Secured connection · © {new Date().getFullYear()} {APP_NAME}
        </p>
      </main>
    </div>
  );
}
