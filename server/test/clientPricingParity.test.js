/**
 * Parity test: the customer's cart math must quote exactly what the server
 * charges. The client prices every cart through client/src/lib/pricing.js;
 * this suite loads that same module and checks it line-for-line against
 * POST /api/public/orders (the source of truth) over HTTP, covering happy
 * hour, dish discounts, sizes and add-ons.
 *
 * Historical bug: the client cart built units from dish.final_price (already
 * happy-hour discounted) and subtracted the happy-hour percent again, so the
 * customer's quoted total was lower than the order the server created.
 *
 * Run: npm test        (node --test test/)
 */
'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-please-do-not-use-in-production';
process.env.PUBLIC_URL = 'http://localhost:3001';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

require('./stubFirebase'); // must come before ../src/*
const store = require('../src/store');
const { invalidateSettings } = require('../src/util');
const { server } = require('../src/index');

const TABLE_TOKEN = 'tbl-parity-table-01';
let baseUrl;

/* ------------------------------- helpers -------------------------------- */

async function api(method, url, { body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${url}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch (_) { /* not JSON */ }
  return { status: res.status, body: parsed };
}

/** Update settings and flush the 60s settings cache, like the admin routes do. */
async function applySettings(patch) {
  await store.update('settings', 1, patch);
  invalidateSettings();
}

/**
 * The client flow: load the menu, price the cart with the shared helper,
 * place the order, and compare every money field of the created order.
 * `items` are raw cart lines ({dish_id, qty, size, addons}); add-on entries
 * carry the menu price like the real cart does, unless tampered deliberately.
 */
async function assertParity(items, label) {
  const menuRes = await api('GET', `/api/public/menu/${TABLE_TOKEN}`);
  assert.equal(menuRes.status, 200);
  const menu = menuRes.body;

  const clientCart = items.map((l) => {
    const dish = menu.dishes.find((d) => d.id === Number(l.dish_id));
    assert.ok(dish, `${label}: dish ${l.dish_id} is on the menu`);
    return { ...l, dish };
  });

  const pricing = await import(pathToFileURL(path.join(__dirname, '..', '..', 'client', 'src', 'lib', 'pricing.js')));
  const quoted = pricing.cartTotals(clientCart, menu);

  const res = await api('POST', '/api/public/orders', { body: { token: TABLE_TOKEN, items, type: 'dine_in' } });
  assert.equal(res.status, 201, `${label}: order failed: ${JSON.stringify(res.body)}`);
  const order = res.body.order;

  assert.equal(quoted.subtotal, order.subtotal, `${label}: subtotal`);
  assert.equal(quoted.discount, order.discount, `${label}: happy-hour discount`);
  assert.equal(quoted.gst, order.tax, `${label}: gst`);
  assert.equal(quoted.service, order.service_charge, `${label}: service charge`);
  assert.equal(quoted.total, order.total, `${label}: grand total`);
  assert.equal(quoted.hhPercent > 0 ? 1 : 0, order.happy_hour_applied, `${label}: happy-hour flag`);
  return { quoted, order };
}

/* ------------------------------- seeding -------------------------------- */

test.before(async () => {
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  await store.setWithId('settings', 1, {
    cafe_name: 'Parity Cafe',
    currency: 'INR',
    gst_enabled: 0, gst_percent: 0,
    service_charge_enabled: 0, service_charge_percent: 0,
    loyalty_percent: 0,
    invoice_footer: '',
    // A window that always covers the test run, whatever wall-clock time it is.
    happy_hour_enabled: 1, happy_hour_start: '00:00', happy_hour_end: '23:59',
    happy_hour_percent: 15,
    updated_at: store.nowISO(),
  });

  await store.setWithId('tables', 1, {
    table_number: 'P1', seats: 2, area: 'Test', is_active: 1,
    status: 'available', token: TABLE_TOKEN, created_at: store.nowISO(),
  });
  await store.setWithId('categories', 1, {
    name: 'Coffee', slug: 'parity-coffee', is_active: 1, sort_order: 1, created_at: store.nowISO(),
  });
  await store.setWithId('dishes', 1, {
    dish_name: 'Latte', category_id: 1, price: 100, discount_price: null,
    food_type: 'veg', availability_status: 'available',
    addons: [{ name: 'Extra Shot', price: 20 }, { name: 'Soy Milk', price: 30 }],
    sizes: [{ name: 'Regular', price_delta: 0 }, { name: 'Large', price_delta: 40 }],
    created_at: store.nowISO(),
  });
  await store.setWithId('dishes', 2, {
    dish_name: 'Chai', category_id: 1, price: 45, discount_price: 35,
    food_type: 'veg', availability_status: 'available', addons: [], sizes: [],
    created_at: store.nowISO(),
  });
  await store.setWithId('dishes', 3, {
    dish_name: 'Odd Brew', category_id: 1, price: 99.99, discount_price: null,
    food_type: 'veg', availability_status: 'available',
    addons: [{ name: 'Cream', price: 4.55 }],
    sizes: [{ name: 'Jumbo', price_delta: 33.33 }],
    created_at: store.nowISO(),
  });
  await store.setEntityCounter('tables', 1);
  await store.setEntityCounter('categories', 1);
  await store.setEntityCounter('dishes', 3);
});

test.after(async () => {
  await new Promise((resolve) => { server.close(resolve); });
});

/* -------------------------------- tests --------------------------------- */

test('client cart math equals the order totals during happy hour (sizes + add-ons)', async () => {
  // Latte ×2, Large (+40) with an Extra Shot: unit 140, addons 20 → 320.
  // Happy hour 15% → discount 48, total 272. The pre-fix client would have
  // started from the already-discounted final_price (119) and cut 15% again.
  const { quoted, order } = await assertParity(
    [{ dish_id: 1, qty: 2, size: 'Large', addons: [{ name: 'Extra Shot', price: 20 }] }],
    'happy hour, size + addon',
  );
  assert.equal(quoted.subtotal, 320);
  assert.equal(order.discount, 48);
  assert.equal(order.total, 272);
  assert.equal(order.items[0].unit_price, 140);
});

test('client cart math equals the order totals for a dish discount under happy hour', async () => {
  // Chai sells at its discount_price 35; happy hour 15% cuts that base ONCE:
  // 3 × 35 = 105 → discount 15.75 → total 89.25.
  const { quoted, order } = await assertParity([{ dish_id: 2, qty: 3 }], 'dish discount + happy hour');
  assert.equal(quoted.subtotal, 105);
  assert.equal(order.discount, 15.75);
  assert.equal(order.total, 89.25);
  assert.equal(order.items[0].unit_price, 35, 'the order unit is the dish-discount base');
});

test('client cart math survives fractional money, unknown add-ons and tampered prices', async () => {
  // Odd Brew Jumbo (+33.33) with Cream: unit 133.32, addon 4.55 → 137.87;
  // Latte Soy Milk: 130; Latte Extra Shot (menu price 20): 120 →
  // subtotal 387.87; 15% → discount 58.1805 → 58.18 → total 329.69.
  const { quoted, order } = await assertParity([
    { dish_id: 3, qty: 1, size: 'Jumbo', addons: [{ name: 'Cream', price: 4.55 }] },
    { dish_id: 1, qty: 1, addons: [{ name: 'Soy Milk', price: 30 }] },
    // A stale line the menu no longer sells, plus a forged cheap price:
    // both client and server must ignore it / use the menu price.
    { dish_id: 1, qty: 1, addons: [{ name: 'Ghost Shot', price: 1 }, { name: 'Extra Shot', price: 1 }] },
  ], 'fractional + unknown + tampered');
  assert.equal(quoted.subtotal, 387.87);
  assert.equal(order.discount, 58.18);
  assert.equal(order.total, 329.69);
  assert.equal(order.items[2].addons.length, 1, 'unknown add-ons are dropped');
  assert.equal(order.items[2].addons[0].price, 20, 'add-on prices come from the menu');
});

test('client cart math equals the order totals with GST and service charge, no happy hour', async () => {
  await applySettings({ happy_hour_enabled: 0, gst_enabled: 1, gst_percent: 2.5, service_charge_enabled: 1, service_charge_percent: 5 });

  // Odd Brew Jumbo + Cream ×2: 2 × 137.87 = 275.74; Latte Large: 140 →
  // subtotal 415.74 → gst 10.3935 → 10.39; service 20.787 → 20.79 → total 446.91.
  const { quoted, order } = await assertParity([
    { dish_id: 3, qty: 2, size: 'Jumbo', addons: [{ name: 'Cream', price: 4.55 }] },
    { dish_id: 1, qty: 1, size: 'Large' },
  ], 'taxes on, happy hour off');
  assert.equal(quoted.discount, 0);
  assert.equal(order.subtotal, 415.74);
  assert.equal(order.tax, 10.39);
  assert.equal(order.service_charge, 20.79);
  assert.equal(order.total, 446.92);
});

test('client cart math equals the order totals with happy hour AND taxes together', async () => {
  await applySettings({ happy_hour_enabled: 1, happy_hour_percent: 12, gst_enabled: 1, gst_percent: 5, service_charge_enabled: 1, service_charge_percent: 5 });

  // Chai ×2 (2 × 35 = 70) + Latte Large with both add-ons (140 + 50 = 190):
  // subtotal 260 → discount 12% = 31.2 → taxable 228.8 → gst 5% 11.44,
  // service 5% 11.44 → total 251.68.
  const { quoted, order } = await assertParity([
    { dish_id: 2, qty: 2 },
    { dish_id: 1, qty: 1, size: 'Large', addons: [{ name: 'Extra Shot', price: 20 }, { name: 'Soy Milk', price: 30 }] },
  ], 'happy hour + taxes');
  assert.equal(quoted.subtotal, 260);
  assert.equal(order.discount, 31.2);
  assert.equal(order.tax, 11.44);
  assert.equal(order.service_charge, 11.44);
  assert.equal(order.total, 251.68);
});
