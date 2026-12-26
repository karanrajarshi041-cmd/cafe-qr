/**
 * Database layer - SQLite (zero-config, production-ready SQL).
 * A Proxy exposes the live connection so /system/restore can swap files at runtime.
 * PostgreSQL equivalent schema: see database/schema.postgresql.sql
 */
const path = require('path');
const fs = require('fs');
// Node's built-in SQLite (stable in Node 22.5+ behind --experimental-sqlite).
// Replaces better-sqlite3 so deploys need NO native compilation / network
// fetch at install time — the usual cause of failed container builds.
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'cafe.db');
fs.mkdirSync(DATA_DIR, { recursive: true });

/**
 * First boot on a fresh (empty) persistent volume: copy the committed seed
 * database so the café starts with its admin/menu/tables instead of an empty,
 * schema-only file. On every later boot the existing file is left untouched,
 * so restarts/redeploys preserve all live data. No-op when DATA_DIR is the
 * default in-repo directory (the seed *is* DB_FILE there).
 */
function ensureDatabaseFile() {
  try {
    if (fs.existsSync(DB_FILE) && fs.statSync(DB_FILE).size > 0) return;
  } catch (_) { /* fall through and try to seed */ }
  const candidates = [
    process.env.SEED_DB_FILE,
    path.join(__dirname, '..', 'data', 'cafe.db'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    const seedPath = path.resolve(candidate);
    if (seedPath === path.resolve(DB_FILE)) continue;
    try {
      if (fs.existsSync(seedPath) && fs.statSync(seedPath).size > 0) {
        fs.copyFileSync(seedPath, DB_FILE);
        console.log(`[db] Seeded new database at ${DB_FILE} from ${seedPath}`);
        return;
      }
    } catch (err) {
      console.error(`[db] Could not seed database from ${seedPath}:`, err.message);
    }
  }
}
ensureDatabaseFile();

let db = new DatabaseSync(DB_FILE);
function applyPragmas() {
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
}
applyPragmas();

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cafe_name TEXT NOT NULL DEFAULT 'Aroma Cafe',
  tagline TEXT DEFAULT 'Freshly Brewed Happiness',
  logo TEXT,
  address TEXT, phone TEXT, email TEXT,
  primary_color TEXT DEFAULT '#7c4a21',
  accent_color TEXT DEFAULT '#d99b2f',
  currency TEXT DEFAULT 'INR',
  gst_enabled INTEGER DEFAULT 1,
  gst_percent REAL DEFAULT 5,
  service_charge_enabled INTEGER DEFAULT 1,
  service_charge_percent REAL DEFAULT 5,
  invoice_footer TEXT DEFAULT 'Thank you for visiting! Please come again.',
  qr_color TEXT DEFAULT '#3b2314',
  qr_bg_color TEXT DEFAULT '#ffffff',
  whatsapp_enabled INTEGER DEFAULT 0,
  whatsapp_number TEXT,
  happy_hour_enabled INTEGER DEFAULT 0,
  happy_hour_start TEXT DEFAULT '16:00',
  happy_hour_end TEXT DEFAULT '18:00',
  happy_hour_percent REAL DEFAULT 10,
  loyalty_percent REAL DEFAULT 2,
  table_session_timeout_min INTEGER DEFAULT 180,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS branches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT, phone TEXT,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('super_admin','owner','manager','waiter','kitchen','cashier')),
  branch_id INTEGER REFERENCES branches(id),
  is_active INTEGER DEFAULT 1,
  avatar_color TEXT DEFAULT '#7c4a21',
  created_at TEXT DEFAULT (datetime('now')),
  last_login TEXT
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  details TEXT,
  ip TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  check_in TEXT,
  check_out TEXT,
  status TEXT DEFAULT 'present',
  day TEXT DEFAULT (date('now')),
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  image TEXT,
  sort_order INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS dishes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dish_name TEXT NOT NULL,
  dish_image TEXT,
  description TEXT,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  price REAL NOT NULL DEFAULT 0,
  discount_price REAL,
  food_type TEXT NOT NULL DEFAULT 'veg' CHECK (food_type IN ('veg','non-veg')),
  preparation_time INTEGER DEFAULT 15,
  availability_status TEXT NOT NULL DEFAULT 'available'
    CHECK (availability_status IN ('available','sold_out','temporarily_unavailable','hidden')),
  addons TEXT DEFAULT '[]',
  sizes TEXT DEFAULT '[]',
  calories INTEGER,
  spicy_level INTEGER DEFAULT 0,
  is_bestseller INTEGER DEFAULT 0,
  rating REAL,
  available_from TEXT,
  available_until TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS recipes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dish_id INTEGER NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  quantity REAL NOT NULL DEFAULT 0,
  UNIQUE (dish_id, ingredient_id)
);

CREATE TABLE IF NOT EXISTS tables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_number TEXT NOT NULL UNIQUE,
  seats INTEGER DEFAULT 4,
  area TEXT DEFAULT 'Indoor',
  branch_id INTEGER REFERENCES branches(id),
  is_active INTEGER DEFAULT 1,
  status TEXT DEFAULT 'available' CHECK (status IN ('available','occupied','reserved')),
  token TEXT NOT NULL UNIQUE,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_name TEXT NOT NULL,
  phone TEXT, party_size INTEGER DEFAULT 2,
  reserved_for TEXT NOT NULL,
  table_id INTEGER REFERENCES tables(id) ON DELETE SET NULL,
  status TEXT DEFAULT 'confirmed' CHECK (status IN ('confirmed','seated','cancelled','completed')),
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS table_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id INTEGER NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  status TEXT DEFAULT 'open' CHECK (status IN ('open','closed')),
  opened_at TEXT DEFAULT (datetime('now')),
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT, phone TEXT UNIQUE, email TEXT,
  loyalty_points INTEGER DEFAULT 0,
  total_orders INTEGER DEFAULT 0,
  total_spent REAL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  last_order_at TEXT
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number TEXT NOT NULL UNIQUE,
  table_id INTEGER REFERENCES tables(id) ON DELETE SET NULL,
  session_id INTEGER REFERENCES table_sessions(id) ON DELETE SET NULL,
  branch_id INTEGER,
  type TEXT NOT NULL DEFAULT 'dine_in' CHECK (type IN ('dine_in','takeaway','delivery')),
  status TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new','accepted','preparing','ready','served','completed','cancelled')),
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  customer_name TEXT, customer_phone TEXT,
  waiter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  subtotal REAL DEFAULT 0, discount REAL DEFAULT 0, tax REAL DEFAULT 0,
  service_charge REAL DEFAULT 0, total REAL DEFAULT 0,
  happy_hour_applied INTEGER DEFAULT 0,
  notes TEXT, cancelled_reason TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id INTEGER,
  dish_name TEXT NOT NULL,
  dish_image TEXT,
  food_type TEXT DEFAULT 'veg',
  unit_price REAL NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  total REAL NOT NULL,
  notes TEXT,
  addons TEXT DEFAULT '[]',
  size TEXT
);

CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_number TEXT NOT NULL UNIQUE,
  table_id INTEGER REFERENCES tables(id) ON DELETE SET NULL,
  session_id INTEGER,
  status TEXT DEFAULT 'open' CHECK (status IN ('open','partially_paid','paid','void')),
  subtotal REAL DEFAULT 0, discount REAL DEFAULT 0, discount_code TEXT,
  tax_percent REAL DEFAULT 0, tax REAL DEFAULT 0,
  service_charge REAL DEFAULT 0, round_off REAL DEFAULT 0,
  total REAL DEFAULT 0, paid REAL DEFAULT 0, due REAL DEFAULT 0,
  split_parts INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS bill_orders (
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  PRIMARY KEY (bill_id, order_id)
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('cash','upi','card','online')),
  status TEXT DEFAULT 'success' CHECK (status IN ('pending','success','failed','refunded')),
  reference TEXT, label TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  bill_id INTEGER,
  amount REAL NOT NULL,
  reason TEXT,
  authorized_by INTEGER,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS coupons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('percent','flat')),
  value REAL NOT NULL,
  min_order REAL DEFAULT 0,
  max_uses INTEGER DEFAULT 100,
  used_count INTEGER DEFAULT 0,
  expires_at TEXT,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER, bill_id INTEGER,
  customer_id INTEGER,
  table_id INTEGER,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, phone TEXT, email TEXT, address TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ingredients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'kg',
  quantity REAL NOT NULL DEFAULT 0,
  min_quantity REAL DEFAULT 10,
  cost_per_unit REAL DEFAULT 0,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS purchases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  supplier_id INTEGER,
  quantity REAL NOT NULL, unit_cost REAL NOT NULL, total REAL NOT NULL,
  notes TEXT, purchased_by INTEGER,
  purchased_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  change REAL NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('purchase','adjustment','usage','waste','initial')),
  reference TEXT, note TEXT, user_id INTEGER,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL, title TEXT NOT NULL, message TEXT,
  data TEXT, is_read INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS counters (
  name TEXT PRIMARY KEY, value INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_table ON orders(table_id);
CREATE INDEX IF NOT EXISTS idx_orders_session ON orders(session_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_bills_status ON bills(status);
CREATE INDEX IF NOT EXISTS idx_dishes_cat ON dishes(category_id);
CREATE INDEX IF NOT EXISTS idx_notifications_read ON notifications(is_read);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(created_at);
`;

db.exec(SCHEMA);

/** Atomic counter for human-readable document numbers */
function nextNumber(kind, prefix, width = 4) {
  const row = db.prepare('UPDATE counters SET value = value + 1 WHERE name = ? RETURNING value').get(kind);
  let value;
  if (row) value = row.value;
  else {
    db.prepare('INSERT INTO counters (name, value) VALUES (?, 1)').run(kind);
    value = 1;
  }
  return `${prefix}-${String(value).padStart(width, '0')}`;
}

function now() { return new Date().toISOString(); }
function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }

/** Proxy so routes always hit the current connection (allows runtime restore). */
// node:sqlite rejects `undefined` bind parameters, whereas better-sqlite3
// silently coerced them to NULL. Wrap every statement so callers keep passing
// undefined and it maps to NULL (matching the previous behaviour).
function wrapStatement(stmt) {
  const sanitize = (args) => args.map((a) => (a === undefined ? null : a));
  return new Proxy(stmt, {
    get(t, prop) {
      const val = t[prop];
      if (typeof val === 'function' && (prop === 'run' || prop === 'get' || prop === 'all' || prop === 'iterate')) {
        return (...args) => val.apply(t, sanitize(args));
      }
      return val;
    },
  });
}

const target = {};
const dbProxy = new Proxy(target, {
  get(t, prop) {
    if (prop in t) return t[prop];
    const val = db[prop];
    if (typeof val !== 'function') return val;
    if (prop === 'prepare') return (...args) => wrapStatement(val.apply(db, args));
    return val.bind(db);
  }
});

// node:sqlite has no pragma()/transaction() helpers (better-sqlite3 did).
// Provide tiny compatibility shims so the rest of the codebase is unchanged.
target.pragma = (name) => db.exec(`PRAGMA ${name}`);
target.transaction = (fn) => (...args) => {
  db.exec('BEGIN');
  try {
    const result = fn(...args);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* ignore */ }
    throw err;
  }
};

/** Replace the database file at runtime (used by /api/system/restore). */
function restoreDatabase(tmpFile) {
  db.close();
  fs.copyFileSync(tmpFile, DB_FILE);
  try { fs.unlinkSync(DB_FILE + '-wal'); } catch (_) {}
  try { fs.unlinkSync(DB_FILE + '-shm'); } catch (_) {}
  db = new DatabaseSync(DB_FILE);
  applyPragmas();
  db.exec(SCHEMA);
}

/** Flush the WAL into the main database file and close the connection. */
function closeDatabase() {
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (_) { /* ignore */ }
  try { db.close(); } catch (_) { /* ignore */ }
}

module.exports = dbProxy;
module.exports.nextNumber = nextNumber;
module.exports.now = now;
module.exports.round2 = round2;
module.exports.DB_FILE = DB_FILE;
module.exports.restoreDatabase = restoreDatabase;
module.exports.closeDatabase = closeDatabase;
