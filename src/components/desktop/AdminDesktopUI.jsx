import { useEffect, useMemo, useState } from 'react';
import { Building2, Database, Monitor, Save, ShieldAlert, Smartphone } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { Card } from '../ui/Card';
import { Input, Select } from '../ui/Field';
import { Alert, EmptyState } from '../ui/Feedback';
import { EmployeeCell, SegmentedControl } from '../ui/Layout';
import { useToast } from '../../context/ToastContext';
import { officeApi } from '../../lib/desktop';
import { errorMessage } from '../../lib/errors';

export function DesktopModuleMissing() {
  return (
    <Card>
      <EmptyState
        icon={Database}
        title="Multi-office desktop attendance is not set up yet"
        description="Run supabase/migrations/20261209000000_multi_office_desktop.sql in the Supabase SQL Editor, then reload this page."
      />
    </Card>
  );
}

export function ModeBadge({ mode }) {
  return mode === 'desktop' ? (
    <Badge tone="violet"><Monitor className="size-3" />Office desktop</Badge>
  ) : (
    <Badge tone="slate"><Smartphone className="size-3" />Mobile GPS</Badge>
  );
}

const MODES = [
  { value: 'mobile', label: 'Mobile GPS' },
  { value: 'desktop', label: 'Office desktop' },
];

/**
 * Assign an employee to an office and choose how they mark attendance.
 * Only admins can do this (enforced in the database; every change audited).
 */
export function AssignOfficeModal({ employee, offices, onClose, onSaved }) {
  const toast = useToast();
  const open = Boolean(employee);
  const [officeId, setOfficeId] = useState('');
  const [mode, setMode] = useState('mobile');
  const [reason, setReason] = useState('');
  const [approve, setApprove] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!employee) return;
    setOfficeId(employee.office_id ?? '');
    setMode(employee.attendance_mode ?? 'mobile');
    setReason('');
    setApprove(true);
    setError('');
  }, [employee]);

  const choices = useMemo(
    () => offices.filter((o) => o.is_active || o.id === employee?.office_id),
    [offices, employee],
  );
  const office = offices.find((o) => o.id === officeId);
  const device = employee?.device;
  const phoneRegistered = mode === 'desktop' && device && device.device_class !== 'desktop';
  const unchanged = employee && (employee.office_id ?? '') === officeId && employee.attendance_mode === mode;

  const save = async () => {
    setError('');
    if (mode === 'desktop' && !officeId) {
      setError('Choose the office whose network this employee must use.');
      return;
    }
    setSaving(true);
    try {
      if (!unchanged) await officeApi.assign(employee.id, officeId || null, mode, reason.trim());
      if (phoneRegistered && approve) {
        await officeApi.approveDesktop(employee.id, reason.trim().length >= 5 ? reason.trim() : 'Switched to office desktop attendance');
      }
      toast.success(
        mode === 'desktop'
          ? `${employee.full_name} now punches from their office desktop at ${office?.name}.`
          : `${employee.full_name} now punches with mobile GPS.`,
        { title: 'Assignment saved' },
      );
      onSaved?.();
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
      title="Office & attendance mode"
      description="Only administrators can change this. Every change is recorded in the audit log."
      icon={Building2}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button icon={Save} loading={saving} disabled={unchanged && !(phoneRegistered && approve)} onClick={save}>Save</Button>
        </>
      }
    >
      {employee && (
        <div className="space-y-4">
          <div className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200/60">
            <EmployeeCell employee={employee} />
          </div>
          <div>
            <p className="mb-1.5 text-[13px] font-semibold text-slate-700">Attendance mode</p>
            <SegmentedControl value={mode} onChange={setMode} options={MODES} full />
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              {mode === 'desktop'
                ? 'Punches only from their registered Windows desktop (Windows Hello) while connected to their office network. GPS is not used.'
                : 'Punches from their phone with GPS inside the office geofence — the existing behaviour.'}
            </p>
          </div>
          <Select label="Assigned office" value={officeId} onChange={(e) => setOfficeId(e.target.value)} required={mode === 'desktop'}>
            <option value="">{mode === 'desktop' ? 'Choose an office…' : 'No office'}</option>
            {choices.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}{o.is_active ? '' : ' (inactive)'}{o.networks_active ? '' : ' · no IP configured'}
              </option>
            ))}
          </Select>
          {mode === 'desktop' && office && !office.networks_active && (
            <Alert tone="warning" icon={ShieldAlert}>
              {office.name} has no active static IP yet. This employee cannot punch until you add the office IP under Admin → Offices.
            </Alert>
          )}
          {phoneRegistered && (
            <label className="flex cursor-pointer items-start gap-3 rounded-2xl bg-amber-50/80 p-3.5 text-sm text-amber-900 ring-1 ring-amber-200/80">
              <input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} className="mt-0.5 size-4 accent-brand-600" />
              <span>
                <b className="font-semibold">Allow registering the office desktop now.</b> Their current device ({device.device_name || 'phone'}) stops working
                immediately; they then register their desktop with Windows Hello at the office within 72 hours.
              </span>
            </label>
          )}
          <Input label="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. Moved to Pune office" />
          {error && <Alert tone="error" icon={ShieldAlert}>{error}</Alert>}
        </div>
      )}
    </Modal>
  );
}
