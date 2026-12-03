import { useCallback, useEffect, useMemo, useState } from 'react';
import { Ban, Eye, Fingerprint, History, RefreshCw, ShieldAlert, ShieldCheck, ShieldOff, Smartphone, SmartphoneNfc, Unlock } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { matchesEmployee, useEmployees } from '../../hooks/useEmployees';
import { Card, CardHeader } from '../../components/ui/Card';
import { Button, IconButton } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { SearchInput, Textarea } from '../../components/ui/Field';
import { Alert, EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { Avatar, EmployeeCell, MobileList, PageHeader, SegmentedControl, StatCard, TableWrap } from '../../components/ui/Layout';
import { DeviceTypeBadge } from '../../components/device/DeviceCards';
import { errorMessage } from '../../lib/errors';
import { formatDateTime } from '../../lib/time';

const STATUS_UI = {
  active: { label: 'Active', tone: 'green' },
  blocked: { label: 'Blocked', tone: 'red' },
  awaiting: { label: 'Awaiting registration', tone: 'amber' },
  revoked: { label: 'Revoked', tone: 'slate' },
  none: { label: 'Not registered', tone: 'slate' },
};
const BINDING_UI = { active: ['Active', 'green'], blocked: ['Blocked', 'red'], revoked: ['Revoked', 'slate'], replaced: ['Replaced', 'violet'] };
const isMissingTable = (e) => e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|could not find the table/i.test(e.message || ''));

const ACTIONS = {
  block: { title: 'Block device', confirm: 'Block device', variant: 'danger', icon: Ban, text: 'The employee cannot punch from this device until you unblock it. They also cannot register another device while it is blocked.' },
  unblock: { title: 'Unblock device', confirm: 'Unblock', variant: 'success', icon: Unlock, text: 'The device can be used for attendance again.' },
  revoke: { title: 'Revoke device', confirm: 'Revoke permanently', variant: 'danger', icon: ShieldOff, text: 'The device stops working immediately and permanently. To let the employee use a new device, approve a replacement.' },
  replace: { title: 'Approve new device', confirm: 'Approve replacement', variant: 'primary', icon: SmartphoneNfc, text: 'Any current device stops working immediately. The employee can then register one new device within 72 hours from their own login.' },
};

function ActionModal({ target, onClose, onDone }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const meta = target ? ACTIONS[target.kind] : null;

  useEffect(() => {
    setReason('');
    setError('');
  }, [target]);

  const submit = async () => {
    if (reason.trim().length < 5) {
      setError('A reason of at least 5 characters is required.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const { kind, row } = target;
      const call =
        kind === 'replace'
          ? supabase.rpc('admin_device_approve_replacement', { p_employee_id: row.employee.id, p_reason: reason.trim() })
          : supabase.rpc('admin_device_set_status', {
              p_binding_id: (row.active ?? row.blocked).id,
              p_status: kind === 'block' ? 'blocked' : kind === 'unblock' ? 'active' : 'revoked',
              p_reason: reason.trim(),
            });
      const { error: err } = await call;
      if (err) throw err;
      toast.success(`${meta.title} — ${row.employee.full_name}`, { title: 'Done' });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={meta?.title}
      description={target ? `${target.row.employee.full_name} (${target.row.employee.employee_code})` : ''}
      icon={meta?.icon}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant={meta?.variant} loading={saving} onClick={submit}>{meta?.confirm}</Button>
        </>
      }
    >
      {meta && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">{meta.text}</p>
          <Textarea label="Reason" required value={reason} onChange={(e) => setReason(e.target.value)} error={error} maxLength={500} placeholder="e.g. Employee changed mobile phone — verified in person" hint="Stored permanently in the audit log." />
        </div>
      )}
    </Modal>
  );
}

function DetailsModal({ row, onClose }) {
  const [audit, setAudit] = useState([]);
  useEffect(() => {
    if (!row) return;
    supabase
      .from('attendance_audit_logs')
      .select('id, action, reason, changed_by_name, created_at')
      .eq('entity_type', 'device')
      .eq('employee_id', row.employee.id)
      .order('created_at', { ascending: false })
      .limit(50)
      .then(({ data }) => setAudit(data ?? []));
  }, [row]);

  return (
    <Modal open={Boolean(row)} onClose={onClose} title="Device details" description={row ? `${row.employee.full_name} (${row.employee.employee_code})` : ''} icon={Smartphone} size="lg">
      {row && (
        <div className="space-y-5">
          <section>
            <p className="mb-2 text-[11px] font-bold tracking-[0.1em] text-slate-400 uppercase">Devices ({row.history.length})</p>
            {row.history.length === 0 ? (
              <p className="text-sm text-slate-500">No device has been registered yet.</p>
            ) : (
              <ul className="space-y-2">
                {row.history.map((b) => (
                  <li key={b.id} className="rounded-2xl bg-slate-50 p-3.5 ring-1 ring-slate-200/60">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-navy-950">{b.device_name || b.device_type || 'Device'}</p>
                      <div className="flex flex-wrap gap-1.5">
                        <DeviceTypeBadge binding={b} />
                        <Badge tone={BINDING_UI[b.status]?.[1]} dot>{BINDING_UI[b.status]?.[0] ?? b.status}</Badge>
                      </div>
                    </div>
                    <div className="mt-2 grid gap-x-4 gap-y-1 text-xs text-slate-500 sm:grid-cols-2">
                      <span>Type: <b className="text-slate-700">{b.device_type || '—'}</b>{b.authenticator_attachment ? ` (${b.authenticator_attachment})` : ''}</span>
                      <span>Registered: <b className="text-slate-700">{formatDateTime(b.registered_at)}</b></span>
                      <span>Last verified: <b className="text-slate-700">{b.last_verified_at ? formatDateTime(b.last_verified_at) : 'Never'}</b></span>
                      {b.revoked_at && <span>Ended: <b className="text-slate-700">{formatDateTime(b.revoked_at)}</b></span>}
                      {b.revoke_reason && <span className="sm:col-span-2">Reason: <b className="text-slate-700">{b.revoke_reason}</b></span>}
                      <span className="truncate font-mono sm:col-span-2" title={b.credential_id}>Credential: {b.credential_id.slice(0, 24)}…</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section>
            <p className="mb-2 text-[11px] font-bold tracking-[0.1em] text-slate-400 uppercase">Replacement & audit history</p>
            {audit.length === 0 ? (
              <p className="text-sm text-slate-500">No device events yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200/60">
                {audit.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-start justify-between gap-2 px-3.5 py-2.5 text-sm">
                    <div className="min-w-0">
                      <Badge tone={a.action === 'register' ? 'green' : a.action === 'approve_replacement' ? 'blue' : a.action === 'unblock' ? 'green' : 'red'}>{a.action.replace('_', ' ')}</Badge>
                      <p className="mt-1 text-slate-600">{a.reason}</p>
                    </div>
                    <p className="text-right text-xs text-slate-500">{formatDateTime(a.created_at)}<br />{a.changed_by_name ?? 'Employee'}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <Alert tone="info" icon={ShieldAlert}>
            “Synced passkey” means the key is backed up to the employee’s Apple / Google / Microsoft account and could also work on their other devices signed into that account. It still belongs to this employee only.
          </Alert>
        </div>
      )}
    </Modal>
  );
}

export default function DevicesPage() {
  const { settings, refresh: refreshOffice } = useOffice();
  const toast = useToast();
  const { employees, status: empStatus, error: empError } = useEmployees();
  const [bindings, setBindings] = useState([]);
  const [grants, setGrants] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [action, setAction] = useState(null);
  const [details, setDetails] = useState(null);
  const [confirmEnforce, setConfirmEnforce] = useState(null);
  const [savingEnforce, setSavingEnforce] = useState(false);

  const load = useCallback(async () => {
    setStatus((s) => (s === 'ready' ? 'ready' : 'loading'));
    const [b, g] = await Promise.all([
      supabase
        .from('employee_device_bindings')
        .select('id, employee_id, credential_id, device_name, device_type, authenticator_attachment, backup_eligible, backed_up, status, registered_at, last_verified_at, revoked_at, revoke_reason')
        .order('registered_at', { ascending: false }),
      supabase.from('device_registration_grants').select('*').order('created_at', { ascending: false }),
    ]);
    const err = b.error || g.error;
    if (err) {
      setError(err);
      setStatus(isMissingTable(err) ? 'missing' : 'error');
      return;
    }
    setBindings(b.data ?? []);
    setGrants(g.data ?? []);
    setStatus('ready');
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const rows = useMemo(() => {
    const now = Date.now();
    return employees.map((employee) => {
      const history = bindings.filter((x) => x.employee_id === employee.id);
      const active = history.find((x) => x.status === 'active') ?? null;
      const blocked = history.find((x) => x.status === 'blocked') ?? null;
      const pendingGrant = grants.find((x) => x.employee_id === employee.id && !x.used_at && !x.cancelled_at && new Date(x.expires_at).getTime() > now) ?? null;
      const state = active ? 'active' : blocked ? 'blocked' : pendingGrant ? 'awaiting' : history.length ? 'revoked' : 'none';
      return { employee, history, active, blocked, pendingGrant, current: active ?? blocked ?? history[0] ?? null, state };
    });
  }, [employees, bindings, grants]);

  const activeEmployees = rows.filter((r) => r.employee.is_active);
  const counts = {
    registered: activeEmployees.filter((r) => r.state === 'active').length,
    missing: activeEmployees.filter((r) => r.state !== 'active').length,
    blocked: rows.filter((r) => r.state === 'blocked' || r.state === 'revoked').length,
    awaiting: rows.filter((r) => r.state === 'awaiting').length,
  };

  const filtered = rows.filter((r) => {
    if (!matchesEmployee(r.employee, query)) return false;
    if (filter === 'registered') return r.state === 'active';
    if (filter === 'missing') return r.state === 'none' || r.state === 'awaiting';
    if (filter === 'issues') return r.state === 'blocked' || r.state === 'revoked';
    return true;
  });

  const enforced = Boolean(settings?.require_registered_device);

  const setEnforcement = async (value) => {
    setSavingEnforce(true);
    try {
      const { error: err } = await supabase.from('office_settings').update({ require_registered_device: value }).eq('id', 1).select().single();
      if (err) throw err;
      await refreshOffice();
      toast.success(value ? 'Punching now requires each employee’s registered device.' : 'Device verification is no longer required for punching.', { title: value ? 'Enforcement ON' : 'Enforcement OFF' });
      setConfirmEnforce(null);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingEnforce(false);
    }
  };

  const rowActions = (r, mobile = false) => {
    const btns = [];
    btns.push(['view', Eye, 'View details', 'brand', () => setDetails(r)]);
    if (r.active) btns.push(['block', Ban, 'Block device', 'danger', () => setAction({ kind: 'block', row: r })]);
    if (r.blocked) btns.push(['unblock', Unlock, 'Unblock device', 'success', () => setAction({ kind: 'unblock', row: r })]);
    if (r.active || r.blocked) btns.push(['revoke', ShieldOff, 'Revoke device', 'danger', () => setAction({ kind: 'revoke', row: r })]);
    btns.push(['replace', SmartphoneNfc, r.active || r.blocked ? 'Approve replacement' : 'Approve new device', 'default', () => setAction({ kind: 'replace', row: r })]);
    if (mobile) {
      return (
        <div className="mt-3 grid grid-cols-2 gap-2">
          {btns.map(([k, Icon, label, , fn]) => (
            <Button key={k} variant="secondary" size="xs" icon={Icon} onClick={fn} className={k === 'block' || k === 'revoke' ? 'text-rose-600' : ''}>{label.replace(' device', '')}</Button>
          ))}
        </div>
      );
    }
    return (
      <div className="flex justify-end gap-0.5">
        {btns.map(([k, Icon, label, tone, fn]) => <IconButton key={k} icon={Icon} label={label} tone={tone} onClick={fn} />)}
      </div>
    );
  };

  if (empStatus === 'loading' || status === 'loading') return <PageLoader label="Loading devices…" />;
  if (empStatus === 'error') return <Card><ErrorState error={empError} /></Card>;
  if (status === 'missing') {
    return (
      <div>
        <PageHeader eyebrow="Management" title="Devices" subtitle="One employee = one registered device." />
        <Alert tone="warning" icon={ShieldAlert} title="Database update required">
          Run <code className="font-mono">supabase/migrations/20261203000000_device_binding.sql</code> in the Supabase SQL Editor, then reload this page.
        </Alert>
      </div>
    );
  }
  if (status === 'error') return <Card><ErrorState error={error} onRetry={load} /></Card>;

  return (
    <div className="space-y-5 sm:space-y-6">
      <PageHeader
        eyebrow="Management"
        title="Devices"
        subtitle="One employee = one registered device. Approve replacements, block or revoke devices. Every action is audited."
        actions={<Button variant="secondary" icon={RefreshCw} onClick={load}>Refresh</Button>}
      />

      <Card className={enforced ? 'ring-2 ring-emerald-200' : ''}>
        <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="flex items-start gap-3.5">
            <span className={`flex size-11 shrink-0 items-center justify-center rounded-2xl ring-1 ring-inset ${enforced ? 'bg-emerald-50 text-emerald-600 ring-emerald-100' : 'bg-amber-50 text-amber-600 ring-amber-100'}`}>
              {enforced ? <ShieldCheck className="size-5" /> : <ShieldAlert className="size-5" />}
            </span>
            <div>
              <p className="font-display text-[15px] font-bold text-navy-950">Require registered device for punching</p>
              <p className="mt-0.5 text-sm text-slate-500">
                {enforced
                  ? 'ON — every Punch In / Punch Out must be confirmed on the employee’s registered device.'
                  : 'OFF — employees can register devices now; punching works as before until you turn this on.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={enforced}
            aria-label="Require registered device for punching"
            onClick={() => setConfirmEnforce(!enforced)}
            className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full transition ${enforced ? 'bg-emerald-500' : 'bg-slate-300'}`}
          >
            <span className={`inline-block size-6 rounded-full bg-white shadow transition ${enforced ? 'translate-x-7' : 'translate-x-1'}`} />
          </button>
        </div>
      </Card>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="Registered" value={counts.registered} hint={`of ${activeEmployees.length} active employees`} icon={Fingerprint} tone="green" onClick={() => setFilter('registered')} active={filter === 'registered'} />
        <StatCard label="Not registered" value={counts.missing} hint="Cannot punch when enforced" icon={Smartphone} tone="amber" onClick={() => setFilter('missing')} active={filter === 'missing'} />
        <StatCard label="Awaiting new device" value={counts.awaiting} hint="Replacement approved" icon={SmartphoneNfc} tone="blue" />
        <StatCard label="Blocked / revoked" value={counts.blocked} hint="Needs admin action" icon={ShieldOff} tone="red" onClick={() => setFilter('issues')} active={filter === 'issues'} />
      </div>

      <Card>
        <CardHeader title="Employee devices" subtitle={`${filtered.length} employees`} icon={Smartphone} />
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:px-5 md:flex-row md:items-center md:justify-between">
          <SearchInput value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by ID or name" className="md:max-w-xs" aria-label="Search employees" />
          <SegmentedControl
            size="sm"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: 'All', count: rows.length },
              { value: 'registered', label: 'Registered', count: rows.filter((r) => r.state === 'active').length },
              { value: 'missing', label: 'Not registered', count: rows.filter((r) => r.state === 'none' || r.state === 'awaiting').length },
              { value: 'issues', label: 'Blocked', count: counts.blocked },
            ]}
          />
        </div>
        {filtered.length === 0 ? (
          <EmptyState icon={Smartphone} title="No employees in this list" />
        ) : (
          <>
            <TableWrap className="hidden md:block">
              <table className="table-modern">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Registered device</th>
                    <th className="hidden 2xl:table-cell">Device type</th>
                    <th>Registered</th>
                    <th>Last verified</th>
                    <th>Status</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((r) => (
                    <tr key={r.employee.id} className={r.employee.is_active ? '' : 'opacity-60'}>
                      <td><EmployeeCell employee={r.employee} /></td>
                      <td>
                        <p className="font-medium text-slate-800">{r.current?.device_name || '—'}</p>
                        {r.current && <div className="mt-1"><DeviceTypeBadge binding={r.current} /></div>}
                      </td>
                      <td className="hidden text-slate-600 2xl:table-cell">{r.current?.device_type || '—'}</td>
                      <td className="text-xs text-slate-600 tabular-nums">{r.current ? formatDateTime(r.current.registered_at) : '—'}</td>
                      <td className="text-xs text-slate-600 tabular-nums">{r.current?.last_verified_at ? formatDateTime(r.current.last_verified_at) : '—'}</td>
                      <td>
                        <Badge tone={STATUS_UI[r.state].tone} dot>{STATUS_UI[r.state].label}</Badge>
                        {r.pendingGrant && <p className="mt-1 text-[11px] text-slate-500">until {formatDateTime(r.pendingGrant.expires_at)}</p>}
                      </td>
                      <td>{rowActions(r)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            <MobileList>
              {filtered.map((r) => (
                <li key={r.employee.id} className="px-4 py-4">
                  <div className="flex items-center gap-3">
                    <Avatar name={r.employee.full_name} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-navy-950">{r.employee.full_name}</p>
                      <p className="truncate text-xs text-slate-500"><span className="font-mono">{r.employee.employee_code}</span>{r.current?.device_name ? ` · ${r.current.device_name}` : ''}</p>
                    </div>
                    <Badge tone={STATUS_UI[r.state].tone} dot>{STATUS_UI[r.state].label}</Badge>
                  </div>
                  {r.current?.last_verified_at && <p className="mt-2 pl-[52px] text-xs text-slate-500">Last verified {formatDateTime(r.current.last_verified_at)}</p>}
                  <div className="pl-[52px]">{rowActions(r, true)}</div>
                </li>
              ))}
            </MobileList>
          </>
        )}
      </Card>

      <Alert tone="info" icon={History}>
        Passkeys on iPhone and most Android phones are synced to the employee’s Apple / Google account, so one passkey can also work on that employee’s other signed-in devices. It can never be used by another employee’s account. Devices marked “This device only” are bound to one physical authenticator.
      </Alert>

      <ActionModal target={action} onClose={() => setAction(null)} onDone={() => { setAction(null); load(); }} />
      <DetailsModal row={details} onClose={() => setDetails(null)} />
      <Modal
        open={confirmEnforce !== null}
        onClose={() => setConfirmEnforce(null)}
        title={confirmEnforce ? 'Turn on device enforcement?' : 'Turn off device enforcement?'}
        icon={confirmEnforce ? ShieldCheck : ShieldAlert}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmEnforce(null)} disabled={savingEnforce}>Cancel</Button>
            <Button variant={confirmEnforce ? 'success' : 'danger'} loading={savingEnforce} onClick={() => setEnforcement(Boolean(confirmEnforce))}>
              {confirmEnforce ? 'Turn on' : 'Turn off'}
            </Button>
          </>
        }
      >
        {confirmEnforce ? (
          <div className="space-y-3 text-sm text-slate-600">
            <p>Every Punch In / Punch Out will require fingerprint, face or PIN confirmation on the employee’s registered device.</p>
            {counts.missing > 0 ? (
              <Alert tone="warning" icon={ShieldAlert}>
                {counts.missing} active employee{counts.missing === 1 ? '' : 's'} {counts.missing === 1 ? 'has' : 'have'} no registered device and will not be able to punch until they register.
              </Alert>
            ) : (
              <Alert tone="success" icon={ShieldCheck}>All active employees have a registered device.</Alert>
            )}
          </div>
        ) : (
          <p className="text-sm text-slate-600">Employees will be able to punch without device verification (location rules still apply).</p>
        )}
      </Modal>
    </div>
  );
}
