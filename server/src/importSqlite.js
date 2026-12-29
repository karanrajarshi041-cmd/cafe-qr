/**
 * One-off migration: import an existing SQLite cafe.db into Cloud Firestore.
 *
 * Usage (from server/):
 *   npm run migrate:sqlite                       # imports server/data/cafe.db
 *   npm run migrate:sqlite -- --dry-run          # only prints what would be imported
 *   npm run migrate:sqlite -- path/to/cafe.db    # custom source file
 *
 * Requires Node's built-in SQLite: the npm script adds --experimental-sqlite.
 * Safe-ish by design: it overwrites documents with the same numeric ids
 * (set semantics), so re-running it re-imports the same data. It does NOT
 * delete unrelated documents — use a fresh Firestore database, or clear
 * collections in the console first, for a clean one-time import.
 */
const path = require('path');
const fs = require('fs');

const DRY_RUN = process.argv.includes('--dry-run');
const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const DB_PATH = positional[0]
  ? path.resolve(positional[0])
  : path.join(__dirname, '..', 'data', 'cafe.db');

/** 'YYYY-MM-DD HH:MM:SS' (SQLite datetime('now'), UTC) -> ISO string. */
function toIso(v) {
  if (typeof v !== 'string') return v;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v)) return `${v.replace(' ', 'T')}Z`;
  return v;
}

/** Parse JSON-text columns back into arrays/objects for Firestore. */
function parseJson(v, fallback) {
  if (v === null || v === undefined) return fallback;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return fallback; }
}

function convertRow(table, row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === undefined) continue;
    out[k] = /(_at|_for)$/.test(k) || ['check_in', 'check_out'].includes(k) ? toIso(v) : v;
  }
  if (table === 'dishes') {
    out.addons = parseJson(out.addons, []);
    out.sizes = parseJson(out.sizes, []);
  }
  if (table === 'notifications') {
    out.data = parseJson(out.data, null);
  }
  return out;
}

function readSqlite(dbFile) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile, { readOnly: true, create: false });
  const all = (sql) => db.prepare(sql).all();
  const has = (name) => Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(name));

  const data = {};
  const plain = [
    'settings', 'branches', 'users', 'activity_logs', 'attendance', 'categories', 'dishes',
    'recipes', 'tables', 'reservations', 'table_sessions', 'customers', 'coupons',
    'feedback', 'suppliers', 'ingredients', 'purchases', 'stock_movements', 'notifications',
  ];
  for (const t of plain) {
    if (has(t)) data[t] = all(`SELECT * FROM "${t}" ORDER BY id`).map((r) => convertRow(t, r));
  }

  // orders: embed order_items
  const itemsByOrder = new Map();
  if (has('order_items')) {
    for (const r of all('SELECT * FROM order_items ORDER BY id')) {
      const item = convertRow('order_items', r);
      item.addons = parseJson(item.addons, []);
      if (!itemsByOrder.has(item.order_id)) itemsByOrder.set(item.order_id, []);
      itemsByOrder.get(item.order_id).push(item);
    }
  }
  if (has('orders')) {
    data.orders = all('SELECT * FROM orders ORDER BY id').map((r) => {
      const o = convertRow('orders', r);
      o.items = itemsByOrder.get(o.id) || [];
      return o;
    });
  }

  // bills: embed bill_orders as orderIds
  const ordersByBill = new Map();
  if (has('bill_orders')) {
    for (const r of all('SELECT * FROM bill_orders ORDER BY bill_id, order_id')) {
      if (!ordersByBill.has(r.bill_id)) ordersByBill.set(r.bill_id, []);
      ordersByBill.get(r.bill_id).push(r.order_id);
    }
  }
  if (has('bills')) {
    data.bills = all('SELECT * FROM bills ORDER BY id').map((r) => {
      const b = convertRow('bills', r);
      b.orderIds = ordersByBill.get(b.id) || [];
      return b;
    });
  }

  if (has('payments')) data.payments = all('SELECT * FROM payments ORDER BY id').map((r) => convertRow('payments', r));
  if (has('refunds')) data.refunds = all('SELECT * FROM refunds ORDER BY id').map((r) => convertRow('refunds', r));

  const counters = has('counters') ? all('SELECT * FROM counters') : [];
  db.close();
  return { data, counters };
}

async function main() {
  if (!fs.existsSync(DB_PATH)) {
    console.error(`SQLite file not found: ${DB_PATH}`);
    process.exit(1);
  }
  const { data, counters } = readSqlite(DB_PATH);
  const counts = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length]));
  console.log(`Source: ${DB_PATH}`);
  console.log('Collections to import:', JSON.stringify(counts, null, 2));
  console.log('Counters:', JSON.stringify(counters));

  if (DRY_RUN) {
    console.log('\nDry run — nothing was written to Firestore.');
    return;
  }

  const store = require('./store');
  console.log('\nWriting to Firestore (project:', process.env.FIREBASE_PROJECT_ID || '(from credentials)', ') ...');

  for (const [name, rows] of Object.entries(data)) {
    const writes = rows
      .filter((r) => r.id !== null && r.id !== undefined)
      .map((r) => ({ type: 'set', ref: store.ref(name, r.id), data: r }));
    await store.commitWrites(writes);
    const maxId = rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);
    if (maxId > 0) await store.setEntityCounter(name, maxId);
    console.log(`  ${name}: ${rows.length} doc(s)`);
  }
  if (data.orders) {
    const maxItem = data.orders.reduce((m, o) => Math.max(m, ...(o.items || []).map((i) => Number(i.id) || 0), 0), 0);
    if (maxItem > 0) await store.setEntityCounter('order_items', maxItem);
  }
  // Backfill uniqueness claims for imported documents, so the atomic
  // create paths (insertUnique) enforce email/phone/code/slug/table/token
  // uniqueness from the first write after migration. (Without claims the
  // legacy pre-check still blocks duplicates of imported values, but not
  // races between two brand-new creates.)
  const UNIQUE_FIELDS = {
    users: ['email'], customers: ['phone'], coupons: ['code'],
    categories: ['slug'], tables: ['table_number', 'token'],
  };
  for (const [name, fields] of Object.entries(UNIQUE_FIELDS)) {
    const writes = [];
    for (const r of data[name] || []) {
      for (const f of fields) {
        if (r[f] === null || r[f] === undefined || r[f] === '') continue;
        writes.push({
          type: 'set',
          ref: store.ref('unique_keys', store.uniqueRefId(name, f, r[f])),
          data: { collection: name, field: f, value: String(r[f]), entity_id: r.id, created_at: store.nowISO() },
        });
      }
    }
    if (writes.length) await store.commitWrites(writes);
  }
  for (const c of counters) {
    if (c.name === 'order' || c.name === 'bill') await store.setNumberCounter(c.name, Number(c.value) || 0);
  }
  console.log('\n✅ Import complete. Start the server and sign in with your existing accounts.');
}

main()
  .then(() => { if (!DRY_RUN) process.exit(0); })
  .catch((e) => { console.error('Import failed:', e); process.exit(1); });
