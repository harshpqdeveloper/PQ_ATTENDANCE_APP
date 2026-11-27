import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarPlus, ClipboardList, FileSpreadsheet, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { matchesEmployee, useEmployees } from '../../hooks/useEmployees';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Input, Select } from '../../components/ui/Field';
import { Alert, EmptyState, ErrorState, PageLoader } from '../../components/ui/Feedback';
import { EmployeeCell, PageHeader, SegmentedControl, TableWrap } from '../../components/ui/Layout';
import { MonthPicker } from '../../components/attendance/MonthPicker';
import { DayStatusBadges, SourceTag } from '../../components/attendance/StatusBadges';
import { AttendanceEditModal, DeleteAttendanceModal } from '../../components/admin/AttendanceModals';
import { dayStatus, holidayMapOf, joinDateKey } from '../../lib/attendance';
import { formatDistance } from '../../lib/geo';
import { errorMessage } from '../../lib/errors';
import { addDays, dateKeysBetween, formatDateKey, formatDuration, formatTime, monthLabel, monthRange, weekdayShort } from '../../lib/time';

const MAX_RANGE_DAYS = 93;

export default function AttendancePage() {
  const { settings, holidays, todayKey } = useOffice();
  const toast = useToast();
  const today = todayKey();
  const { employees, byId, status: empStatus, error: empError } = useEmployees();

  const [mode, setMode] = useState('day');
  const [day, setDay] = useState(today);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [range, setRange] = useState({ from: addDays(today, -6), to: today });
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const [records, setRecords] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [editState, setEditState] = useState(null); // { record?, employee?, dateKey? }
  const [deleting, setDeleting] = useState(null);
  const [exporting, setExporting] = useState(false);

  const period = useMemo(() => {
    if (mode === 'day') return { start: day, end: day, label: formatDateKey(day) };
    if (mode === 'month') {
      const r = monthRange(month);
      return { start: r.start, end: r.end, label: monthLabel(month) };
    }
    return { start: range.from, end: range.to, label: `${formatDateKey(range.from)} – ${formatDateKey(range.to)}` };
  }, [mode, day, month, range]);

  const rangeError = useMemo(() => {
    if (mode !== 'range') return null;
    if (!range.from || !range.to) return 'Choose both dates.';
    if (range.from > range.to) return '“From” must be before “To”.';
    if (dateKeysBetween(range.from, range.to).length > MAX_RANGE_DAYS) return `Choose at most ${MAX_RANGE_DAYS} days.`;
    return null;
  }, [mode, range]);

  const load = useCallback(async () => {
    if (rangeError) return;
    setStatus('loading');
    const { data, error: err } = await supabase
      .from('attendance')
      .select('*')
      .gte('attendance_date', period.start)
      .lte('attendance_date', period.end)
      .order('attendance_date', { ascending: false })
      .order('punch_in_at', { ascending: true });
    if (err) {
      setError(err);
      setStatus('error');
      return;
    }
    setRecords(data ?? []);
    setStatus('ready');
  }, [period.start, period.end, rangeError]);

  useEffect(() => {
    load();
  }, [load]);

  const rows = useMemo(() => {
    const holidayMap = holidayMapOf(holidays);
    const list = records.map((record) => {
      const employee = byId.get(record.employee_id);
      return {
        key: record.id,
        employee,
        dateKey: record.attendance_date,
        ...dayStatus({ dateKey: record.attendance_date, todayKey: today, record, settings, holidayMap, joinKey: null }),
      };
    });
    if (mode === 'day') {
      const present = new Set(records.map((r) => r.employee_id));
      for (const employee of employees) {
        if (!employee.is_active || present.has(employee.id)) continue;
        const d = dayStatus({ dateKey: day, todayKey: today, record: null, settings, holidayMap, joinKey: joinDateKey(employee) });
        if (d.status === 'not_joined' || d.status === 'upcoming') continue;
        list.push({ key: `none-${employee.id}`, employee, dateKey: day, ...d });
      }
    }
    return list;
  }, [records, employees, byId, holidays, settings, today, mode, day]);

  const filtered = useMemo(() => rows.filter((r) => {
    if (!matchesEmployee(r.employee, query)) return false;
    switch (statusFilter) {
      case 'present': return Boolean(r.record?.punch_in_at);
      case 'late': return r.isLate;
      case 'missing_out': return r.missingPunchOut;
      case 'corrected': return Boolean(r.record?.is_corrected);
      case 'absent': return !r.record;
      default: return true;
    }
  }), [rows, query, statusFilter]);

  const totals = useMemo(() => {
    const withRecord = filtered.filter((r) => r.record);
    return {
      records: withRecord.length,
      minutes: withRecord.reduce((s, r) => s + (r.record.work_minutes ?? 0), 0),
      late: withRecord.filter((r) => r.isLate).length,
      missing: withRecord.filter((r) => r.missingPunchOut).length,
    };
  }, [filtered]);

  const exportExcel = async () => {
    const exportRows = filtered.filter((r) => r.record).map((r) => ({ ...r.record, employee: r.employee }));
    if (!exportRows.length) {
      toast.warning('There are no attendance records to export for this filter.');
      return;
    }
    setExporting(true);
    try {
      const { exportAttendanceRecords } = await import('../../lib/excel');
      await exportAttendanceRecords({
        title: `Attendance · ${period.label}`,
        rows: exportRows,
        filename: `PQ-Attendance-${period.start}${period.end !== period.start ? `_to_${period.end}` : ''}.xlsx`,
      });
      toast.success(`Exported ${exportRows.length} records to Excel.`);
    } catch (err) {
      toast.error(errorMessage(err, 'Export failed.'));
    } finally {
      setExporting(false);
    }
  };

  const onSaved = () => {
    setEditState(null);
    load();
  };

  if (empStatus === 'loading') return <PageLoader />;
  if (empStatus === 'error') return <Card><ErrorState error={empError} /></Card>;

  return (
    <div>
      <PageHeader
        title="Attendance records"
        subtitle="Search, filter, correct missed punches and export. Every change requires a reason and is audited."
        actions={
          <>
            <Button variant="secondary" icon={FileSpreadsheet} loading={exporting} onClick={exportExcel}>Export Excel</Button>
            <Button icon={CalendarPlus} onClick={() => setEditState({ dateKey: mode === 'day' ? day : today })}>Add missed attendance</Button>
          </>
        }
      />

      <Card>
        <div className="space-y-4 border-b border-slate-100 p-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
            <div className="flex flex-wrap items-end gap-3">
              <SegmentedControl
                value={mode}
                onChange={(m) => { setMode(m); if (m !== 'day' && statusFilter === 'absent') setStatusFilter('all'); }}
                options={[{ value: 'day', label: 'Day' }, { value: 'month', label: 'Month' }, { value: 'range', label: 'Date range' }]}
              />
              {mode === 'day' && (
                <Input type="date" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Date" className="w-44" />
              )}
              {mode === 'month' && <MonthPicker value={month} onChange={setMonth} max={today.slice(0, 7)} />}
              {mode === 'range' && (
                <div className="flex items-end gap-2">
                  <Input type="date" label="From" value={range.from} max={today} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} className="w-40" />
                  <Input type="date" label="To" value={range.to} max={today} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} className="w-40" />
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="relative w-full sm:w-60">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Employee ID or name" className="input pl-9" aria-label="Search by employee" />
              </div>
              <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Status filter" className="w-48">
                <option value="all">All statuses</option>
                <option value="present">Present</option>
                <option value="late">Late</option>
                <option value="missing_out">Missing punch out</option>
                <option value="corrected">Corrected by admin</option>
                {mode === 'day' && <option value="absent">Absent / not punched in</option>}
              </Select>
            </div>
          </div>
          {rangeError && <Alert tone="warning">{rangeError}</Alert>}
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-500">
            <span><b className="text-navy-950 tabular-nums">{totals.records}</b> records</span>
            <span><b className="text-navy-950 tabular-nums">{formatDuration(totals.minutes)}</b> total working hours</span>
            <span><b className="text-amber-600 tabular-nums">{totals.late}</b> late</span>
            <span><b className="text-rose-600 tabular-nums">{totals.missing}</b> missing punch out</span>
            <span className="text-slate-400">· {period.label}</span>
          </div>
        </div>

        {status === 'error' ? (
          <ErrorState error={error} onRetry={load} />
        ) : status === 'loading' ? (
          <PageLoader />
        ) : filtered.length === 0 ? (
          <EmptyState icon={ClipboardList} title="No attendance found" description="Try another date, month or filter." />
        ) : (
          <TableWrap>
            <table className="table-modern">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Employee</th>
                  <th>Punch In</th>
                  <th>Punch Out</th>
                  <th>Hours</th>
                  <th>GPS (in / out)</th>
                  <th>Status</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={r.key}>
                    <td>
                      <p className="font-medium text-slate-900">{formatDateKey(r.dateKey)}</p>
                      <p className="text-xs text-slate-500">{weekdayShort(r.dateKey)}</p>
                    </td>
                    <td><EmployeeCell employee={r.employee} /></td>
                    <td className="tabular-nums">
                      {r.record ? <>{formatTime(r.record.punch_in_at)}<SourceTag source={r.record.punch_in_source} /></> : '—'}
                    </td>
                    <td className="tabular-nums">
                      {r.record?.punch_out_at ? <>{formatTime(r.record.punch_out_at)}<SourceTag source={r.record.punch_out_source} /></> : '—'}
                    </td>
                    <td className="font-medium tabular-nums">{r.record?.work_minutes != null ? formatDuration(r.record.work_minutes) : '—'}</td>
                    <td className="text-xs text-slate-500 tabular-nums">
                      {r.record ? `${formatDistance(r.record.punch_in_distance_m)} / ${formatDistance(r.record.punch_out_distance_m)}` : '—'}
                    </td>
                    <td><DayStatusBadges day={r} /></td>
                    <td>
                      <div className="flex justify-end gap-1">
                        {r.record ? (
                          <>
                            <Button variant="ghost" size="xs" icon={Pencil} onClick={() => setEditState({ record: r.record })}>Edit</Button>
                            <Button variant="ghost" size="xs" icon={Trash2} className="text-rose-600 hover:bg-rose-50 hover:text-rose-700" onClick={() => setDeleting(r.record)} aria-label="Delete record" />
                          </>
                        ) : (
                          <Button variant="soft" size="xs" icon={Plus} onClick={() => setEditState({ employee: r.employee, dateKey: r.dateKey })}>Add</Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>

      <AttendanceEditModal
        open={Boolean(editState)}
        record={editState?.record}
        employee={editState?.employee}
        dateKey={editState?.dateKey}
        employees={employees}
        onClose={() => setEditState(null)}
        onSaved={onSaved}
      />
      <DeleteAttendanceModal
        record={deleting}
        employee={deleting ? byId.get(deleting.employee_id) : null}
        onClose={() => setDeleting(null)}
        onDeleted={() => {
          setDeleting(null);
          load();
        }}
      />
    </div>
  );
}
