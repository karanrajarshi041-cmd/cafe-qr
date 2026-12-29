/**
 * Replaces `src/firebase.js` with an in-memory Firestore so the routes can be
 * exercised without any Google credentials. Require this BEFORE anything that
 * pulls in `src/store.js`.
 */
'use strict';

const path = require('path');
const { FakeDb } = require('./fakeFirestore');

const firebasePath = require.resolve(path.join(__dirname, '..', 'src', 'firebase.js'));
const db = new FakeDb();

const fake = {
  db,
  bucket: null,
  probeFirestore: async () => ({ ok: true, ms: 0 }),
};

require.cache[firebasePath] = {
  id: firebasePath,
  filename: firebasePath,
  loaded: true,
  exports: fake,
  children: [],
  paths: [],
};

module.exports = fake;
