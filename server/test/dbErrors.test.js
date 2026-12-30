/**
 * describeDatabaseError must not blame the database/credentials for a
 * missing record: Firestore reports update-on-missing-document as
 * NOT_FOUND, which used to be explained to staff as "the database was not
 * found — check FIREBASE_PROJECT_ID".
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { describeDatabaseError } = require('../src/dbErrors');

test('update on a missing document is a 404 record problem, not a database outage', () => {
  const err = new Error('5 NOT_FOUND: No document to update: cafe-qr/databases/(default)/documents/bills/42');
  err.code = 5;
  const described = describeDatabaseError(err);
  assert.ok(described);
  assert.equal(described.status, 404);
  assert.equal(described.body.code, 'NOT_FOUND');
  assert.match(described.body.error, /no longer exists/i);
  assert.doesNotMatch(described.body.error, /FIREBASE_PROJECT_ID/);
});

test('genuine database errors keep their status-code translation', () => {
  const err = new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.');
  err.code = 8;
  const described = describeDatabaseError(err);
  assert.ok(described);
  assert.equal(described.body.code, 'RESOURCE_EXHAUSTED');
  assert.equal(described.status, 503);
});

test('plain application errors are not classified as database errors', () => {
  assert.equal(describeDatabaseError(new TypeError('cannot read property x of undefined')), null);
});
