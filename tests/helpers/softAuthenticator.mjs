// Minimal software WebAuthn authenticator for tests (ES256, "none" attestation).
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const sha256 = (data) => createHash('sha256').update(data).digest();

// ── Tiny CBOR encoder (uint, negint, bytes, text, map) ─────────────────────
function head(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}
function cbor(value) {
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') {
    const s = Buffer.from(value, 'utf8');
    return Buffer.concat([head(3, s.length), s]);
  }
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), Buffer.from(value)]);
  const entries = value instanceof Map ? [...value.entries()] : Object.entries(value);
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, v]) => [cbor(k), cbor(v)])]);
}

export class SoftAuthenticator {
  constructor({ backupEligible = true } = {}) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.privateKey = privateKey;
    const jwk = publicKey.export({ format: 'jwk' });
    this.cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
    this.credentialId = randomBytes(32);
    this.counter = 0;
    this.backupEligible = backupEligible;
  }

  get id() {
    return b64u(this.credentialId);
  }

  flags({ uv = true, at = false } = {}) {
    let f = 0x01; // UP
    if (uv) f |= 0x04;
    if (this.backupEligible) f |= 0x08 | 0x10; // BE + BS
    if (at) f |= 0x40;
    return f;
  }

  authData(rpID, { uv = true, attested = false, counter = this.counter } = {}) {
    const parts = [sha256(rpID), Buffer.from([this.flags({ uv, at: attested })])];
    const c = Buffer.alloc(4);
    c.writeUInt32BE(counter >>> 0);
    parts.push(c);
    if (attested) {
      const len = Buffer.alloc(2);
      len.writeUInt16BE(this.credentialId.length);
      parts.push(Buffer.alloc(16), len, this.credentialId, this.cose);
    }
    return Buffer.concat(parts);
  }

  /** navigator.credentials.create() equivalent → RegistrationResponseJSON */
  register(options, { origin, rpID = options.rp.id, uv = true } = {}) {
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin, crossOrigin: false }));
    const attestationObject = cbor({ fmt: 'none', attStmt: {}, authData: this.authData(rpID, { uv, attested: true }) });
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: { clientDataJSON: b64u(clientData), attestationObject: b64u(attestationObject), transports: ['internal'] },
    };
  }

  /** navigator.credentials.get() equivalent → AuthenticationResponseJSON */
  assert(options, { origin, rpID = options.rpId, uv = true, counter, tamper = false } = {}) {
    this.counter += 1;
    const authData = this.authData(rpID, { uv, counter: counter ?? this.counter });
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin, crossOrigin: false }));
    let signature = sign('sha256', Buffer.concat([authData, sha256(clientData)]), this.privateKey);
    if (tamper) signature = Buffer.from(signature.map((b, i) => (i === signature.length - 1 ? b ^ 0xff : b)));
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(signature) },
    };
  }
}
