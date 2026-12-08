import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Briefcase, Building2, CalendarDays, Clock3, IdCard, KeyRound, LogOut, Mail, MapPin, Phone, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { Card, CardHeader } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Alert } from '../../components/ui/Feedback';
import { Avatar } from '../../components/ui/Layout';
import { WEEKDAY_NAMES } from '../../lib/config';
import { useDeviceStatus } from '../../hooks/useDeviceStatus';
import { DeviceStatusCard, RegisterDeviceModal } from '../../components/device/DeviceCards';
import { formatClockTime, formatDateKey } from '../../lib/time';

function Row({ icon: Icon, label, value }) {
  return (
    <li className="flex items-center gap-3.5 px-4 py-3.5 sm:px-5">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-slate-50 text-slate-500 ring-1 ring-slate-200/70 ring-inset">
        <Icon className="size-[18px]" />
      </span>
      <span className="flex-1 text-sm text-slate-500">{label}</span>
      <span className="max-w-[60%] truncate text-right text-sm font-semibold text-navy-950">{value || '—'}</span>
    </li>
  );
}

export default function EmployeeProfile() {
  const { employee, signOut } = useAuth();
  const { settings } = useOffice();
  const toast = useToast();
  const navigate = useNavigate();
  const device = useDeviceStatus();
  const [registerOpen, setRegisterOpen] = useState(false);

  const handleSignOut = async () => {
    await signOut();
    toast.info('You have been signed out securely.');
    navigate('/login', { replace: true });
  };

  const offDays = (settings?.weekly_off_days ?? []).map((d) => WEEKDAY_NAMES[d]).join(', ');

  return (
    <div className="mx-auto max-w-3xl space-y-5 sm:space-y-6">
      {/* Identity card */}
      <div className="bg-hero relative overflow-hidden rounded-[28px] p-6 text-white shadow-elevated sm:p-8">
        <div className="bg-grid pointer-events-none absolute inset-0 opacity-50 [mask-image:radial-gradient(ellipse_at_top_right,black,transparent_70%)]" />
        <div className="relative flex flex-col items-center gap-4 text-center sm:flex-row sm:text-left">
          <Avatar name={employee.full_name} size="xl" className="ring-4 ring-white/20" />
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-extrabold tracking-tight sm:text-[28px]">{employee.full_name}</h1>
            <p className="mt-1 text-sm text-navy-200">{[employee.designation, employee.department].filter(Boolean).join(' · ') || 'Employee'}</p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2 sm:justify-start">
              <span className="rounded-lg bg-white/10 px-2.5 py-1 font-mono text-xs font-bold tracking-wider ring-1 ring-white/15">{employee.employee_code}</span>
              <Badge tone={employee.is_active ? 'green' : 'slate'} dot>{employee.is_active ? 'Active' : 'Inactive'}</Badge>
            </div>
          </div>
        </div>
      </div>

      <Card>
        <CardHeader title="My details" icon={IdCard} />
        <ul className="divide-y divide-slate-100">
          <Row icon={IdCard} label="Employee ID" value={employee.employee_code} />
          <Row icon={Briefcase} label="Designation" value={employee.designation} />
          <Row icon={Building2} label="Department" value={employee.department} />
          <Row icon={CalendarDays} label="Date of joining" value={employee.date_of_joining ? formatDateKey(employee.date_of_joining) : null} />
          <Row icon={Phone} label="Phone" value={employee.phone} />
          <Row icon={Mail} label="Email" value={employee.email} />
        </ul>
      </Card>

      <DeviceStatusCard device={device} onRegister={() => setRegisterOpen(true)} desktop={employee.attendance_mode === 'desktop'} />

      {settings && (
        <Card>
          <CardHeader title="Office & working hours" icon={Clock3} tone="violet" />
          <ul className="divide-y divide-slate-100">
            <Row icon={Building2} label="Office" value={settings.office_name} />
            <Row icon={Clock3} label="Working hours" value={`${formatClockTime(settings.work_start_time)} – ${formatClockTime(settings.work_end_time)}`} />
            <Row icon={ShieldCheck} label="Late after" value={`${settings.late_grace_minutes} min grace`} />
            <Row icon={CalendarDays} label="Weekly off" value={offDays || 'None'} />
            <Row icon={MapPin} label="Attendance zone" value={`${settings.radius_m} m around office`} />
          </ul>
          {settings.address && <p className="border-t border-slate-100 px-4 py-3.5 text-xs leading-relaxed text-slate-500 sm:px-5">{settings.address}</p>}
        </Card>
      )}

      <Alert tone="info" icon={KeyRound}>
        Need to change your password or update your details? Please contact your administrator.
      </Alert>

      <Button variant="secondary" size="lg" icon={LogOut} className="w-full text-rose-600" onClick={handleSignOut}>
        Sign out
      </Button>

      <RegisterDeviceModal
        open={registerOpen}
        replacement={Boolean(device.pendingGrant)}
        desktop={employee.attendance_mode === 'desktop'}
        onClose={() => setRegisterOpen(false)}
        onRegistered={() => {
          setRegisterOpen(false);
          device.reload();
        }}
      />
    </div>
  );
}
