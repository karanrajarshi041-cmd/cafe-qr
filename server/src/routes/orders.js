/**
 * Admin Order Management — statuses, KDS board, assignment, cancellation, history.
 */
const express = require('express');
const db = require('../db');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify, broadcastOrder, getOrder, getSettings } = require('../util');

const router = express.Router();

const TRANSITIONS = {
  new: ['accepted', 'cancelled'],
  accepted: ['preparing', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['served', 'cancelled'],
  served: ['completed'],
  completed: [],
  cancelled: [],
};
const ROLE_FOR = {
  accepted: ['manager', 'waiter', 'cashier'],
  preparing: ['kitchen', 'manager'],
  ready: ['kitchen', 'manager'],
  served: ['waiter', 'manager'],
  completed: ['waiter', 'cashier', 'manager'],
  cancelled: ['manager', 'cashier'],
};

/** GET /api/orders — board list with filters (status, table, type, date range, search). */
router.get('/', requireAuth, (req, res) => {
  const { status, table, type, from, to, q, include_history, limit } = req.query;
  const where = [];
  const params = [];
  if (status && status !== 'all') {
    const list = String(status).split(',');
    where.push(`o.status IN (${list.map(() => '?').join(',')})`);
    params.push(...list);
  } else if (include_history !== '1') {
    where.push("o.status NOT IN ('completed','cancelled')");
  }
  if (table) { where.push('o.table_id = ?'); params.push(Number(table)); }
  if (type) { where.push('o.type = ?'); params.push(type); }
  if (from) { where.push('date(o.created_at) >= date(?)'); params.push(from); }
  if (to) { where.push('date(o.created_at) <= date(?)'); params.push(to); }
  if (q) { where.push('(o.order_number LIKE ? OR o.customer_name LIKE ? OR o.customer_phone LIKE ? OR t.table_number LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  const lim = Math.min(500, Number(limit) || 300);
  const rows = db.prepare(`
    SELECT o.*, t.table_number, u.name AS waiter_name,
      (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
      (SELECT COALESCE(SUM(qty),0) FROM order_items oi WHERE oi.order_id = o.id) AS total_qty,
      (SELECT GROUP_CONCAT(oi.dish_name || ' x' || oi.qty, ', ') FROM order_items oi WHERE oi.order_id = o.id) AS items_summary
    FROM orders o
    LEFT JOIN tables t ON t.id = o.table_id
    LEFT JOIN users u ON u.id = o.waiter_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY CASE o.status WHEN 'new' THEN 0 WHEN 'accepted' THEN 1 WHEN 'preparing' THEN 2 WHEN 'ready' THEN 3 WHEN 'served' THEN 4 ELSE 5 END,
      o.id DESC
    LIMIT ?`).all(...params, lim);
  res.json(rows);
});

/** GET /api/orders/:id — full order with items. */
router.get('/:id', requireAuth, (req, res) => {
  const order = getOrder(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  const bill = db.prepare('SELECT b.* FROM bill_orders bo JOIN bills b ON b.id = bo.bill_id WHERE bo.order_id = ? ORDER BY b.id DESC LIMIT 1').get(order.id);
  res.json({ ...order, bill });
});

/** PATCH /api/orders/:id/status — advance/reject with role checks. */
router.patch('/:id/status', requireAuth, (req, res) => {
  const { status, reason } = req.body || {};
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (!TRANSITIONS[order.status]) return res.status(400).json({ error: 'Invalid current state' });
  if (!Object.keys(TRANSITIONS).includes(status)) return res.status(400).json({ error: 'Invalid status' });
  if (!TRANSITIONS[order.status].includes(status)) {
    return res.status(400).json({ error: `Cannot move an order from "${order.status}" to "${status}"` });
  }
  if (status === 'cancelled') {
    if (!reason || !String(reason).trim()) return res.status(400).json({ error: 'A cancellation reason is required' });
  }
  const role = req.user.role;
  if (role !== 'super_admin') {
    const allowed = ROLE_FOR[status] || [];
    const isOwner = role === 'owner';
    if (!isOwner && !allowed.includes(role)) {
      return res.status(403).json({ error: `Your role (${role}) cannot mark orders as ${status}` });
    }
  }

  db.prepare('UPDATE orders SET status = ?, cancelled_reason = ?, updated_at = datetime(\'now\') WHERE id = ?')
    .run(status, status === 'cancelled' ? String(reason).slice(0, 300) : null, order.id);

  if (status === 'completed') deductInventory(order.id, req.user.id);

  const table = db.prepare('SELECT table_number FROM tables WHERE id = ?').get(order.table_id);
  const tname = table ? `Table ${table.table_number}` : order.type;

  if (status === 'cancelled') {
    notify('order_cancelled', `Order ${order.order_number} cancelled`, `${tname} · Reason: ${reason}`, { order_id: order.id });
  } else if (status === 'ready') {
    notify('order_ready', `Order ${order.order_number} is ready`, `${tname} · please serve`, { order_id: order.id });
  } else if (status === 'completed') {
    notify('order_completed', `Order ${order.order_number} completed`, tname, { order_id: order.id });
  }
  audit(req, 'order_status', `${order.order_number}: ${order.status} → ${status}`);
  broadcastOrder({ id: order.id });
  res.json(getOrder(order.id));
});

/** POST /api/orders/:id/assign — assign a waiter. */
router.post('/:id/assign', requireAuth, requireRole('manager', 'owner', 'waiter'), (req, res) => {
  const { waiter_id } = req.body || {};
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  const waiter = db.prepare("SELECT * FROM users WHERE id = ? AND role IN ('waiter','manager') AND is_active = 1").get(Number(waiter_id));
  if (!waiter) return res.status(400).json({ error: 'Waiter not found' });
  db.prepare('UPDATE orders SET waiter_id = ?, updated_at = datetime(\'now\') WHERE id = ?').run(waiter.id, order.id);
  audit(req, 'order_assign', `${order.order_number} → ${waiter.name}`);
  broadcastOrder({ id: order.id });
  res.json(getOrder(order.id));
});

/**
 * Deduct ingredient stock based on recipes when an order completes.
 * Logs a stock_movement per ingredient and raises low-stock notifications.
 */
function deductInventory(orderId, userId) {
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId);
  const settings = getSettings();
  for (const item of items) {
    if (!item.dish_id) continue;
    const recipes = db.prepare('SELECT * FROM recipes WHERE dish_id = ?').all(item.dish_id);
    for (const r of recipes) {
      const ing = db.prepare('SELECT * FROM ingredients WHERE id = ?').get(r.ingredient_id);
      if (!ing) continue;
      const used = Number(r.quantity) * Number(item.qty);
      if (used <= 0) continue;
      const newQty = Math.max(0, Math.round((Number(ing.quantity) - used) * 1000) / 1000);
      db.prepare('UPDATE ingredients SET quantity = ?, updated_at = datetime(\'now\') WHERE id = ?').run(newQty, ing.id);
      db.prepare("INSERT INTO stock_movements (ingredient_id, change, type, reference, note, user_id) VALUES (?, ?, 'usage', ?, ?, ?)")
        .run(ing.id, -used, `order:${orderId}`, `Used in ${item.dish_name}`, userId || null);
      if (newQty <= Number(ing.min_quantity)) {
        const already = db.prepare(`SELECT id FROM notifications WHERE type = 'low_stock' AND is_read = 0 AND json_extract(data, '$.ingredient_id') = ?`).get(ing.id);
        if (!already) {
          notify('low_stock', `Low stock: ${ing.name}`,
            `${ing.name} is at ${newQty} ${ing.unit} (minimum ${ing.min_quantity} ${ing.unit})`, { ingredient_id: ing.id });
        }
      }
    }
  }
}

/** GET /api/orders/stats/board — counts per status for the KDS header. */
router.get('/stats/board', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT status, COUNT(*) c FROM orders GROUP BY status').all();
  const out = { new: 0, accepted: 0, preparing: 0, ready: 0, served: 0, completed: 0, cancelled: 0 };
  rows.forEach(r => { out[r.status] = r.c; });
  res.json(out);
});

module.exports = router;
module.exports.deductInventory = deductInventory;
