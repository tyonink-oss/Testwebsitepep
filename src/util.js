'use strict';
const crypto = require('crypto');
const config = require('./config');

const money = (cents) => {
  const n = Math.round(Number(cents) || 0);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  return `${sign}$${Math.floor(abs / 100).toLocaleString('en-US')}.${String(abs % 100).padStart(2, '0')}`;
};

const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/\+/g, ' plus ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// Deterministic JSON: keys sorted at every level, no whitespace. These exact bytes are what gets signed.
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort().filter((k) => value[k] !== undefined)
    .map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

// Unambiguous alphabet for human-typed IDs (no 0/O, 1/I/L).
const ID_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
function randomChars(n) {
  let out = '';
  while (out.length < n) {
    const b = crypto.randomBytes(1)[0];
    if (b < ID_ALPHABET.length * 8) out += ID_ALPHABET[b % ID_ALPHABET.length];
  }
  return out;
}
const newCertId = (prefix) => `${prefix}-${randomChars(6)}-${randomChars(4)}`;
// Accepts sloppy input: lower case, spaces, missing dashes.
function normalizeCertId(input, prefix) {
  let s = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!s) return '';
  const p = prefix.toUpperCase();
  if (s.startsWith(p)) s = s.slice(p.length);
  if (s.length !== 10) return '';
  return `${p}-${s.slice(0, 6)}-${s.slice(6)}`;
}

const token = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---- signed cookie sessions (stateless, HMAC-SHA256) --------------------------------------
function sign(data) {
  return crypto.createHmac('sha256', config.SESSION_SECRET).update(data).digest('base64url');
}
function packCookie(obj) {
  const body = Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${body}.${sign(body)}`;
}
function unpackCookie(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const i = raw.lastIndexOf('.');
  if (i < 1) return null;
  const body = raw.slice(0, i);
  const mac = raw.slice(i + 1);
  const expect = sign(body);
  if (mac.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return null;
  try { return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
}
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed */ }
  }
  return out;
}

// ---- passwords and TOTP -------------------------------------------------------------------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltHex || !keyHex) return false;
  const key = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64);
  const want = Buffer.from(keyHex, 'hex');
  return key.length === want.length && crypto.timingSafeEqual(key, want);
}
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  let bits = 0, value = 0; const out = [];
  for (const ch of String(str).toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function totpCode(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, '0');
}
function totpVerify(secret, code) {
  const c = String(code || '').replace(/\D/g, '');
  if (c.length !== 6) return false;
  const step = Math.floor(Date.now() / 30000);
  return [-1, 0, 1].some((d) => totpCode(secret, step + d) === c);
}
const newTotpSecret = () => base32Encode(crypto.randomBytes(20));

// Small deterministic PRNG so a chromatogram always renders identically for the same record.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const seedFrom = (str) => parseInt(sha256(String(str)).slice(0, 8), 16);

const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? iso + 'T00:00:00Z' : iso);
  if (isNaN(d)) return iso;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
};
const fmtDateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
};

// Fixed-window in-memory rate limiter (per process), good enough for a single-node shop.
function rateLimiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const t = Date.now();
    const e = hits.get(key);
    if (!e || t > e.reset) { hits.set(key, { n: 1, reset: t + windowMs }); return true; }
    e.n += 1;
    if (hits.size > 5000) for (const [k, v] of hits) if (t > v.reset) hits.delete(k);
    return e.n <= max;
  };
}

module.exports = {
  money, slugify, canonicalJson, newCertId, normalizeCertId, randomChars, token, sha256,
  packCookie, unpackCookie, parseCookies, hashPassword, checkPassword,
  totpVerify, totpCode, newTotpSecret, mulberry32, seedFrom, fmtDate, fmtDateTime, rateLimiter,
};
