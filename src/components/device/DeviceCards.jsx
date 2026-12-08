import { useEffect, useState } from 'react';
import { BadgeCheck, Building2, Cloud, Fingerprint, KeyRound, Loader2, Lock, Monitor, ShieldAlert, ShieldCheck, Smartphone } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { Card, CardHeader } from '../ui/Card';
import { Input } from '../ui/Field';
import { Alert } from '../ui/Feedback';
import { useToast } from '../../context/ToastContext';
import { completeRegistration, describeDevice, deviceErrorMessage, deviceSupport, fetchRegistrationOptions } from '../../lib/device';
import { formatDateKey, formatDateTime, istDateKey } from '../../lib/time';

const PHONE_POINTS = [
  [Fingerprint, 'You will confirm with your fingerprint, face or screen-lock PIN.'],
  [Lock, 'Your fingerprint and face never leave this device. Only a public key is saved.'],
  [ShieldCheck, 'Every punch will ask for the same quick confirmation.'],
  [Smartphone, 'Changing your phone later needs approval from your administrator.'],
];

const DESKTOP_POINTS = [
  [Building2, 'Do this on your office computer while connected to the office network.'],
  [Fingerprint, 'Confirm with Windows Hello — your PIN, fingerprint or face.'],
  [KeyRound, 'If asked where to save the passkey, choose “Windows Hello” / “This Windows device”. Passkeys saved to Google or another password manager are not accepted.'],
  [Lock, 'The key stays on this computer (TPM). Only a public key is saved on the server.'],
];

/** Registers THIS device (passkey) for the signed-in employee. */
export function RegisterDeviceModal({ open, onClose, onRegistered, replacement = false, desktop = false }) {
  const toast = useToast();
  const [phase, setPhase] = useState('checking'); // checking | ready | unsupported | error | registering
  const [message, setMessage] = useState('');
  const [options, setOptions] = useState(null);
  const [name, setName] = useState('');

  const prepare = async () => {
    setPhase('checking');
    setMessage('');
    const support = await deviceSupport({ desktop });
    if (!support.ok) {
      setPhase('unsupported');
      setMessage(support.reason);
      return;
    }
    try {
      // Fetched in advance so the Register tap can open the system prompt
      // immediately (Safari only allows it directly from a tap).
      setOptions(await fetchRegistrationOptions());
      setPhase('ready');
    } catch (err) {
      setPhase('error');
      setMessage(deviceErrorMessage(err, 'register'));
    }
  };

  useEffect(() => {
    if (!open) return;
    setName(describeDevice(navigator.userAgent).name);
    prepare();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const register = async () => {
    if (!options) return;
    setPhase('registering');
    setMessage('');
    try {
      const binding = await completeRegistration(options, name);
      toast.success(`${binding.device_name} is now your registered attendance device.`, { title: 'Device registered' });
      onRegistered?.(binding);
    } catch (err) {
      setMessage(deviceErrorMessage(err, 'register'));
      setOptions(null);
      setPhase('error');
    }
  };

  return (
    <Modal
      open={open}
      onClose={phase === 'registering' ? undefined : onClose}
      dismissible={phase !== 'registering'}
      title={desktop ? (replacement ? 'Register your office desktop' : 'Register this office desktop') : replacement ? 'Register your new device' : 'Register this device'}
      description={desktop
        ? 'Only this computer, on your office network, will be able to mark your attendance.'
        : 'Only your registered device will be able to mark your attendance.'}
      icon={desktop ? Monitor : Fingerprint}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={phase === 'registering'}>Not now</Button>
          {phase === 'error' ? (
            <Button onClick={prepare}>Try again</Button>
          ) : (
            <Button icon={Fingerprint} loading={phase === 'registering' || phase === 'checking'} disabled={phase !== 'ready'} onClick={register}>
              Register device
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <ul className="space-y-2.5 text-sm text-slate-600">
          {(desktop ? DESKTOP_POINTS : PHONE_POINTS).map(([Icon, text]) => (
            <li key={text} className="flex gap-2.5">
              <Icon className="mt-0.5 size-4 shrink-0 text-brand-600" />
              {text}
            </li>
          ))}
        </ul>
        <Input label="Device name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} hint="Helps your administrator recognise this device." disabled={phase === 'registering'} />
        {phase === 'unsupported' && <Alert tone="warning" icon={ShieldAlert}>{message}</Alert>}
        {phase === 'error' && message && <Alert tone="error" icon={ShieldAlert}>{message}</Alert>}
        {phase === 'checking' && (
          <p className="flex items-center gap-2 text-xs text-slate-500"><Loader2 className="size-3.5 animate-spin" /> Checking this device…</p>
        )}
      </div>
    </Modal>
  );
}

export function DeviceTypeBadge({ binding }) {
  if (!binding) return null;
  return binding.backup_eligible ? (
    <Badge tone="blue"><Cloud className="size-3" />Synced passkey</Badge>
  ) : (
    <Badge tone="green"><BadgeCheck className="size-3" />This device only</Badge>
  );
}

/** Employee-facing summary of the registered device. */
export function DeviceStatusCard({ device, onRegister, desktop = false }) {
  if (!device.available) return null;
  const { active, blocked, pendingGrant, canRegister, enforced } = device;

  return (
    <Card>
      <CardHeader
        title="Attendance device"
        subtitle={desktop ? 'Office desktop · Windows Hello' : enforced ? 'Required for punching' : 'Device verification'}
        icon={desktop ? Monitor : Smartphone}
        tone={active ? 'emerald' : blocked ? 'rose' : 'brand'}
        actions={
          active ? <Badge tone="green" dot>Registered</Badge> : blocked ? <Badge tone="red" dot>Blocked</Badge> : <Badge tone={enforced ? 'red' : 'amber'} dot>Not registered</Badge>
        }
      />
      <div className="p-4 sm:p-5">
        {active ? (
          <div className="flex items-start gap-3.5">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-100">
              <Fingerprint className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold text-navy-950">{active.device_name || active.device_type || 'Registered device'}</p>
              <p className="mt-0.5 text-xs text-slate-500">
                Registered {formatDateKey(istDateKey(active.registered_at))}
                {active.last_verified_at && ` · Last verified ${formatDateTime(active.last_verified_at)}`}
              </p>
              <div className="mt-2"><DeviceTypeBadge binding={active} /></div>
            </div>
          </div>
        ) : blocked ? (
          <Alert tone="error" icon={ShieldAlert}>
            Your registered device ({blocked.device_name || 'device'}) is blocked{blocked.revoke_reason ? `: ${blocked.revoke_reason}` : ''}. Please contact your administrator.
          </Alert>
        ) : canRegister ? (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">
              {pendingGrant
                ? `Your administrator approved a new device. Register it before ${formatDateTime(pendingGrant.expires_at)}.`
                : desktop
                  ? 'Register your office desktop with Windows Hello. Do it on that computer while connected to the office network.'
                  : enforced
                  ? 'Register this phone to punch in and out. It takes a few seconds.'
                  : 'Register this phone now. Soon, attendance can only be marked from your registered device.'}
            </p>
            <Button icon={Fingerprint} onClick={onRegister} className="w-full sm:w-auto">Register this device</Button>
          </div>
        ) : (
          <Alert tone="warning" icon={ShieldAlert}>
            Your previous device access was revoked. Ask your administrator to approve a replacement, then register your new device here.
          </Alert>
        )}
      </div>
    </Card>
  );
}
