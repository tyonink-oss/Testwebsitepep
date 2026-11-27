'use strict';
// Environment configuration. Everything that differs per installation lives in .env.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// Minimal .env loader (no dependency): KEY=value lines, # comments, optional quotes.
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = val;
  }
}
const ROOT = path.resolve(__dirname, '..');
loadEnvFile(path.join(ROOT, '.env'));

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
for (const d of [DATA_DIR, path.join(DATA_DIR, 'keys'), path.join(DATA_DIR, 'uploads'), path.join(DATA_DIR, 'uploads', 'products'), path.join(DATA_DIR, 'uploads', 'lab-reports')]) {
  fs.mkdirSync(d, { recursive: true });
}

// Secrets that must survive restarts are kept in data/keys unless supplied through the environment.
function persistedSecret(name, envName) {
  if (process.env[envName]) return process.env[envName];
  const file = path.join(DATA_DIR, 'keys', name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}

const PORT = parseInt(process.env.PORT || '8090', 10);
const DOMAIN = (process.env.DOMAIN || '').trim();
const BASE_URL = (process.env.BASE_URL || (DOMAIN ? `https://${DOMAIN}` : `http://localhost:${PORT}`)).replace(/\/+$/, '');

module.exports = {
  ROOT,
  DATA_DIR,
  PORT,
  DOMAIN,
  BASE_URL,
  IS_PROD: process.env.NODE_ENV === 'production',
  DB_FILE: path.join(DATA_DIR, 'shop.db'),
  SESSION_SECRET: persistedSecret('session-secret', 'SESSION_SECRET'),
  ADMIN_SETUP_TOKEN: persistedSecret('admin-setup-token', 'ADMIN_SETUP_TOKEN'),
  BRAND_NAME: process.env.BRAND_NAME || 'Lyovane',
  CERT_PREFIX: (process.env.CERT_PREFIX || 'LV').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'LV',
  // Optional overrides; the same values can be managed in Admin > Settings.
  ENV_SETTINGS: {
    stripe_secret_key: process.env.STRIPE_SECRET_KEY || '',
    stripe_publishable_key: process.env.STRIPE_PUBLISHABLE_KEY || '',
    stripe_webhook_secret: process.env.STRIPE_WEBHOOK_SECRET || '',
    smtp_host: process.env.SMTP_HOST || '',
    smtp_port: process.env.SMTP_PORT || '',
    smtp_user: process.env.SMTP_USER || '',
    smtp_pass: process.env.SMTP_PASS || '',
    smtp_secure: process.env.SMTP_SECURE || '',
    mail_from: process.env.MAIL_FROM || '',
  },
};
