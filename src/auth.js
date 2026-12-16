import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const DAY = 86400;
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

export function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* zły cookie pomijamy */ } }
  }
  return out;
}

/** Sesja to podpisane cookie. Zmiana hasła w .env unieważnia wszystkie sesje. */
export function createAuth(secret, password) {
  const key = scryptSync(password, secret, 32);
  const sign = (v) => createHmac('sha256', key).update(v).digest('base64url');
  return {
    check: (input) => same(sign(`pw:${input}`), sign(`pw:${password}`)),
    issue: () => { const v = `${Math.floor(Date.now() / 1000) + 7 * DAY}.${randomBytes(12).toString('base64url')}`; return `${v}.${sign(v)}`; },
    valid(token) {
      const i = String(token ?? '').lastIndexOf('.');
      if (i < 1) return false;
      const v = token.slice(0, i);
      return same(token.slice(i + 1), sign(v)) && Number(v.split('.')[0]) > Date.now() / 1000;
    },
    csrf: (token) => sign(`csrf:${token}`),
    checkCsrf: (token, given) => same(sign(`csrf:${token}`), given ?? ''),
  };
}

/** Prosty limit w pamięci: max prób w oknie czasu na jeden klucz. */
export function limiter(max, windowMs) {
  const hits = new Map();
  setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (v.until < t) hits.delete(k); }, 60000).unref();
  return (key) => {
    const t = Date.now();
    let h = hits.get(key);
    if (!h || h.until < t) hits.set(key, h = { n: 0, until: t + windowMs });
    return ++h.n <= max;
  };
}
