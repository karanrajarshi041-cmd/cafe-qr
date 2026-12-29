/**
 * Shared helpers: notifications, socket broadcasts, table status, pricing.
 * All data access is async (Firestore via store.js).
 */
const store = require('./store');

let io = null;
function setIO(socketIo) { io = socketIo; }
function getIO() { return io; }

/** Persist a notification and push it to all connected staff dashboards. */
async function notify(type, title, message, data = null) {
  const notification = await store.add('notifications', {
    type, title, message,
    data: data || null,
    is_read: 0,
    created_at: store.nowISO(),
  });
  if (io) {
    io.to('staff').emit('notification', notification);
    io.to('staff').emit('notification:count', { count: await unreadCount() });
  }
  return notification;
}

async function unreadCount() {
  // Counting in Firestore avoids downloading every unread notification just
  // to return a number. This is called on socket connect and after writes.
  return store.countWhere('notifications', 'is_read', 0);
}

/** Broadcast order state to staff dashboards and the table's live page. */
async function broadcastOrder(orderRef) {
  if (!io || !orderRef) return;
  const id = typeof orderRef === 'object' ? orderRef.id : orderRef;
  const full = await getOrder(id);
  if (!full) return;
  io.to('staff').emit('order:update', full);
  if (full.table_token) io.to(`table:${full.table_token}`).emit('order:update', full);
  io.to('staff').emit('orders:changed');
}

async function getOrder(id) {
  const order = await store.getById('orders', id);
  if (!order) return null;
  const table = order.table_id ? await store.getById('tables', order.table_id) : null;
  const items = Array.isArray(order.items) ? order.items : [];
  return {
    ...order,
    table_number: table ? table.table_number : null,
    table_token: table ? table.token : null,
    items,
    items_summary: items.map((i) => `${i.dish_name} x${i.qty}`).join(', '),
  };
}

/** The currently open session document for a table, if any. */
async function findOpenSession(tableId) {
  const sessions = await store.findWhere('table_sessions', 'table_id', store.toNumericId(tableId));
  const open = sessions.filter((s) => s.status === 'open');
  return open.length ? open[open.length - 1] : null;
}

/** Recompute table occupancy status from its open session. */
async function refreshTableStatus(tableId) {
  const table = await store.getById('tables', tableId);
  if (!table) return;
  const open = await findOpenSession(table.id);
  const status = open ? 'occupied' : (table.status === 'reserved' ? 'reserved' : 'available');
  if (status !== table.status) {
    const updated = await store.update('tables', tableId, { status });
    if (io) io.to('staff').emit('table:update', updated);
  }
}

/**
 * Get (or lazily open) the active session for a table.
 *
 * Exactly one open session per table is enforced with a unique claim
 * (`table_sessions.table_id = <tableId>` in unique_keys), created in the
 * same transaction as the session itself. Two customers ordering at the
 * same table at the same moment used to race find-then-add and create two
 * open sessions (the older one's orders then vanished from the customer
 * menu). Legacy databases without claims are adopted: an existing open
 * session found by query is claimed instead of creating a second one.
 */
async function getOpenSession(tableId) {
  const tid = store.toNumericId(tableId) ?? tableId;
  const claimRef = store.uniqueRef('table_sessions', 'table_id', tid);
  const tableRef = store.ref('tables', tid);
  const counterRef = store.ref('counters', 'id_table_sessions');
  let created = false;
  const session = await store.db.runTransaction(async (tx) => {
    created = false;
    // ---- read phase ----
    const claimSnap = await tx.get(claimRef);
    let existing = null;
    if (claimSnap.exists) {
      const ss = await tx.get(store.ref('table_sessions', claimSnap.data().entity_id));
      if (ss.exists && ss.data().status === 'open' && Number(ss.data().table_id) === Number(tid)) {
        existing = store.parseSnap(ss);
      }
    }
    if (!existing) {
      const qs = await tx.get(store.col('table_sessions').where('table_id', '==', tid));
      const open = qs.docs.map(store.parseSnap).filter((s) => s.status === 'open')
        .sort((a, b) => Number(a.id) - Number(b.id));
      existing = open.length ? open[open.length - 1] : null;
    }
    const tableSnap = await tx.get(tableRef);
    const counterSnap = await tx.get(counterRef);
    // ---- write phase ----
    const claimFor = (sid) => ({
      collection: 'table_sessions', field: 'table_id', value: String(tid),
      entity_id: sid, created_at: store.nowISO(),
    });
    if (existing) {
      if (!claimSnap.exists || Number(claimSnap.data().entity_id) !== Number(existing.id)) {
        tx.set(claimRef, claimFor(existing.id)); // create or adopt/replace stale claim
      }
      if (tableSnap.exists && tableSnap.data().status !== 'occupied') {
        tx.update(tableRef, { status: 'occupied' });
      }
      return existing;
    }
    const sid = (counterSnap.exists ? Number(counterSnap.data().value || 0) : 0) + 1;
    const doc = { table_id: tid, status: 'open', opened_at: store.nowISO(), closed_at: null, id: sid };
    tx.create(store.ref('table_sessions', sid), doc);
    tx.set(claimRef, claimFor(sid)); // upsert: also repairs a stale claim
    tx.set(counterRef, { name: 'id_table_sessions', value: sid });
    if (tableSnap.exists && tableSnap.data().status !== 'occupied') {
      tx.update(tableRef, { status: 'occupied' });
    }
    created = true;
    return doc;
  });
  if (created && io) {
    const updated = await store.getById('tables', tid);
    if (updated) io.to('staff').emit('table:update', updated);
  }
  return session;
}

/** Close a table session (after billing) and free the table. Atomically
 *  releases the table's session claim so the next order opens a fresh one. */
async function closeSession(sessionId) {
  const sessionRef = store.ref('table_sessions', sessionId);
  let tableId = null;
  let tableChanged = null;
  await store.db.runTransaction(async (tx) => {
    tableChanged = null;
    const snap = await tx.get(sessionRef);
    if (!snap.exists) return;
    const session = store.parseSnap(snap);
    tableId = session.table_id;
    const claimRef = store.uniqueRef('table_sessions', 'table_id', tableId);
    const claimSnap = await tx.get(claimRef);
    const tableRef = store.ref('tables', tableId);
    const tableSnap = await tx.get(tableRef);
    if (session.status !== 'closed') {
      tx.update(sessionRef, { status: 'closed', closed_at: store.nowISO() });
    }
    if (claimSnap.exists && Number(claimSnap.data().entity_id) === Number(session.id)) {
      tx.delete(claimRef);
    }
    if (tableSnap.exists) {
      const status = tableSnap.data().status === 'reserved' ? 'reserved' : 'available';
      if (status !== tableSnap.data().status) {
        tx.update(tableRef, { status });
        tableChanged = { ...store.parseSnap(tableSnap), status };
      }
    }
  });
  if (tableChanged && io) io.to('staff').emit('table:update', tableChanged);
}

/** Settings flags are stored as 1/0 (legacy SQLite shape) but may arrive
 *  as booleans or strings from imports — treat anything but an explicit
 *  off value as off, instead of truthiness ('0' is truthy in JS!). */
function flagOn(v) {
  return v === 1 || v === true || v === '1' || v === 'true';
}

/** Happy-hour pricing check against settings, in the cafe's timezone
 *  (settings.timezone when set). `at` is injectable for tests. */
function happyHourActive(settings, at = new Date()) {
  if (!settings || !flagOn(settings.happy_hour_enabled)) return false;
  const tz = settings.timezone || store.CAFE_TIMEZONE;
  const mins = store.minutesInTz(at, tz);
  const [sh, sm] = (settings.happy_hour_start || '16:00').split(':').map(Number);
  const [eh, em] = (settings.happy_hour_end || '18:00').split(':').map(Number);
  const start = sh * 60 + sm, end = eh * 60 + em;
  return start <= end ? mins >= start && mins <= end : mins >= start || mins <= end;
}

const SETTINGS_DEFAULTS = {
  cafe_name: 'G.D. & Co. Cafe',
  tagline: 'Freshly Brewed Happiness',
  logo: '/uploads/logo.png',
  address: null, phone: null, email: null,
  primary_color: '#7c4a21',
  accent_color: '#d99b2f',
  currency: 'INR',
  gst_enabled: 1,
  gst_percent: 5,
  service_charge_enabled: 1,
  service_charge_percent: 5,
  invoice_footer: 'Thank you for visiting! Please come again.',
  qr_color: '#3b2314',
  qr_bg_color: '#ffffff',
  whatsapp_enabled: 0,
  whatsapp_number: null,
  happy_hour_enabled: 0,
  happy_hour_start: '16:00',
  happy_hour_end: '18:00',
  happy_hour_percent: 10,
  loyalty_percent: 2,
  table_session_timeout_min: 180,
  timezone: store.CAFE_TIMEZONE,
  updated_at: null,
};

let settingsCache = null; // { value, expires }

function invalidateSettings() { settingsCache = null; }

async function getSettings() {
  if (settingsCache && Date.now() < settingsCache.expires) return { ...settingsCache.value };
  let s = await store.getById('settings', 1);
  if (!s) {
    s = await store.setWithId('settings', 1, { ...SETTINGS_DEFAULTS, updated_at: store.nowISO() });
  }
  const merged = { ...SETTINGS_DEFAULTS, ...s };
  // One-time rebrand for databases created before the cafe name changed.
  if (!merged.cafe_name || merged.cafe_name === 'Aroma Cafe') {
    merged.cafe_name = SETTINGS_DEFAULTS.cafe_name;
  }
  if (!merged.logo) merged.logo = SETTINGS_DEFAULTS.logo;
  if (merged.invoice_footer) {
    merged.invoice_footer = String(merged.invoice_footer)
      .replace(/AROMA CAFE/g, 'G.D. & CO. CAFE')
      .replace(/Aroma Cafe/g, SETTINGS_DEFAULTS.cafe_name);
  }
  settingsCache = { value: merged, expires: Date.now() + 60000 };
  return { ...merged };
}

/** Round money to 2 decimals. */
const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

module.exports = {
  setIO, getIO, notify, unreadCount, broadcastOrder, getOrder,
  findOpenSession, refreshTableStatus, getOpenSession, closeSession,
  happyHourActive, flagOn, getSettings, invalidateSettings, money, SETTINGS_DEFAULTS,
};
