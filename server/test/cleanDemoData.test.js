/**
 * One-time demo data removal — runs against the in-memory Firestore stub.
 */
'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-please-do-not-use-in-production';

const test = require('node:test');
const assert = require('node:assert/strict');

require('./stubFirebase'); // must come before ../src/*
const store = require('../src/store');
const { server } = require('../src/index');
const { cleanDemoData, maybeCleanDemoData, detectDemoData, MARKER_ID } = require('../src/cleanDemoData');

let baseUrl;
test.before(async () => {
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function seedDemoShape() {
  await store.setWithId('settings', 1, {
    cafe_name: 'G.D. & Co. Cafe', email: 'hello@aromacafe.com',
  });
  await store.setWithId('users', 1, {
    name: 'System Administrator', email: 'admin@aromacafe.com', role: 'super_admin', is_active: 1,
  });
  await store.setWithId('categories', 1, { name: 'Special Items', slug: 'special-items' });
  await store.setWithId('dishes', 1, { dish_name: 'G.D. Signature Combo', price: 349 });
  await store.setWithId('tables', 1, { table_number: 'T1', token: 'tbl01_demo', is_active: 1 });
  await store.setWithId('customers', 1, { name: 'Rahul Sharma', phone: '9830011111' });
  await store.setWithId('suppliers', 1, { name: 'FreshFarm Produce' });
  await store.setWithId('orders', 1, { order_number: 'ORD-0001', total: 349, items: [] });
  await store.setWithId('bills', 1, { bill_number: 'INV-0001', total: 349 });
}

test('detects and removes the seeded demo dataset exactly once', async () => {
  for (const name of store.COLLECTIONS) await store.deleteAll(name);

  await seedDemoShape();
  assert.ok((await detectDemoData()).length > 0, 'demo dataset should be detected');

  const first = await cleanDemoData();
  assert.equal(first.cleaned, true);
  for (const name of store.COLLECTIONS) {
    if (name === 'counters') continue; // holds the one-time marker
    assert.equal(await store.countCollection(name), 0, `${name} should be empty`);
  }
  assert.ok((await store.getById('counters', MARKER_ID))?.value === 1);

  const second = await cleanDemoData();
  assert.equal(second.cleaned, false, 'cleanup is not repeated once the demo data is gone');
});

test('never touches a real cafe database', async () => {
  for (const name of store.COLLECTIONS) await store.deleteAll(name);

  await store.setWithId('users', 1, {
    name: 'Owner', email: 'owner@mycafe.in', role: 'super_admin', is_active: 1,
  });
  await store.setWithId('settings', 1, { cafe_name: 'My Real Cafe' });
  await store.setWithId('dishes', 1, { dish_name: 'Masala Dosa', price: 120 });

  const res = await cleanDemoData();
  assert.equal(res.cleaned, false);
  assert.equal((await store.list('users')).length, 1);
  assert.equal((await store.list('dishes'))[0].dish_name, 'Masala Dosa');

  process.env.NODE_ENV = 'production';
  try {
    await maybeCleanDemoData();
  } finally {
    process.env.NODE_ENV = 'test';
  }
  assert.equal((await store.list('users')).length, 1, 'startup check must not wipe real accounts');
  assert.equal((await store.list('dishes')).length, 1);
});

test('cleaned database offers first-run setup and has no demo endpoints', async () => {
  for (const name of store.COLLECTIONS) await store.deleteAll(name);

  const get = (p) => fetch(`${baseUrl}${p}`);
  const post = (p, body) => fetch(`${baseUrl}${p}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  assert.deepEqual(await (await get('/api/auth/setup')).json(), { needsSetup: true });

  const reg = await post('/api/auth/register', {
    name: 'Cafe Owner', email: 'owner@mycafe.in', password: 'strong-password',
  });
  assert.equal(reg.status, 201);
  const { token } = await reg.json();

  const login = await post('/api/auth/login', { email: 'owner@mycafe.in', password: 'strong-password' });
  assert.equal(login.status, 200);

  assert.deepEqual(await (await get('/api/auth/setup')).json(), { needsSetup: false });
  const settings = await fetch(`${baseUrl}/api/settings`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(settings.status, 200);
  assert.equal((await settings.json()).cafe_name, 'G.D. & Co. Cafe');

  const reset = await fetch(`${baseUrl}/api/system/reset-demo`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(reset.status, 404, 'demo reset endpoint must be gone');
});
