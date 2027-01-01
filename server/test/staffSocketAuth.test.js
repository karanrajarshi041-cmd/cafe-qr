/**
 * Integration test: staff sign-in must put the live Socket.IO connection
 * into the 'staff' room so realtime notifications (KDS: new orders, waiter
 * calls, bill requests) actually arrive.
 *
 * The SPA opens its socket singleton on page load — before anyone signs in —
 * and refreshSocketAuth() used to only swap socket.auth, which the server
 * reads exclusively during the handshake. A signed-in staff member therefore
 * stayed anonymous on the wire and the KDS lost every notification. The
 * server now answers an explicit 'authenticate' event on the live socket.
 *
 * Run: npm test        (node --test test/)
 */
'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-please-do-not-use-in-production';
process.env.PUBLIC_URL = 'http://localhost:3001';

const test = require('node:test');
const assert = require('node:assert/strict');
const { io } = require('socket.io-client');

require('./stubFirebase'); // must come before ../src/*
const store = require('../src/store');
const { hashPassword } = require('../src/auth');
const { server } = require('../src/index');

const TABLE_TOKEN = 'tbl-socket-test-01';
const PASSWORD = 'kds-secret-123';

let baseUrl;
let socketUrl;

/* ------------------------------- helpers -------------------------------- */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Open a socket like the SPA does. `beforeConnect` attaches event listeners
 * BEFORE autoConnect, because the server pushes 'notification:count' the
 * instant a staff socket connects — a listener added after `await connect()`
 * can miss it. Always disposes on failure so no open handle hangs the suite.
 */
function connect(authToken = '', beforeConnect) {
  const s = io(socketUrl, { auth: { token: authToken }, transports: ['websocket'], reconnection: false, timeout: 2000, autoConnect: false });
  if (beforeConnect) beforeConnect(s);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { s.disconnect(); reject(new Error('socket connect timed out')); }, 3000);
    s.on('connect', () => { clearTimeout(timer); resolve(s); });
    s.on('connect_error', (err) => { clearTimeout(timer); s.disconnect(); reject(err); });
    s.connect();
  });
}

/** Mimics the fixed client refreshSocketAuth(): swap auth + emit on the live socket. */
function reAuthenticate(socket, token) {
  socket.auth = { token };
  socket.emit('authenticate', token);
}

/** Ask the server to authenticate and wait for the ack. */
function authenticateAck(socket, token) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('authenticate ack timed out')), 3000);
    socket.emit('authenticate', token, (result) => { clearTimeout(timer); resolve(result); });
  });
}

/** Collect every payload of `event` into an array (stable, never throws). */
function collect(socket, event) {
  const got = [];
  socket.on(event, (payload) => got.push(payload));
  return got;
}

/** Resolve once `cond()` is true (or return false after `ms`). */
async function waitFor(cond, ms = 2500, step = 25) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (cond()) return true;
    await sleep(step);
  }
  return cond();
}

async function api(method, url, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const parsed = await res.json().catch(() => null);
  return { status: res.status, body: parsed };
}

/** A guest places an order — the server notifies the 'staff' room. */
async function placeOrder() {
  const res = await api('POST', '/api/public/orders', {
    body: { token: TABLE_TOKEN, items: [{ dish_id: 1, qty: 1 }], type: 'dine_in' },
  });
  assert.equal(res.status, 201, `order failed: ${JSON.stringify(res.body)}`);
  return res.body.order;
}

/* ------------------------------- seeding -------------------------------- */

test.before(async () => {
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  baseUrl = `http://127.0.0.1:${port}`;
  socketUrl = `http://127.0.0.1:${port}`;

  await store.setWithId('settings', 1, {
    cafe_name: 'Socket Cafe', currency: 'INR',
    gst_enabled: 0, gst_percent: 0, service_charge_enabled: 0, service_charge_percent: 0,
    loyalty_percent: 0, invoice_footer: '',
    happy_hour_enabled: 0, happy_hour_start: '16:00', happy_hour_end: '18:00', happy_hour_percent: 10,
    updated_at: store.nowISO(),
  });
  // Kitchen (KDS) and cashier accounts with REAL password hashes so the
  // login endpoint is exercised end-to-end.
  await store.setWithId('users', 1, {
    name: 'KDS Screen', email: 'kds@socket.test', role: 'kitchen',
    is_active: 1, password_hash: hashPassword(PASSWORD), created_at: store.nowISO(),
  });
  await store.setWithId('users', 2, {
    name: 'Casey Cashier', email: 'cashier@socket.test', role: 'cashier',
    is_active: 1, password_hash: hashPassword(PASSWORD), created_at: store.nowISO(),
  });
  await store.setWithId('tables', 1, {
    table_number: 'S1', seats: 2, area: 'Test', is_active: 1,
    status: 'available', token: TABLE_TOKEN, created_at: store.nowISO(),
  });
  await store.setWithId('dishes', 1, {
    dish_name: 'Latte', category_id: null, price: 100, discount_price: null,
    food_type: 'veg', availability_status: 'available', addons: [], sizes: [],
    created_at: store.nowISO(),
  });
});

test.after(async () => {
  await new Promise((resolve) => { server.close(resolve); });
});

/* -------------------------------- tests --------------------------------- */

test('login → authenticate → the live socket receives staff notifications', async () => {
  const socket = await connect(''); // the SPA opens its socket before signing in
  const notifications = collect(socket, 'notification');
  const counts = collect(socket, 'notification:count');

  // Anonymous: a new order must NOT reach this socket…
  await placeOrder();
  await sleep(300);
  assert.equal(notifications.length, 0, 'an anonymous socket is not in the staff room');

  // …and the handshake-only token swap (the old refreshSocketAuth) would
  // never have fixed that: the server reads auth only during the handshake.
  socket.auth = { token: 'not-yet-emitted' };
  await placeOrder();
  await sleep(300);
  assert.equal(notifications.length, 0, 'updating socket.auth alone does not join staff');

  // LOGIN over HTTP, then authenticate the live connection.
  const login = await api('POST', '/api/auth/login', { body: { email: 'kds@socket.test', password: PASSWORD } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  assert.ok(login.body.token, 'login returns a token');

  const ack = await authenticateAck(socket, login.body.token);
  assert.equal(ack.ok, true, JSON.stringify(ack));
  assert.deepEqual(ack.user, { id: 1, name: 'KDS Screen', role: 'kitchen' });

  // The staff seat also delivers the current unread count.
  assert.ok(await waitFor(() => counts.length > 0), 'notification:count arrived after joining staff');

  // Now a new order MUST reach the (still same) connection.
  const order = await placeOrder();
  const got = await waitFor(() => notifications.some((n) => n.type === 'new_order' && n.data && Number(n.data.order_id) === Number(order.id)));
  assert.ok(got, 'the authenticated socket received the new_order notification');
  socket.disconnect();
});

test('refreshSocketAuth-style re-authentication after login delivers the KDS beep stream', async () => {
  // Second staff member, same flow — proves it is not a one-off.
  const login = await api('POST', '/api/auth/login', { body: { email: 'cashier@socket.test', password: PASSWORD } });
  assert.equal(login.status, 200);

  const socket = await connect('');
  reAuthenticate(socket, login.body.token);
  const notifications = collect(socket, 'notification');

  const order = await placeOrder();
  const got = await waitFor(() => notifications.some((n) => n.type === 'new_order' && n.data && Number(n.data.order_id) === Number(order.id)));
  assert.ok(got, 'the re-authenticated cashier received the new_order notification');
  socket.disconnect();
});

test('logout and invalid tokens drop the staff seat; garbage is rejected', async () => {
  const login = await api('POST', '/api/auth/login', { body: { email: 'cashier@socket.test', password: PASSWORD } });
  const socket = await connect('');
  const notifications = collect(socket, 'notification');

  // Garbage token: rejected, no seat.
  const bad = await authenticateAck(socket, 'garbage-token');
  assert.equal(bad.ok, false);
  await placeOrder();
  await sleep(300);
  assert.equal(notifications.length, 0, 'a rejected token never joins staff');

  // Real login → seat → notifications flow…
  assert.equal((await authenticateAck(socket, login.body.token)).ok, true);
  await placeOrder();
  assert.ok(await waitFor(() => notifications.length > 0), 'staff notifications arrive after login');

  // …then LOGOUT (refreshSocketAuth emits the now-empty token): the seat is
  // dropped and notifications stop.
  const ack = await authenticateAck(socket, '');
  assert.equal(ack.ok, false);
  const before = notifications.length;
  await placeOrder();
  await sleep(300);
  assert.equal(notifications.length, before, 'no notifications after logout');
  socket.disconnect();
});

test('switching accounts on a live connection swaps the staff seat', async () => {
  const kds = await api('POST', '/api/auth/login', { body: { email: 'kds@socket.test', password: PASSWORD } });
  const cashier = await api('POST', '/api/auth/login', { body: { email: 'cashier@socket.test', password: PASSWORD } });

  const socket = await connect('');
  const first = await authenticateAck(socket, kds.body.token);
  assert.equal(first.ok, true);
  assert.equal(first.user.id, 1);

  const second = await authenticateAck(socket, cashier.body.token);
  assert.equal(second.ok, true);
  assert.deepEqual(second.user, { id: 2, name: 'Casey Cashier', role: 'cashier' });

  const notifications = collect(socket, 'notification');
  await placeOrder();
  assert.ok(await waitFor(() => notifications.length > 0), 'the new account still receives notifications');
  socket.disconnect();
});

test('a socket connected WITH a valid token joins staff at handshake (unchanged path)', async () => {
  const login = await api('POST', '/api/auth/login', { body: { email: 'kds@socket.test', password: PASSWORD } });
  // Collectors attached BEFORE connecting — the count is pushed at once.
  const counts = [];
  const notifications = [];
  const socket = await connect(login.body.token, (s) => {
    s.on('notification:count', (payload) => counts.push(payload));
    s.on('notification', (payload) => notifications.push(payload));
  });

  assert.ok(await waitFor(() => counts.length > 0), 'the handshake-authenticated socket got its unread count');

  await placeOrder();
  assert.ok(await waitFor(() => notifications.length > 0), 'handshake-authenticated staff receive notifications');
  socket.disconnect();
});
