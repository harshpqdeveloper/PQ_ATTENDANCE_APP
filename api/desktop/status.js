// GET|POST /api/desktop/status[?scope=employee|admin]
// Reports the caller's public IP as seen by the server (never as sent by the
// browser) and, for a signed-in employee, whether a desktop punch would be
// accepted right now — no punch is made. With scope=admin an administrator
// sees which office this IP is configured for ("Detect my current IP" in
// Admin → Offices). Office IP lists are never returned to employees.
import { apiHandler, sendJson } from '../_lib/http.js';
import { getAdminClient } from '../_lib/supabaseAdmin.js';
import { requireAdmin, requireEmployee } from '../_lib/auth.js';
import { callRpc } from '../_lib/db.js';
import { clientIp, clientIpSource } from '../_lib/clientIp.js';

export default apiHandler(async ({ req, res, body }) => {
  const ip = clientIp(req);
  const url = new URL(req.url ?? '/', 'http://localhost');
  const scope = String(body?.scope ?? url.searchParams.get('scope') ?? '').toLowerCase();

  if (!req.headers.authorization) {
    // Anonymous: only the caller's own address (used by the IP-spoofing check after deploy).
    return sendJson(res, 200, { ip, source: clientIpSource() });
  }

  const supabase = getAdminClient();
  if (scope === 'admin') {
    await requireAdmin(req, supabase);
    const lookup = await callRpc(supabase, 'desktop_ip_lookup', { p_ip: ip });
    return sendJson(res, 200, { role: 'admin', source: clientIpSource(), ...lookup, ip });
  }

  const { user } = await requireEmployee(req, supabase);
  const status = await callRpc(supabase, 'desktop_status', { p_user_id: user.id, p_ip: ip });
  sendJson(res, 200, { role: 'employee', ...status, ip });
}, { methods: ['GET', 'POST'] });
