/**
 * Inventory Management — ingredients, stock levels, minimum alerts, suppliers,
 * purchases, adjustments, recipe-based usage logs.
 */
const express = require('express');
const db = require('../db');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify, money } = require('../util');

const router = express.Router();
const MANAGER = ['owner', 'manager'];

/** GET /api/inventory — ingredients with supplier + low-stock flag. */
router.get('/', requireAuth, (req, res) => {
  const { q, low } = req.query;
  const where = [];
  const params = [];
  if (q) { where.push('(i.name LIKE ? OR s.name LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  if (low === '1') where.push('i.quantity <= i.min_quantity');
  const rows = db.prepare(`
    SELECT i.*, s.name AS supplier_name,
      CASE WHEN i.quantity <= i.min_quantity THEN 1 ELSE 0 END AS is_low
    FROM ingredients i LEFT JOIN suppliers s ON s.id = i.supplier_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY is_low DESC, i.name`).all(...params);
  res.json(rows);
});

/** POST /api/inventory — add ingredient. */
router.post('/', requireAuth, requireRole(...MANAGER), (req, res) => {
  const { name, unit, quantity, min_quantity, cost_per_unit, supplier_id } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Ingredient name is required' });
  const qty = Number(quantity) || 0;
  const info = db.prepare(`
    INSERT INTO ingredients (name, unit, quantity, min_quantity, cost_per_unit, supplier_id)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .run(String(name).trim(), unit || 'kg', qty, Number(min_quantity) || 0, Number(cost_per_unit) || 0, supplier_id || null);
  if (qty > 0) {
    db.prepare("INSERT INTO stock_movements (ingredient_id, change, type, note) VALUES (?, ?, 'initial', 'Initial stock')")
      .run(info.lastInsertRowid, qty);
  }
  audit(req, 'ingredient_create', name);
  res.status(201).json(db.prepare('SELECT * FROM ingredients WHERE id = ?').get(info.lastInsertRowid));
});

/** PUT /api/inventory/:id */
router.put('/:id', requireAuth, requireRole(...MANAGER), (req, res) => {
  const ing = db.prepare('SELECT * FROM ingredients WHERE id = ?').get(req.params.id);
  if (!ing) return res.status(404).json({ error: 'Ingredient not found' });
  const { name, unit, min_quantity, cost_per_unit, supplier_id } = req.body || {};
  db.prepare(`
    UPDATE ingredients SET name = ?, unit = ?, min_quantity = ?, cost_per_unit = ?, supplier_id = ?, updated_at = datetime('now')
    WHERE id = ?`)
    .run(name !== undefined ? String(name).trim() : ing.name,
      unit !== undefined ? unit : ing.unit,
      min_quantity !== undefined ? Number(min_quantity) || 0 : ing.min_quantity,
      cost_per_unit !== undefined ? Number(cost_per_unit) || 0 : ing.cost_per_unit,
      supplier_id !== undefined ? (supplier_id || null) : ing.supplier_id, ing.id);
  audit(req, 'ingredient_update', ing.name);
  res.json(db.prepare('SELECT * FROM ingredients WHERE id = ?').get(ing.id));
});

/** DELETE /api/inventory/:id */
router.delete('/:id', requireAuth, requireRole(...MANAGER), (req, res) => {
  const ing = db.prepare('SELECT * FROM ingredients WHERE id = ?').get(req.params.id);
  if (!ing) return res.status(404).json({ error: 'Ingredient not found' });
  db.prepare('DELETE FROM ingredients WHERE id = ?').run(ing.id);
  audit(req, 'ingredient_delete', ing.name);
  res.json({ message: `${ing.name} removed` });
});

/** POST /api/inventory/:id/adjust — manual stock adjustment (with reason). */
router.post('/:id/adjust', requireAuth, requireRole(...MANAGER, 'kitchen'), (req, res) => {
  const ing = db.prepare('SELECT * FROM ingredients WHERE id = ?').get(req.params.id);
  if (!ing) return res.status(404).json({ error: 'Ingredient not found' });
  const { change, reason, type } = req.body || {};
  const delta = Number(change);
  if (!Number.isFinite(delta) || delta === 0) return res.status(400).json({ error: 'Enter a non-zero quantity change' });
  if (!reason || !String(reason).trim()) return res.status(400).json({ error: 'A reason is required' });
  const newQty = Math.max(0, Math.round((Number(ing.quantity) + delta) * 1000) / 1000);
  if (newQty === 0 && delta < 0 && Number(ing.quantity) > 0 && !req.body.allow_zero) {
    // still allowed, but clamp at 0
  }
  db.prepare('UPDATE ingredients SET quantity = ?, updated_at = datetime(\'now\') WHERE id = ?').run(newQty, ing.id);
  db.prepare('INSERT INTO stock_movements (ingredient_id, change, type, note, user_id) VALUES (?, ?, ?, ?, ?)')
    .run(ing.id, newQty - Number(ing.quantity), type === 'waste' ? 'waste' : 'adjustment', String(reason).slice(0, 200), req.user.id);
  audit(req, 'stock_adjust', `${ing.name}: ${delta > 0 ? '+' : ''}${delta} (${reason})`);
  if (newQty <= Number(ing.min_quantity)) {
    notify('low_stock', `Low stock: ${ing.name}`, `${newQty} ${ing.unit} remaining (min ${ing.min_quantity})`, { ingredient_id: ing.id });
  }
  res.json(db.prepare('SELECT * FROM ingredients WHERE id = ?').get(ing.id));
});

/** POST /api/inventory/purchases — record a purchase (increases stock). */
router.post('/purchases', requireAuth, requireRole(...MANAGER), (req, res) => {
  const { ingredient_id, supplier_id, quantity, unit_cost, notes } = req.body || {};
  const ing = db.prepare('SELECT * FROM ingredients WHERE id = ?').get(Number(ingredient_id));
  if (!ing) return res.status(404).json({ error: 'Ingredient not found' });
  const qty = Number(quantity);
  const cost = Number(unit_cost);
  if (!Number.isFinite(qty) || qty <= 0) return res.status(400).json({ error: 'Quantity must be greater than 0' });
  if (!Number.isFinite(cost) || cost < 0) return res.status(400).json({ error: 'Enter a valid unit cost' });
  const total = money(qty * cost);
  const tx = db.transaction(() => {
    const info = db.prepare('INSERT INTO purchases (ingredient_id, supplier_id, quantity, unit_cost, total, notes, purchased_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(ing.id, supplier_id || ing.supplier_id, qty, cost, total, notes || null, req.user.id);
    const newQty = Math.round((Number(ing.quantity) + qty) * 1000) / 1000;
    db.prepare('UPDATE ingredients SET quantity = ?, updated_at = datetime(\'now\') WHERE id = ?').run(newQty, ing.id);
    db.prepare("INSERT INTO stock_movements (ingredient_id, change, type, reference, note, user_id) VALUES (?, ?, 'purchase', ?, ?, ?)")
      .run(ing.id, qty, `purchase:${info.lastInsertRowid}`, notes || 'Purchase', req.user.id);
    return info.lastInsertRowid;
  });
  const id = tx();
  audit(req, 'purchase', `${ing.name} +${qty} ${ing.unit} (₹${total})`);
  res.status(201).json(db.prepare('SELECT * FROM purchases WHERE id = ?').get(id));
});

/** GET /api/inventory/purchases */
router.get('/purchases', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT p.*, i.name AS ingredient_name, i.unit, s.name AS supplier_name, u.name AS purchased_by_name
    FROM purchases p JOIN ingredients i ON i.id = p.ingredient_id
    LEFT JOIN suppliers s ON s.id = p.supplier_id LEFT JOIN users u ON u.id = p.purchased_by
    ORDER BY p.id DESC LIMIT 200`).all();
  res.json(rows);
});

/** GET /api/inventory/movements — stock movement log. */
router.get('/movements', requireAuth, (req, res) => {
  const { ingredient_id, type } = req.query;
  const where = [];
  const params = [];
  if (ingredient_id) { where.push('m.ingredient_id = ?'); params.push(Number(ingredient_id)); }
  if (type) { where.push('m.type = ?'); params.push(type); }
  const rows = db.prepare(`
    SELECT m.*, i.name AS ingredient_name, i.unit, u.name AS user_name
    FROM stock_movements m JOIN ingredients i ON i.id = m.ingredient_id
    LEFT JOIN users u ON u.id = m.user_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY m.id DESC LIMIT 300`).all(...params);
  res.json(rows);
});

/** GET /api/inventory/low-stock */
router.get('/low-stock', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT i.*, s.name AS supplier_name FROM ingredients i
    LEFT JOIN suppliers s ON s.id = i.supplier_id
    WHERE i.quantity <= i.min_quantity ORDER BY i.quantity`).all();
  res.json(rows);
});

/* ------------------------------- Suppliers ------------------------------- */

/** GET /api/inventory/suppliers */
router.get('/suppliers', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT s.*, (SELECT COUNT(*) FROM ingredients i WHERE i.supplier_id = s.id) AS ingredient_count
    FROM suppliers s ORDER BY s.name`).all();
  res.json(rows);
});

/** POST /api/inventory/suppliers */
router.post('/suppliers', requireAuth, requireRole(...MANAGER), (req, res) => {
  const { name, phone, email, address } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Supplier name is required' });
  const info = db.prepare('INSERT INTO suppliers (name, phone, email, address) VALUES (?, ?, ?, ?)')
    .run(String(name).trim(), phone || null, email || null, address || null);
  audit(req, 'supplier_create', name);
  res.status(201).json(db.prepare('SELECT * FROM suppliers WHERE id = ?').get(info.lastInsertRowid));
});

/** PUT /api/inventory/suppliers/:id */
router.put('/suppliers/:id', requireAuth, requireRole(...MANAGER), (req, res) => {
  const s = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Supplier not found' });
  const { name, phone, email, address } = req.body || {};
  db.prepare('UPDATE suppliers SET name = ?, phone = ?, email = ?, address = ? WHERE id = ?')
    .run(name !== undefined ? name : s.name, phone !== undefined ? phone : s.phone,
      email !== undefined ? email : s.email, address !== undefined ? address : s.address, s.id);
  audit(req, 'supplier_update', name || s.name);
  res.json(db.prepare('SELECT * FROM suppliers WHERE id = ?').get(s.id));
});

/** DELETE /api/inventory/suppliers/:id */
router.delete('/suppliers/:id', requireAuth, requireRole(...MANAGER), (req, res) => {
  const s = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Supplier not found' });
  db.prepare('DELETE FROM suppliers WHERE id = ?').run(s.id);
  audit(req, 'supplier_delete', s.name);
  res.json({ message: 'Supplier removed' });
});

module.exports = router;
