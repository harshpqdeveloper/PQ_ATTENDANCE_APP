// The caller's public IP address, as seen by OUR hosting infrastructure.
//
// Security rules (desktop attendance depends on them):
// * A value sent by frontend JavaScript (body, query, custom header) is never used.
// * On Vercel, the edge network sets x-vercel-forwarded-for / x-real-ip /
//   x-forwarded-for itself and overwrites whatever the client sent
//   (https://vercel.com/docs/headers/request-headers). The LAST entry is used:
//   it is the address the edge itself saw, even if a list ever arrives.
//   Re-check with the spoof test in README §14 after any hosting/proxy change.
// * Anywhere else (local dev, self-hosting without a configured proxy) every
//   forwarding header is ignored and the TCP peer address is used.
// * Do not put another proxy (e.g. Cloudflare "orange cloud") in front of
//   Vercel without updating this file: the office IP would then be the proxy's.
import { isIP } from 'node:net';

/** Canonical form of one IP address, or null. */
export function normalizeIp(value) {
  let ip = String(value ?? '').trim();
  if (!ip || ip.length > 64) return null;
  if (ip.startsWith('[')) {
    const end = ip.indexOf(']');
    if (end < 0) return null;
    ip = ip.slice(1, end); // [v6]:port
  } else if (/^\d{1,3}(\.\d{1,3}){3}:\d{1,5}$/.test(ip)) {
    ip = ip.replace(/:\d+$/, ''); // v4:port
  }
  ip = ip.replace(/%[0-9a-z._-]+$/i, ''); // IPv6 zone id
  const mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (mapped) ip = mapped[1];
  const family = isIP(ip);
  if (!family) return null;
  return family === 6 ? ip.toLowerCase() : ip;
}

/** 'vercel' when running on Vercel, otherwise 'socket'. */
export function clientIpSource() {
  return process.env.VERCEL === '1' || process.env.VERCEL_ENV ? 'vercel' : 'socket';
}

const lastEntry = (value) => {
  const raw = Array.isArray(value) ? value[value.length - 1] : value;
  if (typeof raw !== 'string') return null;
  const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : null;
};

let warnedSimulated = false;

/** The request's public IP address, or null when it cannot be determined. */
export function clientIp(req) {
  if (clientIpSource() === 'vercel') {
    for (const name of ['x-vercel-forwarded-for', 'x-real-ip', 'x-forwarded-for']) {
      const ip = normalizeIp(lastEntry(req.headers?.[name]));
      if (ip) return ip;
    }
    return null;
  }
  // Local development only: lets a developer test desktop attendance by
  // simulating an office IP (set in .env.local). Never honoured on Vercel.
  const simulated = process.env.DEV_SIMULATED_CLIENT_IP;
  if (simulated && process.env.NODE_ENV !== 'production') {
    if (!warnedSimulated) {
      warnedSimulated = true;
      console.warn(`[api] DEV_SIMULATED_CLIENT_IP is set: treating every request as coming from ${simulated} (local development only).`);
    }
    return normalizeIp(simulated);
  }
  return normalizeIp(req.socket?.remoteAddress);
}
