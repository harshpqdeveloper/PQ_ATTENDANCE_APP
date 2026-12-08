import { Building2, CheckCircle2, CircleAlert, Globe, Loader2, Monitor, Network, RefreshCw, ShieldAlert, XCircle } from 'lucide-react';
import { Card, CardHeader } from '../ui/Card';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Alert } from '../ui/Feedback';
import { useNow } from '../../hooks/useNow';
import { errorMessage } from '../../lib/errors';
import { formatDateKey, formatDateTime, istDateKey } from '../../lib/time';

const STATE_STYLE = {
  ok: { bubble: 'bg-emerald-50 text-emerald-600 ring-emerald-100', icon: CheckCircle2, iconClass: 'text-emerald-500' },
  bad: { bubble: 'bg-rose-50 text-rose-600 ring-rose-100', icon: XCircle, iconClass: 'text-rose-500' },
  warn: { bubble: 'bg-amber-50 text-amber-600 ring-amber-100', icon: CircleAlert, iconClass: 'text-amber-500' },
  info: { bubble: 'bg-slate-100 text-slate-500 ring-slate-200', icon: null, iconClass: '' },
};

function CheckRow({ icon: Icon, label, value, note, state = 'info', action }) {
  const s = STATE_STYLE[state];
  const StateIcon = s.icon;
  return (
    <li className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
      <span className={`flex size-9 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset ${s.bubble}`}>
        <Icon className="size-[18px]" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[10.5px] font-bold tracking-[0.08em] text-slate-400 uppercase">{label}</p>
        <p className="mt-0.5 text-sm font-semibold break-words text-navy-950">{value}</p>
        {note && <p className="mt-0.5 text-xs text-slate-500">{note}</p>}
        {action && <div className="mt-2">{action}</div>}
      </div>
      {StateIcon && <StateIcon className={`mt-1 size-5 shrink-0 ${s.iconClass}`} aria-hidden="true" />}
    </li>
  );
}

function CheckedAgo({ at }) {
  const now = useNow(5000);
  if (!at) return null;
  const sec = Math.max(0, Math.round((now.getTime() - at) / 1000));
  return <span>{sec < 10 ? 'Checked just now' : sec < 60 ? `Checked ${sec}s ago` : `Checked ${Math.floor(sec / 60)}m ago`}</span>;
}

function officeRow(d) {
  if (!d.office) return { value: 'Not assigned', note: 'Your administrator assigns your office.', state: 'bad' };
  if (!d.office.is_active) return { value: d.office.name, note: 'This office is inactive.', state: 'bad' };
  if (!d.office.networks_configured) return { value: d.office.name, note: 'The office network is not configured yet.', state: 'warn' };
  return { value: d.office.name, state: 'ok' };
}

function deviceRow(d, device) {
  const s = d.device?.state;
  if (s === 'ok' || s === 'mismatch') {
    return {
      value: d.device.name || 'Registered desktop',
      note: `Windows Hello · registered ${formatDateKey(istDateKey(d.device.registered_at))}${d.device.last_verified_at ? ` · last used ${formatDateTime(d.device.last_verified_at)}` : ''}`,
      state: 'ok',
    };
  }
  if (s === 'blocked') return { value: 'Blocked', note: 'Your registered device is blocked.', state: 'bad' };
  if (s === 'not_desktop') return { value: d.device.name || 'Phone', note: 'Your registered device is not an office desktop.', state: 'bad' };
  if (d.device?.can_register) {
    return {
      value: 'Not registered',
      note: device?.pendingGrant
        ? `Your administrator approved a new desktop. Register it before ${formatDateTime(device.pendingGrant.expires_at)}.`
        : 'Register this computer while connected to the office network.',
      state: 'warn',
      register: true,
    };
  }
  return { value: 'Not registered', note: 'Ask your administrator to approve registering this desktop.', state: 'bad' };
}

function networkRow(d) {
  const n = d.network ?? {};
  switch (n.state) {
    case 'ok': return { value: `${n.office_name} office network`, state: 'ok' };
    case 'wrong_office': return { value: `${n.office_name} network`, note: 'This network belongs to a different office.', state: 'bad' };
    case 'inactive': return { value: 'Office network disabled', note: n.office_name ? `${n.office_name} — disabled by your administrator.` : null, state: 'bad' };
    case 'unauthorized': return { value: 'Unauthorized network', note: 'Not an office network (home Wi-Fi, mobile hotspot, VPN…).', state: 'bad' };
    default: return { value: 'Could not verify', note: 'Your network could not be identified.', state: 'warn' };
  }
}

/**
 * Employee dashboard (office-desktop mode): what the server checks before it
 * accepts a punch — assigned office, registered desktop, office network.
 */
export function DesktopVerificationCard({ net, device, onRegister }) {
  const d = net.data;
  const checking = net.status === 'loading' || net.status === 'refreshing';

  let badge;
  if (!d && checking) badge = <Badge tone="blue" dot pulse>Checking…</Badge>;
  else if (!d) badge = <Badge tone="amber" dot>Unavailable</Badge>;
  else if (d.ok) badge = <Badge tone="green" dot>Verified</Badge>;
  else badge = <Badge tone="red" dot>Not verified</Badge>;

  const office = d ? officeRow(d) : null;
  const dev = d ? deviceRow(d, device) : null;
  const network = d ? networkRow(d) : null;

  return (
    <Card>
      <CardHeader
        title="Office verification"
        subtitle="Registered desktop + office network"
        icon={Monitor}
        tone={d?.ok ? 'emerald' : d ? 'rose' : 'brand'}
        actions={badge}
      />
      <div className="p-4 sm:p-5">
        {!d && checking && (
          <p role="status" className="flex items-center gap-2 text-sm font-medium text-slate-600">
            <Loader2 className="size-4 animate-spin text-brand-500" /> Checking your desktop and office network…
          </p>
        )}
        {!d && !checking && net.error && (
          <Alert tone="warning" icon={ShieldAlert}>
            {errorMessage(net.error, 'Could not check your office network.')} You can still try to punch — the server verifies every punch.
          </Alert>
        )}

        {d && (
          <>
            <ul className="divide-y divide-slate-100">
              <CheckRow icon={Building2} label="Assigned office" {...office} />
              <CheckRow
                icon={Monitor}
                label="Registered desktop"
                {...dev}
                action={dev.register ? <Button size="sm" icon={Monitor} onClick={onRegister}>Register this desktop</Button> : null}
              />
              <CheckRow icon={Network} label="Current network" {...network} />
              <CheckRow icon={Globe} label="Public IP seen by the server" value={<span className="font-mono text-[13px]">{d.ip || 'Unknown'}</span>} />
            </ul>
            {!d.ok && d.message && (
              <Alert tone={dev.register ? 'warning' : 'error'} icon={ShieldAlert} className="mt-4">
                {d.message}
              </Alert>
            )}
          </>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3.5">
          <p className="text-xs text-slate-400"><CheckedAgo at={net.checkedAt} /></p>
          <Button variant="soft" size="xs" icon={RefreshCw} loading={checking} onClick={net.reload}>Check again</Button>
        </div>
        <p className="mt-3 text-[11px] leading-relaxed text-slate-400">
          GPS is not used on office desktops. Your registered desktop (Windows Hello) and your office network are verified by the server at every punch.
        </p>
      </div>
    </Card>
  );
}
