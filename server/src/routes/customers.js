/**
 * Customer Management — profiles, order history, feedback/ratings,
 * loyalty points, coupons, repeat-customer statistics.
 */
const express = require('express');
const store = require('../store');
const unique = require('../unique');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify } = require('../util');

const router = express.Router();
const couponsRouter = express.Router();
const ah = store.ah;
const MANAGER = ['owner', 'manager'];

/**
 * Canonical phone form: digits only, last 10. The public order route has
 * always stored phones this way, but staff-created customers kept the raw
 * formatting ('+91 98300 11111'), so the same person got two profiles —
 * the exact-match lookups and trim/lowercase claims never saw them as
 * the same number, and loyalty/history split across both.
 */
function normalizePhone(v) {
  if (v === null || v === undefined) return null;
  const digits = String(v).replace(/\D/g, '');
  if (!digits) return null;
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/** GET /api/customers — list with stats. */
router.get('/', requireAuth, requireRole(...MANAGER, 'cashier'), ah(async (req, res) => {
  const { q, sort } = req.query;
  let rows = await store.list('customers');
  if (q) {
    const needle = String(q).toLowerCase();
    rows = rows.filter((c) => [c.name, c.phone, c.email].some((v) => v && String(v).toLowerCase().includes(needle)));
  }
  const field = { spent: 'total_spent', orders: 'total_orders', points: 'loyalty_points', recent: 'last_order_at' }[sort] || 'last_order_at';
  rows.sort((a, b) => {
    const av = a[field], bv = b[field];
    if (av === null || av === undefined) return 1;
    if (bv === null || bv === undefined) return -1;
    return bv > av ? 1 : bv < av ? -1 : Number(b.id) - Number(a.id);
  });
  res.json(rows.slice(0, 500));
}));

/** GET /api/customers/stats — repeat customer statistics. */
router.get('/stats', requireAuth, requireRole(...MANAGER, 'cashier'), ah(async (_req, res) => {
  const all = await store.list('customers');
  const today = store.todayISO();
  const totals = {
    total_customers: all.length,
    total_points: all.reduce((s, c) => s + Number(c.loyalty_points || 0), 0),
    lifetime_value: Math.round(all.reduce((s, c) => s + Number(c.total_spent || 0), 0) * 100) / 100,
    repeat_customers: all.filter((c) => Number(c.total_orders) > 1).length,
    active_today: all.filter((c) => store.datePart(c.last_order_at) === today).length,
  };
  const top = [...all].sort((a, b) => Number(b.total_spent) - Number(a.total_spent)).slice(0, 5);
  res.json({ ...totals, top });
}));

/** GET /api/customers/feedback — all reviews with order context. */
router.get('/feedback', requireAuth, ah(async (_req, res) => {
  const [feedback, tables, orders, customers] = await Promise.all([
    store.list('feedback'), store.list('tables'), store.list('orders'), store.list('customers'),
  ]);
  const byId = (rows) => new Map(rows.map((r) => [Number(r.id), r]));
  const tableById = byId(tables), orderById = byId(orders), custById = byId(customers);
  const rows = feedback
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, 200)
    .map((f) => {
      const t = f.table_id != null ? tableById.get(Number(f.table_id)) : null;
      const o = f.order_id != null ? orderById.get(Number(f.order_id)) : null;
      const c = f.customer_id != null ? custById.get(Number(f.customer_id)) : null;
      return {
        ...f,
        table_number: t ? t.table_number : null,
        order_number: o ? o.order_number : null,
        customer_name: c ? c.name : null,
      };
    });
  const avg = {
    avg_rating: feedback.length ? Math.round((feedback.reduce((s, f) => s + Number(f.rating), 0) / feedback.length) * 100) / 100 : null,
    count: feedback.length,
  };
  res.json({ average: avg, reviews: rows });
}));

/** POST /api/customers — create a customer manually. */
router.post('/', requireAuth, requireRole(...MANAGER, 'cashier'), ah(async (req, res) => {
  const { name, phone, email } = req.body || {};
  const phoneNorm = phone ? normalizePhone(phone) : null;
  if (!phoneNorm && !name) return res.status(400).json({ error: 'Name or phone is required' });
  if (phoneNorm) {
    const clash = await store.findOneWhere('customers', 'phone', phoneNorm);
    if (clash) return res.status(409).json({ error: 'A customer with this phone already exists' });
  }
  const customerId = await store.reserveIds('customers', 1);
  if (phoneNorm && !await unique.claim('customer_phone', phoneNorm, customerId)) {
    return res.status(409).json({ error: 'A customer with this phone already exists' });
  }
  let customer;
  try {
    customer = await store.setWithId('customers', customerId, {
      name: name || null, phone: phoneNorm, email: email || null,
      loyalty_points: 0, total_orders: 0, total_spent: 0,
      created_at: store.nowISO(), last_order_at: null,
    });
  } catch (e) {
    if (phoneNorm) await unique.release('customer_phone', phoneNorm, customerId);
    throw e;
  }
  await audit(req, 'customer_create', name || phone);
  res.status(201).json(customer);
}));

/** GET /api/customers/:id — profile + order history + feedback. */
router.get('/:id', requireAuth, requireRole(...MANAGER, 'cashier'), ah(async (req, res) => {
  const c = await store.getById('customers', req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const [custOrders, feedbackAll, tables] = await Promise.all([
    store.findWhere('orders', 'customer_id', Number(c.id)),
    store.findWhere('feedback', 'customer_id', Number(c.id)),
    store.list('tables'),
  ]);
  const tableById = new Map(tables.map((t) => [Number(t.id), t]));
  const recentOrders = custOrders.sort((a, b) => Number(b.id) - Number(a.id)).slice(0, 100);
  // Bills for just these orders (array-contains), not every bill ever.
  const billLists = await Promise.all(recentOrders.map((o) => store.findArrayContains('bills', 'orderIds', Number(o.id))));
  const billForOrder = new Map(recentOrders.map((o, i) => {
    const arr = billLists[i];
    return [Number(o.id), arr.length ? arr[arr.length - 1] : null];
  }));
  const orders = recentOrders
    .map((o) => {
      const t = o.table_id != null ? tableById.get(Number(o.table_id)) : null;
      const b = billForOrder.get(Number(o.id));
      return {
        ...o,
        table_number: t ? t.table_number : null,
        bill_number: b ? b.bill_number : null,
        bill_status: b ? b.status : null,
      };
    });
  const feedback = feedbackAll.sort((a, b) => Number(b.id) - Number(a.id));
  const coupons = await store.list('coupons');
  const available = coupons.find((x) => x.is_active && Number(x.min_order) <= Number(c.total_spent || 0));
  res.json({ customer: c, orders, feedback, available_coupons: available ? [available] : [] });
}));

/** PUT /api/customers/:id */
router.put('/:id', requireAuth, requireRole(...MANAGER, 'cashier'), ah(async (req, res) => {
  const c = await store.getById('customers', req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const { name, phone, email } = req.body || {};
  // Normalised-to-normalised comparison: a formatting-only edit
  // ('+91 …' -> '98…') is not a change of number, and must not
  // claim-then-release the very same claim key.
  const oldPhone = c.phone ? normalizePhone(c.phone) : null;
  const newPhone = phone !== undefined ? normalizePhone(phone) : oldPhone;
  const phoneChanged = newPhone !== oldPhone;
  if (newPhone && phoneChanged) {
    const clash = await store.findOneWhere('customers', 'phone', newPhone);
    if (clash && Number(clash.id) !== Number(c.id)) return res.status(409).json({ error: 'Phone already in use' });
    if (!await unique.claim('customer_phone', newPhone, c.id)) {
      return res.status(409).json({ error: 'Phone already in use' });
    }
  }
  let updated;
  try {
    updated = await store.update('customers', c.id, {
      name: name !== undefined ? name : c.name,
      phone: newPhone,
      email: email !== undefined ? email : c.email,
    });
  } catch (e) {
    if (newPhone && phoneChanged) await unique.release('customer_phone', newPhone, c.id);
    throw e;
  }
  if (phoneChanged && oldPhone) await unique.release('customer_phone', oldPhone, c.id);
  await audit(req, 'customer_update', c.phone || c.name);
  res.json(updated);
}));

/** POST /api/customers/:id/points — adjust loyalty points (manual award/penalty). */
router.post('/:id/points', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const c = await store.getById('customers', req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const delta = Number(req.body.points);
  if (!Number.isInteger(delta) || delta === 0) return res.status(400).json({ error: 'Enter a non-zero whole number of points' });
  // Transactional read-modify-write (like the loyalty credit in billing
  // finalisation): concurrent adjustments must not lose each other's
  // updates.
  let newPts = null;
  await store.db.runTransaction(async (tx) => {
    const custRef = store.ref('customers', c.id);
    const snap = await tx.get(custRef);
    if (!snap.exists) return;
    const cur = snap.data() || {};
    newPts = Math.max(0, Number(cur.loyalty_points || 0) + delta);
    tx.update(custRef, { loyalty_points: newPts });
  });
  if (newPts === null) return res.status(404).json({ error: 'Customer not found' });
  const updated = { ...c, loyalty_points: newPts };
  await audit(req, 'loyalty_adjust', `${c.phone || c.name}: ${delta > 0 ? '+' : ''}${delta}`);
  if (delta > 0) await notify('loyalty', 'Loyalty points awarded', `${c.name || c.phone} +${delta} points`, { customer_id: c.id });
  res.json(updated);
}));

/** DELETE /api/customers/:id — soft: anonymize if they have order history. */
router.delete('/:id', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const c = await store.getById('customers', req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const orders = await store.findWhere('orders', 'customer_id', Number(c.id));
  if (orders.length > 0) {
    await store.update('customers', c.id, { name: null, phone: null, email: null, loyalty_points: 0 }, { readBack: false });
    if (c.phone) await unique.release('customer_phone', normalizePhone(c.phone), c.id);
    await audit(req, 'customer_anonymize', `#${c.id}`);
    return res.json({ message: 'Customer anonymized (order history preserved)' });
  }
  await store.remove('customers', c.id);
  if (c.phone) await unique.release('customer_phone', normalizePhone(c.phone), c.id);
  await audit(req, 'customer_delete', `#${c.id}`);
  res.json({ message: 'Customer removed' });
}));

/* ------------------------------- Coupons ------------------------------- */

function couponFlags(c) {
  const expired = c.expires_at && store.datePart(c.expires_at) < store.todayISO() ? 1 : 0;
  const exhausted = Number(c.used_count) >= Number(c.max_uses) ? 1 : 0;
  return { ...c, expired, exhausted };
}

/** GET /api/coupons */
couponsRouter.get('/', requireAuth, requireRole(...MANAGER, 'cashier'), ah(async (_req, res) => {
  const rows = (await store.list('coupons'))
    .filter((c) => !String(c.code).startsWith('MANUAL-'))
    .sort((a, b) => Number(b.id) - Number(a.id))
    .map(couponFlags);
  res.json(rows);
}));

/** POST /api/coupons */
couponsRouter.post('/', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const { code, type, value, min_order, max_uses, expires_at, is_active } = req.body || {};
  if (!code || !String(code).trim()) return res.status(400).json({ error: 'Coupon code is required' });
  if (!['percent', 'flat'].includes(type)) return res.status(400).json({ error: 'Type must be percent or flat' });
  const v = Number(value);
  if (!Number.isFinite(v) || v <= 0) return res.status(400).json({ error: 'Value must be greater than 0' });
  if (type === 'percent' && v > 100) return res.status(400).json({ error: 'Percent cannot exceed 100' });
  const codeNorm = String(code).trim().toUpperCase();
  const clash = await store.findOneWhere('coupons', 'code', codeNorm);
  if (clash) return res.status(409).json({ error: 'This coupon code already exists' });
  const couponId = await store.reserveIds('coupons', 1);
  if (!await unique.claim('coupon_code', codeNorm, couponId)) {
    return res.status(409).json({ error: 'This coupon code already exists' });
  }
  let coupon;
  try {
    coupon = await store.setWithId('coupons', couponId, {
      code: codeNorm, type, value: v,
      min_order: Number(min_order) || 0,
      max_uses: Number(max_uses) || 100,
      used_count: 0,
      expires_at: expires_at || null,
      is_active: is_active === false ? 0 : 1,
      created_at: store.nowISO(),
    });
  } catch (e) {
    await unique.release('coupon_code', codeNorm, couponId);
    throw e;
  }
  await audit(req, 'coupon_create', code);
  res.status(201).json(coupon);
}));

/** PUT /api/coupons/:id */
couponsRouter.put('/:id', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const c = await store.getById('coupons', req.params.id);
  if (!c) return res.status(404).json({ error: 'Coupon not found' });
  const { code, type, value, min_order, max_uses, expires_at, is_active } = req.body || {};
  const codeNorm = code !== undefined ? String(code).trim().toUpperCase() : c.code;
  // Normalised comparison (a legacy mixed-case stored code is not a change).
  const codeChanged = codeNorm !== String(c.code || '').trim().toUpperCase();
  if (codeChanged) {
    const clash = await store.findOneWhere('coupons', 'code', codeNorm);
    if (clash && Number(clash.id) !== Number(c.id)) return res.status(409).json({ error: 'Coupon code already exists' });
    if (!await unique.claim('coupon_code', codeNorm, c.id)) return res.status(409).json({ error: 'Coupon code already exists' });
  }
  let updated;
  try {
    updated = await store.update('coupons', c.id, {
      code: codeNorm,
      type: type !== undefined ? type : c.type,
      value: value !== undefined ? Number(value) : c.value,
      min_order: min_order !== undefined ? Number(min_order) : c.min_order,
      max_uses: max_uses !== undefined ? Number(max_uses) : c.max_uses,
      expires_at: expires_at !== undefined ? expires_at : c.expires_at,
      is_active: is_active !== undefined ? (is_active ? 1 : 0) : c.is_active,
    });
  } catch (e) {
    if (codeChanged) await unique.release('coupon_code', codeNorm, c.id);
    throw e;
  }
  if (codeChanged) await unique.release('coupon_code', c.code, c.id);
  await audit(req, 'coupon_update', c.code);
  res.json(updated);
}));

/** DELETE /api/coupons/:id */
couponsRouter.delete('/:id', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const c = await store.getById('coupons', req.params.id);
  if (!c) return res.status(404).json({ error: 'Coupon not found' });
  await store.remove('coupons', c.id);
  await unique.release('coupon_code', c.code, c.id);
  await audit(req, 'coupon_delete', c.code);
  res.json({ message: 'Coupon deleted' });
}));

/** POST /api/coupons/validate — check a code against a subtotal (cashier at billing). */
couponsRouter.post('/validate', requireAuth, requireRole(...MANAGER, 'cashier'), ah(async (req, res) => {
  const { code, subtotal } = req.body || {};
  const all = await store.list('coupons');
  const c = all.find((x) => String(x.code).toUpperCase() === String(code || '').trim().toUpperCase() && x.is_active);
  if (!c) return res.status(404).json({ error: 'Invalid coupon code' });
  if (c.expires_at && new Date(c.expires_at) < new Date()) return res.status(400).json({ error: 'This coupon has expired' });
  if (Number(c.used_count) >= Number(c.max_uses)) return res.status(400).json({ error: 'Coupon usage limit reached' });
  if (Number(subtotal || 0) < Number(c.min_order)) return res.status(400).json({ error: `Minimum order of ₹${c.min_order} required` });
  const discount = c.type === 'percent' ? Math.round(Number(subtotal) * Number(c.value)) / 100 : Math.min(Number(c.value), Number(subtotal));
  res.json({ valid: true, coupon: c, discount: Math.round(discount * 100) / 100 });
}));

module.exports = router;
module.exports.couponsRouter = couponsRouter;
