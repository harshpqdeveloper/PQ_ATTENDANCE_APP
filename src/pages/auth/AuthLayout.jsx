import { Clock3, Lock, MapPin, ShieldCheck } from 'lucide-react';
import { Logo } from '../../components/Logo';
import { COMPANY_NAME, OFFICE_ADDRESS } from '../../lib/config';

const FEATURES = [
  { icon: MapPin, title: 'GPS-verified attendance', text: 'Punch in and out only within the 100 m office geofence.' },
  { icon: ShieldCheck, title: 'Verified on the server', text: 'Location, accuracy and time are validated server-side.' },
  { icon: Clock3, title: 'Accurate IST records', text: 'Server timestamps in Asia/Kolkata — no device clock tricks.' },
];

export function AuthLayout({ title, subtitle, badge, children, footer }) {
  return (
    <div className="flex min-h-dvh bg-white">
      {/* Brand panel */}
      <div className="relative hidden w-[46%] max-w-2xl overflow-hidden bg-navy-950 lg:flex lg:flex-col">
        <div className="pointer-events-none absolute inset-0">
          <div className="absolute -top-32 -left-24 size-[28rem] rounded-full bg-brand-500/20 blur-3xl" />
          <div className="absolute -right-40 bottom-0 size-[32rem] rounded-full bg-navy-500/30 blur-3xl" />
          <svg className="absolute inset-0 h-full w-full opacity-[0.07]" aria-hidden="true">
            <defs>
              <pattern id="auth-grid" width="32" height="32" patternUnits="userSpaceOnUse">
                <path d="M32 0H0V32" fill="none" stroke="white" strokeWidth="1" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#auth-grid)" />
          </svg>
          {/* Geofence rings */}
          <div className="absolute top-1/2 right-[-6rem] size-[26rem] -translate-y-1/2 rounded-full border border-brand-300/20" />
          <div className="absolute top-1/2 right-[-1rem] size-[16rem] -translate-y-1/2 rounded-full border border-brand-300/25" />
          <div className="absolute top-1/2 right-[4rem] size-[6rem] -translate-y-1/2 rounded-full border border-brand-300/40 bg-brand-400/10" />
        </div>

        <div className="relative flex flex-1 flex-col justify-between p-12 xl:p-14">
          <Logo light />
          <div className="max-w-md">
            <h1 className="text-4xl leading-tight font-bold tracking-tight text-white xl:text-[42px]">
              Attendance you can <span className="text-brand-300">trust</span>.
            </h1>
            <p className="mt-4 text-base leading-relaxed text-navy-200">
              The official attendance system of {COMPANY_NAME}
            </p>
            <ul className="mt-10 space-y-5">
              {FEATURES.map(({ icon: Icon, title, text }) => (
                <li key={title} className="flex gap-4">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-white/10 text-brand-300 ring-1 ring-white/10">
                    <Icon className="size-5" />
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-white">{title}</p>
                    <p className="mt-0.5 text-sm text-navy-300">{text}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
          <p className="flex items-center gap-2 text-xs text-navy-300">
            <MapPin className="size-3.5" /> {OFFICE_ADDRESS}
          </p>
        </div>
      </div>

      {/* Form panel */}
      <div className="flex flex-1 flex-col">
        <div className="flex items-center justify-between px-6 pt-6 lg:hidden">
          <Logo />
        </div>
        <div className="flex flex-1 items-center justify-center px-6 py-10 sm:px-10">
          <div className="w-full max-w-sm">
            {badge}
            <h2 className="text-2xl font-bold tracking-tight text-navy-950 sm:text-3xl">{title}</h2>
            {subtitle && <p className="mt-2 text-sm text-slate-500">{subtitle}</p>}
            <div className="mt-8">{children}</div>
            {footer && <div className="mt-8 border-t border-slate-100 pt-6">{footer}</div>}
          </div>
        </div>
        <p className="flex items-center justify-center gap-1.5 px-6 pb-6 text-center text-xs text-slate-400">
          <Lock className="size-3" /> Secured connection · © {new Date().getFullYear()} {COMPANY_NAME}
        </p>
      </div>
    </div>
  );
}
