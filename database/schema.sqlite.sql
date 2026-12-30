-- ============================================================================
--  LEGACY REFERENCE ONLY — NOT USED BY THE APP.
--  The shipped application runs on Cloud Firestore (server/src/store.js).
--  This file records the old SQLite design that server/data/cafe.db (the
--  one-off `npm run migrate:sqlite` source) was built from. See
--  DATABASE-AUDIT.md. Note it also lacks the columns/constraints added
--  later in the Firestore era (e.g. there is no UNIQUE(user_id, day) on
--  attendance, which is how duplicate check-ins were possible).
-- ============================================================================
CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cafe_name TEXT NOT NULL DEFAULT 'G.D. & Co. Cafe',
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
CREATE TABLE branches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT, phone TEXT,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE sqlite_sequence(name,seq);
CREATE TABLE users (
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
CREATE TABLE activity_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  details TEXT,
  ip TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  check_in TEXT,
  check_out TEXT,
  status TEXT DEFAULT 'present',
  day TEXT DEFAULT (date('now')),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  image TEXT,
  sort_order INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE dishes (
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
CREATE TABLE recipes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dish_id INTEGER NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  quantity REAL NOT NULL DEFAULT 0,
  UNIQUE (dish_id, ingredient_id)
);
CREATE TABLE tables (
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
CREATE TABLE reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_name TEXT NOT NULL,
  phone TEXT, party_size INTEGER DEFAULT 2,
  reserved_for TEXT NOT NULL,
  table_id INTEGER REFERENCES tables(id) ON DELETE SET NULL,
  status TEXT DEFAULT 'confirmed' CHECK (status IN ('confirmed','seated','cancelled','completed')),
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE table_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id INTEGER NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  status TEXT DEFAULT 'open' CHECK (status IN ('open','closed')),
  opened_at TEXT DEFAULT (datetime('now')),
  closed_at TEXT
);
CREATE TABLE customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT, phone TEXT UNIQUE, email TEXT,
  loyalty_points INTEGER DEFAULT 0,
  total_orders INTEGER DEFAULT 0,
  total_spent REAL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  last_order_at TEXT
);
CREATE TABLE orders (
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
CREATE TABLE order_items (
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
CREATE TABLE bills (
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
CREATE TABLE bill_orders (
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  PRIMARY KEY (bill_id, order_id)
);
CREATE TABLE payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('cash','upi','card','online')),
  status TEXT DEFAULT 'success' CHECK (status IN ('pending','success','failed','refunded')),
  reference TEXT, label TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  bill_id INTEGER,
  amount REAL NOT NULL,
  reason TEXT,
  authorized_by INTEGER,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE coupons (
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
CREATE TABLE feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER, bill_id INTEGER,
  customer_id INTEGER,
  table_id INTEGER,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, phone TEXT, email TEXT, address TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE ingredients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'kg',
  quantity REAL NOT NULL DEFAULT 0,
  min_quantity REAL DEFAULT 10,
  cost_per_unit REAL DEFAULT 0,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE purchases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  supplier_id INTEGER,
  quantity REAL NOT NULL, unit_cost REAL NOT NULL, total REAL NOT NULL,
  notes TEXT, purchased_by INTEGER,
  purchased_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  change REAL NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('purchase','adjustment','usage','waste','initial')),
  reference TEXT, note TEXT, user_id INTEGER,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL, title TEXT NOT NULL, message TEXT,
  data TEXT, is_read INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE counters (
  name TEXT PRIMARY KEY, value INTEGER DEFAULT 0
);
CREATE INDEX idx_orders_status ON orders(status);
CREATE INDEX idx_orders_table ON orders(table_id);
CREATE INDEX idx_orders_session ON orders(session_id);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_bills_status ON bills(status);
CREATE INDEX idx_dishes_cat ON dishes(category_id);
CREATE INDEX idx_notifications_read ON notifications(is_read);
CREATE INDEX idx_activity_created ON activity_logs(created_at);
