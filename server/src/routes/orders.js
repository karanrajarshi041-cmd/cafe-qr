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
  } else {
    rows = await store.list('orders');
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

/** PATCH /api/orders/:id/status — advance/reject with role checks. */
router.patch('/:id/status', requireAuth, ah(async (req, res) => {
  const { status, reason } = req.body || {};
  const order = await store.getById('orders', req.params.id);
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

  await store.update('orders', order.id, {
    status,
    cancelled_reason: status === 'cancelled' ? String(reason).slice(0, 300) : null,
    updated_at: store.nowISO(),
  }, { readBack: false });

  if (status === 'completed') await deductInventory(order.id, req.user.id, order);

  const table = order.table_id ? await store.getById('tables', order.table_id) : null;
  const tname = table ? `Table ${table.table_number}` : order.type;

  if (status === 'cancelled') {
    await notify('order_cancelled', `Order ${order.order_number} cancelled`, `${tname} · Reason: ${reason}`, { order_id: order.id });
  } else if (status === 'ready') {
    await notify('order_ready', `Order ${order.order_number} is ready`, `${tname} · please serve`, { order_id: order.id });
  } else if (status === 'completed') {
    await notify('order_completed', `Order ${order.order_number} completed`, tname, { order_id: order.id });
  }
  await audit(req, 'order_status', `${order.order_number}: ${order.status} → ${status}`);
  await broadcastOrder({ id: order.id });
  res.json(await getOrder(order.id));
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
 * Deduct ingredient stock based on recipes when an order completes.
 * Logs a stock_movement per ingredient and raises low-stock notifications.
 * Writes are batched: one commit for all ingredient updates + movements
 * (was one update + one add per ingredient). `knownOrder` /
 * `knownRecipes` let callers that already fetched those docs skip the
 * re-reads (billing finalisation completes many orders at once).
 */
async function deductInventory(orderId, userId, knownOrder = null, knownRecipes = null) {
  const order = knownOrder || (await store.getById('orders', orderId));
  if (!order) return;
  const items = Array.isArray(order.items) ? order.items : [];
  const recipes = knownRecipes || (await getRecipesCached());

  const matched = [];
  for (const item of items) {
    if (!item.dish_id) continue;
    for (const r of recipes.filter((x) => Number(x.dish_id) === Number(item.dish_id))) {
      const used = Number(r.quantity) * Number(item.qty);
      if (!(used > 0)) continue;
      matched.push({ r, item, used });
    }
  }
  if (!matched.length) return;

  // Fetch each distinct ingredient once (one round trip via getMany).
  const ingDocs = await store.getMany('ingredients', [...new Set(matched.map((m) => m.r.ingredient_id))]);
  const ingById = new Map(ingDocs.map((i) => [Number(i.id), i]));

  const pending = new Map(); // ingredientId -> { ing, qty, usedTotal, anyLowDish }
  for (const { r, item, used } of matched) {
    const ing = ingById.get(Number(r.ingredient_id));
    if (!ing) continue;
    if (!pending.has(Number(ing.id))) {
      pending.set(Number(ing.id), { ing, qty: Number(ing.quantity), usedTotal: 0, anyLowDish: item.dish_name });
    }
    const p = pending.get(Number(ing.id));
    p.qty = Math.max(0, Math.round((p.qty - used) * 1000) / 1000);
    p.usedTotal = Math.round((p.usedTotal + used) * 1000) / 1000;
  }
  if (!pending.size) return;

  const unreadLow = (await store.findWhere('notifications', 'is_read', 0))
    .filter((n) => n.type === 'low_stock');

  const entries = [...pending.values()];
  const firstMovementId = await store.reserveIds('stock_movements', entries.length);
  const writes = [];
  entries.forEach((p, idx) => {
    writes.push({ type: 'update', ref: store.ref('ingredients', p.ing.id), data: { quantity: p.qty, updated_at: store.nowISO() } });
    const mid = firstMovementId + idx;
    writes.push({
      type: 'set', ref: store.ref('stock_movements', mid),
      data: {
        id: mid, ingredient_id: p.ing.id, change: -p.usedTotal, type: 'usage',
        reference: `order:${orderId}`, note: `Used in ${p.anyLowDish}`,
        user_id: userId || null, created_at: store.nowISO(),
      },
    });
  });
  await store.commitWrites(writes);

  for (const p of entries) {
    if (p.qty <= Number(p.ing.min_quantity)) {
      const already = unreadLow.some((n) => store.parseObject(n.data)?.ingredient_id === p.ing.id);
      if (!already) {
        await notify('low_stock', `Low stock: ${p.ing.name}`,
          `${p.ing.name} is at ${p.qty} ${p.ing.unit} (minimum ${p.ing.min_quantity} ${p.ing.unit})`,
          { ingredient_id: p.ing.id });
      }
    }
  }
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
