/**
 * Inventory Management — ingredients, stock levels, minimum alerts, suppliers,
 * purchases, adjustments, recipe-based usage logs.
 */
const express = require('express');
const store = require('../store');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify, money } = require('../util');

const router = express.Router();
const ah = store.ah;
const MANAGER = ['owner', 'manager'];

async function supplierMap() {
  const suppliers = await store.list('suppliers');
  return new Map(suppliers.map((s) => [Number(s.id), s]));
}
function withSupplier(ing, supMap) {
  const s = ing.supplier_id != null ? supMap.get(Number(ing.supplier_id)) : null;
  return { ...ing, supplier_name: s ? s.name : null, is_low: Number(ing.quantity) <= Number(ing.min_quantity) ? 1 : 0 };
}

/** GET /api/inventory — ingredients with supplier + low-stock flag. */
router.get('/', requireAuth, ah(async (req, res) => {
  const { q, low } = req.query;
  const [ings, supMap] = await Promise.all([store.list('ingredients'), supplierMap()]);
  let rows = ings.map((i) => withSupplier(i, supMap));
  if (q) {
    const needle = String(q).toLowerCase();
    rows = rows.filter((i) => [i.name, i.supplier_name].some((v) => v && String(v).toLowerCase().includes(needle)));
  }
  if (low === '1') rows = rows.filter((i) => i.is_low);
  rows.sort((a, b) => (b.is_low - a.is_low) || String(a.name).localeCompare(String(b.name)));
  res.json(rows);
}));

/** POST /api/inventory — add ingredient. */
router.post('/', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const { name, unit, quantity, min_quantity, cost_per_unit, supplier_id } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Ingredient name is required' });
  const qty = Number(quantity) || 0;
  // Ingredient + initial movement + both id counters commit atomically
  // (was: two separate adds that could strand a movement-less ingredient).
  let ing;
  await store.db.runTransaction(async (tx) => {
    const ingCounter = await tx.get(store.ref('counters', 'id_ingredients'));
    const movSnap = qty > 0 ? await tx.get(store.ref('counters', 'id_stock_movements')) : null;
    const id = (ingCounter.exists ? Number(ingCounter.data().value || 0) : 0) + 1;
    ing = {
      id, name: String(name).trim(), unit: unit || 'kg', quantity: qty,
      min_quantity: Number(min_quantity) || 0,
      cost_per_unit: Number(cost_per_unit) || 0,
      supplier_id: supplier_id ? Number(supplier_id) : null,
      updated_at: store.nowISO(),
    };
    tx.create(store.ref('ingredients', id), ing);
    tx.set(store.ref('counters', 'id_ingredients'), { name: 'id_ingredients', value: id });
    if (qty > 0) {
      const mid = (movSnap.exists ? Number(movSnap.data().value || 0) : 0) + 1;
      tx.create(store.ref('stock_movements', mid), {
        id: mid, ingredient_id: id, change: qty, type: 'initial',
        reference: null, note: 'Initial stock', user_id: null,
        created_at: store.nowISO(),
      });
      tx.set(store.ref('counters', 'id_stock_movements'), { name: 'id_stock_movements', value: mid });
    }
  });
  await audit(req, 'ingredient_create', name);
  res.status(201).json(ing);
}));

/** PUT /api/inventory/:id */
router.put('/:id', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const ing = await store.getById('ingredients', req.params.id);
  if (!ing) return res.status(404).json({ error: 'Ingredient not found' });
  const { name, unit, min_quantity, cost_per_unit, supplier_id } = req.body || {};
  const updated = await store.update('ingredients', ing.id, {
    name: name !== undefined ? String(name).trim() : ing.name,
    unit: unit !== undefined ? unit : ing.unit,
    min_quantity: min_quantity !== undefined ? Number(min_quantity) || 0 : ing.min_quantity,
    cost_per_unit: cost_per_unit !== undefined ? Number(cost_per_unit) || 0 : ing.cost_per_unit,
    supplier_id: supplier_id !== undefined ? (supplier_id ? Number(supplier_id) : null) : ing.supplier_id,
    updated_at: store.nowISO(),
  });
  await audit(req, 'ingredient_update', ing.name);
  res.json(updated);
}));

/** DELETE /api/inventory/:id */
router.delete('/:id', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const ing = await store.getById('ingredients', req.params.id);
  if (!ing) return res.status(404).json({ error: 'Ingredient not found' });
  // Mirror the old FK cascades: recipes, purchases and movements go too.
  const [recipes, purchases, movements] = await Promise.all([
    store.findWhere('recipes', 'ingredient_id', Number(ing.id)),
    store.findWhere('purchases', 'ingredient_id', Number(ing.id)),
    store.findWhere('stock_movements', 'ingredient_id', Number(ing.id)),
  ]);
  // One batched commit (450-write chunks) instead of N parallel deletes:
  // a failure mid-way no longer leaves a half-cascaded ingredient behind.
  await store.commitWrites([
    ...recipes.map((r) => ({ type: 'delete', ref: store.ref('recipes', r.id) })),
    ...purchases.map((p) => ({ type: 'delete', ref: store.ref('purchases', p.id) })),
    ...movements.map((m) => ({ type: 'delete', ref: store.ref('stock_movements', m.id) })),
    { type: 'delete', ref: store.ref('ingredients', ing.id) },
  ]);
  await audit(req, 'ingredient_delete', ing.name);
  res.json({ message: `${ing.name} removed` });
}));

/**
 * POST /api/inventory/:id/adjust — manual stock adjustment (with reason).
 * Quantity update + movement log commit in ONE transaction: concurrent
 * adjustments/purchases/deductions retry on the fresh quantity instead of
 * overwriting each other's read-modify-write result.
 */
router.post('/:id/adjust', requireAuth, requireRole(...MANAGER, 'kitchen'), ah(async (req, res) => {
  const { change, reason, type } = req.body || {};
  const delta = Number(change);
  if (!Number.isFinite(delta) || delta === 0) return res.status(400).json({ error: 'Enter a non-zero quantity change' });
  if (!reason || !String(reason).trim()) return res.status(400).json({ error: 'A reason is required' });
  const ingRef = store.ref('ingredients', req.params.id);
  let updatedIng = null;
  let newQty = null;
  await store.db.runTransaction(async (tx) => {
    const snap = await tx.get(ingRef);
    if (!snap.exists) { const e = new Error('Ingredient not found'); e.httpStatus = 404; throw e; }
    const ing = store.parseSnap(snap);
    const movSnap = await tx.get(store.ref('counters', 'id_stock_movements'));
    newQty = Math.max(0, Math.round((Number(ing.quantity) + delta) * 1000) / 1000);
    const applied = Math.round((newQty - Number(ing.quantity)) * 1000) / 1000;
    const mid = (movSnap.exists ? Number(movSnap.data().value || 0) : 0) + 1;
    tx.update(ingRef, { quantity: newQty, updated_at: store.nowISO() });
    tx.create(store.ref('stock_movements', mid), {
      id: mid, ingredient_id: ing.id, change: applied,
      type: type === 'waste' ? 'waste' : 'adjustment',
      reference: null, note: String(reason).slice(0, 200),
      user_id: req.user.id, created_at: store.nowISO(),
    });
    tx.set(store.ref('counters', 'id_stock_movements'), { name: 'id_stock_movements', value: mid });
    updatedIng = { ...ing, quantity: newQty, updated_at: store.nowISO() };
  }).catch((e) => { if (e.httpStatus) res.status(e.httpStatus).json({ error: e.message }); else throw e; });
  if (!updatedIng) return; // 404 already sent
  await audit(req, 'stock_adjust', `${updatedIng.name}: ${delta > 0 ? '+' : ''}${delta} (${reason})`);
  if (newQty <= Number(updatedIng.min_quantity)) {
    await notify('low_stock', `Low stock: ${updatedIng.name}`, `${newQty} ${updatedIng.unit} remaining (min ${updatedIng.min_quantity})`, { ingredient_id: updatedIng.id });
  }
  res.json(updatedIng);
}));

/**
 * POST /api/inventory/purchases — record a purchase (increases stock).
 * Purchase record + stock increase + movement log commit atomically; a
 * failure can no longer leave a purchase without its stock (or vice versa).
 */
router.post('/purchases', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const { ingredient_id, supplier_id, quantity, unit_cost, notes } = req.body || {};
  const qty = Number(quantity);
  const cost = Number(unit_cost);
  if (!Number.isFinite(qty) || qty <= 0) return res.status(400).json({ error: 'Quantity must be greater than 0' });
  if (!Number.isFinite(cost) || cost < 0) return res.status(400).json({ error: 'Enter a valid unit cost' });
  const total = money(qty * cost);
  const ingRef = store.ref('ingredients', ingredient_id);
  let purchase = null;
  let ingName = null;
  let ingUnit = null;
  try {
    await store.db.runTransaction(async (tx) => {
      const snap = await tx.get(ingRef);
      if (!snap.exists) { const e = new Error('Ingredient not found'); e.httpStatus = 404; throw e; }
      const ing = store.parseSnap(snap);
      ingName = ing.name; ingUnit = ing.unit;
      const pSnap = await tx.get(store.ref('counters', 'id_purchases'));
      const mSnap = await tx.get(store.ref('counters', 'id_stock_movements'));
      const pid = (pSnap.exists ? Number(pSnap.data().value || 0) : 0) + 1;
      const mid = (mSnap.exists ? Number(mSnap.data().value || 0) : 0) + 1;
      purchase = {
        id: pid, ingredient_id: ing.id,
        supplier_id: supplier_id ? Number(supplier_id) : (ing.supplier_id || null),
        quantity: qty, unit_cost: cost, total,
        notes: notes || null, purchased_by: req.user.id,
        purchased_at: store.nowISO(),
      };
      const newQty = Math.round((Number(ing.quantity) + qty) * 1000) / 1000;
      tx.create(store.ref('purchases', pid), purchase);
      tx.update(ingRef, { quantity: newQty, updated_at: store.nowISO() });
      tx.create(store.ref('stock_movements', mid), {
        id: mid, ingredient_id: ing.id, change: qty, type: 'purchase',
        reference: `purchase:${pid}`, note: notes || 'Purchase', user_id: req.user.id,
        created_at: store.nowISO(),
      });
      tx.set(store.ref('counters', 'id_purchases'), { name: 'id_purchases', value: pid });
      tx.set(store.ref('counters', 'id_stock_movements'), { name: 'id_stock_movements', value: mid });
    });
  } catch (e) {
    if (e.httpStatus) return res.status(e.httpStatus).json({ error: e.message });
    throw e;
  }
  await audit(req, 'purchase', `${ingName} +${qty} ${ingUnit} (₹${total})`);
  res.status(201).json(purchase);
}));

/** GET /api/inventory/purchases */
router.get('/purchases', requireAuth, ah(async (_req, res) => {
  // Newest 200 purchases via a bounded query (was: download every purchase).
  const [purchases, ings, supMap, users] = await Promise.all([
    store.queryRange('purchases', null, null, null, { orderByField: 'id', orderDirection: 'desc', limit: 200 }),
    store.list('ingredients'), supplierMap(), store.list('users'),
  ]);
  const ingById = new Map(ings.map((i) => [Number(i.id), i]));
  const userById = new Map(users.map((u) => [Number(u.id), u]));
  const rows = purchases
    .map((p) => {
      const ing = ingById.get(Number(p.ingredient_id));
      const sup = p.supplier_id != null ? supMap.get(Number(p.supplier_id)) : null;
      const buyer = p.purchased_by != null ? userById.get(Number(p.purchased_by)) : null;
      return {
        ...p,
        ingredient_name: ing ? ing.name : null,
        unit: ing ? ing.unit : null,
        supplier_name: sup ? sup.name : null,
        purchased_by_name: buyer ? buyer.name : null,
      };
    });
  res.json(rows);
}));

/** GET /api/inventory/movements — stock movement log. */
router.get('/movements', requireAuth, ah(async (req, res) => {
  const { ingredient_id, type } = req.query;
  let rows = ingredient_id
    ? await store.findWhere('stock_movements', 'ingredient_id', Number(ingredient_id))
    : await store.queryRange('stock_movements', null, null, null, { orderByField: 'id', orderDirection: 'desc', limit: 300 });
  if (type) rows = rows.filter((m) => m.type === type);
  const [ings, users] = await Promise.all([store.list('ingredients'), store.list('users')]);
  const ingById = new Map(ings.map((i) => [Number(i.id), i]));
  const userById = new Map(users.map((u) => [Number(u.id), u]));
  const out = [];
  for (const m of rows.sort((a, b) => Number(b.id) - Number(a.id)).slice(0, 300)) {
    const ing = ingById.get(Number(m.ingredient_id));
    if (!ing) continue; // INNER JOIN semantics of the old query
    const u = m.user_id != null ? userById.get(Number(m.user_id)) : null;
    out.push({ ...m, ingredient_name: ing.name, unit: ing.unit, user_name: u ? u.name : null });
  }
  res.json(out);
}));

/** GET /api/inventory/low-stock */
router.get('/low-stock', requireAuth, ah(async (_req, res) => {
  const [ings, supMap] = await Promise.all([store.list('ingredients'), supplierMap()]);
  const rows = ings
    .filter((i) => Number(i.quantity) <= Number(i.min_quantity))
    .sort((a, b) => Number(a.quantity) - Number(b.quantity))
    .map((i) => {
      const { is_low, ...rest } = withSupplier(i, supMap);
      return rest;
    });
  res.json(rows);
}));

/* ------------------------------- Suppliers ------------------------------- */

/** GET /api/inventory/suppliers */
router.get('/suppliers', requireAuth, ah(async (_req, res) => {
  const [sups, ings] = await Promise.all([store.list('suppliers'), store.list('ingredients')]);
  const counts = new Map();
  for (const i of ings) if (i.supplier_id != null) counts.set(Number(i.supplier_id), (counts.get(Number(i.supplier_id)) || 0) + 1);
  const rows = sups
    .map((s) => ({ ...s, ingredient_count: counts.get(Number(s.id)) || 0 }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  res.json(rows);
}));

/** POST /api/inventory/suppliers */
router.post('/suppliers', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const { name, phone, email, address } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Supplier name is required' });
  const sup = await store.add('suppliers', {
    name: String(name).trim(), phone: phone || null, email: email || null, address: address || null,
    created_at: store.nowISO(),
  });
  await audit(req, 'supplier_create', name);
  res.status(201).json(sup);
}));

/** PUT /api/inventory/suppliers/:id */
router.put('/suppliers/:id', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const s = await store.getById('suppliers', req.params.id);
  if (!s) return res.status(404).json({ error: 'Supplier not found' });
  const { name, phone, email, address } = req.body || {};
  const updated = await store.update('suppliers', s.id, {
    name: name !== undefined ? name : s.name,
    phone: phone !== undefined ? phone : s.phone,
    email: email !== undefined ? email : s.email,
    address: address !== undefined ? address : s.address,
  });
  await audit(req, 'supplier_update', name || s.name);
  res.json(updated);
}));

/** DELETE /api/inventory/suppliers/:id */
router.delete('/suppliers/:id', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const s = await store.getById('suppliers', req.params.id);
  if (!s) return res.status(404).json({ error: 'Supplier not found' });
  const ings = await store.findWhere('ingredients', 'supplier_id', Number(s.id));
  await Promise.all(ings.map((i) => store.update('ingredients', i.id, { supplier_id: null, updated_at: store.nowISO() }, { readBack: false })));
  await store.remove('suppliers', s.id);
  await audit(req, 'supplier_delete', s.name);
  res.json({ message: 'Supplier removed' });
}));

module.exports = router;
