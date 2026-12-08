import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight, Building2, Globe, Info, Loader2, Pencil, Plus, Power, PowerOff, RefreshCw, Save, ShieldAlert, Trash2,
} from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import { useDeviceNetwork } from '../../hooks/useDeviceNetwork';
import { Card } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { Button, IconButton } from '../../components/ui/Button';
import { Input, Textarea } from '../../components/ui/Field';
import { Alert, EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { Modal } from '../../components/ui/Modal';
import { PageHeader } from '../../components/ui/Layout';
import { ConfirmModal } from '../../components/tasks/TaskUI';
import { DesktopModuleMissing } from '../../components/desktop/AdminDesktopUI';
import { detectMyIp, formatNetwork, officeApi, officeNetworkState, suggestedNetwork } from '../../lib/desktop';
import { errorMessage } from '../../lib/errors';
import { formatDateTime } from '../../lib/time';

// ── Office form ────────────────────────────────────────────────────────────
function OfficeFormModal({ open, office, onClose, onSaved }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setName(office?.name ?? '');
    setAddress(office?.address ?? '');
    setError('');
  }, [open, office]);

  const save = async (e) => {
    e?.preventDefault();
    setError('');
    if (name.trim().length < 2) {
      setError('Enter the office name (at least 2 characters).');
      return;
    }
    setSaving(true);
    try {
      const row = await officeApi.saveOffice({ id: office?.id ?? null, name: name.trim(), address: address.trim(), isActive: office?.is_active ?? true });
      toast.success(office ? `${row.name} updated.` : `${row.name} added. Now add its static public IP.`, { title: office ? 'Office saved' : 'Office added' });
      onSaved?.(row);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={saving ? undefined : onClose}
      dismissible={!saving}
      title={office ? 'Edit office' : 'Add office'}
      description="Desktop attendance for this office is accepted only from its static public IP addresses."
      icon={Building2}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button icon={Save} loading={saving} onClick={save}>{office ? 'Save' : 'Add office'}</Button>
        </>
      }
    >
      <form onSubmit={save} className="space-y-4">
        <Input label="Office name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder="e.g. Mumbai HQ" />
        <Textarea label="Address" value={address} onChange={(e) => setAddress(e.target.value)} maxLength={300} rows={3} placeholder="Building, area, city" />
        {error && <Alert tone="error" icon={ShieldAlert}>{error}</Alert>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Modal>
  );
}

// ── One office ─────────────────────────────────────────────────────────────
function OfficeCard({ office, myIp, onEdit, onToggleActive, onChanged }) {
  const toast = useToast();
  const [network, setNetwork] = useState('');
  const [label, setLabel] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [removing, setRemoving] = useState(null);
  const state = officeNetworkState(office);
  const suggestion = myIp?.ip && !myIp.private && !myIp.office ? suggestedNetwork(myIp.ip) : null;

  const add = async (e) => {
    e.preventDefault();
    setError('');
    if (!network.trim()) {
      setError('Enter the office’s static public IP address.');
      return;
    }
    setAdding(true);
    try {
      const row = await officeApi.addNetwork(office.id, network.trim(), label.trim());
      toast.success(`${formatNetwork(row.network)} added to ${office.name}.`, { title: 'Office IP saved' });
      setNetwork('');
      setLabel('');
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  const toggle = async (n) => {
    setBusyId(n.id);
    try {
      await officeApi.setNetworkActive(n.id, !n.is_active);
      toast.success(`${formatNetwork(n.network)} ${n.is_active ? 'disabled' : 'enabled'}.`);
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async () => {
    const n = removing;
    setBusyId(n.id);
    try {
      await officeApi.removeNetwork(n.id);
      toast.success(`${formatNetwork(n.network)} removed from ${office.name}.`);
      setRemoving(null);
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card className={office.is_active ? '' : 'opacity-80'}>
      <div className="flex items-start gap-3 border-b border-slate-100 px-4 py-4 sm:px-5">
        <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset ${office.is_active ? 'bg-brand-50 text-brand-600 ring-brand-100' : 'bg-slate-100 text-slate-400 ring-slate-200'}`}>
          <Building2 className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          {/* The status badge wraps under the name when space is short (phones). */}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h2 className="min-w-0 truncate text-[15px] font-bold tracking-tight text-navy-950">{office.name}</h2>
            <Badge tone={state.tone} dot>{state.label}</Badge>
          </div>
          <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{office.address || 'No address added'}</p>
        </div>
      </div>

      <div className="grid grid-cols-4 divide-x divide-slate-100 border-b border-slate-100 text-center">
        {[
          ['Assigned', office.assigned],
          ['Desktop', office.desktop_assigned],
          ['Present', office.present],
          ['Absent', office.absent],
        ].map(([k, v]) => (
          <div key={k} className="px-2 py-3">
            <p className="font-display text-lg font-extrabold text-navy-950 tabular-nums">{v}</p>
            <p className="text-[10.5px] font-semibold tracking-wide text-slate-400 uppercase">{k}</p>
          </div>
        ))}
      </div>

      <div className="space-y-3 p-4 sm:p-5">
        <p className="text-[10.5px] font-bold tracking-[0.08em] text-slate-400 uppercase">Static public IPs</p>
        {office.networks.length === 0 ? (
          <Alert tone="warning" icon={ShieldAlert}>No IP configured. Desktop attendance for this office is blocked until you add its static public IP.</Alert>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200/70">
            {office.networks.map((n) => (
              <li key={n.id} className="flex items-center gap-3 px-3 py-2.5">
                <Globe className={`size-4 shrink-0 ${n.is_active ? 'text-brand-600' : 'text-slate-300'}`} />
                <div className="min-w-0 flex-1">
                  <p className={`truncate font-mono text-[13px] font-semibold ${n.is_active ? 'text-navy-950' : 'text-slate-400 line-through'}`}>{formatNetwork(n.network)}</p>
                  {n.label && <p className="truncate text-xs text-slate-500">{n.label}</p>}
                </div>
                {!n.is_active && <Badge tone="slate">Disabled</Badge>}
                {busyId === n.id ? (
                  <Loader2 className="mx-2.5 size-4 animate-spin text-slate-400" />
                ) : (
                  <>
                    <IconButton icon={n.is_active ? PowerOff : Power} label={n.is_active ? 'Disable this IP' : 'Enable this IP'} tone={n.is_active ? 'default' : 'success'} onClick={() => toggle(n)} />
                    <IconButton icon={Trash2} label="Remove this IP" tone="danger" onClick={() => setRemoving(n)} />
                  </>
                )}
              </li>
            ))}
          </ul>
        )}

        {/* Sized by the card, not the window: one row only when the card is wide enough. */}
        <form onSubmit={add} className="@container space-y-2">
          <div className="grid grid-cols-1 gap-2 @md:grid-cols-[minmax(0,1fr)_auto] @2xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto]">
            <Input
              value={network}
              onChange={(e) => setNetwork(e.target.value)}
              placeholder="203.0.113.10 or 203.0.113.8/29"
              aria-label={`New static IP for ${office.name}`}
              maxLength={64}
              className="font-mono"
              fieldClassName="@md:col-span-2 @2xl:col-span-1"
            />
            <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label (e.g. Jio fibre)" aria-label="Label" maxLength={60} />
            <Button type="submit" icon={Plus} loading={adding} variant="soft">Add IP</Button>
          </div>
          {suggestion && office.is_active && (
            <button type="button" onClick={() => setNetwork(suggestion)} className="text-xs font-semibold text-brand-700 hover:underline">
              Use my current network ({suggestion})
            </button>
          )}
          {error && <Alert tone="error" icon={ShieldAlert}>{error}</Alert>}
        </form>

        <p className="text-xs text-slate-500">
          {office.last_verified_at
            ? <>Last successful desktop punch: <b className="font-semibold text-slate-700">{formatDateTime(office.last_verified_at)}</b></>
            : office.networks_active ? 'No desktop punch from this network yet.' : null}
        </p>
      </div>

      <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 px-4 py-3 sm:px-5">
        <Button variant="ghost" size="sm" icon={Pencil} onClick={onEdit}>Edit</Button>
        <Button variant="secondary" size="sm" icon={office.is_active ? PowerOff : Power} onClick={onToggleActive}>
          {office.is_active ? 'Deactivate' : 'Activate'}
        </Button>
      </div>

      <ConfirmModal
        open={Boolean(removing)}
        title="Remove this IP?"
        description={removing ? `${formatNetwork(removing.network)} will no longer be accepted for ${office.name}. This is recorded in the audit log.` : ''}
        icon={Trash2}
        confirmLabel="Remove IP"
        confirmVariant="danger"
        confirmIcon={Trash2}
        loading={busyId === removing?.id}
        onConfirm={remove}
        onClose={() => setRemoving(null)}
      />
    </Card>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────
export default function OfficesPage() {
  const toast = useToast();
  const { status, data, error, reload } = useDeviceNetwork();
  const [editing, setEditing] = useState(null); // null | 'new' | office
  const [toggling, setToggling] = useState(null);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [myIp, setMyIp] = useState(null);
  const [detecting, setDetecting] = useState(false);

  const detect = async () => {
    setDetecting(true);
    try {
      setMyIp(await detectMyIp());
    } catch (err) {
      toast.error(errorMessage(err), { title: 'Could not detect your IP' });
    } finally {
      setDetecting(false);
    }
  };

  useEffect(() => {
    detect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleOffice = async () => {
    const o = toggling;
    setToggleBusy(true);
    try {
      await officeApi.saveOffice({ id: o.id, name: o.name, address: o.address ?? '', isActive: !o.is_active });
      toast.success(`${o.name} ${o.is_active ? 'deactivated' : 'activated'}.`);
      setToggling(null);
      reload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setToggleBusy(false);
    }
  };

  if (status === 'loading') return <PageLoader label="Loading offices…" />;

  const offices = data?.offices ?? [];
  const header = (
    <PageHeader
      eyebrow="Device & Network"
      title="Offices"
      subtitle="Office locations and their static public IP addresses. Office-desktop attendance is accepted only from the employee’s own office network."
      actions={
        <>
          <Button variant="secondary" icon={RefreshCw} onClick={reload}>Refresh</Button>
          {status === 'ready' && <Button icon={Plus} onClick={() => setEditing('new')}>Add office</Button>}
        </>
      }
    />
  );

  if (status === 'missing') return <div>{header}<DesktopModuleMissing /></div>;
  if (status === 'error') return <div>{header}<Card><ErrorState error={error} onRetry={reload} /></Card></div>;

  return (
    <div>
      {header}

      <Card className="mb-5">
        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:p-5">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-navy-900 text-white">
            <Globe className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            {detecting && !myIp ? (
              <p className="flex items-center gap-2 text-sm text-slate-600"><Loader2 className="size-4 animate-spin" /> Detecting your public IP…</p>
            ) : myIp?.ip ? (
              <>
                <p className="text-sm font-semibold text-navy-950">
                  Your current public IP (as seen by the server): <span className="font-mono">{myIp.ip}</span>
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {myIp.office
                    ? `Configured for ${myIp.office.name}${myIp.office.network_active ? '' : ' (that IP is disabled)'}${myIp.office.is_active ? '' : ' (office inactive)'}.`
                    : myIp.private
                      ? 'This is a local / private address — you are probably running the app on your own computer. Add office IPs from the live site while at the office.'
                      : 'Not configured for any office. If you are at an office now, use “Use my current network” on that office below.'}
                </p>
              </>
            ) : (
              <p className="text-sm text-slate-600">Detect your public IP to add the office you are sitting in.</p>
            )}
          </div>
          <Button variant="secondary" size="sm" icon={RefreshCw} loading={detecting} onClick={detect}>Detect my IP</Button>
        </div>
      </Card>

      {offices.length === 0 ? (
        <Card>
          <EmptyState
            icon={Building2}
            title="No offices yet"
            description="Add your offices, then their static public IPs. Employees are assigned to offices under Device & Network."
            action={<Button icon={Plus} onClick={() => setEditing('new')}>Add office</Button>}
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          {offices.map((o) => (
            <OfficeCard
              key={o.id}
              office={o}
              myIp={myIp}
              onEdit={() => setEditing(o)}
              onToggleActive={() => setToggling(o)}
              onChanged={() => {
                reload();
                detect();
              }}
            />
          ))}
        </div>
      )}

      <Card className="mt-5">
        <div className="flex gap-3 p-4 text-sm text-slate-600 sm:p-5">
          <Info className="mt-0.5 size-[18px] shrink-0 text-brand-600" />
          <div className="space-y-1.5">
            <p className="font-semibold text-navy-950">Setting up an office network</p>
            <ul className="list-disc space-y-1 pl-4 text-[13px]">
              <li>Each office needs a <b>static</b> public IP from its internet provider. Dynamic (changing) IPs will lock staff out whenever they change.</li>
              <li>Easiest: open this page on the office network and click <b>Use my current network</b>. Add every line the office uses (backup broadband, second ISP).</li>
              <li>If the office internet uses IPv6, the detected address is turned into the office /64 prefix. Ask the ISP if unsure.</li>
              <li>Private addresses (192.168.x.x, 10.x.x.x) are never accepted — the server only ever sees the public IP.</li>
              <li>Office IPs are visible to administrators only and are never sent to employees.</li>
            </ul>
            <Link to="/admin/device-network" className="inline-flex items-center gap-1 pt-1 text-[13px] font-semibold text-brand-700 hover:underline">
              Assign employees to offices <ArrowRight className="size-3.5" />
            </Link>
          </div>
        </div>
      </Card>

      <OfficeFormModal
        open={Boolean(editing)}
        office={editing === 'new' ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          reload();
        }}
      />

      <ConfirmModal
        open={Boolean(toggling)}
        title={toggling?.is_active ? `Deactivate ${toggling?.name}?` : `Activate ${toggling?.name}?`}
        description={toggling?.is_active
          ? `Desktop punches from ${toggling?.name} will be rejected until it is activated again${toggling?.assigned ? ` (${toggling.assigned} assigned employee${toggling.assigned === 1 ? '' : 's'})` : ''}.`
          : 'Desktop punches from its active IPs will be accepted again.'}
        icon={toggling?.is_active ? PowerOff : Power}
        confirmLabel={toggling?.is_active ? 'Deactivate' : 'Activate'}
        confirmVariant={toggling?.is_active ? 'danger' : 'primary'}
        loading={toggleBusy}
        onConfirm={toggleOffice}
        onClose={() => setToggling(null)}
      />
    </div>
  );
}
