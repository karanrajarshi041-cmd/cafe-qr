/**
 * Public customer API — everything accessed via a table's secret QR token.
 * The token is required for every call, which prevents unauthorized table identification.
 */
const express = require('express');
const db = require('../db');
const { notify, broadcastOrder, getOpenSession, refreshTableStatus, getSettings, happyHourActive, money } = require('../util');

const router = express.Router();

const TABLE_TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;

function resolveTable(token) {
  if (!token || !TABLE_TOKEN_RE.test(String(token))) return null;
  return db.prepare('SELECT * FROM tables WHERE token = ? AND is_active = 1').get(String(token));
}

function serializeDish(d, { happyHourPercent = 0 } = {}) {
  let price = Number(d.price);
  const hasDiscount = d.discount_price != null && Number(d.discount_price) > 0 && Number(d.discount_price) < price;
  let final = hasDiscount ? Number(d.discount_price) : price;
  if (happyHourPercent > 0) final = money(final * (1 - happyHourPercent / 100));
  let addons = [], sizes = [];
  try { addons = JSON.parse(d.addons || '[]'); } catch {}
  try { sizes = JSON.parse(d.sizes || '[]'); } catch {}
  return {
    id: d.id, dish_name: d.dish_name, dish_image: d.dish_image, description: d.description,
    category_id: d.category_id, category_name: d.category_name,
    price, discount_price: d.discount_price, final_price: final, offer_price: hasDiscount || happyHourPercent > 0,
    food_type: d.food_type, preparation_time: d.preparation_time, availability_status: d.availability_status,
    addons, sizes, calories: d.calories, spicy_level: d.spicy_level, is_bestseller: d.is_bestseller,
    rating: d.rating,
  };
}

function orderWithItems(order) {
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
  return { ...order, items };
}

/** GET /api/public/menu/:token — full digital menu payload for a table. */
router.get('/menu/:token', (req, res) => {
  const table = resolveTable(req.params.token);
  if (!table) return res.status(404).json({ error: 'Invalid or inactive table QR code. Please ask the waiter for assistance.' });
  const settings = getSettings();
  const hh = happyHourActive(settings);
  const happyHourPercent = hh ? Number(settings.happy_hour_percent) || 0 : 0;

  const categories = db.prepare(`
    SELECT c.* FROM categories c
    WHERE c.is_active = 1 AND EXISTS (
      SELECT 1 FROM dishes d WHERE d.category_id = c.id AND d.deleted_at IS NULL AND d.availability_status <> 'hidden')
    ORDER BY c.sort_order, c.id`).all();

  const dishes = db.prepare(`
    SELECT d.*, c.name AS category_name FROM dishes d
    LEFT JOIN categories c ON c.id = d.category_id
    WHERE d.deleted_at IS NULL AND d.availability_status <> 'hidden'
      AND (d.category_id IS NULL OR c.is_active = 1)
      AND (d.available_from IS NULL OR time('now', 'localtime') >= d.available_from)
      AND (d.available_until IS NULL OR time('now', 'localtime') <= d.available_until)
    ORDER BY d.is_bestseller DESC, d.id`).all();

  const session = db.prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(table.id);
  const orders = session
    ? db.prepare('SELECT * FROM orders WHERE session_id = ? ORDER BY id').all(session.id).map(orderWithItems)
    : [];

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
    dishes: dishes.map(d => serializeDish(d, { happyHourPercent })),
    orders,
    session_id: session ? session.id : null,
  });
});

/** POST /api/public/orders — place an order from the table. */
router.post('/orders', (req, res) => {
  const { token, items, customer, type = 'dine_in', notes } = req.body || {};
  const table = resolveTable(token);
  if (!table) return res.status(404).json({ error: 'Invalid table session' });
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Your cart is empty' });

  const settings = getSettings();
  const hh = happyHourActive(settings);
  const happyHourPercent = hh ? Number(settings.happy_hour_percent) || 0 : 0;

  const resolved = [];
  let subtotal = 0;
  for (const line of items) {
    const dish = db.prepare('SELECT * FROM dishes WHERE id = ? AND deleted_at IS NULL').get(Number(line.dish_id));
    if (!dish) return res.status(400).json({ error: 'An item in your cart is no longer available' });
    if (dish.availability_status === 'hidden') return res.status(400).json({ error: `"${dish.dish_name}" is not on the menu` });
    if (dish.availability_status !== 'available') {
      const msg = dish.availability_status === 'sold_out' ? 'is sold out right now' : 'is temporarily unavailable';
      return res.status(409).json({ error: `"${dish.dish_name}" ${msg}` });
    }
    if (dish.available_from && new Date().toTimeString().slice(0, 5) < dish.available_from)
      return res.status(409).json({ error: `"${dish.dish_name}" is not available yet` });
    if (dish.available_until && new Date().toTimeString().slice(0, 5) > dish.available_until)
      return res.status(409).json({ error: `"${dish.dish_name}" is no longer available today` });

    const qty = Math.max(1, Math.min(50, Number(line.qty) || 1));
    let addons = [];
    try { addons = Array.isArray(line.addons) ? line.addons : JSON.parse(line.addons || '[]'); } catch {}
    let addonTotal = 0;
    const dishAddons = (() => { try { return JSON.parse(dish.addons || '[]'); } catch { return []; } })();
    const cleanAddons = [];
    for (const a of addons) {
      const name = typeof a === 'string' ? a : a && a.name;
      if (!name) continue;
      const known = dishAddons.find(x => x.name === name);
      cleanAddons.push({ name, price: known ? Number(known.price) : Number(a.price) || 0 });
      addonTotal += known ? Number(known.price) : Number(a.price) || 0;
    }
    let size = line.size ? String(line.size) : null;
    let sizeDelta = 0;
    if (size) {
      const sizes = (() => { try { return JSON.parse(dish.sizes || '[]'); } catch { return []; } })();
      const known = sizes.find(s => s.name === size);
      if (known) sizeDelta = Number(known.price_delta) || 0;
      else size = null;
    }
    const base = dish.discount_price != null && Number(dish.discount_price) > 0 && Number(dish.discount_price) < Number(dish.price)
      ? Number(dish.discount_price) : Number(dish.price);
    const unit = money(base + sizeDelta);
    const addonsMoney = money(addonTotal);
    const lineTotal = money((unit + addonsMoney) * qty);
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
    let c = db.prepare('SELECT * FROM customers WHERE phone = ?').get(phone);
    if (!c) {
      const info = db.prepare('INSERT INTO customers (name, phone) VALUES (?, ?)').run(customer.name ? String(customer.name).slice(0, 80) : null, phone);
      c = db.prepare('SELECT * FROM customers WHERE id = ?').get(info.lastInsertRowid);
    } else if (customer && customer.name && !c.name) {
      db.prepare('UPDATE customers SET name = ? WHERE id = ?').run(String(customer.name).slice(0, 80), c.id);
    }
    customerId = c.id;
  }

  const session = getOpenSession(table.id);
  const orderNumber = db.nextNumber('order', 'ORD');

  const tx = db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO orders (order_number, table_id, session_id, type, status, customer_id, customer_name, customer_phone,
        subtotal, discount, tax, service_charge, total, happy_hour_applied, notes)
      VALUES (?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(orderNumber, table.id, session.id, type, customerId,
        customer && customer.name ? String(customer.name).slice(0, 80) : null, phone,
        subtotal, discount, tax, service_charge, total, happyHourPercent > 0 ? 1 : 0,
        notes ? String(notes).slice(0, 500) : null);
    const orderId = info.lastInsertRowid;
    const ins = db.prepare(`
      INSERT INTO order_items (order_id, dish_id, dish_name, dish_image, food_type, unit_price, qty, total, notes, addons, size)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const r of resolved) {
      ins.run(orderId, r.dish.id, r.dish.dish_name, r.dish.dish_image, r.dish.food_type,
        r.unit, r.qty, r.lineTotal, r.notes || null, JSON.stringify(r.addons), r.size);
    }
    return orderId;
  });
  const orderId = tx();

  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  const full = { ...order, table_number: table.table_number, items: db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId) };

  notify('new_order', `New order ${orderNumber} · Table ${table.table_number}`,
    `${full.items.map(i => `${i.dish_name} ×${i.qty}`).join(', ')} — ${settings.currency === 'INR' ? '₹' : ''}${total.toFixed(2)}`,
    { order_id: orderId, table_id: table.id });
  broadcastOrder({ id: orderId });
  refreshTableStatus(table.id);

  res.status(201).json({ message: 'Order placed successfully', order: full });
});

/** GET /api/public/orders/:token — live status of the table's current session orders. */
router.get('/orders/:token', (req, res) => {
  const table = resolveTable(req.params.token);
  if (!table) return res.status(404).json({ error: 'Invalid table session' });
  const session = db.prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(table.id);
  const orders = session
    ? db.prepare('SELECT * FROM orders WHERE session_id = ? ORDER BY id DESC').all(session.id).map(orderWithItems)
    : [];
  res.json({ orders, session_id: session ? session.id : null });
});

/** POST /api/public/requests — request waiter assistance or the bill. */
router.post('/requests', (req, res) => {
  const { token, type, message } = req.body || {};
  const table = resolveTable(token);
  if (!table) return res.status(404).json({ error: 'Invalid table session' });
  if (!['waiter', 'bill'].includes(type)) return res.status(400).json({ error: 'Unknown request type' });
  const session = db.prepare("SELECT id FROM table_sessions WHERE table_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(table.id);
  if (!session) return res.status(400).json({ error: 'No active session for this table. Place an order first.' });

  const title = type === 'waiter' ? `Waiter requested · Table ${table.table_number}` : `Bill requested · Table ${table.table_number}`;
  const body = message ? String(message).slice(0, 300) : (type === 'waiter' ? 'Customer needs assistance' : 'Customer is ready to pay');
  const n = notify(type === 'waiter' ? 'waiter_request' : 'bill_request', title, body, { table_id: table.id, session_id: session.id });
  if (require('../util').getIO()) {
    require('../util').getIO().to('staff').emit('table:request', { type, table_id: table.id, table_number: table.table_number, message: body, notification: n });
  }
  res.json({ message: type === 'waiter' ? 'The waiter has been notified' : 'Bill request sent to the cashier' });
});

/** POST /api/public/feedback — rate an order from the table session. */
router.post('/feedback', (req, res) => {
  const { token, order_id, rating, comment } = req.body || {};
  const table = resolveTable(token);
  if (!table) return res.status(404).json({ error: 'Invalid table session' });
  const r = Number(rating);
  if (!Number.isInteger(r) || r < 1 || r > 5) return res.status(400).json({ error: 'Rating must be between 1 and 5' });
  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND table_id = ?').get(Number(order_id), table.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  db.prepare('INSERT INTO feedback (order_id, customer_id, table_id, rating, comment) VALUES (?, ?, ?, ?, ?)')
    .run(order.id, order.customer_id, table.id, r, comment ? String(comment).slice(0, 500) : null);
  notify('feedback', `New ${r}★ review · Table ${table.table_number}`,
    comment ? String(comment).slice(0, 200) : 'No comment left', { order_id: order.id, rating: r });
  res.json({ message: 'Thank you for your feedback!' });
});

module.exports = router;
