/**
 * Shared helpers: notifications, socket broadcasts, table status, pricing.
 */
const db = require('./db');

let io = null;
function setIO(socketIo) { io = socketIo; }
function getIO() { return io; }

/** Persist a notification and push it to all connected staff dashboards. */
function notify(type, title, message, data = null) {
  const info = db.prepare('INSERT INTO notifications (type, title, message, data) VALUES (?, ?, ?, ?)')
    .run(type, title, message, data ? JSON.stringify(data) : null);
  const notification = db.prepare('SELECT * FROM notifications WHERE id = ?').get(info.lastInsertRowid);
  if (io) {
    io.to('staff').emit('notification', notification);
    io.to('staff').emit('notification:count', { count: unreadCount() });
  }
  return notification;
}

function unreadCount() {
  return db.prepare('SELECT COUNT(*) c FROM notifications WHERE is_read = 0').get().c;
}

/** Broadcast order state to staff dashboards and the table's live page. */
function broadcastOrder(order) {
  if (!io) return;
  const full = getOrder(order.id);
  if (!full) return;
  io.to('staff').emit('order:update', full);
  if (full.table_token) io.to(`table:${full.table_token}`).emit('order:update', full);
  io.to('staff').emit('orders:changed');
}

function getOrder(id) {
  const order = db.prepare(`
    SELECT o.*, t.table_number, t.token AS table_token,
      (SELECT GROUP_CONCAT(oi.dish_name || ' x' || oi.qty, ', ') FROM order_items oi WHERE oi.order_id = o.id) AS items_summary
    FROM orders o LEFT JOIN tables t ON t.id = o.table_id WHERE o.id = ?`).get(id);
  if (!order) return null;
  order.items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
  return order;
}

/** Recompute table occupancy status from its open session. */
function refreshTableStatus(tableId) {
  const table = db.prepare('SELECT * FROM tables WHERE id = ?').get(tableId);
  if (!table) return;
  const open = db.prepare("SELECT id FROM table_sessions WHERE table_id = ? AND status = 'open'").get(tableId);
  const status = open ? 'occupied' : (table.status === 'reserved' ? 'reserved' : 'available');
  if (status !== table.status) {
    db.prepare('UPDATE tables SET status = ? WHERE id = ?').run(status, tableId);
    if (io) io.to('staff').emit('table:update', db.prepare('SELECT * FROM tables WHERE id = ?').get(tableId));
  }
}

/** Get (or lazily open) the active session for a table. */
function getOpenSession(tableId) {
  let session = db.prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(tableId);
  if (!session) {
    const info = db.prepare("INSERT INTO table_sessions (table_id) VALUES (?)").run(tableId);
    session = db.prepare('SELECT * FROM table_sessions WHERE id = ?').get(info.lastInsertRowid);
    db.prepare("UPDATE tables SET status = 'occupied' WHERE id = ?").run(tableId);
    if (io) io.to('staff').emit('table:update', db.prepare('SELECT * FROM tables WHERE id = ?').get(tableId));
  }
  return session;
}

/** Close a table session (after billing) and free the table. */
function closeSession(sessionId) {
  const session = db.prepare('SELECT * FROM table_sessions WHERE id = ?').get(sessionId);
  if (!session) return;
  db.prepare("UPDATE table_sessions SET status = 'closed', closed_at = datetime('now') WHERE id = ?").run(sessionId);
  refreshTableStatus(session.table_id);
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

function getSettings() {
  let s = db.prepare('SELECT * FROM settings WHERE id = 1').get();
  if (!s) {
    db.prepare('INSERT INTO settings (id) VALUES (1)').run();
    s = db.prepare('SELECT * FROM settings WHERE id = 1').get();
  }
  return s;
}

/** Round money to 2 decimals. */
const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

module.exports = { setIO, getIO, notify, unreadCount, broadcastOrder, getOrder, refreshTableStatus, getOpenSession, closeSession, happyHourActive, getSettings, money };
