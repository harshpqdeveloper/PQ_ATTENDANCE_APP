import { DEFAULT_EMPLOYEE_EMAIL_DOMAIN } from '../../shared/identity.js';

export const APP_NAME = 'PQ ATTENDANCE';
export const COMPANY_NAME = 'M. Suresh Jewellery Pvt. Ltd.';
export const OFFICE_ADDRESS = 'SEEPZ, Andheri East, Mumbai, Maharashtra 400096, India';
export const TIMEZONE = 'Asia/Kolkata';
export const IST_OFFSET = '+05:30';

export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
export const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY;
export const EMPLOYEE_EMAIL_DOMAIN = import.meta.env.VITE_EMPLOYEE_EMAIL_DOMAIN || DEFAULT_EMPLOYEE_EMAIL_DOMAIN;

export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
