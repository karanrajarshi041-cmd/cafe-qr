/**
 * Keyed async mutex (single-process).
 *
 * Firestore gives us serialisable transactions for the paths that use them
 * (unique claims, counters, stock deduction), but several money paths are
 * read-modify-write sequences over multiple documents (check due -> record
 * payment -> recompute totals; check refundable -> record refund; merge
 * orders -> rewrite orderIds). Two concurrent requests interleaved those
 * steps and charged/refunded twice, or lost one merge.
 *
 * This app already assumes a single instance (Socket.IO rooms and the
 * in-memory caches in cache.js/util.js do not work multi-instance), so a
 * per-key promise-chain lock held for the whole operation is the correct
 * granularity here. Firestore transactions remain the cross-process guard
 * for the paths that already use them.
 *
 * Re-entrancy: AsyncLocalStorage tracks the keys held by the current async
 * chain, so a handler holding `bill:5` may call helpers that also try to
 * acquire `bill:5` (e.g. recomputeBill) without deadlocking.
 */
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();
const tails = new Map(); // key -> Promise that resolves when the queue tail frees

function withLock(key, fn) {
  const held = als.getStore();
  if (held && held.has(key)) return fn();
  const prev = tails.get(key) || Promise.resolve();
  let release;
  const acquired = new Promise((resolve) => { release = resolve; });
  const tail = prev.then(() => acquired);
  tails.set(key, tail);
  return prev.then(async () => {
    const next = new Set(held || []);
    next.add(key);
    try {
      return await als.run(next, fn);
    } finally {
      release();
      if (tails.get(key) === tail) tails.delete(key);
    }
  });
}

module.exports = { withLock };
