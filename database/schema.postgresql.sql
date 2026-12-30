-- ============================================================================
--  Smart Cafe Table QR Menu & Ordering Management System
--  PostgreSQL schema — LEGACY REFERENCE ONLY, NOT USED BY THE APP
-- ============================================================================
--  WARNING (database audit, 2026-12-30): the shipped application does NOT
--  use PostgreSQL or SQLite any more. Its database is Cloud Firestore
--  (server/src/store.js + unique.js); there is no db.js and no SQLAlchemy-
--  style layer to adapt. This file (and schema.sqlite.sql) is kept only as
--  a record of the pre-Firestore relational design. Do not deploy against
--  it expecting the app to connect — for the live data model, read
--  server/src/store.js (COLLECTIONS) and the DATABASE-AUDIT.md report.
--  Timestamps below use TIMESTAMPTZ (UTC) — the API always returns UTC and the
--  frontend renders them in the browser's local timezone.
-- ============================================================================

CREATE TABLE IF NOT EXISTS settings (
  id                        SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  cafe_name                 TEXT NOT NULL DEFAULT 'G.D. & Co. Cafe',
  tagline                   TEXT DEFAULT 'Freshly Brewed Happiness',
  logo                      TEXT,
  address                   TEXT, phone TEXT, email TEXT,
  primary_color             TEXT DEFAULT '#7c4a21',
  accent_color              TEXT DEFAULT '#d99b2f',
  currency                  TEXT DEFAULT 'INR',
  gst_enabled               BOOLEAN NOT NULL DEFAULT TRUE,
  gst_percent               NUMERIC(5,2) NOT NULL DEFAULT 5,
  service_charge_enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  service_charge_percent    NUMERIC(5,2) NOT NULL DEFAULT 5,
  invoice_footer            TEXT DEFAULT 'Thank you for visiting! Please come again.',
  qr_color                  TEXT DEFAULT '#3b2314',
  qr_bg_color               TEXT DEFAULT '#ffffff',
  whatsapp_enabled          BOOLEAN NOT NULL DEFAULT FALSE,
  whatsapp_number           TEXT,
  happy_hour_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  happy_hour_start          TEXT DEFAULT '16:00',
  happy_hour_end            TEXT DEFAULT '18:00',
  happy_hour_percent        NUMERIC(5,2) DEFAULT 10,
  loyalty_percent           NUMERIC(5,2) DEFAULT 2,
  table_session_timeout_min INTEGER DEFAULT 180,
  updated_at                TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS branches (
  id         BIGSERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  address    TEXT, phone TEXT,
  is_active  BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  phone         TEXT,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('super_admin','owner','manager','waiter','kitchen','cashier')),
  branch_id     BIGINT REFERENCES branches(id) ON DELETE SET NULL,
  is_active     BOOLEAN DEFAULT TRUE,
  avatar_color  TEXT DEFAULT '#7c4a21',
  created_at    TIMESTAMPTZ DEFAULT now(),
  last_login    TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT,
  action     TEXT NOT NULL,
  details    TEXT,
  ip         TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS attendance (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  check_in   TIMESTAMPTZ,
  check_out  TIMESTAMPTZ,
  status     TEXT DEFAULT 'present',
  day        DATE DEFAULT (now() AT TIME ZONE 'utc')::date,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (user_id, day)
);

CREATE TABLE IF NOT EXISTS categories (
  id         BIGSERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  slug       TEXT NOT NULL UNIQUE,
  image      TEXT,
  sort_order INTEGER DEFAULT 0,
  is_active  BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ingredients (
  id            BIGSERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  unit          TEXT NOT NULL DEFAULT 'kg',
  quantity      DOUBLE PRECISION NOT NULL DEFAULT 0,
  min_quantity  DOUBLE PRECISION DEFAULT 10,
  cost_per_unit DOUBLE PRECISION DEFAULT 0,
  supplier_id   BIGINT,
  updated_at    TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS suppliers (
  id         BIGSERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  phone      TEXT, email TEXT, address TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE ingredients
  ADD CONSTRAINT fk_ing_supplier FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS dishes (
  id                 BIGSERIAL PRIMARY KEY,
  dish_name          TEXT NOT NULL,
  dish_image         TEXT,
  description        TEXT,
  category_id        BIGINT REFERENCES categories(id) ON DELETE SET NULL,
  price              NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount_price     NUMERIC(12,2),
  food_type          TEXT NOT NULL DEFAULT 'veg' CHECK (food_type IN ('veg','non-veg')),
  preparation_time   INTEGER DEFAULT 15,
  availability_status TEXT NOT NULL DEFAULT 'available'
                     CHECK (availability_status IN ('available','sold_out','temporarily_unavailable','hidden')),
  addons             TEXT DEFAULT '[]',   -- JSON array: [{name, price}]
  sizes              TEXT DEFAULT '[]',   -- JSON array: [{name, price_delta}]
  calories           INTEGER,
  spicy_level        INTEGER DEFAULT 0,
  is_bestseller      BOOLEAN DEFAULT FALSE,
  rating             NUMERIC(2,1),
  available_from     TEXT,                -- 'HH:MM' local menu window
  available_until    TEXT,
  created_at         TIMESTAMPTZ DEFAULT now(),
  updated_at         TIMESTAMPTZ DEFAULT now(),
  deleted_at         TIMESTAMPTZ          -- soft delete (menu) keeps order history
);

CREATE TABLE IF NOT EXISTS recipes (
  id             BIGSERIAL PRIMARY KEY,
  dish_id        BIGINT NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  ingredient_id  BIGINT NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  quantity       DOUBLE PRECISION NOT NULL DEFAULT 0,
  UNIQUE (dish_id, ingredient_id)
);

CREATE TABLE IF NOT EXISTS tables (
  id           BIGSERIAL PRIMARY KEY,
  table_number TEXT NOT NULL UNIQUE,
  seats        INTEGER DEFAULT 4,
  area         TEXT DEFAULT 'Indoor',
  branch_id    BIGINT REFERENCES branches(id) ON DELETE SET NULL,
  is_active    BOOLEAN DEFAULT TRUE,
  status       TEXT DEFAULT 'available' CHECK (status IN ('available','occupied','reserved')),
  token        TEXT NOT NULL UNIQUE,       -- secret QR token (base64url, ≥128 bits)
  created_at   TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reservations (
  id             BIGSERIAL PRIMARY KEY,
  customer_name  TEXT NOT NULL,
  phone          TEXT,
  party_size     INTEGER DEFAULT 2,
  reserved_for   TIMESTAMPTZ NOT NULL,
  table_id       BIGINT REFERENCES tables(id) ON DELETE SET NULL,
  status         TEXT DEFAULT 'confirmed' CHECK (status IN ('confirmed','seated','cancelled','completed')),
  notes          TEXT,
  created_at     TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS table_sessions (
  id         BIGSERIAL PRIMARY KEY,
  table_id   BIGINT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  status     TEXT DEFAULT 'open' CHECK (status IN ('open','closed')),
  opened_at  TIMESTAMPTZ DEFAULT now(),
  closed_at  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS customers (
  id             BIGSERIAL PRIMARY KEY,
  name           TEXT,
  phone          TEXT UNIQUE,
  email          TEXT,
  loyalty_points INTEGER DEFAULT 0,
  total_orders   INTEGER DEFAULT 0,
  total_spent    NUMERIC(12,2) DEFAULT 0,
  created_at     TIMESTAMPTZ DEFAULT now(),
  last_order_at  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS orders (
  id               BIGSERIAL PRIMARY KEY,
  order_number     TEXT NOT NULL UNIQUE,
  table_id         BIGINT REFERENCES tables(id) ON DELETE SET NULL,
  session_id       BIGINT REFERENCES table_sessions(id) ON DELETE SET NULL,
  branch_id        BIGINT,
  type             TEXT NOT NULL DEFAULT 'dine_in' CHECK (type IN ('dine_in','takeaway','delivery')),
  status           TEXT NOT NULL DEFAULT 'new'
                   CHECK (status IN ('new','accepted','preparing','ready','served','completed','cancelled')),
  customer_id      BIGINT REFERENCES customers(id) ON DELETE SET NULL,
  customer_name    TEXT,
  customer_phone   TEXT,
  waiter_id        BIGINT REFERENCES users(id) ON DELETE SET NULL,
  subtotal         NUMERIC(12,2) DEFAULT 0,
  discount         NUMERIC(12,2) DEFAULT 0,
  tax              NUMERIC(12,2) DEFAULT 0,
  service_charge   NUMERIC(12,2) DEFAULT 0,
  total            NUMERIC(12,2) DEFAULT 0,
  happy_hour_applied BOOLEAN DEFAULT FALSE,
  notes            TEXT,
  cancelled_reason TEXT,
  created_at       TIMESTAMPTZ DEFAULT now(),
  updated_at       TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
  id          BIGSERIAL PRIMARY KEY,
  order_id    BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id     BIGINT,
  dish_name   TEXT NOT NULL,             -- snapshot: survives dish edits/deletes
  dish_image  TEXT,
  food_type   TEXT DEFAULT 'veg',
  unit_price  NUMERIC(12,2) NOT NULL,
  qty         INTEGER NOT NULL DEFAULT 1,
  total       NUMERIC(12,2) NOT NULL,
  notes       TEXT,
  addons     TEXT DEFAULT '[]',
  size        TEXT
);

CREATE TABLE IF NOT EXISTS bills (
  id            BIGSERIAL PRIMARY KEY,
  bill_number   TEXT NOT NULL UNIQUE,
  table_id      BIGINT REFERENCES tables(id) ON DELETE SET NULL,
  session_id    BIGINT,
  status        TEXT DEFAULT 'open' CHECK (status IN ('open','partially_paid','paid','void')),
  subtotal      NUMERIC(12,2) DEFAULT 0,
  discount      NUMERIC(12,2) DEFAULT 0,
  discount_code TEXT,
  tax_percent   NUMERIC(5,2) DEFAULT 0,
  tax           NUMERIC(12,2) DEFAULT 0,
  service_charge NUMERIC(12,2) DEFAULT 0,
  round_off     NUMERIC(12,2) DEFAULT 0,
  total         NUMERIC(12,2) DEFAULT 0,
  paid          NUMERIC(12,2) DEFAULT 0,
  due           NUMERIC(12,2) DEFAULT 0,
  split_parts   INTEGER DEFAULT 1,
  created_at    TIMESTAMPTZ DEFAULT now(),
  updated_at    TIMESTAMPTZ DEFAULT now(),
  closed_at     TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS bill_orders (
  bill_id  BIGINT NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  PRIMARY KEY (bill_id, order_id)
);

CREATE TABLE IF NOT EXISTS payments (
  id         BIGSERIAL PRIMARY KEY,
  bill_id    BIGINT NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  amount     NUMERIC(12,2) NOT NULL,
  method     TEXT NOT NULL CHECK (method IN ('cash','upi','card','online')),
  status     TEXT DEFAULT 'success' CHECK (status IN ('pending','success','failed','refunded')),
  reference  TEXT,
  label      TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS refunds (
  id             BIGSERIAL PRIMARY KEY,
  payment_id     BIGINT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  bill_id        BIGINT,
  amount         NUMERIC(12,2) NOT NULL,
  reason         TEXT,
  authorized_by  BIGINT,
  created_at     TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS coupons (
  id         BIGSERIAL PRIMARY KEY,
  code       TEXT NOT NULL UNIQUE,
  type       TEXT NOT NULL CHECK (type IN ('percent','flat')),
  value      NUMERIC(12,2) NOT NULL,
  min_order  NUMERIC(12,2) DEFAULT 0,
  max_uses   INTEGER DEFAULT 100,
  used_count INTEGER DEFAULT 0,
  expires_at DATE,
  is_active  BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS feedback (
  id          BIGSERIAL PRIMARY KEY,
  order_id    BIGINT,
  bill_id     BIGINT,
  customer_id BIGINT,
  table_id    BIGINT,
  rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment     TEXT,
  created_at  TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS purchases (
  id            BIGSERIAL PRIMARY KEY,
  ingredient_id BIGINT NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  supplier_id   BIGINT,
  quantity      DOUBLE PRECISION NOT NULL,
  unit_cost     NUMERIC(12,2) NOT NULL,
  total         NUMERIC(12,2) NOT NULL,
  notes         TEXT,
  purchased_by  BIGINT,
  purchased_at  TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id            BIGSERIAL PRIMARY KEY,
  ingredient_id BIGINT NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  change        DOUBLE PRECISION NOT NULL,
  type          TEXT NOT NULL CHECK (type IN ('purchase','adjustment','usage','waste','initial')),
  reference     TEXT, note TEXT, user_id BIGINT,
  created_at    TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id         BIGSERIAL PRIMARY KEY,
  type       TEXT NOT NULL,
  title      TEXT NOT NULL,
  message    TEXT,
  data       TEXT,
  is_read    BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS counters (
  name  TEXT PRIMARY KEY,
  value BIGINT DEFAULT 0
);

-- Indexes (match the SQLite build)
CREATE INDEX IF NOT EXISTS idx_orders_status   ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_table    ON orders(table_id);
CREATE INDEX IF NOT EXISTS idx_orders_session  ON orders(session_id);
CREATE INDEX IF NOT EXISTS idx_order_items_ord ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_bills_status    ON bills(status);
CREATE INDEX IF NOT EXISTS idx_dishes_cat      ON dishes(category_id);
CREATE INDEX IF NOT EXISTS idx_notif_read      ON notifications(is_read);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(created_at);

-- Sequence counters used by the API's nextNumber('order','ORD') helper:
INSERT INTO counters (name, value) VALUES ('order', 0), ('bill', 0)
ON CONFLICT (name) DO NOTHING;
