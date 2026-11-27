// Excel (.xlsx) export. ExcelJS is loaded on demand so it never slows down
// the employee dashboard.
import { APP_NAME, COMPANY_NAME } from './config';
import { DAY_STATUS } from './attendance';
import {
  formatDateKey, formatDateTime, formatDuration, formatMinutesOfDay, formatTime,
  minutesToDecimalHours, monthLabel, weekdayShort,
} from './time';

const NAVY = 'FF0D1F45';
const LIGHT_BLUE = 'FFE3EFFF';
const BORDER = { style: 'thin', color: { argb: 'FFD9E3F5' } };

async function loadExcel() {
  const mod = await import('exceljs');
  return mod.default ?? mod;
}

function addTitle(ws, title, subtitle, width) {
  ws.mergeCells(1, 1, 1, width);
  ws.mergeCells(2, 1, 2, width);
  const t = ws.getCell(1, 1);
  t.value = title;
  t.font = { bold: true, size: 15, color: { argb: NAVY } };
  const s = ws.getCell(2, 1);
  s.value = subtitle;
  s.font = { size: 10, color: { argb: 'FF5478C2' } };
  ws.getRow(1).height = 24;
}

function styleHeader(row) {
  row.height = 22;
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = { top: BORDER, bottom: BORDER, left: BORDER, right: BORDER };
  });
}

function styleBody(ws, fromRow) {
  for (let r = fromRow; r <= ws.rowCount; r += 1) {
    const row = ws.getRow(r);
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.border = { top: BORDER, bottom: BORDER, left: BORDER, right: BORDER };
      cell.alignment = { vertical: 'middle', ...(cell.alignment || {}) };
    });
    if ((r - fromRow) % 2 === 1) {
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7FAFF' } };
      });
    }
  }
}

function setColumns(ws, widths) {
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
}

async function download(workbook, filename) {
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function newWorkbook(ExcelJS) {
  const wb = new ExcelJS.Workbook();
  wb.creator = APP_NAME;
  wb.company = COMPANY_NAME;
  wb.created = new Date();
  return wb;
}

const statusLabel = (d) => {
  if (d.record?.punch_in_at) {
    const parts = [d.isLate ? 'Late' : 'Present'];
    if (d.missingPunchOut) parts.push('Missing punch out');
    if (d.status === 'working') parts.push('Working');
    if (d.record.is_corrected) parts.push('Corrected');
    return parts.join(' · ');
  }
  if (d.status === 'holiday') return `Holiday${d.holidayName ? ` (${d.holidayName})` : ''}`;
  return DAY_STATUS[d.status]?.label ?? '';
};

/**
 * Monthly report: "Summary" sheet (one row per employee) and
 * "Daily Details" sheet (one row per employee per day).
 */
export async function exportMonthlyReport({ monthKey, report, generatedBy }) {
  const ExcelJS = await loadExcel();
  const wb = newWorkbook(ExcelJS);
  const label = monthLabel(monthKey);
  const subtitle = `${COMPANY_NAME} · ${label} · Generated ${formatDateTime(new Date())}${generatedBy ? ` by ${generatedBy}` : ''} · Times in IST`;

  // ── Summary ───────────────────────────────────────────────────────────────
  const summaryHeaders = [
    'Employee ID', 'Employee Name', 'Department', 'Working Days', 'Present Days', 'Absent Days', 'Late Days',
    'Missing Punch Out', 'Total Working Hours', 'Total Hours (decimal)', 'Avg Hours / Day', 'Avg Punch In', 'Avg Punch Out', 'Attendance %',
  ];
  const ws = wb.addWorksheet('Summary', { views: [{ state: 'frozen', ySplit: 4, xSplit: 2 }] });
  addTitle(ws, `${APP_NAME} — Monthly Attendance Report`, subtitle, summaryHeaders.length);
  ws.getRow(4).values = summaryHeaders;
  styleHeader(ws.getRow(4));

  for (const { employee, summary: s } of report) {
    ws.addRow([
      employee.employee_code,
      employee.full_name,
      employee.department || '',
      s.workingDays,
      s.present,
      s.absent,
      s.late,
      s.missingPunchOut,
      formatDuration(s.totalMinutes),
      minutesToDecimalHours(s.totalMinutes),
      s.avgMinutes != null ? formatDuration(s.avgMinutes) : '—',
      formatMinutesOfDay(s.avgPunchIn),
      formatMinutesOfDay(s.avgPunchOut),
      s.attendancePct != null ? s.attendancePct / 100 : null,
    ]);
  }
  styleBody(ws, 5);
  ws.getColumn(10).numFmt = '0.00';
  ws.getColumn(14).numFmt = '0%';
  for (const c of [4, 5, 6, 7, 8, 10, 14]) ws.getColumn(c).alignment = { horizontal: 'center' };
  setColumns(ws, [13, 26, 16, 10, 10, 10, 9, 11, 14, 12, 12, 13, 13, 11]);
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: summaryHeaders.length } };

  // ── Daily details ─────────────────────────────────────────────────────────
  const dailyHeaders = ['Employee ID', 'Employee Name', 'Date', 'Day', 'Punch In', 'Punch Out', 'Working Hours', 'Hours (decimal)', 'Status', 'Remarks'];
  const wd = wb.addWorksheet('Daily Details', { views: [{ state: 'frozen', ySplit: 4, xSplit: 2 }] });
  addTitle(wd, `${APP_NAME} — Daily Attendance · ${label}`, subtitle, dailyHeaders.length);
  wd.getRow(4).values = dailyHeaders;
  styleHeader(wd.getRow(4));

  for (const { employee, days } of report) {
    for (const d of days) {
      if (d.status === 'upcoming' || d.status === 'not_joined') continue;
      const row = wd.addRow([
        employee.employee_code,
        employee.full_name,
        formatDateKey(d.dateKey),
        weekdayShort(d.dateKey),
        d.record?.punch_in_at ? formatTime(d.record.punch_in_at) : '',
        d.record?.punch_out_at ? formatTime(d.record.punch_out_at) : '',
        d.record?.work_minutes != null ? formatDuration(d.record.work_minutes) : '',
        minutesToDecimalHours(d.record?.work_minutes),
        statusLabel(d),
        d.record?.remarks || d.record?.correction_reason || '',
      ]);
      if (d.status === 'absent') row.getCell(9).font = { color: { argb: 'FFBE123C' }, bold: true };
      if (d.isLate) row.getCell(9).font = { color: { argb: 'FFB45309' }, bold: true };
    }
  }
  styleBody(wd, 5);
  wd.getColumn(8).numFmt = '0.00';
  setColumns(wd, [13, 26, 14, 7, 12, 12, 13, 11, 30, 40]);
  wd.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: dailyHeaders.length } };

  await download(wb, `PQ-Attendance-Report-${monthKey}.xlsx`);
}

/** Flat export of attendance records (Attendance page). */
export async function exportAttendanceRecords({ title, rows, filename }) {
  const ExcelJS = await loadExcel();
  const wb = newWorkbook(ExcelJS);
  const headers = [
    'Date', 'Day', 'Employee ID', 'Employee Name', 'Punch In', 'Punch Out', 'Working Hours', 'Hours (decimal)',
    'Late', 'Punch In Distance (m)', 'Punch In Accuracy (m)', 'Punch Out Distance (m)', 'Punch Out Accuracy (m)',
    'Entry Type', 'Correction Reason', 'Remarks',
  ];
  const ws = wb.addWorksheet('Attendance', { views: [{ state: 'frozen', ySplit: 4 }] });
  addTitle(ws, `${APP_NAME} — ${title}`, `${COMPANY_NAME} · Generated ${formatDateTime(new Date())} · Times in IST`, headers.length);
  ws.getRow(4).values = headers;
  styleHeader(ws.getRow(4));

  let total = 0;
  for (const r of rows) {
    total += r.work_minutes ?? 0;
    ws.addRow([
      formatDateKey(r.attendance_date),
      weekdayShort(r.attendance_date),
      r.employee?.employee_code ?? '',
      r.employee?.full_name ?? '',
      r.punch_in_at ? formatTime(r.punch_in_at) : '',
      r.punch_out_at ? formatTime(r.punch_out_at) : '',
      r.work_minutes != null ? formatDuration(r.work_minutes) : '',
      minutesToDecimalHours(r.work_minutes),
      r.is_late ? 'Yes' : 'No',
      r.punch_in_distance_m ?? '',
      r.punch_in_accuracy_m != null ? Math.round(r.punch_in_accuracy_m) : '',
      r.punch_out_distance_m ?? '',
      r.punch_out_accuracy_m != null ? Math.round(r.punch_out_accuracy_m) : '',
      r.is_corrected ? 'Admin corrected' : 'GPS',
      r.correction_reason ?? '',
      r.remarks ?? '',
    ]);
  }
  const totalRow = ws.addRow(['', '', '', 'TOTAL', '', '', formatDuration(total), minutesToDecimalHours(total)]);
  styleBody(ws, 5);
  totalRow.font = { bold: true, color: { argb: NAVY } };
  totalRow.eachCell({ includeEmpty: true }, (c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: LIGHT_BLUE } }; });
  ws.getColumn(8).numFmt = '0.00';
  setColumns(ws, [14, 7, 13, 26, 12, 12, 13, 11, 7, 12, 12, 12, 12, 15, 34, 30]);
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: headers.length } };

  await download(wb, filename);
}

/** Export of punch attempts (Location Logs page). */
export async function exportLocationLogs({ title, rows, filename }) {
  const ExcelJS = await loadExcel();
  const wb = newWorkbook(ExcelJS);
  const headers = ['Server Time', 'Employee ID', 'Employee Name', 'Action', 'Result', 'Code', 'Latitude', 'Longitude', 'Accuracy (m)', 'Distance (m)', 'Device Time', 'Flags', 'IP Address', 'User Agent'];
  const ws = wb.addWorksheet('Punch Attempts', { views: [{ state: 'frozen', ySplit: 4 }] });
  addTitle(ws, `${APP_NAME} — ${title}`, `${COMPANY_NAME} · Generated ${formatDateTime(new Date())} · Times in IST`, headers.length);
  ws.getRow(4).values = headers;
  styleHeader(ws.getRow(4));
  for (const l of rows) {
    ws.addRow([
      formatDateTime(l.server_time),
      l.employee?.employee_code ?? '',
      l.employee?.full_name ?? '',
      l.action === 'in' ? 'Punch In' : 'Punch Out',
      l.accepted ? 'Accepted' : 'Rejected',
      l.result_code,
      l.latitude ?? '',
      l.longitude ?? '',
      l.accuracy_m != null ? Math.round(l.accuracy_m) : '',
      l.distance_m ?? '',
      l.device_captured_at ? formatDateTime(l.device_captured_at) : '',
      (l.flags ?? []).join(', '),
      l.ip_address ?? '',
      l.user_agent ?? '',
    ]);
  }
  styleBody(ws, 5);
  setColumns(ws, [22, 13, 24, 11, 11, 22, 12, 12, 11, 11, 22, 28, 16, 50]);
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: headers.length } };
  await download(wb, filename);
}
