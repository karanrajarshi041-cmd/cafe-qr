/**
 * "Today", cash closing and the daily reports must bucket stored UTC
 * instants by the CAFE's local day (src/cafeDate.js), not by UTC.
 *
 * Asia/Kolkata sits at a fixed +05:30, so local midnight is 18:30Z: a
 * payment at 2027-01-05T18:30Z was taken on Jan 6 in the cafe, and the
 * order at 2027-01-01T19:00Z belongs to Jan 2. The UTC-based code put
 * them on the previous day — these tests pin that regression.
 *
 * Run: npm test        (node --test test/)
 */
'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-please-do-not-use-in-production';
process.env.PUBLIC_URL = 'http://localhost:3001';

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

require('./stubFirebase'); // must come before ../src/*
const store = require('../src/store');
const { server } = require('../src/index');

const SECRET = process.env.JWT_SECRET;
// No expiry: the mocked clock in the "today" test must not invalidate tokens.
const managerToken = jwt.sign({ id: 2, role: 'manager', name: 'Manager' }, SECRET);

let baseUrl;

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
  try { parsed = JSON.parse(text); } catch (_) { /* not JSON */ }
  return { status: res.status, body: parsed };
}

test.before(async () => {
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  await store.setWithId('settings', 1, {
    cafe_name: 'Boundary Cafe', currency: 'INR',
    gst_enabled: 0, gst_percent: 0, service_charge_enabled: 0, service_charge_percent: 0,
    loyalty_percent: 0, invoice_footer: '',
    happy_hour_enabled: 0, happy_hour_start: '16:00', happy_hour_end: '18:00', happy_hour_percent: 10,
    updated_at: store.nowISO(),
  });
  for (const [id, name, email, role] of [
    [1, 'Root', 'root@boundary.test', 'super_admin'],
    [2, 'Manager', 'manager@boundary.test', 'manager'],
    [3, 'Cashier', 'cashier@boundary.test', 'cashier'],
    [4, 'Kitchen', 'kitchen@boundary.test', 'kitchen'],
    [5, 'Waiter', 'waiter@boundary.test', 'waiter'],
  ]) {
    await store.setWithId('users', id, { name, email, role, is_active: 1, password_hash: null, created_at: store.nowISO() });
  }
  await store.setWithId('tables', 1, {
    table_number: 'B1', seats: 4, area: 'Test', is_active: 1,
    status: 'available', token: 'tbl-boundary-01', created_at: store.nowISO(),
  });

  // Orders across the 18:30Z IST midnight:
  //   101 → 2027-01-02 00:30 IST (UTC Jan 1) — "today" for the mocked clock,
  //         invisible to the UTC-based code.
  //   102 → 2027-01-02 14:30 IST (UTC Jan 2).
  //   103 → 2027-01-01 15:30 IST (UTC Jan 1) — the previous local day.
  const order = (id, createdAt, total, extra = {}) => ({
    id, order_number: `ORD-0${id}`, table_id: 1, session_id: null, branch_id: null,
    type: 'dine_in', status: 'completed', customer_id: null, customer_name: null,
    waiter_id: 5, subtotal: total, discount: 0, tax: 0, service_charge: 0, total,
    happy_hour_applied: 0, notes: null, cancelled_reason: null,
    created_at: createdAt, updated_at: createdAt,
    items: [{ id, dish_id: 1, dish_name: 'Latte', dish_image: null, food_type: 'veg', unit_price: total, qty: 1, total, notes: null, addons: [], size: null }],
    ...extra,
  });
  await store.setWithId('orders', 101, order(101, '2027-01-01T19:00:00.000Z', 500));
  await store.setWithId('orders', 102, order(102, '2027-01-02T09:00:00.000Z', 300));
  await store.setWithId('orders', 103, order(103, '2027-01-01T10:00:00.000Z', 200));

  // Bills closed on local Jan 2: one just after local midnight (19:30Z Jan 1),
  // one in the morning. Payments match, for the dashboard + cash closing.
  const bill = (id, closedAt, total, orderIds) => ({
    id, bill_number: `INV-0${id}`, table_id: 1, status: 'paid', order_ids: orderIds,
    orderIds, subtotal: total, discount: 0, tax: 0, service_charge: 0, total,
    payment_status: 'paid', closed_at: closedAt, created_at: closedAt, updated_at: closedAt,
  });
  await store.setWithId('bills', 201, bill(201, '2027-01-01T19:30:00.000Z', 500, [101]));
  await store.setWithId('bills', 202, bill(202, '2027-01-02T04:00:00.000Z', 300, [102]));
  const payment = (id, billId, createdAt, method, amount) => ({
    id, bill_id: billId, method, amount, status: 'success',
    reference: null, created_at: createdAt, updated_at: createdAt,
  });
  await store.setWithId('payments', 221, payment(221, 201, '2027-01-01T19:30:00.000Z', 'cash', 500));
  await store.setWithId('payments', 222, payment(222, 202, '2027-01-02T04:00:00.000Z', 'upi', 300));

  // The IST boundary pair for cash closing: 18:29Z is 23:59 on Jan 5 local,
  // 18:30Z is 00:00 on Jan 6 local.
  await store.setWithId('bills', 301, bill(301, '2027-01-05T18:29:00.000Z', 100, []));
  await store.setWithId('bills', 302, bill(302, '2027-01-05T18:30:00.000Z', 150, []));
  await store.setWithId('payments', 231, payment(231, 301, '2027-01-05T18:29:00.000Z', 'cash', 100));
  await store.setWithId('payments', 232, payment(232, 302, '2027-01-05T18:30:00.000Z', 'cash', 150));

  await store.setWithId('customers', 1, {
    name: 'Regular', phone: '9800000001', email: null,
    loyalty_points: 0, total_orders: 2, total_spent: 800,
    last_order_at: '2027-01-01T19:00:00.000Z', created_at: store.nowISO(),
  });
  await store.setWithId('attendance', 1, {
    user_id: 5, check_in: '2027-01-02T04:00:00.000Z', check_out: null,
    status: 'present', day: '2027-01-02', created_at: store.nowISO(),
  });
});

test.after(async () => {
  await new Promise((resolve) => { server.close(resolve); });
});

test('cash closing buckets payments and bills by the cafe-local day', async () => {
  // 2027-01-05 local: only the payment taken at 18:29Z (23:59 IST)…
  const jan5 = await api('GET', '/api/bills/cash-closing?date=2027-01-05', { token: managerToken });
  assert.equal(jan5.status, 200, JSON.stringify(jan5.body));
  assert.equal(jan5.body.date, '2027-01-05');
  assert.deepEqual(jan5.body.by_method, [{ method: 'cash', count: 1, total: 100 }]);
  assert.equal(jan5.body.cash_in, 100);
  assert.equal(jan5.body.bills.count, 1);
  assert.equal(jan5.body.bills.total, 100);

  // …the payment at 18:30Z is the FIRST cash of Jan 6 local, not the last of
  // Jan 5 (the UTC-based bounds never even fetched it for Jan 6).
  const jan6 = await api('GET', '/api/bills/cash-closing?date=2027-01-06', { token: managerToken });
  assert.equal(jan6.status, 200, JSON.stringify(jan6.body));
  assert.equal(jan6.body.date, '2027-01-06');
  assert.deepEqual(jan6.body.by_method, [{ method: 'cash', count: 1, total: 150 }]);
  assert.equal(jan6.body.expected_cash_drawer, 150);
  assert.equal(jan6.body.bills.count, 1);
  assert.equal(jan6.body.bills.total, 150);
});

test('reports fetch and bucket a custom local day by local hours', async () => {
  const res = await api('GET', '/api/reports/sales?period=custom&from=2027-01-02&to=2027-01-02', { token: managerToken });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  // Both local-Jan-2 orders: 19:00Z Jan 1 (00:30 IST) and 09:00Z Jan 2.
  assert.equal(res.body.totals.orders, 2);
  assert.equal(res.body.totals.revenue, 800);
  // A single-day range buckets by the CAFE-LOCAL hour: 00:30 and 14:30 IST,
  // not the UTC hours 19 and 9.
  assert.deepEqual(res.body.series.map((s) => s.bucket), ['00', '14']);
  assert.deepEqual(res.body.series.map((s) => s.orders), [1, 1]);
  assert.deepEqual(res.body.series.map((s) => s.revenue), [500, 300]);
});

test('"today" follows the cafe-local day on dashboard, staff, customers and reports', async () => {
  const fixed = Date.parse('2027-01-02T10:00:00.000Z'); // 15:30 IST, Jan 2
  const RealDate = Date;
  class MockDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [fixed])); }
    static now() { return fixed; }
  }
  globalThis.Date = MockDate;
  try {
    const dash = await api('GET', '/api/dashboard', { token: managerToken });
    assert.equal(dash.status, 200, JSON.stringify(dash.body));
    assert.equal(dash.body.orders_today, 2, 'the 19:00Z order is TODAY in the cafe (00:30 IST)');
    assert.equal(dash.body.sales_today, 800);
    assert.equal(dash.body.revenue_today, 800, 'the bill closed at 19:30Z closed TODAY locally');
    assert.equal(dash.body.chart.length, 14);
    assert.equal(dash.body.chart[13].day, '2027-01-02');
    assert.equal(dash.body.chart[12].day, '2027-01-01');
    assert.equal(dash.body.chart[12].orders, 1, 'yesterday locally holds only the 10:00Z order');
    assert.equal(dash.body.staff_on_duty, 1);

    const staff = await api('GET', '/api/staff', { token: managerToken });
    assert.equal(staff.status, 200, JSON.stringify(staff.body));
    const waiter = staff.body.find((u) => Number(u.id) === 5);
    assert.equal(waiter.orders_today, 2, 'both local-day orders count for the waiter');
    assert.equal(waiter.checked_in_today, 1);

    const cust = await api('GET', '/api/customers/stats', { token: managerToken });
    assert.equal(cust.status, 200);
    assert.equal(cust.body.active_today, 1, 'the customer ordering at 19:00Z is active TODAY');

    const daily = await api('GET', '/api/reports/sales?period=daily', { token: managerToken });
    assert.equal(daily.status, 200);
    assert.equal(daily.body.range.from, '2027-01-02');
    assert.equal(daily.body.range.to, '2027-01-02');
    assert.equal(daily.body.totals.orders, 2, 'the daily report covers the whole local day');
    assert.equal(daily.body.today.orders, 2);
    assert.equal(daily.body.today.revenue, 800);
  } finally {
    globalThis.Date = RealDate;
  }
});
