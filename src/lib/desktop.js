// Office-desktop attendance for the browser app: Windows Hello (registered
// passkey) + the office network, both verified on the server. The browser
// never decides which network it is on — the server reads the public IP.
import { startAuthentication } from '@simplewebauthn/browser';
import { supabase } from './supabase';
import { apiGet, apiPost } from './api';
import { DESKTOP_MESSAGES, NETWORK_CODES, formatNetwork, suggestedNetwork } from '../../shared/desktop.js';

export { DESKTOP_MESSAGES, NETWORK_CODES, formatNetwork, suggestedNetwork };

/** The signed-in employee's desktop verification status (no punch is made). */
export const fetchDesktopStatus = () => apiGet('desktop/status');

/** Admin: this browser's public IP as seen by the server, and the office it maps to. */
export const detectMyIp = () => apiGet('desktop/status?scope=admin');

/** Prompts Windows Hello, then submits the signed punch. Must run from a click. */
export async function submitDesktopPunch(prepared) {
  const response = await startAuthentication({ optionsJSON: prepared.options });
  return apiPost('desktop/punch', { action: prepared.action, response });
}

async function rpc(fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data;
}

/** Admin RPCs (each checks is_admin() on the server and writes an audit entry). */
export const officeApi = {
  overview: (date = null) => rpc('admin_device_network_overview', { p_date: date }),
  saveOffice: ({ id = null, name, address = '', isActive = true }) =>
    rpc('admin_save_office', { p_office_id: id, p_name: name, p_address: address || null, p_is_active: isActive }),
  addNetwork: (officeId, network, label = '') =>
    rpc('admin_add_office_network', { p_office_id: officeId, p_network: network, p_label: label || null }),
  setNetworkActive: (networkId, isActive) => rpc('admin_set_office_network_active', { p_network_id: networkId, p_is_active: isActive }),
  removeNetwork: (networkId) => rpc('admin_delete_office_network', { p_network_id: networkId }),
  assign: (employeeId, officeId, mode, reason = '') =>
    rpc('admin_set_employee_office', { p_employee_id: employeeId, p_office_id: officeId || null, p_attendance_mode: mode, p_reason: reason || null }),
  approveDesktop: (employeeId, reason) => rpc('admin_device_approve_replacement', { p_employee_id: employeeId, p_reason: reason }),
};

/** The multi-office migration is not installed yet. */
export const isDesktopModuleMissing = (e) =>
  Boolean(e) && (['PGRST202', 'PGRST205', '42883', '42P01'].includes(e.code) || /could not find the function/i.test(e.message || ''));

/** Office network health for admin screens. */
export function officeNetworkState(office) {
  if (!office.is_active) return { tone: 'slate', label: 'Office inactive' };
  if (!office.networks_active) return { tone: 'amber', label: 'Not configured' };
  if (office.last_verified_at) return { tone: 'green', label: 'Verified' };
  return { tone: 'blue', label: 'Configured · not used yet' };
}

/** Registered-device state of one employee (admin table). */
export function deviceState(emp) {
  const d = emp.device;
  if (!d) return emp.pending_grant ? { tone: 'amber', label: 'Approved · not registered' } : { tone: 'slate', label: 'Not registered' };
  if (d.status === 'blocked') return { tone: 'red', label: 'Blocked' };
  return { tone: 'green', label: 'Active' };
}

/**
 * Can this employee mark attendance with the current configuration? (admin table)
 * `label` is short enough for a table badge; `hint` explains it and says what to do.
 */
export function accessState(emp, officesById) {
  const state = (tone, label, hint, ok = false) => ({ tone, label, hint, ok });
  if (!emp.is_active) return state('slate', 'Inactive', 'This employee account is deactivated.');
  const d = emp.device;
  if (emp.attendance_mode !== 'desktop') {
    if (d?.status === 'blocked') return state('red', 'Device blocked', 'Their phone is blocked. Unblock it or approve a replacement on the Devices page.');
    return state('green', 'Ready', 'Mobile GPS: punches from their phone while inside the office geofence.', true);
  }
  const office = emp.office_id ? officesById.get(emp.office_id) : null;
  if (!office) return state('red', 'No office', 'Office-desktop attendance needs an assigned office. Assign one to this employee.');
  if (!office.is_active) return state('red', 'Office inactive', `${office.name} is deactivated, so desktop punches are blocked.`);
  if (!office.networks_active) return state('amber', 'Office IP not set', `Add the static public IP of ${office.name} on the Offices page.`);
  if (!d) {
    return emp.pending_grant
      ? state('amber', 'Awaiting desktop', 'Approved. The employee must now register the office desktop with Windows Hello.')
      : state('amber', 'No desktop', 'The employee must register the office desktop with Windows Hello, on the office network.');
  }
  if (d.status === 'blocked') return state('red', 'Device blocked', 'The registered device is blocked. Unblock it or approve a replacement on the Devices page.');
  if (d.device_class !== 'desktop') {
    return state('amber', 'Needs desktop', 'A phone is registered. Open the office assignment and tick “Allow registering the office desktop now”.');
  }
  return state('green', 'Ready', 'Registered desktop and office network are set up.', true);
}
