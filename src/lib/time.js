// All business dates/times are shown in India Standard Time, regardless of the
// device's own timezone. "Date keys" are 'YYYY-MM-DD' strings.
import { IST_OFFSET, TIMEZONE, WEEKDAY_SHORT } from './config';

const partsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function istParts(date) {
  const out = {};
  for (const p of partsFormatter.formatToParts(date)) out[p.type] = p.value;
  return out;
}

const toDate = (v) => (v instanceof Date ? v : new Date(v));

/** 'YYYY-MM-DD' of a moment, in IST. */
export function istDateKey(value = new Date()) {
  const p = istParts(toDate(value));
  return `${p.year}-${p.month}-${p.day}`;
}

/** 'HH:MM' (24h) of a moment, in IST — for <input type="time">. */
export function istTimeHHMM(value) {
  if (!value) return '';
  const p = istParts(toDate(value));
  return `${p.hour}:${p.minute}`;
}

/** Minutes since IST midnight. */
export function istMinutesOfDay(value) {
  const p = istParts(toDate(value));
  return Number(p.hour) * 60 + Number(p.minute);
}

/** ISO timestamp for an IST date + 'HH:MM'. */
export function istToISO(dateKey, hhmm) {
  return `${dateKey}T${hhmm}:00${IST_OFFSET}`;
}

const timeFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', hour12: true });
const timeSecFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
const dateTimeFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TIMEZONE, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
const longDateFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TIMEZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
// Date keys are calendar dates: format them in UTC so they never shift.
const keyDateFmt = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
const keyMonthFmt = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' });

const upperMeridiem = (s) => s.replace(/\b(am|pm)\b/gi, (m) => m.toUpperCase());

export function formatTime(value, { seconds = false } = {}) {
  if (!value) return '—';
  return upperMeridiem((seconds ? timeSecFmt : timeFmt).format(toDate(value)));
}

export function formatDateTime(value) {
  if (!value) return '—';
  return upperMeridiem(dateTimeFmt.format(toDate(value)));
}

export function formatLongDate(value = new Date()) {
  return longDateFmt.format(toDate(value));
}

const keyToUTC = (key) => new Date(`${key}T00:00:00Z`);

export function formatDateKey(key) {
  if (!key) return '—';
  return keyDateFmt.format(keyToUTC(key));
}

export function weekdayOfKey(key) {
  return keyToUTC(key).getUTCDay();
}

export function weekdayShort(key) {
  return WEEKDAY_SHORT[weekdayOfKey(key)];
}

export function addDays(key, n) {
  const d = keyToUTC(key);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function monthKeyOf(dateKey) {
  return dateKey.slice(0, 7);
}

export function monthLabel(monthKey) {
  return keyMonthFmt.format(keyToUTC(`${monthKey}-01`));
}

export function shiftMonth(monthKey, delta) {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

/** All date keys in a month: { start, end, days[] } */
export function monthRange(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const days = Array.from({ length: daysInMonth }, (_, i) => `${monthKey}-${String(i + 1).padStart(2, '0')}`);
  return { start: days[0], end: days[days.length - 1], days };
}

export function dateKeysBetween(startKey, endKey) {
  const out = [];
  for (let k = startKey; k <= endKey; k = addDays(k, 1)) out.push(k);
  return out;
}

/** 510 → '8h 30m' */
export function formatDuration(minutes) {
  if (minutes === null || minutes === undefined || Number.isNaN(minutes)) return '—';
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r}m`;
  return `${h}h ${String(r).padStart(2, '0')}m`;
}

/** 510 → '8.50' (decimal hours, for Excel) */
export function minutesToDecimalHours(minutes) {
  if (minutes === null || minutes === undefined) return null;
  return Math.round((minutes / 60) * 100) / 100;
}

/** 'HH:MM:SS' or 'HH:MM' (24h) → '10:00 AM' */
export function formatClockTime(hhmmss) {
  if (!hhmmss) return '—';
  const [h, m] = hhmmss.split(':').map(Number);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${suffix}`;
}

/** Minutes-of-day → '09:42 AM' */
export function formatMinutesOfDay(mins) {
  if (mins === null || mins === undefined || Number.isNaN(mins)) return '—';
  const r = Math.round(mins);
  return formatClockTime(`${Math.floor(r / 60)}:${r % 60}`);
}

export function greetingFor(date) {
  const h = Math.floor(istMinutesOfDay(date) / 60);
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}
