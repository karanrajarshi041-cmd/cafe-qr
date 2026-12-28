/**
 * Tiny in-memory TTL cache (single-instance servers only — Render free
 * tier / Cloud Run --max-instances=1, which this app already requires
 * for Socket.IO). Used to avoid re-reading hot Firestore documents
 * (auth user, cafe settings) on every request.
 */
const entries = new Map();

function get(key) {
  const e = entries.get(key);
  if (!e) return undefined;
  if (Date.now() > e.expires) { entries.delete(key); return undefined; }
  return e.value;
}

function set(key, value, ttlMs = 60000) {
  entries.set(key, { value, expires: Date.now() + ttlMs });
}

function invalidate(key) { entries.delete(key); }

function invalidatePrefix(prefix) {
  for (const k of entries.keys()) if (k.startsWith(prefix)) entries.delete(k);
}

function clearAll() { entries.clear(); }

module.exports = { get, set, invalidate, invalidatePrefix, clearAll };
