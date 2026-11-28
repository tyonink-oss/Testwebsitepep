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

-- An orderable analysis: one substance (or a blind screening) with its method and price.
CREATE TABLE IF NOT EXISTS tests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'substance',        -- substance | blend | blind
  cas TEXT NOT NULL DEFAULT '',
  formula TEXT NOT NULL DEFAULT '',
  mol_weight REAL,
  aka TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT '',
  detection_limit TEXT NOT NULL DEFAULT '',
  sample_requirement TEXT NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL,
  turnaround_days INTEGER NOT NULL DEFAULT 5,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS addons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT NOT NULL UNIQUE,                 -- ORD-XXXXX, the only handle a customer needs
  email TEXT NOT NULL DEFAULT '',                -- optional
  notes TEXT NOT NULL DEFAULT '',
  subtotal_cents INTEGER NOT NULL,
  adjust_cents INTEGER NOT NULL DEFAULT 0,       -- matching offset applied to crypto payments
  total_cents INTEGER NOT NULL,
  pay_method TEXT NOT NULL,                      -- crypto | card | bank
  pay_asset TEXT NOT NULL DEFAULT '',
  pay_amount TEXT NOT NULL DEFAULT '',
  pay_address TEXT NOT NULL DEFAULT '',
  pay_network TEXT NOT NULL DEFAULT '',
  pay_rate TEXT NOT NULL DEFAULT '',
  pay_reference TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'awaiting_payment',
  inbound_carrier TEXT NOT NULL DEFAULT '',      -- how the customer shipped the sample
  inbound_tracking TEXT NOT NULL DEFAULT '',
  stripe_session TEXT NOT NULL DEFAULT '',
  admin_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- One row per sample the customer sends in. sample_code goes on the vial.
CREATE TABLE IF NOT EXISTS order_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  sample_code TEXT NOT NULL UNIQUE,
  test_id INTEGER,
  test_slug TEXT NOT NULL,
  test_name TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  addons TEXT NOT NULL DEFAULT '[]',             -- JSON [{slug,name,price_cents}]
  declared_amount TEXT NOT NULL DEFAULT '',
  lot TEXT NOT NULL DEFAULT '',
  manufacturer TEXT NOT NULL DEFAULT ''
);

-- Timestamped status history shown on the tracking page.
CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);

-- A certificate is a public ID plus an append-only chain of signed revisions.
CREATE TABLE IF NOT EXISTS certificates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id TEXT NOT NULL UNIQUE,
  sample_id INTEGER REFERENCES order_samples(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active',         -- active | revoked
  is_demo INTEGER NOT NULL DEFAULT 0,
  is_public INTEGER NOT NULL DEFAULT 0,          -- listed on the public results page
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

CREATE INDEX IF NOT EXISTS idx_tests_cat ON tests(category_id);
-- Customer accounts (optional: an order never needs one).
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  totp_secret TEXT NOT NULL DEFAULT '',
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  reset_token_hash TEXT NOT NULL DEFAULT '',
  reset_expires TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_samples_order ON order_samples(order_id);
CREATE INDEX IF NOT EXISTS idx_events_order ON order_events(order_id);
CREATE INDEX IF NOT EXISTS idx_revs_cert ON cert_revisions(certificate_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
`);

// ---- migrations for databases created by an earlier version --------------------------------
function addColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
addColumn('orders', 'user_id', 'INTEGER');                              // set when the customer was signed in
addColumn('orders', 'allow_public', 'INTEGER NOT NULL DEFAULT 0');      // customer agreed to list the result publicly
addColumn('orders', 'is_demo', 'INTEGER NOT NULL DEFAULT 0');           // the example order: sample data, removed with the sample reports
db.exec('CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id)');
// The laboratory's own sample number (S-XXXXXX), printed on reports in place of the order-derived sample code.
addColumn('order_samples', 'lab_no', "TEXT NOT NULL DEFAULT ''");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_samples_lab_no ON order_samples(lab_no) WHERE lab_no != ''");
db.exec('UPDATE orders SET user_id = NULL WHERE is_demo = 1 AND user_id IS NOT NULL');   // the example order belongs to no account
addColumn('emails', 'user_id', 'INTEGER');                              // the account an account mail belongs to
// Customer accounts: email verification, a pending change of address, and two-factor bookkeeping.
addColumn('users', 'email_verified', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'verify_token_hash', "TEXT NOT NULL DEFAULT ''");    // sha256 of the emailed token, never the token itself
addColumn('users', 'verify_expires', "TEXT NOT NULL DEFAULT ''");
addColumn('users', 'pending_email', "TEXT NOT NULL DEFAULT ''");        // new address, in use only after it is confirmed
addColumn('users', 'totp_last_step', 'INTEGER NOT NULL DEFAULT 0');     // last accepted time step, so a code works once
addColumn('users', 'recovery_codes', "TEXT NOT NULL DEFAULT '[]'");     // JSON array of sha256 hashes, each usable once
addColumn('admin', 'totp_last_step', 'INTEGER NOT NULL DEFAULT 0');     // last accepted time step, so an admin code works once too
// Sessions live here; the cookie carries only a random, signed ID, and the row is stored under its SHA-256.
// Times are milliseconds. A row ends when it is idle past expires_at (server.js) or at sign-out.
db.exec(`CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)');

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
  lab_address: '', lab_accreditation: '', turnaround_target_days: '5',
  pay_crypto_enabled: '1', pay_card_enabled: '0', pay_bank_enabled: '0',
  btc_address: '', usdt_address: '', usdt_network: 'TRC-20 (Tron)', usdc_address: '', usdc_network: 'ERC-20 (Ethereum)',
  wallets_are_placeholders: '0',
  btc_usd_rate: '', btc_rate_auto: '1',
  stripe_secret_key: '', stripe_publishable_key: '', stripe_webhook_secret: '',
  bank_holder: '', bank_iban: '', bank_bic: '', bank_name: '',
  smtp_host: '', smtp_port: '587', smtp_user: '', smtp_pass: '', smtp_secure: '0', mail_from: '',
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
