/**
 * Regression tests for database-consistency bugs found in the audit of the
 * Firestore data layer (see DATABASE-AUDIT.md). Each test corresponds to a
 * numbered finding:
 *
 *   A. PUT /api/settings on a database with no settings document yet -> 500
 *   B. Two concurrent payments double-charge the guest
 *   C. Two concurrent refunds refund the same payment twice
 *   D. Two concurrent purchases lose one stock update (read-modify-write)
 *   E. Two concurrent check-ins create duplicate attendance rows
 *   F. Customer phone formats ('+91 …' vs 10-digit) create duplicate people
 *   G. Case-only table rename releases its own unique claim -> duplicate table
 *   H. Crash between claim and create locks an email forever (orphan claim);
 *      a fresh claim must NOT be healed (it may be an in-flight create)
 *   I. Two concurrent bill merges lose one merge and orphan the claims
 *   J. Coupon minimum-order check counts cancelled orders
 *   K. Restore leaves stale unique_keys claims that block unrelated records
 *   L. Concurrent loyalty-point adjustments lose updates
 */
'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-please-do-not-use-in-production';
process.env.PUBLIC_URL = 'http://localhost:3001';

const test = require('node:test');
const assert = require('node:assert/strict');

const fake = require('./stubFirebase'); // must come before ../src/*
const jwt = require('jsonwebtoken');
const store = require('../src/store');
const unique = require('../src/unique');
const { invalidateSettings } = require('../src/util');
const { app, server } = require('../src/index');

const SECRET = process.env.JWT_SECRET;
const tokens = {
  super: jwt.sign({ id: 1, role: 'super_admin', name: 'Root' }, SECRET, { expiresIn: '1h' }),
  manager: jwt.sign({ id: 2, role: 'manager', name: 'Manager' }, SECRET, { expiresIn: '1h' }),
  cashier: jwt.sign({ id: 3, role: 'cashier', name: 'Cashier' }, SECRET, { expiresIn: '1h' }),
  waiter: jwt.sign({ id: 5, role: 'waiter', name: 'Waiter' }, SECRET, { expiresIn: '1h' }),
};
const TABLE_TOKEN = 'tbl-test-table-01';
let baseUrl;

async function api(method, url, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${url}`, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch (_) { /* ignore */ }
  return { status: res.status, body: parsed };
}

async function placeOrder(lines, customer) {
  const res = await api('POST', '/api/public/orders', {
    body: { token: TABLE_TOKEN, items: lines, customer, type: 'dine_in' },
  });
  assert.equal(res.status, 201, `order failed: ${JSON.stringify(res.body)}`);
  return res.body.order;
}
const makeBill = (orderIds) => api('POST', '/api/bills', { token: tokens.cashier, body: { order_ids: orderIds } });
const docOf = (c, id) => fake.db.collection(c).doc(id).get().then((s) => s.data());
const docsOf = (c) => fake.db.collection(c).get().then((s) => s.docs.map((d) => d.data()));

async function seedSettings() {
  await store.setWithId('settings', 1, {
    cafe_name: 'Test Cafe', currency: 'INR',
    gst_enabled: 0, gst_percent: 0, service_charge_enabled: 0, service_charge_percent: 0,
    loyalty_percent: 10, invoice_footer: '', updated_at: store.nowISO(),
  });
  invalidateSettings();
}

test.before(async () => {
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  await seedSettings();
  const users = [
    [1, 'Root', 'root@test.in', 'super_admin'],
    [2, 'Manager', 'manager@test.in', 'manager'],
    [3, 'Cashier', 'cashier@test.in', 'cashier'],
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
    food_type: 'veg', availability_status: 'available', addons: [], sizes: [], created_at: store.nowISO(),
  });
  await store.setWithId('ingredients', 1, {
    name: 'Coffee Beans', unit: 'kg', quantity: 10, min_quantity: 0.5, created_at: store.nowISO(),
  });
  for (const c of ['users', 'tables', 'categories', 'dishes', 'ingredients']) {
    await store.setEntityCounter(c, c === 'users' ? 5 : 1);
  }
  await store.setEntityCounter('dishes', 1);
});

test.after(async () => { await new Promise((r) => server.close(r)); });

test('A. PUT /api/settings works before any settings document exists', async () => {
  await store.remove('settings', 1);
  invalidateSettings();
  try {
    const res = await api('PUT', '/api/settings', {
      token: tokens.super, body: { cafe_name: 'Fresh Cafe' },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.cafe_name, 'Fresh Cafe');
  } finally {
    await seedSettings(); // restore tax-off settings for the other tests
  }
});

test('B. two concurrent payments cannot both charge the same due amount', async () => {
  const order = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const bill = await makeBill([order.id]);
  assert.equal(bill.status, 201);
  const [a, b] = await Promise.all([
    api('POST', `/api/bills/${bill.body.id}/pay`, { token: tokens.cashier, body: { method: 'cash', amount: 100 } }),
    api('POST', `/api/bills/${bill.body.id}/pay`, { token: tokens.cashier, body: { method: 'upi', amount: 100 } }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 400], JSON.stringify([a.body, b.body]));
  const payments = (await docsOf('payments')).filter((p) => Number(p.bill_id) === Number(bill.body.id));
  assert.equal(payments.length, 1, 'exactly one payment may be recorded');
});

test('C. two concurrent refunds cannot refund one payment twice', async () => {
  const order = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const bill = await makeBill([order.id]);
  const paid = await api('POST', `/api/bills/${bill.body.id}/pay`, { token: tokens.cashier, body: { method: 'cash' } });
  assert.equal(paid.status, 200);
  const paymentId = paid.body.payments[0].id;
  const [a, b] = await Promise.all([
    api('POST', `/api/bills/${bill.body.id}/refund`, { token: tokens.manager, body: { payment_id: paymentId, amount: 100, reason: 'mistake' } }),
    api('POST', `/api/bills/${bill.body.id}/refund`, { token: tokens.manager, body: { payment_id: paymentId, amount: 100, reason: 'mistake' } }),
  ]);
  assert.equal([a.status, b.status].filter((s) => s === 200).length, 1, JSON.stringify([a.body, b.body]));
  const refunds = (await docsOf('refunds')).filter((r) => Number(r.payment_id) === Number(paymentId));
  assert.equal(refunds.length, 1);
  assert.equal(refunds.reduce((s, r) => s + Number(r.amount), 0), 100);
});

test('D. concurrent purchases never lose a stock update', async () => {
  await store.update('ingredients', 1, { quantity: 10 }, { readBack: false });
  const [a, b] = await Promise.all([
    api('POST', '/api/inventory/purchases', { token: tokens.manager, body: { ingredient_id: 1, quantity: 100, unit_cost: 1 } }),
    api('POST', '/api/inventory/purchases', { token: tokens.manager, body: { ingredient_id: 1, quantity: 100, unit_cost: 1 } }),
  ]);
  assert.deepEqual([a.status, b.status], [201, 201]);
  assert.equal((await docOf('ingredients', 1)).quantity, 210, 'both purchases must land');
});

test('E. concurrent check-ins create exactly one attendance row', async () => {
  const [a, b] = await Promise.all([
    api('POST', '/api/staff/5/attendance', { token: tokens.waiter, body: { action: 'in' } }),
    api('POST', '/api/staff/5/attendance', { token: tokens.waiter, body: { action: 'in' } }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 400], JSON.stringify([a.body, b.body]));
  const today = store.todayISO();
  const rows = (await docsOf('attendance')).filter((r) => Number(r.user_id) === 5 && r.day === today);
  assert.equal(rows.length, 1);
});

test('F. the same phone in different formats is the same customer', async () => {
  const manual = await api('POST', '/api/customers', {
    token: tokens.cashier, body: { name: 'Format Test', phone: '+91 90000 11111' },
  });
  assert.equal(manual.status, 201, JSON.stringify(manual.body));
  const order = await placeOrder([{ dish_id: 1, qty: 1 }], { name: 'Format Test', phone: '9000011111' });
  assert.equal(Number(order.customer_id), Number(manual.body.id),
    'public order must reuse the manually created customer profile');
});

test('G. a case-only table rename cannot free the table number for a duplicate', async () => {
  const created = await api('POST', '/api/tables', { token: tokens.manager, body: { table_number: 'TCASE1' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const renamed = await api('PUT', `/api/tables/${created.body.id}`, {
    token: tokens.manager, body: { table_number: 'tcase1' },
  });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  const dupe = await api('POST', '/api/tables', { token: tokens.manager, body: { table_number: 'TCASE1' } });
  assert.equal(dupe.status, 409, 'TCASE1 is still taken (case-insensitively)');
});

test('H. stale orphan claims heal; fresh claims are left alone', async () => {
  const claimRef = (email, createdAt) => store.setWithId('unique_keys', unique.claimId('user_email', email), {
    scope: 'user_email', value: email, owner_id: 9999, created_at: createdAt,
  });
  await claimRef('ghost@test.in', new Date(Date.now() - 3600e3).toISOString());
  const stale = await api('POST', '/api/staff', {
    token: tokens.manager,
    body: { name: 'Ghost Healed', email: 'ghost@test.in', password: 'secret123', role: 'waiter' },
  });
  assert.equal(stale.status, 201, `stale claim should heal: ${JSON.stringify(stale.body)}`);

  await claimRef('fresh@test.in', store.nowISO());
  const fresh = await api('POST', '/api/staff', {
    token: tokens.manager,
    body: { name: 'Fresh Blocked', email: 'fresh@test.in', password: 'secret123', role: 'waiter' },
  });
  assert.equal(fresh.status, 409, 'a fresh claim may be an in-flight create and must win');
});

test('I. concurrent merges into one bill all land', async () => {
  const o1 = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const o2 = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const o3 = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const bill = await makeBill([o1.id]);
  assert.equal(bill.status, 201);
  const [a, b] = await Promise.all([
    api('POST', `/api/bills/${bill.body.id}/orders`, { token: tokens.cashier, body: { order_ids: [o2.id] } }),
    api('POST', `/api/bills/${bill.body.id}/orders`, { token: tokens.cashier, body: { order_ids: [o3.id] } }),
  ]);
  assert.deepEqual([a.status, b.status], [200, 200], JSON.stringify([a.body, b.body]));
  const final = await api('GET', `/api/bills/${bill.body.id}`, { token: tokens.cashier });
  assert.deepEqual(final.body.orderIds.map(Number).sort((x, y) => x - y), [o1.id, o2.id, o3.id].sort((x, y) => x - y));
});

test('J. coupon minimum-order check ignores cancelled orders', async () => {
  await store.setWithId('coupons', 77, {
    code: 'MIN150', type: 'percent', value: 10, min_order: 150, max_uses: 100,
    used_count: 0, expires_at: null, is_active: 1, created_at: store.nowISO(),
  });
  const o1 = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const o2 = await placeOrder([{ dish_id: 1, qty: 1 }]);
  const bill = await makeBill([o1.id, o2.id]);
  assert.equal(bill.status, 201);
  const cancelled = await api('PATCH', `/api/orders/${o2.id}/status`, {
    token: tokens.manager, body: { status: 'cancelled', reason: 'ordered by mistake' },
  });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  const applied = await api('POST', `/api/bills/${bill.body.id}/discount`, {
    token: tokens.manager, body: { code: 'MIN150' },
  });
  assert.equal(applied.status, 400, 'bill subtotal is 100 after cancellation, below the 150 minimum');
});

test('L. concurrent loyalty adjustments never lose an update', async () => {
  const created = await api('POST', '/api/customers', {
    token: tokens.cashier, body: { name: 'Points Test', phone: '9000033333' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  await store.update('customers', created.body.id, { loyalty_points: 0 }, { readBack: false });
  const [a, b] = await Promise.all([
    api('POST', `/api/customers/${created.body.id}/points`, { token: tokens.manager, body: { points: 10 } }),
    api('POST', `/api/customers/${created.body.id}/points`, { token: tokens.manager, body: { points: 10 } }),
  ]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal((await docOf('customers', created.body.id)).loyalty_points, 20);
});

test('K. restore rebuilds unique claims (no stale blockers survive)', async () => {
  // A claim left behind by data that is NOT in the backup.
  await store.setWithId('unique_keys', unique.claimId('coupon_code', 'ghost50'), {
    scope: 'coupon_code', value: 'ghost50', owner_id: 9999,
    created_at: new Date(Date.now() - 3600e3).toISOString(),
  });
  const backup = {
    format: 'firestore-json-backup-v1',
    collections: {
      users: [
        { id: 1, name: 'Root', email: 'root@test.in', role: 'super_admin', is_active: 1, password_hash: null },
        { id: 2, name: 'Manager', email: 'manager@test.in', role: 'manager', is_active: 1, password_hash: null },
      ],
      orders: [], settings: [{ id: 1, cafe_name: 'Restored Cafe', gst_enabled: 0, gst_percent: 0, service_charge_enabled: 0, service_charge_percent: 0 }],
      coupons: [], tables: [], categories: [], dishes: [], bills: [], payments: [],
    },
  };
  const form = new FormData();
  form.append('backup', new Blob([JSON.stringify(backup)], { type: 'application/json' }), 'backup.json');
  const res = await fetch(`${baseUrl}/api/system/restore`, {
    method: 'POST', headers: { Authorization: `Bearer ${tokens.super}` }, body: form,
  });
  assert.equal(res.status, 200, await res.clone().text().catch(() => ''));

  const created = await api('POST', '/api/coupons', {
    token: tokens.manager, body: { code: 'GHOST50', type: 'flat', value: 50 },
  });
  assert.equal(created.status, 201, `stale claim must not block the code: ${JSON.stringify(created.body)}`);
});
