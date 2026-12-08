import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ChevronDown, IdCard, LogOut, MoreHorizontal, ShieldCheck } from 'lucide-react';
import { Logo, LogoMark } from '../Logo';
import { Avatar } from '../ui/Layout';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { useNow } from '../../hooks/useNow';
import { formatTime } from '../../lib/time';
import { APP_NAME } from '../../lib/config';

const isActivePath = (item, pathname) => (item.end ? pathname === item.to : pathname === item.to || pathname.startsWith(`${item.to}/`));

function useIdentity(portal) {
  const { employee, admin } = useAuth();
  return portal === 'admin'
    ? { name: admin?.full_name, sub: admin?.email ?? 'Administrator', role: 'Administrator' }
    : { name: employee?.full_name, sub: employee?.employee_code, role: employee?.designation || 'Employee' };
}

function useSignOut(portal) {
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  return async () => {
    await signOut();
    toast.info('You have been signed out securely.');
    navigate(portal === 'admin' ? '/admin/login' : '/login', { replace: true });
  };
}

// ── Desktop sidebar ─────────────────────────────────────────────────────────
function Sidebar({ items, portal, badges }) {
  const { pathname } = useLocation();
  const identity = useIdentity(portal);
  const handleSignOut = useSignOut(portal);
  const groups = [];
  for (const item of items) {
    const g = item.group ?? 'Menu';
    let entry = groups.find((x) => x.name === g);
    if (!entry) groups.push((entry = { name: g, items: [] }));
    entry.items.push(item);
  }

  return (
    <aside className="bg-sidebar fixed inset-y-0 left-0 z-30 hidden w-[272px] flex-col border-r border-white/[0.06] lg:flex">
      <div className="px-6 pt-6 pb-5">
        <Logo light />
      </div>
      <div className="mx-4 mb-2 flex items-center gap-2 rounded-xl bg-white/[0.05] px-3 py-2.5 text-xs font-semibold text-white ring-1 ring-white/10">
        {portal === 'admin' ? <ShieldCheck className="size-4 text-brand-300" /> : <IdCard className="size-4 text-brand-300" />}
        {portal === 'admin' ? 'Admin Console' : 'Employee Portal'}
        <span className="ml-auto size-1.5 rounded-full bg-emerald-400 shadow-[0_0_0_3px_rgb(52_211_153/0.25)]" />
      </div>

      <nav className="scrollbar-thin flex-1 overflow-y-auto px-4 py-3" aria-label="Main navigation">
        {groups.map((group) => (
          <div key={group.name} className="mb-5">
            <p className="mb-2 px-3 text-[10.5px] font-bold tracking-[0.12em] text-slate-500 uppercase">{group.name}</p>
            <div className="flex flex-col gap-1">
              {group.items.map((item) => {
                const active = isActivePath(item, pathname);
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={`group flex h-10 items-center gap-3 rounded-xl px-3 text-sm font-semibold transition ${
                      active
                        ? 'bg-brand-600 text-white shadow-[0_10px_22px_-12px_rgb(43_176_174/0.9)]'
                        : 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <Icon className={`size-[18px] ${active ? 'text-white' : 'text-slate-500 group-hover:text-brand-300'}`} />
                    {item.label}
                    <NavBadge count={badges?.[item.to]} label={item.badgeLabel} />
                  </NavLink>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-white/[0.06] p-4">
        <div className="flex items-center gap-3 rounded-2xl bg-white/[0.04] p-3 ring-1 ring-white/10">
          <Avatar name={identity.name} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-white">{identity.name || '—'}</p>
            <p className="truncate text-xs text-slate-400">{identity.role}</p>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="rounded-xl p-2 text-slate-400 transition hover:bg-white/10 hover:text-rose-400"
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut className="size-[18px]" />
          </button>
        </div>
      </div>
    </aside>
  );
}

/** Small count bubble next to a navigation item (e.g. tasks waiting for approval). */
function NavBadge({ count, label = 'waiting', className = '' }) {
  if (!count) return null;
  return (
    <span
      className={`ml-auto min-w-5 rounded-full bg-amber-400 px-1.5 py-0.5 text-center text-[11px] leading-none font-bold text-navy-950 tabular-nums ${className}`}
      title={`${count} ${label}`}
      aria-label={`${count} ${label}`}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

// ── Header pieces ───────────────────────────────────────────────────────────
function ClockChip() {
  const now = useNow(1000);
  return (
    <div className="flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-navy-900 shadow-soft ring-1 ring-slate-200/80">
      <span className="relative flex size-2">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
        <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
      </span>
      <span className="tabular-nums">{formatTime(now, { seconds: true })}</span>
      <span className="text-slate-400">IST</span>
    </div>
  );
}

function UserMenu({ portal }) {
  const identity = useIdentity(portal);
  const handleSignOut = useSignOut(portal);
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="relative hidden lg:block" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2.5 rounded-full py-1 pr-2.5 pl-1 transition hover:bg-slate-100"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Avatar name={identity.name} size="sm" />
        <span className="max-w-[160px] truncate text-sm font-semibold text-navy-950">{identity.name}</span>
        <ChevronDown className={`size-4 text-slate-400 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 mt-2 w-64 overflow-hidden rounded-2xl bg-white shadow-elevated ring-1 ring-slate-200/80 animate-slide-up">
          <div className="flex items-center gap-3 border-b border-slate-100 p-4">
            <Avatar name={identity.name} />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-navy-950">{identity.name}</p>
              <p className="truncate text-xs text-slate-500">{identity.sub}</p>
            </div>
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={handleSignOut}
            className="flex w-full items-center gap-2.5 px-4 py-3 text-sm font-semibold text-rose-600 transition hover:bg-rose-50"
          >
            <LogOut className="size-4" /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

// ── Mobile bottom navigation ────────────────────────────────────────────────
function BottomNav({ items, portal, onMore, badges }) {
  const { pathname } = useLocation();
  const primary = items.filter((i) => i.mobile);
  const hasMore = portal === 'admin';
  const moreActive = hasMore && !primary.some((i) => isActivePath(i, pathname));
  const moreBadge = items.filter((i) => !i.mobile).some((i) => badges?.[i.to] > 0);

  const tab = (active, Icon, label) => (
    <>
      <span className={`flex h-8 w-14 items-center justify-center rounded-full transition ${active ? 'bg-brand-600 text-white shadow-[0_6px_16px_-6px_rgb(43_176_174/0.8)]' : 'text-slate-400'}`}>
        <Icon className="size-[19px]" />
      </span>
      <span className={`text-[10.5px] font-semibold ${active ? 'text-white' : 'text-slate-400'}`}>{label}</span>
    </>
  );

  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 border-t border-white/[0.08] bg-navy-950/95 pb-safe shadow-[0_-8px_30px_-12px_rgb(15_23_42/0.45)] backdrop-blur-xl lg:hidden"
      aria-label="Bottom navigation"
    >
      <div className="mx-auto flex max-w-lg items-stretch justify-around px-2 pt-2 pb-1.5">
        {primary.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className="flex flex-1 flex-col items-center gap-1 py-0.5">
            {tab(isActivePath(item, pathname), item.icon, item.mobileLabel ?? item.label)}
          </NavLink>
        ))}
        {hasMore && (
          <button type="button" onClick={onMore} className="relative flex flex-1 flex-col items-center gap-1 py-0.5" aria-label={moreBadge ? 'More options (items need attention)' : 'More options'}>
            {tab(moreActive, MoreHorizontal, 'More')}
            {moreBadge && <span className="absolute top-0 right-[calc(50%-1.5rem)] size-2.5 rounded-full bg-amber-400 ring-2 ring-navy-950" />}
          </button>
        )}
      </div>
    </nav>
  );
}

function MoreSheet({ open, onClose, items, portal, badges }) {
  const { pathname } = useLocation();
  const identity = useIdentity(portal);
  const handleSignOut = useSignOut(portal);
  const rest = portal === 'admin' ? items.filter((i) => !i.mobile) : [];

  return (
    <Modal open={open} onClose={onClose} title="Menu" description={portal === 'admin' ? 'Admin Console' : 'Employee Portal'} size="sm">
      <div className="space-y-4">
        <div className="flex items-center gap-3 rounded-2xl bg-slate-50 p-3.5 ring-1 ring-slate-200/60">
          <Avatar name={identity.name} size="lg" />
          <div className="min-w-0">
            <p className="truncate font-bold text-navy-950">{identity.name}</p>
            <p className="truncate text-xs text-slate-500">{identity.sub}</p>
          </div>
        </div>
        {rest.length > 0 && (
          <div className="grid grid-cols-3 gap-2">
            {rest.map((item) => {
              const active = isActivePath(item, pathname);
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  onClick={onClose}
                  className={`relative flex flex-col items-center gap-2 rounded-2xl p-3 text-center text-xs font-semibold ring-1 transition ${
                    active ? 'bg-navy-900 text-white ring-navy-900' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <Icon className={`size-5 ${active ? 'text-brand-300' : 'text-brand-600'}`} />
                  {item.label}
                  <NavBadge count={badges?.[item.to]} label={item.badgeLabel} className="absolute top-1.5 right-1.5 ml-0" />
                </NavLink>
              );
            })}
          </div>
        )}
        <Button variant="secondary" icon={LogOut} className="w-full text-rose-600" onClick={handleSignOut}>
          Sign out
        </Button>
      </div>
    </Modal>
  );
}

// ── Shell ───────────────────────────────────────────────────────────────────
export function AppShell({ items, portal, title, badges }) {
  const location = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  const current = items.find((i) => isActivePath(i, location.pathname));
  const identity = useIdentity(portal);

  useEffect(() => {
    setMoreOpen(false);
    window.scrollTo({ top: 0 });
  }, [location.pathname]);

  useEffect(() => {
    document.title = `${current?.label ?? title} · ${APP_NAME}`;
  }, [current, title]);

  return (
    <div className="min-h-dvh bg-canvas">
      <Sidebar items={items} portal={portal} badges={badges} />

      <div className="lg:pl-[272px]">
        <header className="sticky top-0 z-30 border-b border-slate-300/50 bg-canvas/85 pt-safe backdrop-blur-xl">
          <div className="mx-auto flex h-16 max-w-[1240px] items-center gap-3 px-4 sm:px-6 lg:px-10">
            <LogoMark className="size-9 shrink-0 lg:hidden" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-display text-[15px] font-bold text-navy-950 lg:text-base">{current?.label ?? title}</p>
              <p className="truncate text-[11px] text-slate-500 lg:text-xs">
                {portal === 'admin' ? 'Admin Console' : 'Employee Portal'}
                <span className="hidden sm:inline"> · {APP_NAME}</span>
              </p>
            </div>
            <div className="hidden sm:block">
              <ClockChip />
            </div>
            <UserMenu portal={portal} />
            <button type="button" onClick={() => setMoreOpen(true)} className="rounded-full lg:hidden" aria-label="Open menu">
              <Avatar name={identity.name} size="sm" />
            </button>
          </div>
        </header>

        <main className="mx-auto max-w-[1240px] overflow-x-clip px-4 pt-5 pb-28 sm:px-6 sm:pt-7 lg:px-10 lg:pt-9 lg:pb-12">
          <Outlet />
        </main>
      </div>

      <BottomNav items={items} portal={portal} onMore={() => setMoreOpen(true)} badges={badges} />
      <MoreSheet open={moreOpen} onClose={() => setMoreOpen(false)} items={items} portal={portal} badges={badges} />
    </div>
  );
}
