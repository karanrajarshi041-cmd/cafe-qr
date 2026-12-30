/**
 * Firestore data layer.
 *
 * Replaces the old synchronous SQLite layer (db.js). Design goals:
 *  - Keep the exact API response shapes the React frontend already expects:
 *    numeric `id`s, 1/0 flags, ISO-string timestamps, snake_case fields.
 *    Document IDs are the string form of the old integer primary keys, and
 *    every document also stores the numeric `id` field, so nothing in the
 *    client (which liberally wraps ids in Number(...)) needs to change.
 *  - One collection per former SQLite table. Join tables that were pure
 *    links are denormalized instead of queried:
 *      order_items  -> embedded `items` array on each order document
 *      bill_orders  -> `orderIds` array on each bill document
 *    Tables that are referenced by many rows stay collections
 *    (recipes, payments, refunds, stock_movements, ...).
 *  - All functions are async. Callers must await them.
 */
const fs = require('fs');
const path = require('path');
const { db, bucket } = require('./firebase');

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads');

const COLLECTIONS = [
  'settings', 'branches', 'users', 'activity_logs', 'attendance', 'categories',
  'dishes', 'recipes', 'tables', 'reservations', 'table_sessions', 'customers',
  'orders', 'bills', 'payments', 'refunds', 'coupons', 'feedback', 'suppliers',
  'ingredients', 'purchases', 'stock_movements', 'notifications', 'counters',
  // One document per unique value (email, phone, coupon code, table number,
  // open session per table, order→bill). See unique.js.
  'unique_keys',
];

/* ------------------------------ primitives ------------------------------ */

const col = (name) => db.collection(name);
const ref = (name, id) => col(name).doc(String(id));

function toNumericId(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Remove undefined values (Firestore rejects them); deep-clean objects/arrays. */
function clean(value) {
  if (Array.isArray(value)) return value.map((v) => (v === undefined ? null : clean(v)));
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = clean(v);
    }
    return out;
  }
  return value;
}

function parseSnap(snap) {
  if (!snap.exists) return null;
  const data = snap.data() || {};
  const numericDocId = /^\d+$/.test(snap.id) ? Number(snap.id) : null;
  return { ...data, id: data.id !== undefined && data.id !== null ? toNumericId(data.id) ?? data.id : (numericDocId ?? snap.id) };
}

const nowISO = () => new Date().toISOString();
const todayISO = () => new Date().toISOString().slice(0, 10);

/** YYYY-MM-DD part of an ISO/SQLite datetime string (or '' when absent). */
function datePart(v) {
  if (!v) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

/** Parse a stored datetime string ('YYYY-MM-DD HH:MM:SS' or ISO) into a Date. */
function toDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  const s = String(v);
  const d = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? new Date(`${s.replace(' ', 'T')}Z`) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** addons/sizes/data were JSON text in SQLite; tolerate both shapes. */
function parseArray(v, fallback = []) {
  if (Array.isArray(v)) return v;
  if (v === null || v === undefined || v === '') return fallback;
  if (typeof v === 'string') { try { const p = JSON.parse(v); return Array.isArray(p) ? p : fallback; } catch { return fallback; } }
  return fallback;
}

function parseObject(v, fallback = null) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return fallback; } }
  return fallback;
}

/* ------------------------------- counters ------------------------------- */

/**
 * Atomic counter stored as a single document in `counters`.
 * Entity-id counters live at `id_<collection>`, human document-number
 * counters (ORD-0001 / INV-0001) at `num_<kind>`.
 */
async function reserveIds(collection, count = 1) {
  const counterRef = ref('counters', `id_${collection}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(counterRef);
    const current = snap.exists ? Number(snap.data().value || 0) : 0;
    tx.set(counterRef, { name: `id_${collection}`, value: current + count });
    return current + 1; // first reserved id
  });
}

/**
 * Raise an entity-id counter to at least `value`, transactionally.
 * The old read-then-set version could move the counter BACKWARDS: it read
 * the current value, concurrent creates pushed it higher, then the stale
 * writer overwrote it with its lower target — and the next creates reused
 * ids that already existed, silently overwriting those documents
 * (restore/import bump counters per collection after writing, exactly
 * while the live server may be creating records).
 */
async function setEntityCounter(collection, value) {
  const target = Number(value) || 0;
  if (!(target > 0)) return;
  const counterRef = ref('counters', `id_${collection}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(counterRef);
    const current = snap.exists ? Number(snap.data().value || 0) : 0;
    if (target > current) tx.set(counterRef, { name: `id_${collection}`, value: target });
  });
}

async function getEntityCounter(collection) {
  const snap = await ref('counters', `id_${collection}`).get();
  return snap.exists ? Number(snap.data().value || 0) : 0;
}

async function nextCounterValue(docId) {
  const counterRef = ref('counters', docId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(counterRef);
    const current = snap.exists ? Number(snap.data().value || 0) : 0;
    const next = current + 1;
    tx.set(counterRef, { name: docId, value: next });
    return next;
  });
}

/** Human-readable document number, e.g. ORD-0042 / INV-0007 (was db.nextNumber). */
async function nextNumber(kind, prefix, width = 4) {
  const value = await nextCounterValue(`num_${kind}`);
  return `${prefix}-${String(value).padStart(width, '0')}`;
}

/**
 * Raise a document-number counter (ORD-/INV-) to at least `value`.
 * Raise-only and transactional, for the same reason as setEntityCounter:
 * resetting it backwards (demo-data regeneration used to set it to the
 * demo sequence unconditionally) made the next real order reuse a number
 * that already existed. Demo numbers are generated from a local sequence
 * and the demo collections are wiped first, so keeping the counter high
 * is both safe and collision-free.
 */
async function setNumberCounter(kind, value) {
  const target = Number(value) || 0;
  if (!(target > 0)) return;
  const counterRef = ref('counters', `num_${kind}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(counterRef);
    const current = snap.exists ? Number(snap.data().value || 0) : 0;
    if (target > current) tx.set(counterRef, { name: `num_${kind}`, value: target });
  });
}

async function getNumberCounter(kind) {
  const snap = await ref('counters', `num_${kind}`).get();
  return snap.exists ? Number(snap.data().value || 0) : 0;
}

/* -------------------------------- CRUD ---------------------------------- */

async function getById(collection, id) {
  const nid = toNumericId(id);
  if (nid === null && (id === null || id === undefined || id === '')) return null;
  const snap = await ref(collection, nid === null ? id : nid).get();
  return parseSnap(snap);
}

async function setWithId(collection, id, data) {
  const nid = toNumericId(id) ?? id;
  const doc = { ...clean(data), id: nid };
  await ref(collection, nid).set(doc);
  return doc;
}

/** Create a document with the next numeric id for the collection. */
async function add(collection, data) {
  const id = await reserveIds(collection, 1);
  const doc = { ...clean(data), id };
  await ref(collection, id).set(doc);
  return doc;
}

async function update(collection, id, patch, { readBack = true } = {}) {
  const cleaned = clean(patch);
  if (!Object.keys(cleaned).length) return readBack ? getById(collection, id) : null;
  await ref(collection, id).update(cleaned);
  // Most mutation routes either return the document or fetch it again for a
  // response. Opt out of the extra read when the caller only needs the write.
  return readBack ? getById(collection, id) : null;
}

async function remove(collection, id) {
  await ref(collection, id).delete();
}

function sortByIdAsc(rows) {
  return rows.sort((a, b) => {
    const an = Number(a.id), bn = Number(b.id);
    if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
    return String(a.id).localeCompare(String(b.id));
  });
}

/** All documents in a collection, ordered by numeric id ascending. */
async function list(collection) {
  const snap = await col(collection).get();
  return sortByIdAsc(snap.docs.map(parseSnap).filter(Boolean));
}

/**
 * Documents where field == value (single-field equality, no composite index needed).
 * Optional orderBy/limit are applied by Firestore (on the same field, so
 * still no composite index) — callers that sliced in memory after
 * downloading every match use them to bound reads. When orderBy is given
 * the query order is preserved instead of re-sorting by id.
 */
async function findWhere(collection, field, value, opts = {}) {
  let q = col(collection).where(field, '==', value);
  if (opts.orderByField) q = q.orderBy(opts.orderByField, opts.orderDirection || 'asc');
  if (opts.limit) q = q.limit(opts.limit);
  const snap = await q.get();
  const rows = snap.docs.map(parseSnap).filter(Boolean);
  return opts.orderByField ? rows : sortByIdAsc(rows);
}

async function findOneWhere(collection, field, value) {
  const rows = await findWhere(collection, field, value);
  return rows.length ? rows[0] : null;
}

/** Documents whose array field contains value (used for bills.orderIds). */
async function findArrayContains(collection, field, value) {
  const snap = await col(collection).where(field, 'array-contains', value).get();
  return sortByIdAsc(snap.docs.map(parseSnap).filter(Boolean));
}

/**
 * Targeted queries (read optimisation). Firestore bills per document
 * returned, so querying only matching docs costs far less than list().
 * Each helper uses a SINGLE field (equality / in / one range / orderBy),
 * which is served by Firestore's automatic single-field indexes — no
 * composite index definitions needed.
 */
async function findWhereIn(collection, field, values) {
  const vals = [...new Set((values || []).filter((v) => v !== undefined && v !== null))];
  if (!vals.length) return [];
  const out = [];
  for (let i = 0; i < vals.length; i += 30) {
    const snap = await col(collection).where(field, 'in', vals.slice(i, i + 30)).get();
    out.push(...snap.docs.map(parseSnap).filter(Boolean));
  }
  return sortByIdAsc(out);
}

/**
 * Docs where field >= gteValue (if given) and field < ltValue (if given),
 * optionally ordered/limited — all on the SAME field, so no composite
 * index is required. String date bounds ('YYYY-MM-DD') work for both ISO
 * ('YYYY-MM-DDTHH:mm:ss.sssZ') and SQLite ('YYYY-MM-DD HH:mm:ss') values
 * because both sort lexicographically by date first.
 */
async function queryRange(collection, field, gteValue = null, ltValue = null, opts = {}) {
  let q = col(collection);
  if (field) {
    if (gteValue !== null && gteValue !== undefined) q = q.where(field, '>=', gteValue);
    if (ltValue !== null && ltValue !== undefined) q = q.where(field, '<', ltValue);
  }
  if (opts.orderByField) q = q.orderBy(opts.orderByField, opts.orderDirection || 'asc');
  if (opts.limit) q = q.limit(opts.limit);
  const snap = await q.get();
  return snap.docs.map(parseSnap).filter(Boolean);
}

/** Count docs where field == value via a count aggregation (billed ~1 read/1000 docs). */
async function countWhere(collection, field, value) {
  const snap = await col(collection).where(field, '==', value).count().get();
  return Number(snap.data().count || 0);
}

/** Count an entire collection without downloading its documents. */
async function countCollection(collection) {
  const snap = await col(collection).count().get();
  return Number(snap.data().count || 0);
}

/** Fetch many docs by id in one round trip (still 1 billed read per doc found). */
async function getMany(collection, ids) {
  const uniq = [...new Set((ids || []).filter((v) => v !== null && v !== undefined && v !== ''))];
  if (!uniq.length) return [];
  const snaps = await db.getAll(...uniq.map((id) => ref(collection, id)));
  return snaps.map(parseSnap).filter(Boolean);
}

/** Delete every document in a collection (batched, <=450 writes per commit). */
async function deleteAll(collection) {
  const snap = await col(collection).get();
  let batch = db.batch();
  let n = 0;
  for (const doc of snap.docs) {
    batch.delete(doc.ref);
    n++;
    if (n % 450 === 0) { await batch.commit(); batch = db.batch(); }
  }
  if (n % 450 !== 0) await batch.commit();
  return snap.size;
}

async function commitWrites(writes) {
  for (let i = 0; i < writes.length; i += 450) {
    const batch = db.batch();
    for (const w of writes.slice(i, i + 450)) {
      if (w.type === 'set') batch.set(w.ref, clean(w.data), w.data && w.merge ? { merge: true } : undefined);
      else if (w.type === 'update') batch.update(w.ref, clean(w.data));
      else if (w.type === 'delete') batch.delete(w.ref);
    }
    await batch.commit();
  }
}

/* ------------------------------ file uploads ----------------------------- */

/**
 * Store an uploaded file. Prefers Firebase Storage (survives ephemeral
 * Cloud Run filesystems); falls back to the local uploads directory so
 * laptop development without a Storage bucket still works.
 * Returns the URL to store in the database.
 */
async function uploadBuffer(buffer, destPath, contentType) {
  const safeDest = String(destPath).replace(/^\/+/, '').split('/').map((s) => s.replace(/\.\./g, '')).join('/');
  if (bucket) {
    try {
      const file = bucket.file(safeDest);
      await file.save(buffer, { contentType: contentType || 'application/octet-stream', resumable: false });
      try {
        await file.makePublic();
        return `https://storage.googleapis.com/${bucket.name}/${encodeURI(safeDest)}`;
      } catch (_) {
        const [url] = await file.getSignedUrl({ action: 'read', expires: Date.now() + 10 * 365 * 24 * 3600 * 1000 });
        return url;
      }
    } catch (e) {
      console.error('[storage] Firebase Storage upload failed, falling back to disk:', e.message);
    }
  }
  const localPath = path.join(UPLOAD_DIR, safeDest);
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  fs.writeFileSync(localPath, buffer);
  return `/uploads/${safeDest}`;
}

/** Load the cafe logo as a Buffer for embedding in PDF quotes/QR posters. */
async function loadLogoBuffer(logo) {
  if (!logo) return null;
  try {
    if (/^https?:\/\//i.test(logo)) {
      const res = await fetch(logo);
      if (!res.ok) return null;
      return Buffer.from(await res.arrayBuffer());
    }
    const rel = String(logo).replace(/^\/uploads\//, '');
    const p = path.join(UPLOAD_DIR, rel);
    if (fs.existsSync(p)) return fs.readFileSync(p);
  } catch (_) { /* ignore */ }
  return null;
}

/** Wrap async Express handlers so rejections reach the error middleware. */
function ah(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

module.exports = {
  db, col, ref, bucket, UPLOAD_DIR, COLLECTIONS,
  clean, parseSnap, toNumericId, nowISO, todayISO, datePart, toDate, parseArray, parseObject,
  reserveIds, setEntityCounter, getEntityCounter, nextNumber, setNumberCounter, getNumberCounter,
  getById, setWithId, add, update, remove, list, findWhere, findOneWhere, findArrayContains,
  findWhereIn, queryRange, countWhere, countCollection, getMany,
  deleteAll, commitWrites, sortByIdAsc,
  uploadBuffer, loadLogoBuffer, ah,
};
