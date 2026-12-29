/**
 * Admin Order Management — statuses, KDS board, assignment, cancellation, history.
 */
const express = require('express');
const store = require('../store');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify, broadcastOrder, getOrder, getSettings } = require('../util');

const router = express.Router();
const ah = store.ah;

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
const STATUS_RANK = { new: 0, accepted: 1, preparing: 2, ready: 3, served: 4 };
const nextDayStr = (d) => store.addDaysToDateStr(d, 1);

/** GET /api/orders — board list with filters (status, table, type, date range, search). */
router.get('/', requireAuth, ah(async (req, res) => {
  const { status, table, type, from, to, q, include_history, limit } = req.query;
  const lim = Math.min(500, Number(limit) || 300);
  // Targeted status query (single-field `in`, no composite index needed)
  // instead of listing every order ever. Remaining filters stay in memory.
  const listStatuses = status && status !== 'all' ? String(status).split(',').filter(Boolean) : null;
  let rows;
  if (listStatuses) {
    rows = await store.findWhereIn('orders', 'status', listStatuses);
  } else if (include_history !== '1') {
    rows = await store.findWhereIn('orders', 'status', ['new', 'accepted', 'preparing', 'ready', 'served']);
  } else if (from || to) {
    // Date-bounded history (queryRange widens the UTC-string window by a
    // day; the datePart filters below then apply the exact cafe-local day).
    rows = await store.queryRange('orders', 'created_at', from || null, to ? nextDayStr(to) : null);
  } else if (q) {
    // Free-text search across all history is an occasional admin action;
    // it is the one remaining full scan (bounded by the lim slice below).
    rows = await store.list('orders');
  } else {
    // Unbounded history: newest 1000 orders instead of every order ever.
    rows = await store.queryRange('orders', null, null, null, { orderByField: 'id', orderDirection: 'desc', limit: 1000 });
  }
  if (table) rows = rows.filter((o) => Number(o.table_id) === Number(table));
  if (type) rows = rows.filter((o) => o.type === type);
  if (from) rows = rows.filter((o) => store.datePart(o.created_at) >= from);
  if (to) rows = rows.filter((o) => store.datePart(o.created_at) <= to);

  const [tables, users] = await Promise.all([store.list('tables'), store.list('users')]);
  const tableById = new Map(tables.map((t) => [Number(t.id), t]));
  const userById = new Map(users.map((u) => [Number(u.id), u]));
  if (q) {
    const needle = String(q).toLowerCase();
    rows = rows.filter((o) => {
      const t = tableById.get(Number(o.table_id));
      return [o.order_number, o.customer_name, o.customer_phone, t && t.table_number]
        .some((v) => v && String(v).toLowerCase().includes(needle));
    });
  }
  const enriched = rows.map((o) => {
    const items = Array.isArray(o.items) ? o.items : [];
    const t = tableById.get(Number(o.table_id));
    const w = userById.get(Number(o.waiter_id));
    return {
      ...o,
      items: undefined,
      table_number: t ? t.table_number : null,
      waiter_name: w ? w.name : null,
      item_count: items.length,
      total_qty: items.reduce((s, i) => s + Number(i.qty || 0), 0),
      items_summary: items.map((i) => `${i.dish_name} x${i.qty}`).join(', '),
    };
  });
  enriched.sort((a, b) => {
    const ra = STATUS_RANK[a.status] !== undefined ? STATUS_RANK[a.status] : 5;
    const rb = STATUS_RANK[b.status] !== undefined ? STATUS_RANK[b.status] : 5;
    return ra - rb || Number(b.id) - Number(a.id);
  });
  // JSON.stringify drops `items: undefined`, matching the old SQL column list.
  res.json(enriched.slice(0, lim));
}));

/** GET /api/orders/:id — full order with items. */
router.get('/:id', requireAuth, ah(async (req, res) => {
  const order = await getOrder(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  const bills = await store.findArrayContains('bills', 'orderIds', Number(order.id));
  const bill = bills.length ? bills[bills.length - 1] : null;
  res.json({ ...order, bill });
}));

function httpError(status, message) {
  const e = new Error(message);
  e.httpStatus = status;
  return e;
}

function roleCan(role, status) {
  if (role === 'super_admin' || role === 'owner') return true;
  return (ROLE_FOR[status] || []).includes(role);
}

/**
 * PATCH /api/orders/:id/status — advance/reject with role checks.
 *
 * The transition is validated and applied INSIDE a transaction that also
 * performs the stock deduction when completing. Two concurrent "complete"
 * clicks used to both pass the (read-then-write) transition check and both
 * deduct stock; now the second transaction retries, re-reads the order as
 * already-completed, and is rejected — deduction happens exactly once.
 */
router.patch('/:id/status', requireAuth, ah(async (req, res) => {
  const { status, reason } = req.body || {};
  const pre = await store.getById('orders', req.params.id);
  if (!pre) return res.status(404).json({ error: 'Order not found' });
  if (!TRANSITIONS[pre.status]) return res.status(400).json({ error: 'Invalid current state' });
  if (!Object.keys(TRANSITIONS).includes(status)) return res.status(400).json({ error: 'Invalid status' });
  if (!TRANSITIONS[pre.status].includes(status)) {
    return res.status(400).json({ error: `Cannot move an order from "${pre.status}" to "${status}"` });
  }
  if (status === 'cancelled') {
    if (!reason || !String(reason).trim()) return res.status(400).json({ error: 'A cancellation reason is required' });
  }
  if (!roleCan(req.user.role, status)) {
    return res.status(403).json({ error: `Your role (${req.user.role}) cannot mark orders as ${status}` });
  }

  const recipes = status === 'completed' ? await getRecipesCached() : null;
  let lowList = [];
  let fromStatus = pre.status;
  try {
    await store.db.runTransaction(async (tx) => {
      lowList = [];
      const orderRef = store.ref('orders', pre.id);
      const snap = await tx.get(orderRef); // ---- read phase ----
      if (!snap.exists) throw httpError(404, 'Order not found');
      const order = store.parseSnap(snap);
      fromStatus = order.status;
      if (!TRANSITIONS[order.status] || !TRANSITIONS[order.status].includes(status)) {
        throw httpError(400, `Cannot move an order from "${order.status}" to "${status}"`);
      }
      if (!roleCan(req.user.role, status)) {
        throw httpError(403, `Your role (${req.user.role}) cannot mark orders as ${status}`);
      }
      const entries = [{ orderId: Number(order.id), items: Array.isArray(order.items) ? order.items : [] }];
      const ingIds = status === 'completed' ? deductionIngredientIds(entries, recipes) : new Set();
      const ingById = new Map();
      for (const iid of ingIds) {
        const s = await tx.get(store.ref('ingredients', iid));
        if (s.exists) ingById.set(Number(iid), store.parseSnap(s));
      }
      const counterRef = store.ref('counters', 'id_stock_movements');
      const counterSnap = ingIds.size ? await tx.get(counterRef) : null;
      // ---- write phase ----
      tx.update(orderRef, {
        status,
        cancelled_reason: status === 'cancelled' ? String(reason).slice(0, 300) : null,
        updated_at: store.nowISO(),
      });
      if (status === 'completed' && ingIds.size) {
        const plan = buildDeduction(entries, recipes, ingById);
        writeDeduction(tx, plan, counterSnap, req.user.id);
        lowList = plan.lowStock;
      }
    });
  } catch (e) {
    if (e.httpStatus) return res.status(e.httpStatus).json({ error: e.message });
    throw e;
  }
  if (lowList.length) await notifyLowStock(lowList);

  const table = pre.table_id ? await store.getById('tables', pre.table_id) : null;
  const tname = table ? `Table ${table.table_number}` : pre.type;

  if (status === 'cancelled') {
    await notify('order_cancelled', `Order ${pre.order_number} cancelled`, `${tname} · Reason: ${reason}`, { order_id: pre.id });
  } else if (status === 'ready') {
    await notify('order_ready', `Order ${pre.order_number} is ready`, `${tname} · please serve`, { order_id: pre.id });
  } else if (status === 'completed') {
    await notify('order_completed', `Order ${pre.order_number} completed`, tname, { order_id: pre.id });
  }
  await audit(req, 'order_status', `${pre.order_number}: ${fromStatus} → ${status}`);
  await broadcastOrder({ id: pre.id });
  res.json(await getOrder(pre.id));
}));

/** POST /api/orders/:id/assign — assign a waiter. */
router.post('/:id/assign', requireAuth, requireRole('manager', 'owner', 'waiter'), ah(async (req, res) => {
  const { waiter_id } = req.body || {};
  const order = await store.getById('orders', req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  const waiter = await store.getById('users', Number(waiter_id));
  if (!waiter || !['waiter', 'manager'].includes(waiter.role) || !waiter.is_active) {
    return res.status(400).json({ error: 'Waiter not found' });
  }
  await store.update('orders', order.id, { waiter_id: waiter.id, updated_at: store.nowISO() }, { readBack: false });
  await audit(req, 'order_assign', `${order.order_number} → ${waiter.name}`);
  await broadcastOrder({ id: order.id });
  res.json(await getOrder(order.id));
}));

let recipesCache = { at: 0, value: null };
function invalidateRecipeCache() { recipesCache = { at: 0, value: null }; }
async function getRecipesCached() {
  if (recipesCache.value && Date.now() - recipesCache.at < 60000) return recipesCache.value;
  recipesCache = { at: Date.now(), value: await store.list('recipes') };
  return recipesCache.value;
}

/**
 * Stock deduction planning (pure — no reads/writes).
 *
 * Given the orders being completed, the recipe list, and the CURRENT
 * ingredient documents, computes the new (floored-at-zero) quantity per
 * ingredient plus one movement draft per ingredient per order. Callers run
 * this inside a transaction after reading the ingredient docs in that same
 * transaction, so concurrent deductions serialise instead of losing
 * updates (the old getMany → batch-update flow read quantities outside any
 * transaction and overwrote each other).
 */
function buildDeduction(orderEntries, recipes, ingredientsById) {
  const quantities = new Map(); // ingredientId -> { ing, qty, usedTotal }
  const movements = []; // { order_id, ingredient_id, change, dish_name }
  for (const { orderId, items } of orderEntries) {
    const perOrder = new Map(); // ingredientId -> { usedTotal, dish_name }
    for (const item of items || []) {
      if (!item.dish_id) continue;
      for (const r of recipes.filter((x) => Number(x.dish_id) === Number(item.dish_id))) {
        const used = Number(r.quantity) * Number(item.qty);
        if (!(used > 0)) continue;
        const iid = Number(r.ingredient_id);
        if (!perOrder.has(iid)) perOrder.set(iid, { usedTotal: 0, dish_name: item.dish_name });
        perOrder.get(iid).usedTotal = Math.round((perOrder.get(iid).usedTotal + used) * 1000) / 1000;
      }
    }
    for (const [iid, agg] of perOrder) {
      const ing = ingredientsById.get(iid);
      if (!ing) continue;
      if (!quantities.has(iid)) quantities.set(iid, { ing, qty: Number(ing.quantity), usedTotal: 0 });
      const p = quantities.get(iid);
      p.qty = Math.max(0, Math.round((p.qty - agg.usedTotal) * 1000) / 1000);
      p.usedTotal = Math.round((p.usedTotal + agg.usedTotal) * 1000) / 1000;
      movements.push({ order_id: orderId, ingredient_id: ing.id, change: -agg.usedTotal, dish_name: agg.dish_name });
    }
  }
  const lowStock = [...quantities.values()]
    .filter((p) => p.qty <= Number(p.ing.min_quantity))
    .map((p) => ({ ingredient: p.ing, quantity: p.qty }));
  return { quantities, movements, lowStock };
}

/** Distinct ingredient ids a deduction for these orders would touch. */
function deductionIngredientIds(orderEntries, recipes) {
  const ids = new Set();
  for (const { items } of orderEntries) {
    for (const item of items || []) {
      if (!item.dish_id) continue;
      for (const r of recipes.filter((x) => Number(x.dish_id) === Number(item.dish_id))) {
        if (Number(r.quantity) * Number(item.qty) > 0) ids.add(Number(r.ingredient_id));
      }
    }
  }
  return ids;
}

/**
 * Write a deduction plan inside transaction `tx`. `counterSnap` is the
 * stock_movements counter document read earlier in the same transaction;
 * movement ids are allocated from it and the counter is advanced here.
 */
function writeDeduction(tx, plan, counterSnap, userId) {
  const counterRef = store.ref('counters', 'id_stock_movements');
  const current = counterSnap && counterSnap.exists ? Number(counterSnap.data().value || 0) : 0;
  const firstId = current + 1;
  const now = store.nowISO();
  for (const [iid, p] of plan.quantities) {
    tx.update(store.ref('ingredients', iid), { quantity: p.qty, updated_at: now });
  }
  plan.movements.forEach((m, idx) => {
    const mid = firstId + idx;
    tx.create(store.ref('stock_movements', mid), {
      id: mid, ingredient_id: m.ingredient_id, change: m.change, type: 'usage',
      reference: `order:${m.order_id}`, note: `Used in ${m.dish_name}`,
      user_id: userId || null, created_at: now,
    });
  });
  if (plan.movements.length) {
    tx.set(counterRef, { name: 'id_stock_movements', value: current + plan.movements.length });
  }
}

/** Low-stock notifications for a committed deduction (post-transaction). */
async function notifyLowStock(lowList) {
  if (!lowList.length) return;
  const unreadLow = (await store.findWhere('notifications', 'is_read', 0))
    .filter((n) => n.type === 'low_stock');
  for (const { ingredient: ing, quantity: qty } of lowList) {
    const already = unreadLow.some((n) => store.parseObject(n.data)?.ingredient_id === ing.id);
    if (!already) {
      await notify('low_stock', `Low stock: ${ing.name}`,
        `${ing.name} is at ${qty} ${ing.unit} (minimum ${ing.min_quantity} ${ing.unit})`,
        { ingredient_id: ing.id });
    }
  }
}

/**
 * Deduct ingredient stock based on recipes when an order completes —
 * standalone transactional version (used outside a larger transaction).
 * The whole deduction (ingredient reads, quantity updates, movement logs,
 * movement-id counter) commits atomically; concurrent deductions retry on
 * the fresh quantities instead of overwriting each other.
 */
async function deductInventory(orderId, userId, knownOrder = null, knownRecipes = null) {
  const recipes = knownRecipes || (await getRecipesCached());
  let lowList = [];
  await store.db.runTransaction(async (tx) => {
    lowList = [];
    const orderSnap = await tx.get(store.ref('orders', orderId));
    if (!orderSnap.exists) return;
    const order = store.parseSnap(orderSnap);
    const entries = [{ orderId: Number(order.id), items: Array.isArray(order.items) ? order.items : [] }];
    const ingIds = deductionIngredientIds(entries, recipes);
    if (!ingIds.size) return;
    const ingById = new Map();
    for (const iid of ingIds) {
      const s = await tx.get(store.ref('ingredients', iid));
      if (s.exists) ingById.set(Number(iid), store.parseSnap(s));
    }
    const counterSnap = await tx.get(store.ref('counters', 'id_stock_movements'));
    const plan = buildDeduction(entries, recipes, ingById);
    if (!plan.movements.length) return;
    writeDeduction(tx, plan, counterSnap, userId);
    lowList = plan.lowStock;
  });
  await notifyLowStock(lowList);
}

/** GET /api/orders/stats/board — counts per status for the KDS header. */
router.get('/stats/board', requireAuth, ah(async (_req, res) => {
  // Count aggregations instead of reading every order document.
  const statuses = ['new', 'accepted', 'preparing', 'ready', 'served', 'completed', 'cancelled'];
  const counts = await Promise.all(statuses.map((s) => store.countWhere('orders', 'status', s)));
  const out = {};
  statuses.forEach((s, i) => { out[s] = counts[i]; });
  res.json(out);
}));

module.exports = router;
module.exports.deductInventory = deductInventory;
module.exports.invalidateRecipeCache = invalidateRecipeCache;
// Shared with billing (single transaction for pay + finalize) and menu.
module.exports.buildDeduction = buildDeduction;
module.exports.deductionIngredientIds = deductionIngredientIds;
module.exports.writeDeduction = writeDeduction;
module.exports.notifyLowStock = notifyLowStock;
module.exports.getRecipesCached = getRecipesCached;
