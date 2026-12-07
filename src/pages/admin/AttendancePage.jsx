import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlarmClock, CalendarPlus, ClipboardList, FileSpreadsheet, Hourglass, Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useOffice } from '../../context/OfficeContext';
import { useToast } from '../../context/ToastContext';
import { matchesEmployee, useEmployees } from '../../hooks/useEmployees';
import { Card } from '../../components/ui/Card';
import { Button, IconButton } from '../../components/ui/Button';
import { Input, SearchInput, Select } from '../../components/ui/Field';
import { Alert, EmptyState, ErrorState, InlineLoader, PageLoader } from '../../components/ui/Feedback';
import { Avatar, EmployeeCell, MobileList, PageHeader, SegmentedControl, TableWrap } from '../../components/ui/Layout';
import { MonthPicker } from '../../components/attendance/MonthPicker';
import { DateBlock, DayStatusBadges, SourceTag } from '../../components/attendance/StatusBadges';
import { PunchLocation, PunchLocations } from '../../components/attendance/PunchLocation';
import { AttendanceEditModal, DeleteAttendanceModal } from '../../components/admin/AttendanceModals';
import { dayStatus, holidayMapOf, joinDateKey } from '../../lib/attendance';
import { errorMessage } from '../../lib/errors';
import { addDays, dateKeysBetween, formatDateKey, formatDuration, formatTime, monthLabel, monthRange, weekdayShort } from '../../lib/time';

const MAX_RANGE_DAYS = 93;

function SummaryChip({ icon: Icon, label, value, tone }) {
  const tones = {
    navy: 'bg-navy-50 text-navy-700 ring-navy-100',
    blue: 'bg-brand-50 text-brand-700 ring-brand-100',
    amber: 'bg-amber-50 text-amber-700 ring-amber-100',
    red: 'bg-rose-50 text-rose-700 ring-rose-100',
  };
  return (
    <div className={`flex items-center gap-2.5 rounded-xl px-3 py-2 ring-1 ring-inset ${tones[tone]}`}>
      <Icon className="size-4 shrink-0" />
      <span className="text-xs font-medium">{label}</span>
      <span className="ml-auto font-display text-sm font-extrabold tabular-nums">{value}</span>
    </div>
  );
}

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
    const list = records.map((record) => ({
      key: record.id,
      employee: byId.get(record.employee_id),
      dateKey: record.attendance_date,
      ...dayStatus({ dateKey: record.attendance_date, todayKey: today, record, settings, holidayMap, joinKey: null }),
    }));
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

  if (empStatus === 'loading') return <PageLoader />;
  if (empStatus === 'error') return <Card><ErrorState error={empError} /></Card>;

  const rowActions = (r, mobile = false) =>
    r.record ? (
      mobile ? (
        <div className="flex gap-2">
          <Button variant="secondary" size="xs" icon={Pencil} onClick={() => setEditState({ record: r.record })}>Edit</Button>
          <Button variant="secondary" size="xs" icon={Trash2} className="text-rose-600" onClick={() => setDeleting(r.record)} aria-label="Delete record" />
        </div>
      ) : (
        <div className="flex justify-end gap-0.5">
          <IconButton icon={Pencil} label="Correct attendance" onClick={() => setEditState({ record: r.record })} />
          <IconButton icon={Trash2} label="Delete record" tone="danger" onClick={() => setDeleting(r.record)} />
        </div>
      )
    ) : (
      <Button variant="soft" size="xs" icon={Plus} onClick={() => setEditState({ employee: r.employee, dateKey: r.dateKey })}>Add</Button>
    );

  return (
    <div>
      <PageHeader
        eyebrow="Management"
        title="Attendance records"
        subtitle="Search, filter, correct missed punches and export. Every change needs a reason and is audited."
        actions={
          <>
            <Button variant="secondary" icon={FileSpreadsheet} loading={exporting} onClick={exportExcel}>Export Excel</Button>
            <Button icon={CalendarPlus} onClick={() => setEditState({ dateKey: mode === 'day' ? day : today })}>Add missed punch</Button>
          </>
        }
      />

      <Card>
        <div className="space-y-4 border-b border-slate-100 p-4 sm:p-5">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
              <SegmentedControl
                value={mode}
                onChange={(m) => { setMode(m); if (m !== 'day' && statusFilter === 'absent') setStatusFilter('all'); }}
                options={[{ value: 'day', label: 'Day' }, { value: 'month', label: 'Month' }, { value: 'range', label: 'Range' }]}
              />
              {mode === 'day' && (
                <Input type="date" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Date" fieldClassName="sm:w-48" />
              )}
              {mode === 'month' && <MonthPicker value={month} onChange={setMonth} max={today.slice(0, 7)} className="w-full sm:w-auto" />}
              {mode === 'range' && (
                <div className="grid grid-cols-2 gap-2">
                  <Input type="date" label="From" value={range.from} max={today} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
                  <Input type="date" label="To" value={range.to} max={today} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
                </div>
              )}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:items-end">
              <SearchInput value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Employee ID or name" className="lg:w-60" aria-label="Search by employee" />
              <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Status filter" fieldClassName="lg:w-52">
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
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <SummaryChip icon={ClipboardList} label="Records" value={totals.records} tone="navy" />
            <SummaryChip icon={Hourglass} label="Total hours" value={formatDuration(totals.minutes)} tone="blue" />
            <SummaryChip icon={AlarmClock} label="Late" value={totals.late} tone="amber" />
            <SummaryChip icon={TriangleAlert} label="No punch out" value={totals.missing} tone="red" />
          </div>
          <p className="text-xs font-medium text-slate-400">Showing {period.label}</p>
        </div>

        {status === 'error' ? (
          <ErrorState error={error} onRetry={load} />
        ) : status === 'loading' ? (
          <InlineLoader />
        ) : filtered.length === 0 ? (
          <EmptyState icon={ClipboardList} title="No attendance found" description="Try another date, month or filter." />
        ) : (
          <>
            <TableWrap className="hidden md:block">
              <table className="table-modern">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Employee</th>
                    <th>Punch In</th>
                    <th>Punch Out</th>
                    <th>Hours</th>
                    <th>GPS location (in / out)</th>
                    <th>Status</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((r) => (
                    <tr key={r.key}>
                      <td>
                        <p className="font-semibold text-slate-900">{formatDateKey(r.dateKey)}</p>
                        <p className="text-xs text-slate-500">{weekdayShort(r.dateKey)}</p>
                      </td>
                      <td><EmployeeCell employee={r.employee} /></td>
                      <td className="font-medium tabular-nums">{r.record ? <>{formatTime(r.record.punch_in_at)}<SourceTag source={r.record.punch_in_source} /></> : '—'}</td>
                      <td className="font-medium tabular-nums">{r.record?.punch_out_at ? <>{formatTime(r.record.punch_out_at)}<SourceTag source={r.record.punch_out_source} /></> : '—'}</td>
                      <td className="font-semibold text-navy-950 tabular-nums">{r.record?.work_minutes != null ? formatDuration(r.record.work_minutes) : '—'}</td>
                      <td><PunchLocations record={r.record} /></td>
                      <td><DayStatusBadges day={r} /></td>
                      <td className="text-right">{rowActions(r)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>

            <MobileList>
              {filtered.map((r) => (
                <li key={r.key} className="px-4 py-4">
                  <div className="flex items-center gap-3">
                    {mode === 'day' ? <Avatar name={r.employee?.full_name} /> : <DateBlock dateKey={r.dateKey} highlight={r.dateKey === today} />}
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-navy-950">{r.employee?.full_name ?? 'Unknown'}</p>
                      <p className="truncate text-xs text-slate-500">
                        <span className="font-mono">{r.employee?.employee_code}</span>
                        {mode !== 'day' && ` · ${formatDateKey(r.dateKey)}`}
                      </p>
                    </div>
                    <DayStatusBadges day={r} compact />
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2.5 ring-1 ring-slate-200/60">
                    {r.record ? (
                      <p className="min-w-0 truncate text-sm font-semibold text-navy-950 tabular-nums">
                        {formatTime(r.record.punch_in_at)} <span className="text-slate-300">→</span> {formatTime(r.record.punch_out_at)}
                        <span className="ml-2 text-xs font-medium text-slate-500">{r.record.work_minutes != null ? formatDuration(r.record.work_minutes) : ''}</span>
                      </p>
                    ) : (
                      <p className="text-sm text-slate-500">No punch recorded</p>
                    )}
                    {rowActions(r, true)}
                  </div>
                  {r.record?.punch_in_at && (
                    <div className="mt-2 space-y-1 px-1">
                      <PunchLocation label="In" record={r.record} side="in" />
                      <PunchLocation label="Out" record={r.record} side="out" />
                    </div>
                  )}
                </li>
              ))}
            </MobileList>
          </>
        )}
      </Card>

      <AttendanceEditModal
        open={Boolean(editState)}
        record={editState?.record}
        employee={editState?.employee}
        dateKey={editState?.dateKey}
        employees={employees}
        onClose={() => setEditState(null)}
        onSaved={() => {
          setEditState(null);
          load();
        }}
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
