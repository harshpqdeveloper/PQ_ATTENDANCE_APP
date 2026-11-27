import { HttpError } from './http.js';
import { isValidEmployeeCode, normalizeEmployeeCode, passwordProblem } from '../../shared/identity.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PHONE_RE = /^[0-9+() -]{7,20}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const optionalText = (value, label, max) => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new HttpError(400, `${label} must be text.`);
  const v = value.trim().replace(/\s+/g, ' ');
  if (!v) return null;
  if (v.length > max) throw new HttpError(400, `${label} must be at most ${max} characters.`);
  return v;
};

export function requireUuid(value, label = 'id') {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new HttpError(400, `Invalid ${label}.`);
  return value;
}

export function requirePassword(value) {
  const problem = passwordProblem(value);
  if (problem) throw new HttpError(400, problem);
  return value;
}

/** Validates and normalises employee fields. Throws HttpError(400) on bad input. */
export function validateEmployeeInput(body) {
  const employee_code = normalizeEmployeeCode(body.employee_code);
  if (!isValidEmployeeCode(employee_code)) {
    throw new HttpError(400, 'Employee ID must be 2–20 characters: letters, numbers, "-" or "_" (e.g. PQ001).');
  }

  const full_name = optionalText(body.full_name, 'Full name', 100);
  if (!full_name || full_name.length < 2) throw new HttpError(400, 'Full name is required (at least 2 characters).');

  const email = optionalText(body.email, 'Email', 254)?.toLowerCase() ?? null;
  if (email && !EMAIL_RE.test(email)) throw new HttpError(400, 'Email address is not valid.');

  const phone = optionalText(body.phone, 'Phone', 20);
  if (phone && !PHONE_RE.test(phone)) throw new HttpError(400, 'Phone number is not valid.');

  const department = optionalText(body.department, 'Department', 60);
  const designation = optionalText(body.designation, 'Designation', 60);

  let date_of_joining = optionalText(body.date_of_joining, 'Date of joining', 10);
  if (date_of_joining) {
    const d = new Date(`${date_of_joining}T00:00:00Z`);
    if (!DATE_RE.test(date_of_joining) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date_of_joining) {
      throw new HttpError(400, 'Date of joining is not a valid date.');
    }
    if (d.getUTCFullYear() < 1950 || d.getTime() > Date.now() + 366 * 86400000) {
      throw new HttpError(400, 'Date of joining is out of range.');
    }
  } else {
    date_of_joining = null;
  }

  return { employee_code, full_name, email, phone, department, designation, date_of_joining };
}

export function optionalReason(value, fallback) {
  const reason = optionalText(value, 'Reason', 500);
  return reason && reason.length >= 3 ? reason : fallback;
}

/** Maps PostgreSQL / PostgREST errors to user-friendly HttpErrors. */
export function dbError(error) {
  if (!error) return new HttpError(500, 'Database error.');
  if (error.code === '23505') return new HttpError(409, 'A record with this Employee ID already exists.');
  if (error.code === '23514') {
    const m = String(error.message || '');
    if (m.includes('employees_code_format')) return new HttpError(400, 'Employee ID format is invalid.');
    if (m.includes('employees_email_format')) return new HttpError(400, 'Email address is not valid.');
    if (m.includes('employees_phone_format')) return new HttpError(400, 'Phone number is not valid.');
    return new HttpError(400, 'Some fields are invalid.');
  }
  console.error('[api] database error:', error);
  return new HttpError(500, 'Database error.');
}
