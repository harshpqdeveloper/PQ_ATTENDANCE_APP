// Pure functions that turn attendance rows into day-by-day statuses and
// monthly summaries. Shared by the employee and admin screens and Excel export.
import { istDateKey, istMinutesOfDay, monthRange, weekdayOfKey } from './time';

export const DAY_STATUS = {
  present: { label: 'Present', tone: 'green' },
  late: { label: 'Late', tone: 'amber' },
  working: { label: 'Working', tone: 'blue' },
  absent: { label: 'Absent', tone: 'red' },
  pending: { label: 'Not punched in', tone: 'slate' },
  weekly_off: { label: 'Weekly off', tone: 'violet' },
  holiday: { label: 'Holiday', tone: 'violet' },
  upcoming: { label: '—', tone: 'none' },
  not_joined: { label: 'Not joined', tone: 'none' },
};

export function joinDateKey(employee) {
  if (employee?.date_of_joining) return employee.date_of_joining;
  if (employee?.created_at) return istDateKey(employee.created_at);
  return null;
}

/**
 * Status for one employee on one date.
 * @returns {{status: keyof DAY_STATUS, record, holidayName?, missingPunchOut: boolean, isLate: boolean}}
 */
export function dayStatus({ dateKey, todayKey, record, settings, holidayMap, joinKey }) {
  const isWeeklyOff = (settings?.weekly_off_days ?? [0]).includes(weekdayOfKey(dateKey));
  const holidayName = holidayMap?.get(dateKey);

  if (record?.punch_in_at) {
    const open = !record.punch_out_at;
    return {
      status: open && dateKey === todayKey ? 'working' : record.is_late ? 'late' : 'present',
      record,
      holidayName,
      isWeeklyOff,
      isLate: Boolean(record.is_late),
      missingPunchOut: open && dateKey < todayKey,
    };
  }

  let status;
  if (dateKey > todayKey) status = 'upcoming';
  else if (joinKey && dateKey < joinKey) status = 'not_joined';
  else if (holidayName) status = 'holiday';
  else if (isWeeklyOff) status = 'weekly_off';
  else if (dateKey === todayKey) status = 'pending';
  else status = 'absent';

  return { status, record: record ?? null, holidayName, isWeeklyOff, isLate: false, missingPunchOut: false };
}

export function holidayMapOf(holidays) {
  return new Map((holidays ?? []).map((h) => [h.holiday_date, h.name]));
}

/** Day-by-day breakdown of one month for one employee. */
export function buildMonthDays({ monthKey, todayKey, records, settings, holidays, employee }) {
  return buildDaysForKeys({ dateKeys: monthRange(monthKey).days, todayKey, records, settings, holidays, employee });
}

/** Day-by-day breakdown of any list of date keys for one employee. */
export function buildDaysForKeys({ dateKeys, todayKey, records, settings, holidays, employee }) {
  const byDate = new Map((records ?? []).map((r) => [r.attendance_date, r]));
  const holidayMap = holidayMapOf(holidays);
  const joinKey = joinDateKey(employee);
  return dateKeys.map((dateKey) => ({
    dateKey,
    ...dayStatus({ dateKey, todayKey, record: byDate.get(dateKey), settings, holidayMap, joinKey }),
  }));
}

/** Aggregates a list of day statuses. */
export function summarizeDays(days) {
  let present = 0;
  let late = 0;
  let absent = 0;
  let workingDays = 0;
  let totalMinutes = 0;
  let completedDays = 0;
  let missingPunchOut = 0;
  let inSum = 0;
  let inCount = 0;
  let outSum = 0;
  let outCount = 0;

  for (const d of days) {
    const countsAsWorkingDay = ['present', 'late', 'working', 'absent', 'pending'].includes(d.status) && !(d.holidayName || d.isWeeklyOff);
    if (countsAsWorkingDay && d.status !== 'pending') workingDays += 1;
    if (d.status === 'absent') absent += 1;
    if (d.record?.punch_in_at) {
      present += 1;
      if (d.isLate) late += 1;
      inSum += istMinutesOfDay(d.record.punch_in_at);
      inCount += 1;
    }
    if (d.record?.punch_out_at) {
      outSum += istMinutesOfDay(d.record.punch_out_at);
      outCount += 1;
    }
    if (d.record?.work_minutes != null) {
      totalMinutes += d.record.work_minutes;
      completedDays += 1;
    }
    if (d.missingPunchOut) missingPunchOut += 1;
  }

  const attendancePct = workingDays > 0 ? Math.min(100, Math.round(((workingDays - absent) / workingDays) * 100)) : null;

  return {
    present,
    late,
    absent,
    workingDays,
    totalMinutes,
    completedDays,
    missingPunchOut,
    avgMinutes: completedDays ? totalMinutes / completedDays : null,
    avgPunchIn: inCount ? inSum / inCount : null,
    avgPunchOut: outCount ? outSum / outCount : null,
    attendancePct,
  };
}

/** Monthly report rows for many employees. */
export function buildMonthlyReport({ employees, records, monthKey, todayKey, settings, holidays }) {
  const byEmployee = new Map();
  for (const r of records ?? []) {
    if (!byEmployee.has(r.employee_id)) byEmployee.set(r.employee_id, []);
    byEmployee.get(r.employee_id).push(r);
  }
  return (employees ?? []).map((employee) => {
    const days = buildMonthDays({
      monthKey,
      todayKey,
      records: byEmployee.get(employee.id) ?? [],
      settings,
      holidays,
      employee,
    });
    return { employee, days, summary: summarizeDays(days) };
  });
}

/** Live working minutes (for an open punch-in, counts up to `now`). */
export function liveWorkMinutes(record, now) {
  if (!record?.punch_in_at) return null;
  if (record.work_minutes != null) return record.work_minutes;
  if (record.punch_out_at) return null;
  return Math.max(0, (now.getTime() - new Date(record.punch_in_at).getTime()) / 60000);
}

/** Human labels for record_punch() result codes. */
export const RESULT_LABELS = {
  SUCCESS: 'Accepted',
  OUTSIDE_RADIUS: 'Outside office zone',
  LOW_ACCURACY: 'Low GPS accuracy',
  STALE_LOCATION: 'Outdated location',
  INVALID_COORDINATES: 'Invalid coordinates',
  INVALID_ACCURACY: 'No accuracy data',
  ALREADY_PUNCHED_IN: 'Already punched in',
  ALREADY_PUNCHED_OUT: 'Already punched out',
  NOT_PUNCHED_IN: 'Not punched in yet',
  PUNCH_OUT_TOO_SOON: 'Too soon after punch in',
  TOO_MANY_ATTEMPTS: 'Too many attempts',
  DEVICE_VERIFICATION_REQUIRED: 'Device not verified',
  DEVICE_TOKEN_INVALID: 'Device check expired/reused',
  DEVICE_NOT_ACTIVE: 'Device blocked/revoked',
  // Office-desktop punches
  DESKTOP_MODE_REQUIRED: 'GPS punch by desktop user',
  NOT_DESKTOP_MODE: 'Not a desktop user',
  NO_OFFICE_ASSIGNED: 'No office assigned',
  OFFICE_INACTIVE: 'Office inactive',
  OFFICE_NETWORK_NOT_CONFIGURED: 'Office IP not set',
  DEVICE_NOT_REGISTERED: 'Device not registered',
  DEVICE_NOT_DESKTOP: 'Not the office desktop',
  DEVICE_MISMATCH: 'Unregistered device',
  DEVICE_VERIFICATION_FAILED: 'Device signature failed',
  NETWORK_UNVERIFIED: 'Network not verified',
  UNAUTHORIZED_NETWORK: 'Unauthorized network',
  NETWORK_INACTIVE: 'Office network disabled',
  WRONG_OFFICE: 'Another office network',
  EMPLOYEE_INACTIVE: 'Account inactive',
  // Monthly late punch-in control
  LATE_APPROVAL_REQUIRED: 'Late — sent for approval',
  LATE_APPROVAL_PENDING: 'Late — approval pending',
  LATE_REQUEST_REJECTED: 'Late request rejected',
  LATE_REQUEST_DECIDED: 'Late request already decided',
  LATE_PUNCH_OUT_SAVED: 'Punch Out saved (late pending)',
};
