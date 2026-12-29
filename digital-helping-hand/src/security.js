import crypto from 'node:crypto';

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const safeEqual = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

// No look-alike characters (0/O, 1/I/L), so references are easy to read aloud.
export function makeRef() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 7; i++) s += alphabet[crypto.randomInt(alphabet.length)];
  return `DHH-${s}`;
}

export function createSigner(secret) {
  const mac = (purpose, value) => crypto.createHmac('sha256', secret).update(`${purpose}\n${value}`).digest('base64url');
  return {
    // The private link is worked out from the secret plus a random value stored
    // with the request. A stolen database alone does not reveal any links.
    linkToken: (nonce) => mac('customer-link', nonce),

    // Time-limited downloads. Tied to the current private link, so replacing or
    // turning off that link also stops any download links already handed out.
    signDownload(fileId, nonce, minutes) {
      const exp = Math.floor(Date.now() / 1000) + minutes * 60;
      return { exp, sig: mac('download', `${fileId}.${exp}.${nonce}`) };
    },
    checkDownload(fileId, nonce, exp, sig) {
      if (!safeEqual(sig, mac('download', `${fileId}.${exp}.${nonce}`))) return 'invalid';
      return Number(exp) * 1000 > Date.now() ? 'ok' : 'expired';
    },

    // Signed "when was this form opened" stamp, used instead of a picture puzzle.
    formToken(openedAt = Date.now()) {
      const body = `${openedAt}.${randomToken(12)}`;
      return `${body}.${mac('form', body)}`;
    },
    checkForm(token) {
      const m = /^(\d+)\.([\w-]+)\.([\w-]+)$/.exec(String(token || ''));
      if (!m || !safeEqual(m[3], mac('form', `${m[1]}.${m[2]}`))) return { ok: false };
      return { ok: true, nonce: m[2], ageMs: Date.now() - Number(m[1]) };
    },
  };
}

// ---- Admin password (scrypt) ----
const N = 2 ** 16, R = 8, P = 1;
const scrypt = (pw, salt, n) =>
  new Promise((res, rej) =>
    crypto.scrypt(pw.normalize('NFKC'), salt, 32, { N: n, r: R, p: P, maxmem: 256 * 1024 * 1024 }, (e, k) => (e ? rej(e) : res(k))));

export async function hashPassword(pw, n = N) {
  const salt = crypto.randomBytes(16);
  return `scrypt:${n}:${salt.toString('base64url')}:${(await scrypt(pw, salt, n)).toString('base64url')}`;
}
export async function checkPassword(pw, stored) {
  const [, n, salt, hash] = stored.split(':');
  const expected = Buffer.from(hash, 'base64url');
  const actual = await scrypt(String(pw), Buffer.from(salt, 'base64url'), Number(n));
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// ---- Authenticator-app codes (TOTP, RFC 6238) ----
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const base32Encode = (buf) => {
  let bits = '', out = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
};
const base32Decode = (s) => {
  let bits = '';
  for (const c of s.toUpperCase().replace(/=+$/, '')) bits += B32.indexOf(c).toString(2).padStart(5, '0');
  return Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
};
export function totp(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
// Returns the matching time step (so it can be remembered and not reused), or null.
export function checkTotp(secret, code, lastStep = 0, at = Date.now()) {
  const step = Math.floor(at / 30000);
  for (const s of [step, step - 1, step + 1]) {
    if (s > lastStep && safeEqual(totp(secret, s), String(code).replace(/\s/g, ''))) return s;
  }
  return null;
}
