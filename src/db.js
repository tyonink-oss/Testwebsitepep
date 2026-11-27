'use strict';
// SQLite via Node's built-in driver: one file in the data volume, nothing else to run or back up.
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

const db = new DatabaseSync(config.DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');

CREATE TABLE IF NOT EXISTS admin (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  email TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  totp_secret TEXT NOT NULL DEFAULT '',
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  blurb TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'peptide',          -- peptide | water | supply
  art TEXT NOT NULL DEFAULT 'vial',              -- which line-art placeholder family is used
  cas TEXT NOT NULL DEFAULT '',
  formula TEXT NOT NULL DEFAULT '',
  mol_weight REAL,
  sequence TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  storage TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',                -- base filename without extension
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sku TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  amount_mg REAL,
  price_cents INTEGER NOT NULL,
  stock INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  variant_id INTEGER REFERENCES variants(id) ON DELETE SET NULL,
  batch_no TEXT NOT NULL UNIQUE,
  manufactured_on TEXT NOT NULL DEFAULT '',
  tested_on TEXT NOT NULL DEFAULT '',
  is_current INTEGER NOT NULL DEFAULT 1,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- A certificate is a public ID plus an append-only chain of signed revisions.
CREATE TABLE IF NOT EXISTS certificates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id TEXT NOT NULL UNIQUE,
  batch_id INTEGER NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active',         -- active | revoked
  is_demo INTEGER NOT NULL DEFAULT 0,
  revoked_at TEXT NOT NULL DEFAULT '',
  revoke_reason TEXT NOT NULL DEFAULT '',
  lab_report_file TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cert_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  certificate_id INTEGER NOT NULL REFERENCES certificates(id) ON DELETE CASCADE,
  rev INTEGER NOT NULL,
  payload TEXT NOT NULL,                         -- canonical JSON, exactly the signed bytes
  hash TEXT NOT NULL,                            -- sha256(payload)
  signature TEXT NOT NULL,                       -- Ed25519 over payload, base64
  key_id TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  change_note TEXT NOT NULL DEFAULT '',
  UNIQUE (certificate_id, rev)
);

-- Issued revisions are immutable at the database level. Only sample records may be purged.
CREATE TRIGGER IF NOT EXISTS cert_revisions_no_update BEFORE UPDATE ON cert_revisions
BEGIN SELECT RAISE(ABORT, 'certificate revisions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS cert_revisions_no_delete BEFORE DELETE ON cert_revisions
WHEN (SELECT is_demo FROM certificates WHERE id = OLD.certificate_id) = 0
BEGIN SELECT RAISE(ABORT, 'certificate revisions are immutable'); END;

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  address1 TEXT NOT NULL,
  address2 TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT '',
  postal TEXT NOT NULL,
  country TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  subtotal_cents INTEGER NOT NULL,
  shipping_cents INTEGER NOT NULL,
  adjust_cents INTEGER NOT NULL DEFAULT 0,       -- matching offset applied to crypto payments
  total_cents INTEGER NOT NULL,
  pay_method TEXT NOT NULL,                      -- crypto | card | bank
  pay_asset TEXT NOT NULL DEFAULT '',            -- BTC | USDT | USDC
  pay_amount TEXT NOT NULL DEFAULT '',           -- exact amount in the asset, as shown to the customer
  pay_address TEXT NOT NULL DEFAULT '',
  pay_network TEXT NOT NULL DEFAULT '',
  pay_rate TEXT NOT NULL DEFAULT '',
  pay_reference TEXT NOT NULL DEFAULT '',        -- tx hash, Stripe payment intent, bank reference
  status TEXT NOT NULL DEFAULT 'pending',        -- pending | paid | packed | shipped | completed | refunded | cancelled
  paid_at TEXT NOT NULL DEFAULT '',
  tracking_carrier TEXT NOT NULL DEFAULT '',
  tracking_no TEXT NOT NULL DEFAULT '',
  stripe_session TEXT NOT NULL DEFAULT '',
  admin_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  variant_id INTEGER,
  product_name TEXT NOT NULL,
  variant_label TEXT NOT NULL,
  sku TEXT NOT NULL,
  unit_cents INTEGER NOT NULL,
  qty INTEGER NOT NULL,
  batch_no TEXT NOT NULL DEFAULT '',
  cert_id TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER,
  kind TEXT NOT NULL,
  to_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  html TEXT NOT NULL,
  body_text TEXT NOT NULL,
  status TEXT NOT NULL,                          -- sent | stored | failed
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS verify_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  public_id TEXT NOT NULL,
  found INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_variants_product ON variants(product_id);
CREATE INDEX IF NOT EXISTS idx_batches_product ON batches(product_id);
CREATE INDEX IF NOT EXISTS idx_revs_cert ON cert_revisions(certificate_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(order_id);
`);

// ---- tiny query helpers -------------------------------------------------------------------
const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) { s = db.prepare(sql); cache.set(sql, s); }
  return s;
}
const get = (sql, ...p) => stmt(sql).get(...p);
const all = (sql, ...p) => stmt(sql).all(...p);
const run = (sql, ...p) => stmt(sql).run(...p);
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
const now = () => new Date().toISOString();

// ---- settings -----------------------------------------------------------------------------
const DEFAULTS = {
  brand_name: config.BRAND_NAME,
  cert_prefix: config.CERT_PREFIX,
  company_name: '', company_address: '', company_reg: '', company_vat: '', company_country: '',
  contact_email: '',
  lab_name: '', lab_accreditation: '',
  pay_crypto_enabled: '1', pay_card_enabled: '0', pay_bank_enabled: '0',
  btc_address: '', usdt_address: '', usdt_network: 'TRC-20 (Tron)', usdc_address: '', usdc_network: 'ERC-20 (Ethereum)',
  wallets_are_placeholders: '0',
  btc_usd_rate: '', btc_rate_auto: '1',
  stripe_secret_key: '', stripe_publishable_key: '', stripe_webhook_secret: '',
  bank_holder: '', bank_iban: '', bank_bic: '', bank_name: '',
  smtp_host: '', smtp_port: '587', smtp_user: '', smtp_pass: '', smtp_secure: '0', mail_from: '',
  shipping_flat_cents: '995', shipping_free_over_cents: '15000',
  low_stock_threshold: '5',
  order_seq: '100400',
};
function setting(key) {
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  if (row && row.value !== '') return row.value;
  if (config.ENV_SETTINGS[key]) return config.ENV_SETTINGS[key];
  return row ? row.value : (DEFAULTS[key] ?? '');
}
function settings() {
  const out = {};
  for (const k of Object.keys(DEFAULTS)) out[k] = setting(k);
  return out;
}
function setSetting(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value ?? ''));
}

function audit(actor, action, entity = '', entityId = '', detail = '', ip = '') {
  run('INSERT INTO audit (at, actor, action, entity, entity_id, detail, ip) VALUES (?,?,?,?,?,?,?)', now(), actor, action, entity, String(entityId), String(detail).slice(0, 2000), ip);
}

module.exports = { db, get, all, run, tx, now, setting, settings, setSetting, audit, DEFAULTS };
