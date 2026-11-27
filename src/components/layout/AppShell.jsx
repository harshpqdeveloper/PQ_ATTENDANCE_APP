import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { LogOut, Menu, ShieldCheck, X } from 'lucide-react';
import { Logo } from '../Logo';
import { Avatar } from '../ui/Layout';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { useNow } from '../../hooks/useNow';
import { formatTime } from '../../lib/time';

function NavItems({ items, onNavigate }) {
  return (
    <nav className="flex flex-col gap-1" aria-label="Main navigation">
      {items.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          onClick={onNavigate}
          className={({ isActive }) =>
            `group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
              isActive
                ? 'bg-white/10 text-white shadow-inner shadow-white/5'
                : 'text-navy-200 hover:bg-white/5 hover:text-white'
            }`
          }
        >
          {({ isActive }) => (
            <>
              <span
                className={`absolute top-1/2 left-0 h-5 w-1 -translate-y-1/2 rounded-r-full bg-brand-300 transition ${isActive ? 'opacity-100' : 'opacity-0'}`}
              />
              <Icon className={`size-[18px] ${isActive ? 'text-brand-300' : 'text-navy-300 group-hover:text-brand-200'}`} />
              {label}
            </>
          )}
        </NavLink>
      ))}
    </nav>
  );
}

function SidebarContent({ items, onNavigate, portal }) {
  const { employee, admin, signOut } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const name = portal === 'admin' ? admin?.full_name : employee?.full_name;
  const sub = portal === 'admin' ? 'Administrator' : employee?.employee_code;

  const handleSignOut = async () => {
    await signOut();
    toast.info('You have been signed out.');
    navigate(portal === 'admin' ? '/admin/login' : '/login', { replace: true });
  };

  return (
    <div className="flex h-full flex-col bg-linear-to-b from-navy-900 via-navy-900 to-navy-950 px-4 py-5">
      <div className="px-2">
        <Logo light />
      </div>
      {portal === 'admin' && (
        <div className="mx-2 mt-5 flex items-center gap-2 rounded-xl bg-brand-400/10 px-3 py-2 text-xs font-medium text-brand-200 ring-1 ring-brand-300/20">
          <ShieldCheck className="size-4" /> Admin Console
        </div>
      )}
      <div className="mt-6 flex-1 overflow-y-auto">
        <p className="mb-2 px-3 text-[11px] font-semibold tracking-wider text-navy-400 uppercase">Menu</p>
        <NavItems items={items} onNavigate={onNavigate} />
      </div>
      <div className="mt-4 rounded-2xl bg-white/5 p-3 ring-1 ring-white/10">
        <div className="flex items-center gap-3">
          <Avatar name={name} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-white">{name || '—'}</p>
            <p className="truncate font-mono text-xs text-navy-300">{sub}</p>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="rounded-lg p-2 text-navy-300 transition hover:bg-white/10 hover:text-white"
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut className="size-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

function TopClock() {
  const now = useNow(1000);
  return (
    <div className="hidden items-center gap-2 rounded-xl bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 sm:flex">
      <span className="relative flex size-2">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
        <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
      </span>
      <span className="tabular-nums">{formatTime(now, { seconds: true })}</span>
      <span className="text-slate-400">IST</span>
    </div>
  );
}

export function AppShell({ items, portal, title }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const current = items.find((i) => (i.end ? location.pathname === i.to : location.pathname.startsWith(i.to)));

  useEffect(() => setOpen(false), [location.pathname]);

  useEffect(() => {
    document.title = `${current?.label ?? title} · PQ ATTENDANCE`;
  }, [current, title]);

  return (
    <div className="min-h-dvh bg-[#f6f8fc]">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 lg:block">
        <SidebarContent items={items} portal={portal} />
      </aside>

      {/* Mobile drawer */}
      {open && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-navy-950/50 backdrop-blur-sm animate-fade-in" onClick={() => setOpen(false)} aria-hidden="true" />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] shadow-elevated animate-slide-up">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="absolute top-5 right-3 z-10 rounded-lg p-2 text-navy-200 hover:bg-white/10"
              aria-label="Close menu"
            >
              <X className="size-5" />
            </button>
            <SidebarContent items={items} portal={portal} onNavigate={() => setOpen(false)} />
          </aside>
        </div>
      )}

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 border-b border-slate-200/70 bg-white/85 backdrop-blur-md">
          <div className="mx-auto flex h-16 max-w-7xl items-center gap-3 px-4 sm:px-6 lg:px-8">
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="-ml-1 rounded-xl p-2 text-navy-900 hover:bg-slate-100 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="size-5" />
            </button>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-navy-950">{current?.label ?? title}</p>
              <p className="hidden truncate text-xs text-slate-500 sm:block">
                {portal === 'admin' ? 'PQ ATTENDANCE · Admin Console' : 'PQ ATTENDANCE · Employee Portal'}
              </p>
            </div>
            <TopClock />
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
