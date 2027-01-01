/**
 * Public order placement is rate limited per client IP.
 * Runs in its own process so it can set a small limit before the app loads.
 */
'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-please-do-not-use-in-production';
process.env.PUBLIC_ORDER_RATE_LIMIT = '3';
process.env.PUBLIC_ORDER_RATE_WINDOW_MIN = '10';

const test = require('node:test');
const assert = require('node:assert/strict');

require('./stubFirebase'); // must come before ../src/*
const { server } = require('../src/index');

let baseUrl;
test.before(async () => {
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function post(body) {
  return fetch(`${baseUrl}/api/public/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('public order placement is throttled per client IP', async () => {
  // Invalid tokens fail in the handler, but the limiter counts every attempt.
  for (let i = 0; i < 3; i++) {
    const res = await post({ token: 'bad-token-0000', items: [] });
    assert.equal(res.status, 404, 'attempts under the limit reach the handler');
  }
  const blocked = await post({ token: 'bad-token-0000', items: [] });
  assert.equal(blocked.status, 429);
  const body = await blocked.json();
  assert.match(String(body.error), /Too many orders/);
  assert.ok(blocked.headers.get('ratelimit-policy') || blocked.headers.get('ratelimit'), 'draft-7 rate limit headers are sent');
});

test('order-status polling is not throttled by the order limit', async () => {
  for (let i = 0; i < 5; i++) {
    const res = await fetch(`${baseUrl}/api/public/orders/bad-token-0000`);
    assert.notEqual(res.status, 429, 'GET /orders/:token stays available');
  }
});
