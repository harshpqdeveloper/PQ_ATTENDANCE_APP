// Minimal HTTP helpers for Vercel Node.js functions (also used by the local dev server).

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

const MAX_BODY_BYTES = 64 * 1024;

export async function readJsonBody(req) {
  let raw = req.body;

  if (raw === undefined || raw === null) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request body too large.');
      chunks.push(chunk);
    }
    raw = Buffer.concat(chunks).toString('utf8');
  }

  if (Buffer.isBuffer(raw)) raw = raw.toString('utf8');
  if (typeof raw === 'string') {
    if (raw.length > MAX_BODY_BYTES) throw new HttpError(413, 'Request body too large.');
    if (!raw.trim()) return {};
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'Invalid JSON body.');
    }
  }

  if (typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'Request body must be a JSON object.');
  return raw;
}

/**
 * Wraps a JSON endpoint with uniform error handling. POST bodies must be JSON.
 * Unexpected errors are logged server-side and returned as a generic 500.
 */
export function apiHandler(fn, { methods = ['POST'] } = {}) {
  return async function handler(req, res) {
    try {
      if (!methods.includes(req.method)) {
        res.setHeader('Allow', methods.join(', '));
        throw new HttpError(405, 'Method not allowed.');
      }
      let body = {};
      if (req.method === 'POST') {
        const contentType = String(req.headers['content-type'] || '');
        if (!contentType.toLowerCase().includes('application/json')) {
          throw new HttpError(415, 'Content-Type must be application/json.');
        }
        try {
          body = await readJsonBody(req);
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, 'Invalid JSON body.');
        }
      }
      await fn({ req, res, body });
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
      } else {
        console.error('[api] unexpected error:', err);
        sendJson(res, 500, { error: 'Internal server error.' });
      }
    }
  };
}

/** A POST-only JSON endpoint. */
export function postHandler(fn) {
  return apiHandler(fn, { methods: ['POST'] });
}
