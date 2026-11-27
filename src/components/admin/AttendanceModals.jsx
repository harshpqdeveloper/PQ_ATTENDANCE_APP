import { useEffect, useMemo, useState } from 'react';
import { ClipboardPen, MapPin, Trash2 } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Input, Select, Textarea } from '../ui/Field';
import { Alert } from '../ui/Feedback';
import { supabase } from '../../lib/supabase';
import { errorMessage } from '../../lib/errors';
import { formatDistance, mapsUrl } from '../../lib/geo';
import { formatDateKey, formatDateTime, istTimeHHMM, istToISO } from '../../lib/time';
import { useToast } from '../../context/ToastContext';
import { useOffice } from '../../context/OfficeContext';

function GpsEvidence({ label, lat, lng, accuracy, distance }) {
  if (lat == null || lng == null) return null;
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2 text-xs ring-1 ring-slate-100">
      <span className="flex items-center gap-1.5 font-medium text-slate-600">
        <MapPin className="size-3.5 text-brand-500" /> {label}: {formatDistance(distance)} from office · ±{Math.round(accuracy ?? 0)} m
      </span>
      <a href={mapsUrl(lat, lng)} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-600 hover:underline">Map</a>
    </div>
  );
}

/**
 * Create a missed attendance entry or correct an existing one.
 * Calls admin_save_attendance(), which validates and writes the audit log.
 */
export function AttendanceEditModal({ open, record, employee, dateKey, employees, onClose, onSaved }) {
  const toast = useToast();
  const { todayKey, now } = useOffice();
  const isEdit = Boolean(record);
  const today = todayKey();

  const [form, setForm] = useState({ employeeId: '', date: today, inTime: '', outTime: '', remarks: '', reason: '' });
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setServerError('');
    setForm({
      employeeId: record?.employee_id ?? employee?.id ?? '',
      date: record?.attendance_date ?? dateKey ?? today,
      inTime: record?.punch_in_at ? istTimeHHMM(record.punch_in_at) : '',
      outTime: record?.punch_out_at ? istTimeHHMM(record.punch_out_at) : '',
      remarks: record?.remarks ?? '',
      reason: '',
    });
  }, [open, record, employee, dateKey, today]);

  const activeEmployees = useMemo(() => (employees ?? []).filter((e) => e.is_active || e.id === form.employeeId), [employees, form.employeeId]);
  const selectedEmployee = (employees ?? []).find((e) => e.id === form.employeeId) ?? employee;

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    const v = {};
    const nowHHMM = istTimeHHMM(now());
    if (!form.employeeId) v.employeeId = 'Select an employee';
    if (!form.date) v.date = 'Select a date';
    else if (form.date > today) v.date = 'Date cannot be in the future';
    if (!form.inTime) v.inTime = 'Punch In time is required';
    else if (form.date === today && form.inTime > nowHHMM) v.inTime = 'Cannot be in the future';
    if (form.outTime) {
      if (form.inTime && form.outTime <= form.inTime) v.outTime = 'Must be after Punch In';
      else if (form.date === today && form.outTime > nowHHMM) v.outTime = 'Cannot be in the future';
    }
    if (form.reason.trim().length < 5) v.reason = 'A reason of at least 5 characters is required';
    setErrors(v);
    if (Object.keys(v).length) return;

    setSaving(true);
    setServerError('');
    try {
      const { data, error } = await supabase.rpc('admin_save_attendance', {
        p_employee_id: form.employeeId,
        p_attendance_date: form.date,
        p_punch_in_at: istToISO(form.date, form.inTime),
        p_punch_out_at: form.outTime ? istToISO(form.date, form.outTime) : null,
        p_reason: form.reason.trim(),
        p_remarks: form.remarks.trim() || null,
      });
      if (error) throw error;
      toast.success(`Attendance for ${selectedEmployee?.full_name ?? 'employee'} on ${formatDateKey(form.date)} was saved.`, { title: isEdit ? 'Attendance corrected' : 'Attendance added' });
      onSaved(data);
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
      title={isEdit ? 'Correct attendance' : 'Add missed attendance'}
      description={isEdit ? `${selectedEmployee?.full_name ?? ''} · ${formatDateKey(form.date)}` : 'Record a missed Punch In / Punch Out. Times are in IST.'}
      icon={ClipboardPen}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form="attendance-form" loading={saving}>{isEdit ? 'Save correction' : 'Add attendance'}</Button>
        </>
      }
    >
      <form id="attendance-form" onSubmit={submit} className="grid grid-cols-1 gap-4 sm:grid-cols-2" noValidate>
        {serverError && <Alert tone="error" className="sm:col-span-2">{serverError}</Alert>}
        <Select
          label="Employee"
          required
          value={form.employeeId}
          onChange={set('employeeId')}
          error={errors.employeeId}
          disabled={isEdit || Boolean(employee)}
          fieldClassName="sm:col-span-2"
        >
          <option value="">Select employee…</option>
          {activeEmployees.map((e) => (
            <option key={e.id} value={e.id}>{e.employee_code} — {e.full_name}</option>
          ))}
        </Select>
        <Input
          label="Date"
          type="date"
          required
          value={form.date}
          max={today}
          onChange={set('date')}
          error={errors.date}
          disabled={isEdit}
          fieldClassName="sm:col-span-2"
        />
        <Input label="Punch In (IST)" type="time" required value={form.inTime} onChange={set('inTime')} error={errors.inTime} />
        <Input label="Punch Out (IST)" type="time" value={form.outTime} onChange={set('outTime')} error={errors.outTime} hint="Leave empty if not punched out" />

        {isEdit && (record.punch_in_latitude != null || record.punch_out_latitude != null) && (
          <div className="space-y-2 sm:col-span-2">
            <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">Original GPS evidence</p>
            <GpsEvidence label="In" lat={record.punch_in_latitude} lng={record.punch_in_longitude} accuracy={record.punch_in_accuracy_m} distance={record.punch_in_distance_m} />
            <GpsEvidence label="Out" lat={record.punch_out_latitude} lng={record.punch_out_longitude} accuracy={record.punch_out_accuracy_m} distance={record.punch_out_distance_m} />
          </div>
        )}
        {isEdit && record.is_corrected && (
          <Alert tone="info" className="sm:col-span-2">
            Previously corrected {formatDateTime(record.corrected_at)}: “{record.correction_reason}”
          </Alert>
        )}

        <Input label="Remarks (visible to employee)" value={form.remarks} onChange={set('remarks')} maxLength={500} fieldClassName="sm:col-span-2" placeholder="Optional" />
        <Textarea
          label="Reason for change"
          required
          value={form.reason}
          onChange={set('reason')}
          error={errors.reason}
          maxLength={500}
          fieldClassName="sm:col-span-2"
          placeholder="e.g. Phone battery died — confirmed arrival with security register"
          hint="Mandatory. Stored permanently in the audit log."
        />
      </form>
    </Modal>
  );
}

export function DeleteAttendanceModal({ record, employee, onClose, onDeleted }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (record) {
      setReason('');
      setError('');
    }
  }, [record]);

  const submit = async () => {
    if (reason.trim().length < 5) {
      setError('A reason of at least 5 characters is required');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const { error: err } = await supabase.rpc('admin_delete_attendance', { p_attendance_id: record.id, p_reason: reason.trim() });
      if (err) throw err;
      toast.success('Attendance record deleted.');
      onDeleted(record);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(record)}
      onClose={onClose}
      title="Delete attendance record"
      description={record ? `${employee?.full_name ?? ''} · ${formatDateKey(record.attendance_date)}` : ''}
      icon={Trash2}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant="danger" loading={saving} onClick={submit} icon={Trash2}>Delete record</Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-600">The day will count as absent. The deleted data is preserved in the audit log.</p>
        <Textarea
          label="Reason"
          required
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          error={error}
          maxLength={500}
          placeholder="e.g. Punched by mistake while on leave"
        />
      </div>
    </Modal>
  );
}
