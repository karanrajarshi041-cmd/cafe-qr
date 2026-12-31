/**
 * End-to-end route tests against an in-memory Firestore.
 *
 * Every test here corresponds to a bug that was fixed in the billing,
 * ordering, table-QR and unique-constraint code paths:
 *
 *   1. add-on prices trusted from the client
 *   2. cancelled orders still charged
 *   3. already-paid orders billed again
 *   4. duplicate order_ids double-counted
 *   5. ₹0 bill that could never be paid / closed
 *   6. finalisation not atomic/idempotent (refund → re-pay)
 *   7. stock deducted twice / ledger drifting from the clamped quantity
 *   8. check-then-write races (sessions, bills, table numbers)
 *   9. hard-coded JWT fallback secret
 *  10. table QR tokens leaking to every staff role
 *
 * Run: npm test        (node --test test/)
 */
'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-please-do-not-use-in-production';
process.env.PUBLIC_URL = 'http://localhost:3001';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');

const fake = require('./stubFirebase'); // must come before ../src/*
const jwt = require('jsonwebtoken');
const store = require('../src/store');
const { server } = require('../src/index');

const SECRET = process.env.JWT_SECRET;
const tokens = {
  super: jwt.sign({ id: 1, role: 'super_admin', name: 'Root' }, SECRET, { expiresIn: '1h' }),
  manager: jwt.sign({ id: 2, role: 'manager', name: 'Manager' }, SECRET, { expiresIn: '1h' }),
  cashier: jwt.sign({ id: 3, role: 'cashier', name: 'Cashier' }, SECRET, { expiresIn: '1h' }),
  kitchen: jwt.sign({ id: 4, role: 'kitchen', name: 'Kitchen' }, SECRET, { expiresIn: '1h' }),
  waiter: jwt.sign({ id: 5, role: 'waiter', name: 'Waiter' }, SECRET, { expiresIn: '1h' }),
};

const TABLE_TOKEN = 'tbl-test-table-01';
let baseUrl;

/* ------------------------------- helpers -------------------------------- */

async function api(method, url, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${url}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch (_) { /* pdf / binary */ }
  return { status: res.status, body: parsed };
}

async function placeOrder(lines, customer) {
  const res = await api('POST', '/api/public/orders', {
    body: { token: TABLE_TOKEN, items: lines, customer, type: 'dine_in' },
  });
  assert.equal(res.status, 201, `order failed: ${JSON.stringify(res.body)}`);
  return res.body.order;
}

async function makeBill(orderIds, token = tokens.cashier) {
  return api('POST', '/api/bills', { token, body: { order_ids: orderIds } });
}

function docOf(collection, id) {
  return fake.db.collection(collection).doc(id).get().then((s) => s.data());
}

function docsOf(collection) {
  return fake.db.collection(collection).get().then((snap) => snap.docs.map((d) => d.data()));
}

/* -------------------------------- seeding -------------------------------- */

test.before(async () => {
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  await store.setWithId('settings', 1, {
    cafe_name: 'Test Cafe',
    currency: 'INR',
    // Tax/service off so the expected totals are easy to read.
    gst_enabled: 0, gst_percent: 0,
    service_charge_enabled: 0, service_charge_percent: 0,
    loyalty_percent: 10,
    invoice_footer: '',
    updated_at: store.nowISO(),
  });

  const users = [
    [1, 'Root', 'root@test.in', 'super_admin'],
    [2, 'Manager', 'manager@test.in', 'manager'],
    [3, 'Cashier', 'cashier@test.in', 'cashier'],
    [4, 'Kitchen', 'kitchen@test.in', 'kitchen'],
    [5, 'Waiter', 'waiter@test.in', 'waiter'],
  ];
  for (const [id, name, email, role] of users) {
    await store.setWithId('users', id, {
      name, email, role, is_active: 1, password_hash: null, created_at: store.nowISO(),
    });
  }

  await store.setWithId('tables', 1, {
    table_number: 'T1', seats: 4, area: 'Indoor', is_active: 1,
    status: 'available', token: TABLE_TOKEN, created_at: store.nowISO(),
  });
  await store.setWithId('categories', 1, {
    name: 'Coffee', slug: 'coffee', is_active: 1, sort_order: 1, created_at: store.nowISO(),
  });
  await store.setWithId('dishes', 1, {
    dish_name: 'Latte', category_id: 1, price: 100, discount_price: null,
    food_type: 'veg', availability_status: 'available',
    addons: [{ name: 'Extra Shot', price: 20 }], sizes: [], created_at: store.nowISO(),
  });
  await store.setWithId('dishes', 2, {
    dish_name: 'Ristretto', category_id: 1, price: 60, discount_price: null,
    food_type: 'veg', availability_status: 'available', addons: [], sizes: [],
    created_at: store.nowISO(),
  });
  await store.setWithId('ingredients', 1, {
    name: 'Coffee Beans', unit: 'kg', quantity: 5, min_quantity: 0.5, created_at: store.nowISO(),
  });
  await store.setWithId('recipes', 1, { dish_id: 1, ingredient_id: 1, quantity: 0.1 });
  await store.setWithId('ingredients', 2, {
    name: 'Single Dose', unit: 'kg', quantity: 0.05, min_quantity: 0.01, created_at: store.nowISO(),
  });
  await store.setWithId('recipes', 2, { dish_id: 2, ingredient_id: 2, quantity: 0.1 });

  // The documents above were seeded with explicit ids, so make sure the id
  // counters start after them — otherwise the first API-created table would
  // reuse id 1 and overwrite the seeded one.
  await store.setEntityCounter('users', 5);
  await store.setEntityCounter('tables', 1);
  await store.setEntityCounter('categories', 1);
  await store.setEntityCounter('dishes', 2);
  await store.setEntityCounter('ingredients', 2);
  await store.setEntityCounter('recipes', 2);
  await store.setEntityCounter('coupons', 1);
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

/* --------------------------------- tests --------------------------------- */

test('1. add-on prices come from the menu, never the request body', async () => {
  const order = await placeOrder([{
    dish_id: 1,
    qty: 1,
    // A tampered cart: a real add-on priced below zero and an invented one.
    addons: [{ name: 'Extra Shot', price: -100000 }, { name: 'Free Gold Flake', price: -5000 }],
  }]);

  assert.equal(order.subtotal, 120, 'subtotal must be dish 100 + menu add-on 20');
  assert.equal(order.items[0].addons.length, 1, 'add-ons the dish does not sell are dropped');
  assert.equal(order.items[0].addons[0].price, 20);
  assert.equal(order.total, 120);
});

test('2. cancelling an order removes it from the bill totals', async () => {
  const first = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const second = await placeOrder([{ dish_id: 1, qty: 1 }]);

  const created = await makeBill([first.id, second.id]);
  assert.equal(created.status, 201);
  assert.equal(created.body.total, 200);
  assert.equal(created.body.due, 200);

  const cancelled = await api('PATCH', `/api/orders/${second.id}/status`, {
    token: tokens.manager,
    body: { status: 'cancelled', reason: 'spilled on the way' },
  });
  assert.equal(cancelled.status, 200);

  const bill = await api('GET', `/api/bills/${created.body.id}`, { token: tokens.cashier });
  assert.equal(bill.body.total, 100, 'the cancelled order must no longer be charged');
  assert.equal(bill.body.due, 100);
  assert.equal(bill.body.status, 'open');
});

test('3. an order on a paid bill cannot be billed again', async () => {
  const order = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const created = await makeBill([order.id]);
  assert.equal(created.status, 201);

  const paid = await api('POST', `/api/bills/${created.body.id}/pay`, {
    token: tokens.cashier,
    body: { method: 'cash' },
  });
  assert.equal(paid.status, 200);
  assert.equal(paid.body.status, 'paid');

  // The read-side routes keep working for a finalised bill.
  const list = await api('GET', '/api/bills?status=paid', { token: tokens.cashier });
  assert.equal(list.status, 200);
  assert.ok(list.body.some((b) => b.id === created.body.id));

  const invoice = await fetch(`${baseUrl}/api/bills/${created.body.id}/invoice.pdf`, {
    headers: { Authorization: `Bearer ${tokens.cashier}` },
  });
  assert.equal(invoice.status, 200);
  assert.match(invoice.headers.get('content-type') || '', /application\/pdf/);

  const again = await makeBill([order.id]);
  assert.equal(again.status, 400, 'a paid order must not be billable a second time');

  // Merging it into the existing (now paid) bill is refused too.
  const merged = await api('POST', `/api/bills/${created.body.id}/orders`, {
    token: tokens.cashier,
    body: { order_ids: [order.id] },
  });
  assert.equal(merged.status, 400);
});

test('4. duplicate order ids are counted and stored once', async () => {
  const order = await placeOrder([{ dish_id: 1, qty: 1 }, { dish_id: 2, qty: 2 }]);
  const created = await makeBill([order.id, order.id, order.id]);
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.orderIds, [order.id]);
  assert.equal(created.body.total, order.total);
});

test('5. a fully discounted (₹0) bill is settled and its session closed', async () => {
  const order = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const created = await makeBill([order.id]);
  assert.equal(created.status, 201);

  const discounted = await api('POST', `/api/bills/${created.body.id}/discount`, {
    token: tokens.manager,
    body: { percent: 100 },
  });
  assert.equal(discounted.status, 200);
  assert.equal(discounted.body.total, 0);
  assert.equal(discounted.body.due, 0);
  assert.equal(discounted.body.status, 'paid', 'a ₹0 bill is settled, not stuck open');
  assert.ok(discounted.body.finalized_at, 'the bill is finalised (session closed, orders completed)');
  assert.equal(discounted.body.orders[0].status, 'completed');
});

test('6. refund → re-pay never counts a coupon or loyalty points twice', async () => {
  await store.setWithId('coupons', 1, {
    code: 'WELCOME10', type: 'percent', value: 10, min_order: 0, max_uses: 100,
    used_count: 0, expires_at: null, is_active: 1, created_at: store.nowISO(),
  });

  const order = await placeOrder([{ dish_id: 1, qty: 1 }], { name: 'Re-Pay Guest', phone: '9876500001' });
  const customerId = order.customer_id;
  assert.ok(customerId, 'the order is linked to a customer profile');

  const created = await makeBill([order.id]);
  const withCoupon = await api('POST', `/api/bills/${created.body.id}/discount`, {
    token: tokens.manager, body: { code: 'WELCOME10' },
  });
  assert.equal(withCoupon.status, 200);
  assert.equal(withCoupon.body.total, 90); // 100 - 10%

  const paid = await api('POST', `/api/bills/${created.body.id}/pay`, {
    token: tokens.cashier, body: { method: 'upi', reference: 'UPI-1' },
  });
  assert.equal(paid.status, 200);
  assert.equal(paid.body.status, 'paid');

  const couponAfterFirstPay = await docOf('coupons', 1);
  const customerAfterFirstPay = await docOf('customers', customerId);
  assert.equal(couponAfterFirstPay.used_count, 1);
  assert.equal(customerAfterFirstPay.loyalty_points, 9); // 10% of 90
  assert.equal(customerAfterFirstPay.total_orders, 1);

  // Full refund, then the guest pays again.
  const paymentId = paid.body.payments[0].id;
  const refunded = await api('POST', `/api/bills/${created.body.id}/refund`, {
    token: tokens.manager, body: { payment_id: paymentId, amount: 90, reason: 'wrong card' },
  });
  assert.equal(refunded.status, 200);
  assert.equal(refunded.body.status, 'open');

  const repaid = await api('POST', `/api/bills/${created.body.id}/pay`, {
    token: tokens.cashier, body: { method: 'cash' },
  });
  assert.equal(repaid.status, 200);
  assert.equal(repaid.body.status, 'paid');

  const couponAfterRepay = await docOf('coupons', 1);
  const customerAfterRepay = await docOf('customers', customerId);
  assert.equal(couponAfterRepay.used_count, 1, 'coupon usage must not be counted twice');
  assert.equal(customerAfterRepay.loyalty_points, 9, 'loyalty points must not be credited twice');
  assert.equal(customerAfterRepay.total_orders, 1);
});

test('7. stock is deducted once per order and the ledger matches reality', async () => {
  const { deductInventory } = require('../src/routes/orders');

  // Earlier tests completed orders (and therefore consumed stock), so start
  // from a known shelf.
  await store.update('ingredients', 1, { quantity: 5 }, { readBack: false });
  await store.update('ingredients', 2, { quantity: 0.05 }, { readBack: false });

  const order = await placeOrder([{ dish_id: 1, qty: 1 }]);
  await deductInventory(order.id, 3);
  assert.equal((await docOf('ingredients', 1)).quantity, 4.9);

  // A retry (double click, billing after the waiter completed it) must not
  // deduct the same order twice.
  await deductInventory(order.id, 3);
  assert.equal((await docOf('ingredients', 1)).quantity, 4.9);

  const movements = (await docsOf('stock_movements')).filter((m) => m.reference === `order:${order.id}`);
  assert.equal(movements.length, 1);
  assert.equal(movements[0].change, -0.1);

  // Clamped stock: only what actually left the shelf is booked.
  const short = await placeOrder([{ dish_id: 2, qty: 1 }]);
  await deductInventory(short.id, 3);
  assert.equal((await docOf('ingredients', 2)).quantity, 0);
  const shortMovement = (await docsOf('stock_movements')).filter((m) => m.reference === `order:${short.id}`);
  assert.equal(shortMovement.length, 1);
  assert.equal(shortMovement[0].change, -0.05, 'the ledger logs the clamped amount, not the recipe amount');
});

test('8a. concurrent table creates cannot duplicate a table number', async () => {
  const [a, b] = await Promise.all([
    api('POST', '/api/tables', { token: tokens.manager, body: { table_number: 'T9' } }),
    api('POST', '/api/tables', { token: tokens.manager, body: { table_number: 'T9' } }),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [201, 409], `expected one winner, got ${statuses}`);
  const rows = (await docsOf('tables')).filter((t) => t.table_number === 'T9');
  assert.equal(rows.length, 1);
});

test('8b. concurrent orders open exactly one session per table', async () => {
  const before = (await docsOf('table_sessions')).filter((s) => s.table_id === 1 && s.status === 'open').length;
  const [a, b] = await Promise.all([
    placeOrder([{ dish_id: 1, qty: 1 }]),
    placeOrder([{ dish_id: 1, qty: 1 }]),
  ]);
  assert.equal(a.session_id, b.session_id, 'both orders must share one session');
  const open = (await docsOf('table_sessions')).filter((s) => s.table_id === 1 && s.status === 'open').length;
  assert.equal(open, Math.max(before, 1), 'no extra open session was created');
});

test('8c. concurrent bills for the same order cannot both exist', async () => {
  const order = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const [a, b] = await Promise.all([makeBill([order.id]), makeBill([order.id])]);
  const bills = (await docsOf('bills')).filter((bill) => (bill.orderIds || []).includes(order.id));
  assert.equal(bills.length, 1, 'one order can only ever be on one bill');
  const created = [a, b].filter((r) => r.status === 201);
  assert.equal(created.length, 1);
  assert.equal([a, b].filter((r) => r.status === 409 || r.status === 200).length, 1);
});

test('3b. an order on a paid bill cannot be cancelled', async () => {
  const order = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const created = await makeBill([order.id]);
  const paid = await api('POST', `/api/bills/${created.body.id}/pay`, {
    token: tokens.cashier, body: { method: 'cash' },
  });
  assert.equal(paid.status, 200);

  const cancelled = await api('PATCH', `/api/orders/${order.id}/status`, {
    token: tokens.manager, body: { status: 'cancelled', reason: 'too late' },
  });
  assert.equal(cancelled.status, 400, 'a paid order must not be cancelled after the fact');
});

test('6b. a paid-but-unfinalised bill can be retried instead of being stuck', async () => {
  const order = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const created = await makeBill([order.id]);
  const paid = await api('POST', `/api/bills/${created.body.id}/pay`, {
    token: tokens.cashier, body: { method: 'cash' },
  });
  assert.equal(paid.status, 200);
  const stockAfterFirstRun = (await docOf('ingredients', 1)).quantity;

  // Simulate a crash between "money received" and "stock/loyalty/session
  // updated": the bill is paid but was never finalised.
  await store.update('bills', created.body.id, { finalized_at: null, closed_at: null }, { readBack: false });
  await store.update('orders', order.id, { status: 'served' }, { readBack: false });

  const retried = await api('POST', `/api/bills/${created.body.id}/pay`, {
    token: tokens.cashier, body: { method: 'cash' },
  });
  assert.equal(retried.status, 200, 'the retry finishes the job');
  assert.ok(retried.body.finalized_at);
  assert.equal(retried.body.orders[0].status, 'completed');
  assert.equal((await docOf('ingredients', 1)).quantity, stockAfterFirstRun,
    'the retry must not deduct stock a second time');

  // Once finalised, paying again is refused.
  const extra = await api('POST', `/api/bills/${created.body.id}/pay`, {
    token: tokens.cashier, body: { method: 'cash' },
  });
  assert.equal(extra.status, 400);
});

test('8d. concurrent creates cannot duplicate emails, coupons, slugs or phones', async () => {
  const staffBody = { name: 'Dup Person', email: 'Dup@Test.IN', password: 'secret123', role: 'waiter' };
  const [s1, s2] = await Promise.all([
    api('POST', '/api/staff', { token: tokens.manager, body: staffBody }),
    api('POST', '/api/staff', { token: tokens.manager, body: staffBody }),
  ]);
  assert.deepEqual([s1.status, s2.status].sort(), [201, 409]);
  const users = (await docsOf('users')).filter((u) => String(u.email).toLowerCase() === 'dup@test.in');
  assert.equal(users.length, 1);

  const couponBody = { code: 'dup50', type: 'flat', value: 50 };
  const [c1, c2] = await Promise.all([
    api('POST', '/api/coupons', { token: tokens.manager, body: couponBody }),
    api('POST', '/api/coupons', { token: tokens.manager, body: couponBody }),
  ]);
  assert.deepEqual([c1.status, c2.status].sort(), [201, 409]);
  assert.equal((await docsOf('coupons')).filter((c) => c.code === 'DUP50').length, 1);

  const catBody = { name: 'Dup Category' };
  const [g1, g2] = await Promise.all([
    api('POST', '/api/menu/categories', { token: tokens.manager, body: catBody }),
    api('POST', '/api/menu/categories', { token: tokens.manager, body: catBody }),
  ]);
  assert.deepEqual([g1.status, g2.status].sort(), [201, 409]);
  assert.equal((await docsOf('categories')).filter((c) => c.slug === 'dup-category').length, 1);

  const custBody = { name: 'Dup Guest', phone: '9876500099' };
  const [p1, p2] = await Promise.all([
    api('POST', '/api/customers', { token: tokens.cashier, body: custBody }),
    api('POST', '/api/customers', { token: tokens.cashier, body: custBody }),
  ]);
  assert.deepEqual([p1.status, p2.status].sort(), [201, 409]);
  assert.equal((await docsOf('customers')).filter((c) => c.phone === '9876500099').length, 1);
});

test('8e. transferring a table moves its session claim with it', async () => {
  const created = await api('POST', '/api/tables', { token: tokens.manager, body: { table_number: 'T2' } });
  assert.equal(created.status, 201);
  const t2 = created.body;

  // Give the source table an open session.
  const first = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const moved = await api('POST', '/api/tables/1/transfer', {
    token: tokens.manager, body: { to_table_id: t2.id },
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));

  // The target table keeps working (one session, no stale lock).
  const onT2 = await api('POST', '/api/public/orders', {
    body: { token: t2.token, items: [{ dish_id: 1, qty: 1 }] },
  });
  assert.equal(onT2.status, 201);
  assert.equal(onT2.body.order.session_id, first.session_id);

  // Resetting the target closes the session; the ORIGINAL table must be able
  // to seat a new party afterwards.
  const reset = await api('POST', `/api/tables/${t2.id}/reset`, {
    token: tokens.manager, body: { force: true },
  });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));

  const back = await placeOrder([{ dish_id: 1, qty: 1 }]);
  assert.notEqual(back.session_id, first.session_id, 'the old table can open a fresh session');
});

test('10. table QR tokens and QR downloads are limited to managers', async () => {
  const kitchenList = await api('GET', '/api/tables', { token: tokens.kitchen });
  assert.equal(kitchenList.status, 200);
  assert.ok(kitchenList.body.length > 0);
  assert.ok(kitchenList.body.every((t) => t.token === undefined), 'no token for kitchen staff');

  const waiterList = await api('GET', '/api/tables', { token: tokens.waiter });
  assert.ok(waiterList.body.every((t) => t.token === undefined), 'no token for waiters');

  const managerList = await api('GET', '/api/tables', { token: tokens.manager });
  assert.ok(managerList.body.some((t) => typeof t.token === 'string' && t.token.length > 0));

  for (const url of ['/api/tables/1/qr.png', '/api/tables/1/qr.pdf', '/api/tables/qr-sheet.pdf']) {
    const asKitchen = await fetch(`${baseUrl}${url}`, { headers: { Authorization: `Bearer ${tokens.kitchen}` } });
    assert.equal(asKitchen.status, 403, `${url} must reject kitchen staff`);
    const asManager = await fetch(`${baseUrl}${url}`, { headers: { Authorization: `Bearer ${tokens.manager}` } });
    assert.equal(asManager.status, 200, `${url} must work for managers`);
  }
});

test('9. a missing JWT_SECRET is fatal in production and random in development', () => {
  const cwd = path.join(__dirname, '..');
  const script = "try { require('./src/auth'); console.log('LOADED'); } catch (e) { console.log('THREW'); }";
  const run = (env) => spawnSync(process.execPath, ['-r', './test/stubFirebase.js', '-e', script], {
    cwd, encoding: 'utf8', env: { ...process.env, JWT_SECRET: '', ...env },
  });

  const production = run({ NODE_ENV: 'production' });
  assert.match(production.stdout, /THREW/, 'production must refuse to boot without JWT_SECRET');

  const development = run({ NODE_ENV: 'development' });
  assert.match(development.stdout, /LOADED/, 'development still boots (random per-process secret)');
  assert.match(development.stderr, /JWT_SECRET is not set/, 'and warns loudly');
});

test('6c. a merge after a refund earns loyalty for the new amount, once', async () => {
  const order = await placeOrder([{ dish_id: 2, qty: 1 }], { name: 'Merge Guest', phone: '9876500002' });
  const customerId = order.customer_id;
  const created = await makeBill([order.id]);
  assert.equal(created.body.total, 60);
  const paid = await api('POST', `/api/bills/${created.body.id}/pay`, {
    token: tokens.cashier, body: { method: 'cash' },
  });
  assert.equal(paid.body.status, 'paid');
  assert.equal((await docOf('customers', customerId)).loyalty_points, 6); // 10% of 60

  const refund = await api('POST', `/api/bills/${created.body.id}/refund`, {
    token: tokens.manager, body: { payment_id: paid.body.payments[0].id, amount: 60, reason: 'add item' },
  });
  assert.equal(refund.body.status, 'open');
  const reopened = await docOf('bills', created.body.id);
  assert.equal(reopened.finalized_at, null, 'a reopened bill is no longer finalised');

  const extra = await placeOrder([{ dish_id: 1, qty: 1 }], { name: 'Merge Guest', phone: '9876500002' });
  const merged = await api('POST', `/api/bills/${created.body.id}/orders`, {
    token: tokens.cashier, body: { order_ids: [extra.id] },
  });
  assert.equal(merged.status, 200, JSON.stringify(merged.body));
  assert.equal(merged.body.total, 160);

  const settled = await api('POST', `/api/bills/${created.body.id}/pay`, {
    token: tokens.cashier, body: { method: 'card' },
  });
  assert.equal(settled.body.status, 'paid');
  assert.ok(settled.body.finalized_at, 'the bill is finalised again');

  const customer = await docOf('customers', customerId);
  assert.equal(customer.loyalty_points, 16, 'points follow the bill total: 10% of 160, not 10% of 60');
  assert.equal(customer.total_orders, 1, 'the bill still counts as one order');
  assert.equal(customer.total_spent, 160);
  assert.equal((await docOf('orders', extra.id)).status, 'completed');
});

test('12. the dashboard reports happy hour from the real settings', async () => {
  const { invalidateSettings } = require('../src/util');
  const current = await store.getById('settings', 1);
  await store.update('settings', 1, { happy_hour_enabled: 1, happy_hour_start: '00:00', happy_hour_end: '23:59' });
  invalidateSettings();
  const on = await api('GET', '/api/dashboard', { token: tokens.manager });
  assert.equal(on.status, 200);
  assert.equal(on.body.settings.happy_hour_active, true);

  await store.update('settings', 1, { happy_hour_enabled: 0 });
  invalidateSettings();
  const off = await api('GET', '/api/dashboard', { token: tokens.manager });
  assert.equal(off.body.settings.happy_hour_active, false);
  await store.update('settings', 1, { happy_hour_enabled: current.happy_hour_enabled, happy_hour_start: current.happy_hour_start, happy_hour_end: current.happy_hour_end });
  invalidateSettings();
});

test('13. CSP is enforced and cross-origin requests get no CORS grant', async () => {
  const res = await fetch(`${baseUrl}/api/health`, { headers: { Origin: 'https://evil.example' } });
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'(?!.*unsafe-eval)/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.equal(res.headers.get('access-control-allow-origin'), null, 'foreign origins are not reflected');
});

test('14. a deactivated staff member loses access immediately, not after the cache TTL', async () => {
  const token = jwt.sign({ id: 5, role: 'waiter', name: 'Waiter' }, SECRET, { expiresIn: '1h' });
  assert.equal((await api('GET', '/api/auth/me', { token })).status, 200);

  const off = await api('PUT', '/api/staff/5', { token: tokens.manager, body: { is_active: false } });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal((await api('GET', '/api/auth/me', { token })).status, 401, 'the revoked token is rejected at once');

  await api('PUT', '/api/staff/5', { token: tokens.manager, body: { is_active: true } });
  assert.equal((await api('GET', '/api/auth/me', { token })).status, 200);
});

test('15. only real database failures are reported as database errors', () => {
  const { describeDatabaseError } = require('../src/dbErrors');
  const bug = new Error('firebase label is undefined in dashboard.js');
  assert.equal(describeDatabaseError(bug), null, 'an app bug that mentions firebase is not a database outage');

  const quota = Object.assign(new Error('Quota exceeded.'), { code: 8 });
  const described = describeDatabaseError(quota);
  assert.ok(described);
  assert.equal(described.body.code, 'RESOURCE_EXHAUSTED');
  assert.equal(described.status, 503);

  const creds = new Error('Could not load the default credentials.');
  assert.equal(describeDatabaseError(creds).body.code, 'UNKNOWN');
});

test('16. the process runs on cafe time unless TZ is set explicitly', () => {
  const cwd = path.join(__dirname, '..');
  const run = (env) => spawnSync(process.execPath, ['-e', "require('./src/timezone'); console.log(process.env.TZ)"], {
    cwd, encoding: 'utf8', env: { ...process.env, TZ: '', APP_TIMEZONE: '', ...env },
  });
  assert.equal(run({}).stdout.trim(), 'Asia/Kolkata');
  assert.equal(run({ APP_TIMEZONE: 'Europe/Paris' }).stdout.trim(), 'Europe/Paris');
  assert.equal(run({ TZ: 'UTC' }).stdout.trim(), 'UTC');
});

test('17. sign-in is rate limited per client', async () => {
  let last = null;
  for (let i = 0; i < 25; i++) {
    last = await api('POST', '/api/auth/login', { body: { email: 'nobody@test.in', password: 'wrong-password' } });
    if (last.status === 429) break;
  }
  assert.equal(last.status, 429, 'repeated failed sign-ins are throttled');
  assert.match(String(last.body.error), /Too many sign-in attempts/);
});

test('18. the public branding endpoint exposes only the cafe name and tagline', async () => {
  const res = await api('GET', '/api/public/branding');
  assert.equal(res.status, 200);
  assert.equal(res.body.cafe_name, 'Test Cafe');
  assert.deepEqual(Object.keys(res.body).sort(), ['cafe_name', 'tagline']);
});
