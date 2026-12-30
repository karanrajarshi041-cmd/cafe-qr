/**
 * Admin Order Management — statuses, KDS board, assignment, cancellation, history.
 */
const express = require('express');
const store = require('../store');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify, broadcastOrder, getOrder, getSettings } = require('../util');
const { recomputeBill, billLockKey } = require('../billingCalc');
const { withLock } = require('../locks');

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

  // An order that has already been paid for must not be cancelled — the
  // money is booked, so the cash has to be refunded on the bill instead.
  const bills = await store.findArrayContains('bills', 'orderIds', Number(order.id));
  const paidBill = bills.find((b) => b.status === 'paid');
  if (paidBill && status === 'cancelled') {
    return res.status(400).json({
      error: `Order ${order.order_number} is on paid bill ${paidBill.bill_number}. Refund the bill instead of cancelling the order.`,
    });
  }

  // Stock is deducted BEFORE the order is marked completed: if the deduction
  // fails, the order keeps its current status and the request can simply be
  // retried (the move to `completed` is a one-way door). deductInventory is
  // idempotent per order, so a retry never deducts twice.
  if (status === 'completed') await deductInventory(order.id, req.user.id, order);

  await store.update('orders', order.id, {
    status,
    cancelled_reason: status === 'cancelled' ? String(reason).slice(0, 300) : null,
    updated_at: store.nowISO(),
  }, { readBack: false });

  // A cancelled order leaves the bill's totals: without this the customer
  // still paid for it. If that leaves nothing to pay (the party had already
  // paid part of the bill), the bill is finalised so the table is freed.
  if (status === 'cancelled') {
    const { finalizeIfPaid } = require('./billing'); // late require: billing.js needs this module
    for (const bill of bills) {
      if (bill.status === 'void') continue;
      // Same per-bill lock as pay/refund: recompute + finalise must not
      // interleave with a payment landing on the same bill.
      await withLock(billLockKey(bill.id), async () => {
        const recomputed = await recomputeBill(bill.id);
        if (finalizeIfPaid) await finalizeIfPaid(recomputed, req.user.id);
      });
    }
  }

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
 *
 * Three things used to go wrong here:
 *  1. The order was marked `completed` first, and a failed deduction could
 *     never be retried (moving to `completed` is one-way). Callers now deduct
 *     BEFORE completing the order.
 *  2. Nothing stopped a second deduction for the same order (a retry, a double
 *     click, or billing finalisation after the waiter had already completed
 *     it), so stock silently disappeared twice. The order carries an
 *     `inventory_deducted_at` marker now, checked inside the transaction.
 *  3. When stock was clamped at zero the ledger still logged the FULL recipe
 *     amount, so stock_movements drifted away from the real quantity. Only the
 *     quantity actually taken is logged.
 *
 * Stock updates, ledger rows and the marker are written in ONE transaction, so
 * a failure leaves nothing half-applied.
 *
 * `knownOrder` / `knownRecipes` let callers that already fetched those docs
 * skip the re-reads (billing finalisation completes many orders at once).
 * Returns { deducted: boolean, entries: [...] } for the caller's notifications.
 */
async function deductInventory(orderId, userId, knownOrder = null, knownRecipes = null) {
  const order = knownOrder || (await store.getById('orders', orderId));
  if (!order) return { deducted: false, entries: [] };
  const items = Array.isArray(order.items) ? order.items : [];
  const recipes = knownRecipes || (await getRecipesCached());

  // Recipe lines that apply, aggregated per ingredient. Purely in memory — the
  // authoritative quantities are re-read inside the transaction below.
  const usage = new Map(); // ingredientId -> { used, dishName }
  for (const item of items) {
    if (!item.dish_id) continue;
    for (const r of recipes.filter((x) => Number(x.dish_id) === Number(item.dish_id))) {
      const used = Number(r.quantity) * Number(item.qty);
      if (!(used > 0)) continue;
      const key = Number(r.ingredient_id);
      if (!Number.isFinite(key)) continue;
      const cur = usage.get(key) || { used: 0, dishName: item.dish_name };
      cur.used = Math.round((cur.used + used) * 1000) / 1000;
      usage.set(key, cur);
    }
  }

  const now = store.nowISO();
  const result = await store.db.runTransaction(async (tx) => {
    const orderRef = store.ref('orders', orderId);
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) return { deducted: false, entries: [], reason: 'missing-order' };
    const fresh = orderSnap.data() || {};
    if (fresh.inventory_deducted_at) return { deducted: false, entries: [], reason: 'already-deducted' };
    if (!usage.size) {
      // Nothing to move (no recipe for this order), but remember it so a retry
      // does not go looking again.
      tx.update(orderRef, { inventory_deducted_at: now });
      return { deducted: false, entries: [], reason: 'no-recipes' };
    }

    const ingredientIds = [...usage.keys()];
    const counterRef = store.ref('counters', 'id_stock_movements');
    const counterSnap = await tx.get(counterRef);
    const ingSnaps = await Promise.all(ingredientIds.map((id) => tx.get(store.ref('ingredients', id))));

    let movementId = counterSnap.exists ? Number(counterSnap.data().value || 0) : 0;
    const entries = [];
    ingSnaps.forEach((snap, idx) => {
      const ingredientId = ingredientIds[idx];
      if (!snap || !snap.exists) return;
      const ing = snap.data() || {};
      const before = Number(ing.quantity) || 0;
      const wanted = usage.get(ingredientId).used;
      const after = Math.max(0, Math.round((before - wanted) * 1000) / 1000);
      // Only what actually left the shelf is booked in the ledger.
      const applied = Math.round((before - after) * 1000) / 1000;
      tx.update(store.ref('ingredients', ingredientId), { quantity: after, updated_at: now });
      if (applied > 0) {
        movementId += 1;
        tx.set(store.ref('stock_movements', movementId), {
          id: movementId, ingredient_id: ingredientId, change: -applied, type: 'usage',
          reference: `order:${orderId}`, note: `Used in ${usage.get(ingredientId).dishName}`,
          user_id: userId || null, created_at: now,
        });
      }
      entries.push({
        id: ingredientId, name: ing.name, unit: ing.unit,
        quantity: after, min_quantity: ing.min_quantity,
      });
    });

    if (movementId > (counterSnap.exists ? Number(counterSnap.data().value || 0) : 0)) {
      tx.set(counterRef, { name: 'id_stock_movements', value: movementId });
    }
    tx.update(orderRef, { inventory_deducted_at: now });
    return { deducted: entries.length > 0, entries };
  });

  if (result.deducted && result.entries.length) {
    const unreadLow = (await store.findWhere('notifications', 'is_read', 0))
      .filter((n) => n.type === 'low_stock');
    for (const entry of result.entries) {
      if (!(entry.quantity <= Number(entry.min_quantity))) continue;
      const already = unreadLow.some((n) => Number(store.parseObject(n.data)?.ingredient_id) === Number(entry.id));
      if (already) continue;
      await notify('low_stock', `Low stock: ${entry.name}`,
        `${entry.name} is at ${entry.quantity} ${entry.unit} (minimum ${entry.min_quantity} ${entry.unit})`,
        { ingredient_id: entry.id });
    }
  }
  return result;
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
