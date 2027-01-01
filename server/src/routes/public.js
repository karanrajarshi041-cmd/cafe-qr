/**
 * Public customer API — everything accessed via a table's secret QR token.
 * The token is required for every call, which prevents unauthorized table identification.
 */
const express = require('express');
const rateLimit = require('express-rate-limit');
const store = require('../store');
const unique = require('../unique');
const { notify, broadcastOrder, getOpenSession, findOpenSession, refreshTableStatus, getSettings, happyHourActive, money, getIO } = require('../util');

const router = express.Router();
const ah = store.ah;

const TABLE_TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;

async function resolveTable(token) {
  if (!token || !TABLE_TOKEN_RE.test(String(token))) return null;
  const table = await store.findOneWhere('tables', 'token', String(token));
  if (!table || !table.is_active) return null;
  return table;
}

/**
 * Categories + dishes are identical for every table and change only when
 * staff edit the menu, so cache them in memory for 60s (menu mutations
 * call invalidateMenuCache()). Table, session and session orders are
 * still fetched fresh per request, and token validation is never cached.
 */
let menuBaseCache = { at: 0, value: null, promise: null };
function invalidateMenuCache() { menuBaseCache = { at: 0, value: null, promise: null }; }
async function loadMenuBase() {
  if (menuBaseCache.value && Date.now() - menuBaseCache.at < 60000) return menuBaseCache.value;
  if (menuBaseCache.promise) return menuBaseCache.promise;
  const p = (async () => {
    const [categoriesAll, dishesAll] = await Promise.all([store.list('categories'), store.list('dishes')]);
    const data = { categoriesAll, dishesAll };
    menuBaseCache = { at: Date.now(), value: data, promise: null };
    return data;
  })();
  menuBaseCache.promise = p;
  try {
    return await p;
  } catch (e) {
    if (menuBaseCache.promise === p) menuBaseCache.promise = null;
    throw e;
  }
}

function serializeDish(d, { happyHourPercent = 0, categoryName = null } = {}) {
  const price = Number(d.price);
  const hasDiscount = d.discount_price != null && Number(d.discount_price) > 0 && Number(d.discount_price) < price;
  let final = hasDiscount ? Number(d.discount_price) : price;
  if (happyHourPercent > 0) final = money(final * (1 - happyHourPercent / 100));
  return {
    id: d.id, dish_name: d.dish_name, dish_image: d.dish_image, description: d.description,
    category_id: d.category_id, category_name: d.category_name ?? categoryName,
    price, discount_price: d.discount_price, final_price: final, offer_price: hasDiscount || happyHourPercent > 0,
    food_type: d.food_type, preparation_time: d.preparation_time, availability_status: d.availability_status,
    addons: store.parseArray(d.addons), sizes: store.parseArray(d.sizes),
    calories: d.calories, spicy_level: d.spicy_level, is_bestseller: d.is_bestseller,
    rating: d.rating,
  };
}

/** GET /api/public/branding — non-sensitive cafe identity for the SPA shell (page title). */
router.get('/branding', ah(async (_req, res) => {
  const settings = await getSettings();
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ cafe_name: settings.cafe_name || 'Cafe', tagline: settings.tagline || '' });
}));

/** GET /api/public/menu/:token — full digital menu payload for a table. */
router.get('/menu/:token', ah(async (req, res) => {
  const table = await resolveTable(req.params.token);
  if (!table) return res.status(404).json({ error: 'Invalid or inactive table QR code. Please ask the waiter for assistance.' });
  const settings = await getSettings();
  const hh = happyHourActive(settings);
  const happyHourPercent = hh ? Number(settings.happy_hour_percent) || 0 : 0;

  const { categoriesAll, dishesAll } = await loadMenuBase();
  const catById = new Map(categoriesAll.map((c) => [Number(c.id), c]));
  const nowTime = new Date().toTimeString().slice(0, 5); // local HH:MM, as before

  const dishes = dishesAll
    .filter((d) => !d.deleted_at && d.availability_status !== 'hidden')
    .filter((d) => d.category_id == null || (catById.get(Number(d.category_id)) && catById.get(Number(d.category_id)).is_active))
    .filter((d) => !d.available_from || nowTime >= d.available_from)
    .filter((d) => !d.available_until || nowTime <= d.available_until)
    .sort((a, b) => (Number(b.is_bestseller) - Number(a.is_bestseller)) || (Number(a.id) - Number(b.id)));

  const usedCatIds = new Set(dishes.map((d) => d.category_id).filter((v) => v != null));
  const categories = categoriesAll
    .filter((c) => c.is_active && usedCatIds.has(Number(c.id)))
    .sort((a, b) => (Number(a.sort_order) - Number(b.sort_order)) || (Number(a.id) - Number(b.id)));

  const session = await findOpenSession(table.id);
  let orders = [];
  if (session) {
    const sessionOrders = await store.findWhere('orders', 'session_id', Number(session.id));
    orders = sessionOrders.sort((a, b) => Number(a.id) - Number(b.id));
  }

  res.json({
    table: { id: table.id, table_number: table.table_number, seats: table.seats, area: table.area, status: table.status },
    cafe: {
      name: settings.cafe_name, tagline: settings.tagline, logo: settings.logo,
      address: settings.address, phone: settings.phone, primary_color: settings.primary_color,
      accent_color: settings.accent_color, currency: settings.currency,
      gst_enabled: !!settings.gst_enabled, gst_percent: settings.gst_percent,
      service_charge_enabled: !!settings.service_charge_enabled, service_charge_percent: settings.service_charge_percent,
      whatsapp_enabled: !!settings.whatsapp_enabled, whatsapp_number: settings.whatsapp_number,
    },
    happy_hour: { active: hh, percent: happyHourPercent, start: settings.happy_hour_start, end: settings.happy_hour_end },
    categories,
    dishes: dishes.map((d) => serializeDish(d, {
      happyHourPercent,
      categoryName: d.category_id != null && catById.get(Number(d.category_id)) ? catById.get(Number(d.category_id)).name : null,
    })),
    orders,
    session_id: session ? session.id : null,
  });
}));

/**
 * Throttle order placement per client IP. Customers in one cafe often share a
 * single Wi-Fi public IP, so the default is deliberately generous; it only has
 * to stop scripted floods. Tune with PUBLIC_ORDER_RATE_LIMIT (orders per
 * window per IP) and PUBLIC_ORDER_RATE_WINDOW_MIN (window in minutes).
 * Only POST is limited, so order-status polling (GET /orders/:token) is not.
 */
const orderLimiter = rateLimit({
  windowMs: (Number(process.env.PUBLIC_ORDER_RATE_WINDOW_MIN) || 10) * 60 * 1000,
  limit: Number(process.env.PUBLIC_ORDER_RATE_LIMIT) || 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many orders placed from this network. Please wait a few minutes and try again, or ask the waiter for help.' },
});

/** POST /api/public/orders — place an order from the table. */
router.post('/orders', orderLimiter, ah(async (req, res) => {
  const { token, items, customer, type = 'dine_in', notes } = req.body || {};
  const table = await resolveTable(token);
  if (!table) return res.status(404).json({ error: 'Invalid table session' });
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Your cart is empty' });

  const settings = await getSettings();
  const hh = happyHourActive(settings);
  const happyHourPercent = hh ? Number(settings.happy_hour_percent) || 0 : 0;
  const nowTime = new Date().toTimeString().slice(0, 5);

  // Fetch each distinct dish once per cart instead of doing one Firestore
  // round trip per cart line. Validation order and response shape stay the same.
  const dishIds = [...new Set(items.map((line) => Number(line.dish_id)).filter(Number.isFinite))];
  const dishDocs = await store.getMany('dishes', dishIds);
  const dishById = new Map(dishDocs.map((dish) => [Number(dish.id), dish]));

  const resolved = [];
  let subtotal = 0;
  for (const line of items) {
    const dish = dishById.get(Number(line.dish_id));
    if (!dish || dish.deleted_at) return res.status(400).json({ error: 'An item in your cart is no longer available' });
    if (dish.availability_status === 'hidden') return res.status(400).json({ error: `"${dish.dish_name}" is not on the menu` });
    if (dish.availability_status !== 'available') {
      const msg = dish.availability_status === 'sold_out' ? 'is sold out right now' : 'is temporarily unavailable';
      return res.status(409).json({ error: `"${dish.dish_name}" ${msg}` });
    }
    if (dish.available_from && nowTime < dish.available_from)
      return res.status(409).json({ error: `"${dish.dish_name}" is not available yet` });
    if (dish.available_until && nowTime > dish.available_until)
      return res.status(409).json({ error: `"${dish.dish_name}" is no longer available today` });

    const qty = Math.max(1, Math.min(50, Number(line.qty) || 1));
    let addons = [];
    try { addons = Array.isArray(line.addons) ? line.addons : JSON.parse(line.addons || '[]'); } catch { addons = []; }
    const dishAddons = store.parseArray(dish.addons).filter((x) => x && x.name);
    let addonTotal = 0;
    const cleanAddons = [];
    for (const a of addons) {
      const name = typeof a === 'string' ? a : a && a.name;
      if (!name) continue;
      // Prices are ALWAYS taken from the menu, never from the request body.
      // Trusting the client let a customer post `price: -50` (a discount) or
      // invent a cheaper add-on the cafe does not sell.
      const known = dishAddons.find((x) => String(x.name) === String(name));
      if (!known) continue;
      const price = Math.max(0, money(Number(known.price) || 0));
      cleanAddons.push({ name: known.name, price });
      addonTotal = money(addonTotal + price);
    }
    let size = line.size ? String(line.size) : null;
    let sizeDelta = 0;
    if (size) {
      const known = store.parseArray(dish.sizes).find((s) => s.name === size);
      if (known) sizeDelta = Number(known.price_delta) || 0;
      else size = null;
    }
    const base = dish.discount_price != null && Number(dish.discount_price) > 0 && Number(dish.discount_price) < Number(dish.price)
      ? Number(dish.discount_price) : Number(dish.price);
    const unit = money(base + sizeDelta);
    const lineTotal = money((unit + money(addonTotal)) * qty);
    subtotal = money(subtotal + lineTotal);
    resolved.push({ dish, qty, unit, lineTotal, addons: cleanAddons, size, notes: String(line.notes || '').slice(0, 300) });
  }

  let discount = 0;
  if (happyHourPercent > 0) discount = money(subtotal * happyHourPercent / 100);
  const taxable = money(subtotal - discount);
  const tax = settings.gst_enabled ? money(taxable * Number(settings.gst_percent) / 100) : 0;
  const service_charge = settings.service_charge_enabled ? money(taxable * Number(settings.service_charge_percent) / 100) : 0;
  const total = money(taxable + tax + service_charge);

  // Upsert optional customer profile
  let customerId = null;
  const phone = customer && customer.phone ? String(customer.phone).replace(/\D/g, '').slice(-10) : null;
  if (phone && phone.length === 10) {
    let c = await store.findOneWhere('customers', 'phone', phone);
    if (!c) {
      // Two guests (or the same guest double-tapping "order") used to create
      // two customer rows with one phone number. Claim the number first: the
      // loser of the race picks up the winner's profile.
      const customerRowId = await store.reserveIds('customers', 1);
      if (await unique.claim('customer_phone', phone, customerRowId)) {
        c = await store.setWithId('customers', customerRowId, {
          name: customer.name ? String(customer.name).slice(0, 80) : null,
          phone, email: null,
          loyalty_points: 0, total_orders: 0, total_spent: 0,
          created_at: store.nowISO(), last_order_at: null,
        });
      } else {
        c = await store.findOneWhere('customers', 'phone', phone);
      }
    }
    if (c && customer && customer.name && !c.name) {
      c = await store.update('customers', c.id, { name: String(customer.name).slice(0, 80) });
    }
    customerId = c ? c.id : null;
  }

  const session = await getOpenSession(table.id);
  const orderNumber = await store.nextNumber('order', 'ORD');
  const firstItemId = await store.reserveIds('order_items', resolved.length);

  const order = await store.add('orders', {
    order_number: orderNumber,
    table_id: table.id,
    session_id: session.id,
    branch_id: null,
    type,
    status: 'new',
    customer_id: customerId,
    customer_name: customer && customer.name ? String(customer.name).slice(0, 80) : null,
    customer_phone: phone,
    waiter_id: null,
    subtotal, discount, tax, service_charge, total,
    happy_hour_applied: happyHourPercent > 0 ? 1 : 0,
    notes: notes ? String(notes).slice(0, 500) : null,
    cancelled_reason: null,
    created_at: store.nowISO(),
    updated_at: store.nowISO(),
    items: resolved.map((r, idx) => ({
      id: firstItemId + idx,
      dish_id: r.dish.id,
      dish_name: r.dish.dish_name,
      dish_image: r.dish.dish_image,
      food_type: r.dish.food_type,
      unit_price: r.unit,
      qty: r.qty,
      total: r.lineTotal,
      notes: r.notes || null,
      addons: r.addons,
      size: r.size,
    })),
  });

  const full = { ...order, table_number: table.table_number };
  await notify('new_order', `New order ${orderNumber} · Table ${table.table_number}`,
    `${order.items.map((i) => `${i.dish_name} ×${i.qty}`).join(', ')} — ${settings.currency === 'INR' ? '₹' : ''}${total.toFixed(2)}`,
    { order_id: order.id, table_id: table.id });
  await broadcastOrder({ id: order.id });
  await refreshTableStatus(table.id);

  res.status(201).json({ message: 'Order placed successfully', order: full });
}));

/** GET /api/public/orders/:token — live status of the table's current session orders. */
router.get('/orders/:token', ah(async (req, res) => {
  const table = await resolveTable(req.params.token);
  if (!table) return res.status(404).json({ error: 'Invalid table session' });
  const session = await findOpenSession(table.id);
  let orders = [];
  if (session) {
    const rows = await store.findWhere('orders', 'session_id', Number(session.id));
    orders = rows.sort((a, b) => Number(b.id) - Number(a.id));
  }
  res.json({ orders, session_id: session ? session.id : null });
}));

/** POST /api/public/requests — request waiter assistance or the bill. */
router.post('/requests', ah(async (req, res) => {
  const { token, type, message } = req.body || {};
  const table = await resolveTable(token);
  if (!table) return res.status(404).json({ error: 'Invalid table session' });
  if (!['waiter', 'bill'].includes(type)) return res.status(400).json({ error: 'Unknown request type' });
  const session = await findOpenSession(table.id);
  if (!session) return res.status(400).json({ error: 'No active session for this table. Place an order first.' });

  const title = type === 'waiter' ? `Waiter requested · Table ${table.table_number}` : `Bill requested · Table ${table.table_number}`;
  const body = message ? String(message).slice(0, 300) : (type === 'waiter' ? 'Customer needs assistance' : 'Customer is ready to pay');
  const n = await notify(type === 'waiter' ? 'waiter_request' : 'bill_request', title, body, { table_id: table.id, session_id: session.id });
  const io = getIO();
  if (io) io.to('staff').emit('table:request', { type, table_id: table.id, table_number: table.table_number, message: body, notification: n });
  res.json({ message: type === 'waiter' ? 'The waiter has been notified' : 'Bill request sent to the cashier' });
}));

/** POST /api/public/feedback — rate an order from the table session. */
router.post('/feedback', ah(async (req, res) => {
  const { token, order_id, rating, comment } = req.body || {};
  const table = await resolveTable(token);
  if (!table) return res.status(404).json({ error: 'Invalid table session' });
  const r = Number(rating);
  if (!Number.isInteger(r) || r < 1 || r > 5) return res.status(400).json({ error: 'Rating must be between 1 and 5' });
  const order = await store.getById('orders', Number(order_id));
  if (!order || Number(order.table_id) !== Number(table.id)) return res.status(404).json({ error: 'Order not found' });
  await store.add('feedback', {
    order_id: order.id,
    bill_id: null,
    customer_id: order.customer_id || null,
    table_id: table.id,
    rating: r,
    comment: comment ? String(comment).slice(0, 500) : null,
    created_at: store.nowISO(),
  });
  await notify('feedback', `New ${r}★ review · Table ${table.table_number}`,
    comment ? String(comment).slice(0, 200) : 'No comment left', { order_id: order.id, rating: r });
  res.json({ message: 'Thank you for your feedback!' });
}));

module.exports = router;
module.exports.invalidateMenuCache = invalidateMenuCache;
