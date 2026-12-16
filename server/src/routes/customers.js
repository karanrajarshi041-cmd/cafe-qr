/**
 * Customer Management — profiles, order history, feedback/ratings,
 * loyalty points, coupons, repeat-customer statistics.
 */
const express = require('express');
const db = require('../db');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify } = require('../util');

const router = express.Router();
const couponsRouter = express.Router();
const MANAGER = ['owner', 'manager'];

/** GET /api/customers — list with stats. */
router.get('/', requireAuth, requireRole(...MANAGER, 'cashier'), (req, res) => {
  const { q, sort } = req.query;
  const where = [];
  const params = [];
  if (q) { where.push('(name LIKE ? OR phone LIKE ? OR email LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const order = { spent: 'total_spent DESC', orders: 'total_orders DESC', points: 'loyalty_points DESC', recent: 'last_order_at DESC' }[sort] || 'last_order_at DESC';
  const rows = db.prepare(`
    SELECT * FROM customers ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY ${order} LIMIT 500`).all(...params);
  res.json(rows);
});

/** GET /api/customers/stats — repeat customer statistics. */
router.get('/stats', requireAuth, requireRole(...MANAGER, 'cashier'), (_req, res) => {
  const totals = db.prepare(`
    SELECT COUNT(*) AS total_customers,
      COALESCE(SUM(loyalty_points),0) AS total_points,
      COALESCE(SUM(total_spent),0) AS lifetime_value,
      SUM(CASE WHEN total_orders > 1 THEN 1 ELSE 0 END) AS repeat_customers,
      SUM(CASE WHEN date(last_order_at) = date('now') THEN 1 ELSE 0 END) AS active_today
    FROM customers`).get();
  const top = db.prepare('SELECT * FROM customers ORDER BY total_spent DESC LIMIT 5').all();
  res.json({ ...totals, top });
});

/** GET /api/customers/feedback — all reviews with order context. */
router.get('/feedback', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT f.*, t.table_number, o.order_number, c.name AS customer_name
    FROM feedback f
    LEFT JOIN tables t ON t.id = f.table_id
    LEFT JOIN orders o ON o.id = f.order_id
    LEFT JOIN customers c ON c.id = f.customer_id
    ORDER BY f.id DESC LIMIT 200`).all();
  const avg = db.prepare('SELECT ROUND(AVG(rating),2) AS avg_rating, COUNT(*) AS count FROM feedback').get();
  res.json({ average: avg, reviews: rows });
});

/** POST /api/customers — create a customer manually. */
router.post('/', requireAuth, requireRole(...MANAGER, 'cashier'), (req, res) => {
  const { name, phone, email } = req.body || {};
  if (!phone && !name) return res.status(400).json({ error: 'Name or phone is required' });
  try {
    const info = db.prepare('INSERT INTO customers (name, phone, email) VALUES (?, ?, ?)')
      .run(name || null, phone || null, email || null);
    audit(req, 'customer_create', name || phone);
    res.status(201).json(db.prepare('SELECT * FROM customers WHERE id = ?').get(info.lastInsertRowid));
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'A customer with this phone already exists' });
    throw e;
  }
});

/** GET /api/customers/:id — profile + order history + feedback. */
router.get('/:id', requireAuth, requireRole(...MANAGER, 'cashier'), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const orders = db.prepare(`
    SELECT o.*, t.table_number, b.bill_number, b.status AS bill_status
    FROM orders o LEFT JOIN tables t ON t.id = o.table_id
    LEFT JOIN bill_orders bo ON bo.order_id = o.id LEFT JOIN bills b ON b.id = bo.bill_id
    WHERE o.customer_id = ? ORDER BY o.id DESC LIMIT 100`).all(c.id);
  for (const o of orders) o.items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(o.id);
  const feedback = db.prepare('SELECT * FROM feedback WHERE customer_id = ? ORDER BY id DESC').all(c.id);
  const coupons = db.prepare("SELECT * FROM coupons WHERE is_active = 1 AND (min_order <= COALESCE(?, 0) OR min_order = 0)").get(c.total_spent);
  res.json({ customer: c, orders, feedback, available_coupons: coupons ? [coupons] : [] });
});

/** PUT /api/customers/:id */
router.put('/:id', requireAuth, requireRole(...MANAGER, 'cashier'), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const { name, phone, email } = req.body || {};
  try {
    db.prepare('UPDATE customers SET name = ?, phone = ?, email = ? WHERE id = ?')
      .run(name !== undefined ? name : c.name, phone !== undefined ? phone : c.phone,
        email !== undefined ? email : c.email, c.id);
    audit(req, 'customer_update', c.phone || c.name);
    res.json(db.prepare('SELECT * FROM customers WHERE id = ?').get(c.id));
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'Phone already in use' });
    throw e;
  }
});

/** POST /api/customers/:id/points — adjust loyalty points (manual award/penalty). */
router.post('/:id/points', requireAuth, requireRole(...MANAGER), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const delta = Number(req.body.points);
  if (!Number.isInteger(delta) || delta === 0) return res.status(400).json({ error: 'Enter a non-zero whole number of points' });
  const newPts = Math.max(0, Number(c.loyalty_points) + delta);
  db.prepare('UPDATE customers SET loyalty_points = ? WHERE id = ?').run(newPts, c.id);
  audit(req, 'loyalty_adjust', `${c.phone || c.name}: ${delta > 0 ? '+' : ''}${delta}`);
  if (delta > 0) notify('loyalty', `Loyalty points awarded`, `${c.name || c.phone} +${delta} points`, { customer_id: c.id });
  res.json(db.prepare('SELECT * FROM customers WHERE id = ?').get(c.id));
});

/** DELETE /api/customers/:id — soft: anonymize if they have order history. */
router.delete('/:id', requireAuth, requireRole(...MANAGER), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const hasOrders = db.prepare('SELECT COUNT(*) n FROM orders WHERE customer_id = ?').get(c.id).n;
  if (hasOrders > 0) {
    db.prepare('UPDATE customers SET name = NULL, phone = NULL, email = NULL, loyalty_points = 0 WHERE id = ?').run(c.id);
    audit(req, 'customer_anonymize', `#${c.id}`);
    return res.json({ message: 'Customer anonymized (order history preserved)' });
  }
  db.prepare('DELETE FROM customers WHERE id = ?').run(c.id);
  audit(req, 'customer_delete', `#${c.id}`);
  res.json({ message: 'Customer removed' });
});

/* ------------------------------- Coupons ------------------------------- */

/** GET /api/coupons */
couponsRouter.get('/', requireAuth, requireRole(...MANAGER, 'cashier'), (_req, res) => {
  const rows = db.prepare(`
    SELECT *,
      CASE WHEN expires_at IS NOT NULL AND date(expires_at) < date('now') THEN 1 ELSE 0 END AS expired,
      CASE WHEN used_count >= max_uses THEN 1 ELSE 0 END AS exhausted
    FROM coupons WHERE code NOT LIKE 'MANUAL-%' ORDER BY id DESC`).all();
  res.json(rows);
});

/** POST /api/coupons */
couponsRouter.post('/', requireAuth, requireRole(...MANAGER), (req, res) => {
  const { code, type, value, min_order, max_uses, expires_at, is_active } = req.body || {};
  if (!code || !String(code).trim()) return res.status(400).json({ error: 'Coupon code is required' });
  if (!['percent', 'flat'].includes(type)) return res.status(400).json({ error: 'Type must be percent or flat' });
  const v = Number(value);
  if (!Number.isFinite(v) || v <= 0) return res.status(400).json({ error: 'Value must be greater than 0' });
  if (type === 'percent' && v > 100) return res.status(400).json({ error: 'Percent cannot exceed 100' });
  try {
    const info = db.prepare(`
      INSERT INTO coupons (code, type, value, min_order, max_uses, expires_at, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(String(code).trim().toUpperCase(), type, v, Number(min_order) || 0,
        Number(max_uses) || 100, expires_at || null, is_active === false ? 0 : 1);
    audit(req, 'coupon_create', code);
    res.status(201).json(db.prepare('SELECT * FROM coupons WHERE id = ?').get(info.lastInsertRowid));
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'This coupon code already exists' });
    throw e;
  }
});

/** PUT /api/coupons/:id */
couponsRouter.put('/:id', requireAuth, requireRole(...MANAGER), (req, res) => {
  const c = db.prepare('SELECT * FROM coupons WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Coupon not found' });
  const { code, type, value, min_order, max_uses, expires_at, is_active } = req.body || {};
  try {
    db.prepare(`
      UPDATE coupons SET code = ?, type = ?, value = ?, min_order = ?, max_uses = ?, expires_at = ?, is_active = ? WHERE id = ?`)
      .run(code !== undefined ? String(code).trim().toUpperCase() : c.code,
        type !== undefined ? type : c.type,
        value !== undefined ? Number(value) : c.value,
        min_order !== undefined ? Number(min_order) : c.min_order,
        max_uses !== undefined ? Number(max_uses) : c.max_uses,
        expires_at !== undefined ? expires_at : c.expires_at,
        is_active !== undefined ? (is_active ? 1 : 0) : c.is_active, c.id);
    audit(req, 'coupon_update', c.code);
    res.json(db.prepare('SELECT * FROM coupons WHERE id = ?').get(c.id));
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'Coupon code already exists' });
    throw e;
  }
});

/** DELETE /api/coupons/:id */
couponsRouter.delete('/:id', requireAuth, requireRole(...MANAGER), (req, res) => {
  const c = db.prepare('SELECT * FROM coupons WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Coupon not found' });
  db.prepare('DELETE FROM coupons WHERE id = ?').run(c.id);
  audit(req, 'coupon_delete', c.code);
  res.json({ message: 'Coupon deleted' });
});

/** POST /api/coupons/validate — check a code against a subtotal (cashier at billing). */
couponsRouter.post('/validate', requireAuth, requireRole(...MANAGER, 'cashier'), (req, res) => {
  const { code, subtotal } = req.body || {};
  const c = db.prepare('SELECT * FROM coupons WHERE upper(code) = upper(?) AND is_active = 1').get(String(code || '').trim());
  if (!c) return res.status(404).json({ error: 'Invalid coupon code' });
  if (c.expires_at && new Date(c.expires_at) < new Date()) return res.status(400).json({ error: 'This coupon has expired' });
  if (Number(c.used_count) >= Number(c.max_uses)) return res.status(400).json({ error: 'Coupon usage limit reached' });
  if (Number(subtotal || 0) < Number(c.min_order)) return res.status(400).json({ error: `Minimum order of ₹${c.min_order} required` });
  const discount = c.type === 'percent' ? Math.round(Number(subtotal) * Number(c.value)) / 100 : Math.min(Number(c.value), Number(subtotal));
  res.json({ valid: true, coupon: c, discount: Math.round(discount * 100) / 100 });
});

module.exports = router;
module.exports.couponsRouter = couponsRouter;
