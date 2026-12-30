/**
 * Shared helpers: notifications, socket broadcasts, table status, pricing.
 * All data access is async (Firestore via store.js).
 */
const store = require('./store');
const unique = require('./unique');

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
  const full = await getOrder(id, { withTableToken: true });
  if (!full) return;
  // Staff never see the table's secret QR token — only the table's own live
  // page needs it (it is the room key).
  const { table_token, ...staffView } = full;
  io.to('staff').emit('order:update', staffView);
  if (table_token) io.to(`table:${table_token}`).emit('order:update', full);
  io.to('staff').emit('orders:changed');
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.withTableToken] include the table's secret QR token.
 *   Only the server-side socket routing may ask for it: sending it to a staff
 *   client (or any other caller) would leak the credential that identifies a
 *   table to the public API.
 */
async function getOrder(id, { withTableToken = false } = {}) {
  const order = await store.getById('orders', id);
  if (!order) return null;
  const table = order.table_id ? await store.getById('tables', order.table_id) : null;
  const items = Array.isArray(order.items) ? order.items : [];
  return {
    ...order,
    table_number: table ? table.table_number : null,
    ...(withTableToken ? { table_token: table ? table.token : null } : {}),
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
    if (io) {
      const { token, ...safe } = updated; // never broadcast the QR token
      io.to('staff').emit('table:update', safe);
    }
  }
}

/**
 * Get (or lazily open) the active session for a table.
 *
 * Two orders placed at the same moment used to open TWO sessions for one
 * table (both requests saw "no open session" and both inserted). A claim per
 * table makes the second caller find the winner's session instead.
 */
async function getOpenSession(tableId) {
  const numericTableId = store.toNumericId(tableId);
  const existing = await findOpenSession(numericTableId);
  if (existing) return existing;

  const sessionId = await store.reserveIds('table_sessions', 1);
  const claimed = await unique.claim('table_session', numericTableId, sessionId);
  if (!claimed) {
    // Somebody else won the race: use their session. Poll for up to ~3s —
    // the winner claims first and writes its document right after, and on
    // a slow/cold Firestore that write can take far longer than the old
    // 5x40ms budget. Stealing the claim early produced TWO open sessions
    // for one table (both writers then wrote their documents).
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const winner = await findOpenSession(numericTableId);
      if (winner) return winner;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    // No session appeared. Only take the claim over if it is not fresh:
    // a fresh claim may still be an in-flight winner whose write is slow.
    // Fail this request instead — the caller's retry finds (or heals) it.
    const claimDoc = await store.getById('unique_keys', unique.claimId('table_session', numericTableId)).catch(() => null);
    const created = claimDoc ? store.toDate(claimDoc.created_at) : null;
    const claimAgeMs = created ? Date.now() - created.getTime() : Infinity;
    if (claimDoc && claimAgeMs < 10000) {
      throw new Error('Could not open a table session, please try again');
    }
    // Claim holder vanished without writing (crashed / deleted / reset).
    await unique.forceRelease('table_session', numericTableId);
    if (!await unique.claim('table_session', numericTableId, sessionId)) {
      throw new Error('Could not open a table session, please try again');
    }
  }

  let session;
  try {
    session = await store.setWithId('table_sessions', sessionId, {
      table_id: numericTableId,
      status: 'open',
      opened_at: store.nowISO(),
      closed_at: null,
    });
  } catch (e) {
    // A claim without a session would block this table for ever.
    await unique.release('table_session', numericTableId, sessionId);
    throw e;
  }
  const updated = await store.update('tables', tableId, { status: 'occupied' });
  if (io) {
    const { token, ...safe } = updated;
    io.to('staff').emit('table:update', safe);
  }
  return session;
}

/** Close a table session (after billing) and free the table. */
async function closeSession(sessionId) {
  const session = await store.getById('table_sessions', sessionId);
  if (!session) return;
  if (session.status !== 'closed') {
    await store.update('table_sessions', sessionId, { status: 'closed', closed_at: store.nowISO() }, { readBack: false });
  }
  // The session no longer occupies the table, so the next party may open one.
  await unique.release('table_session', session.table_id, session.id);
  await refreshTableStatus(session.table_id);
}

/** Happy-hour pricing check against settings. */
function happyHourActive(settings) {
  if (!settings || !settings.happy_hour_enabled) return false;
  const d = new Date();
  const mins = d.getHours() * 60 + d.getMinutes();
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
  happyHourActive, getSettings, invalidateSettings, money, SETTINGS_DEFAULTS,
};
