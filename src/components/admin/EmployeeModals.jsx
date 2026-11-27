import { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, RefreshCw, ShieldCheck, ShieldOff, UserPlus, UserRoundPen } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Input, Textarea } from '../ui/Field';
import { Alert } from '../ui/Feedback';
import { adminApi } from '../../lib/api';
import { errorMessage } from '../../lib/errors';
import { useToast } from '../../context/ToastContext';
import { generatePassword, isValidEmployeeCode, normalizeEmployeeCode, passwordProblem } from '../../../shared/identity.js';

const EMPTY = { employee_code: '', full_name: '', email: '', phone: '', department: '', designation: '', date_of_joining: '', password: '' };

function CopyButton({ value }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };
  return (
    <button type="button" onClick={copy} className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white hover:text-navy-700" aria-label="Copy">
      {copied ? <Check className="size-4 text-emerald-600" /> : <Copy className="size-4" />}
    </button>
  );
}

/** Shown once after creating an employee or resetting a password. */
export function CredentialsModal({ credentials, onClose }) {
  return (
    <Modal
      open={Boolean(credentials)}
      onClose={onClose}
      title={credentials?.title ?? 'Login details'}
      description="Share these details with the employee privately. The password is not stored anywhere and cannot be shown again."
      icon={ShieldCheck}
      size="sm"
      footer={<Button onClick={onClose}>Done</Button>}
    >
      {credentials && (
        <div className="space-y-3">
          {[
            ['Employee', credentials.name],
            ['Employee ID (login)', credentials.loginId],
            ['Password', credentials.password],
          ].map(([label, value]) => (
            <div key={label} className="flex items-center justify-between gap-3 rounded-2xl bg-slate-50 px-4 py-3 ring-1 ring-slate-100">
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-500">{label}</p>
                <p className={`truncate text-sm font-semibold text-navy-950 ${label !== 'Employee' ? 'font-mono tracking-wide' : ''}`}>{value}</p>
              </div>
              {label !== 'Employee' && <CopyButton value={value} />}
            </div>
          ))}
          <Alert tone="warning">Ask the employee to keep the password confidential. You can reset it any time.</Alert>
        </div>
      )}
    </Modal>
  );
}

function validate(form, isEdit) {
  const e = {};
  if (!isValidEmployeeCode(form.employee_code)) e.employee_code = '2–20 characters: letters, numbers, - or _';
  if (form.full_name.trim().length < 2) e.full_name = 'Full name is required';
  if (form.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email.trim())) e.email = 'Invalid email address';
  if (form.phone && !/^[0-9+() -]{7,20}$/.test(form.phone.trim())) e.phone = 'Invalid phone number';
  if (!isEdit) {
    const p = passwordProblem(form.password);
    if (p) e.password = p;
  }
  return e;
}

export function EmployeeFormModal({ open, employee, onClose, onSaved }) {
  const isEdit = Boolean(employee);
  const toast = useToast();
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState('');

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setServerError('');
    setForm(
      employee
        ? {
            employee_code: employee.employee_code,
            full_name: employee.full_name,
            email: employee.email ?? '',
            phone: employee.phone ?? '',
            department: employee.department ?? '',
            designation: employee.designation ?? '',
            date_of_joining: employee.date_of_joining ?? '',
            password: '',
          }
        : { ...EMPTY, password: generatePassword(10) },
    );
  }, [open, employee]);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: key === 'employee_code' ? normalizeEmployeeCode(e.target.value) : e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    const v = validate(form, isEdit);
    setErrors(v);
    if (Object.keys(v).length) return;
    setSaving(true);
    setServerError('');
    try {
      const payload = {
        employee_code: form.employee_code,
        full_name: form.full_name,
        email: form.email || null,
        phone: form.phone || null,
        department: form.department || null,
        designation: form.designation || null,
        date_of_joining: form.date_of_joining || null,
      };
      if (isEdit) {
        const res = await adminApi('update-employee', { ...payload, employee_id: employee.id });
        toast.success(`${res.employee.full_name}'s details were updated.`);
        onSaved(res.employee);
      } else {
        const res = await adminApi('create-employee', { ...payload, password: form.password });
        toast.success(`${res.employee.full_name} was added.`, { title: 'Employee created' });
        onSaved(res.employee, { title: 'Employee created', name: res.employee.full_name, loginId: res.login_id, password: form.password });
      }
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isEdit ? 'Edit employee' : 'Add employee'}
      description={isEdit ? `Update details for ${employee?.full_name}.` : 'Creates the employee profile and their login.'}
      icon={isEdit ? UserRoundPen : UserPlus}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form="employee-form" loading={saving}>{isEdit ? 'Save changes' : 'Create employee'}</Button>
        </>
      }
    >
      <form id="employee-form" onSubmit={submit} className="grid grid-cols-1 gap-4 sm:grid-cols-2" noValidate>
        {serverError && <Alert tone="error" className="sm:col-span-2">{serverError}</Alert>}
        <Input
          label="Employee ID"
          required
          value={form.employee_code}
          onChange={set('employee_code')}
          error={errors.employee_code}
          hint={isEdit ? 'Changing the ID also changes the login ID.' : 'Used to sign in. e.g. PQ001'}
          placeholder="PQ001"
          className="font-mono uppercase"
          maxLength={20}
          autoComplete="off"
        />
        <Input label="Full name" required value={form.full_name} onChange={set('full_name')} error={errors.full_name} maxLength={100} autoComplete="off" />
        <Input label="Department" value={form.department} onChange={set('department')} maxLength={60} placeholder="e.g. Production" />
        <Input label="Designation" value={form.designation} onChange={set('designation')} maxLength={60} placeholder="e.g. Goldsmith" />
        <Input label="Phone" type="tel" value={form.phone} onChange={set('phone')} error={errors.phone} maxLength={20} placeholder="+91 98xxxxxxxx" />
        <Input label="Email (optional)" type="email" value={form.email} onChange={set('email')} error={errors.email} maxLength={254} hint="For contact only — not used to sign in." />
        <Input label="Date of joining" type="date" value={form.date_of_joining} onChange={set('date_of_joining')} hint="Days before this are not counted as absent." />
        {!isEdit && (
          <div>
            <Input
              label="Initial password"
              required
              value={form.password}
              onChange={set('password')}
              error={errors.password}
              className="pr-11 font-mono"
              maxLength={72}
              autoComplete="new-password"
            />
            <button
              type="button"
              onClick={() => setForm((f) => ({ ...f, password: generatePassword(10) }))}
              className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700"
            >
              <RefreshCw className="size-3" /> Generate strong password
            </button>
          </div>
        )}
      </form>
    </Modal>
  );
}

export function ResetPasswordModal({ employee, onClose, onDone }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (employee) {
      setPassword(generatePassword(10));
      setError('');
    }
  }, [employee]);

  const submit = async (e) => {
    e.preventDefault();
    const p = passwordProblem(password);
    if (p) {
      setError(p);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const res = await adminApi('reset-password', { employee_id: employee.id, password });
      onDone({ title: 'Password reset', name: employee.full_name, loginId: res.login_id, password });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(employee)}
      onClose={onClose}
      title="Reset password"
      description={employee ? `Set a new password for ${employee.full_name} (${employee.employee_code}).` : ''}
      icon={KeyRound}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form="reset-form" loading={saving} icon={KeyRound}>Reset password</Button>
        </>
      }
    >
      <form id="reset-form" onSubmit={submit} className="space-y-4" noValidate>
        <Input
          label="New password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={error}
          className="font-mono"
          maxLength={72}
          autoComplete="new-password"
          hint="At least 8 characters with letters and numbers."
        />
        <button
          type="button"
          onClick={() => setPassword(generatePassword(10))}
          className="inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700"
        >
          <RefreshCw className="size-3" /> Generate strong password
        </button>
        <Alert tone="info">The employee will be signed out of all devices and must use the new password.</Alert>
      </form>
    </Modal>
  );
}

export function EmployeeStatusModal({ employee, onClose, onDone }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const activating = employee ? !employee.is_active : false;

  useEffect(() => {
    if (employee) {
      setReason('');
      setError('');
    }
  }, [employee]);

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      const res = await adminApi('set-employee-status', { employee_id: employee.id, is_active: activating, reason: reason || undefined });
      toast.success(`${res.employee.full_name} was ${activating ? 'activated' : 'deactivated'}.`);
      onDone(res.employee);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(employee)}
      onClose={onClose}
      title={activating ? 'Activate employee' : 'Deactivate employee'}
      description={employee ? `${employee.full_name} (${employee.employee_code})` : ''}
      icon={activating ? ShieldCheck : ShieldOff}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant={activating ? 'success' : 'danger'} loading={saving} onClick={submit}>
            {activating ? 'Activate' : 'Deactivate'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error && <Alert tone="error">{error}</Alert>}
        <p className="text-sm text-slate-600">
          {activating
            ? 'The employee will be able to sign in and mark attendance again.'
            : 'The employee will be signed out immediately and will not be able to sign in or mark attendance. Their attendance history is kept.'}
        </p>
        <Textarea label="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="e.g. Resigned on 30 Nov" />
      </div>
    </Modal>
  );
}
