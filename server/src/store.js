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

/**
 * Cafe timezone. Stored timestamps are UTC instants (ISO strings), but every
 * "day" concept (today's sales, attendance day, report buckets, dish time
 * windows, happy hour) must use the cafe's local day — the old code used the
 * UTC date / server-local time, which on Render (UTC) put day boundaries at
 * 05:30 IST. Override with CAFE_TIMEZONE (IANA name); a per-cafe `timezone`
 * setting in the settings doc takes precedence for happy-hour/menu windows.
 */
const CAFE_TIMEZONE = process.env.CAFE_TIMEZONE || 'Asia/Kolkata';
if (!process.env.TZ) process.env.TZ = CAFE_TIMEZONE;

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads');

const COLLECTIONS = [
  'settings', 'branches', 'users', 'activity_logs', 'attendance', 'categories',
  'dishes', 'recipes', 'tables', 'reservations', 'table_sessions', 'customers',
  'orders', 'bills', 'payments', 'refunds', 'coupons', 'feedback', 'suppliers',
  'ingredients', 'purchases', 'stock_movements', 'notifications', 'counters',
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

/* --------------------------- timezone helpers --------------------------- */

function isValidTimezone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch (_) {
    return false;
  }
}

const tzFormatters = new Map();
function tzFormatter(tz, kind) {
  const zone = isValidTimezone(tz) ? tz : CAFE_TIMEZONE;
  const key = `${zone}:${kind}`;
  if (!tzFormatters.has(key)) {
    tzFormatters.set(key, new Intl.DateTimeFormat('en-CA', kind === 'date'
      ? { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }
      : { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  }
  return tzFormatters.get(key);
}

/** 'YYYY-MM-DD' calendar date of `date` in `tz` (default: cafe timezone). */
function dateInTz(date, tz = CAFE_TIMEZONE) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return tzFormatter(tz, 'date').format(d); // en-CA formats as YYYY-MM-DD
}

/** 'HH:MM' wall-clock time of `date` in `tz` (default: cafe timezone). */
function timeHMInTz(date, tz = CAFE_TIMEZONE) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return tzFormatter(tz, 'time').format(d);
}

/** Minutes since midnight in `tz` — for happy-hour / dish-window checks. */
function minutesInTz(date, tz = CAFE_TIMEZONE) {
  const hm = timeHMInTz(date, tz).split(':').map(Number);
  return (hm[0] || 0) * 60 + (hm[1] || 0);
}

/** Today's date (YYYY-MM-DD) in the cafe timezone — NOT the UTC date. */
const todayISO = (tz = CAFE_TIMEZONE) => dateInTz(new Date(), tz);

/** Add `n` days to a YYYY-MM-DD string (pure calendar math, timezone-safe). */
function addDaysToDateStr(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * YYYY-MM-DD part of a stored datetime, in the cafe timezone. Date-only
 * strings pass through; instants are converted properly (they used to be
 * sliced in UTC, shifting day boundaries by the cafe's UTC offset).
 */
function datePart(v, tz = CAFE_TIMEZONE) {
  if (!v) return '';
  if (v instanceof Date) return dateInTz(v, tz);
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = toDate(s);
  return d ? dateInTz(d, tz) : s.slice(0, 10);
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

async function setEntityCounter(collection, value) {
  const current = await getEntityCounter(collection);
  if (Number(value) > current) {
    await ref('counters', `id_${collection}`).set({ name: `id_${collection}`, value: Number(value) });
  }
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

async function setNumberCounter(kind, value) {
  await ref('counters', `num_${kind}`).set({ name: `num_${kind}`, value: Number(value) });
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

/** Documents where field == value (single-field equality, no composite index needed). */
async function findWhere(collection, field, value) {
  const snap = await col(collection).where(field, '==', value).get();
  return sortByIdAsc(snap.docs.map(parseSnap).filter(Boolean));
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
  // Stored timestamps are UTC ISO strings, while callers pass cafe-local
  // date bounds ('YYYY-MM-DD'). Widen date-only bounds by one day on each
  // side so the few hours around midnight (UTC offset) are never missed by
  // the server-side filter; callers re-filter exactly with datePart().
  const widen = (v, delta) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
    ? addDaysToDateStr(v, delta) : v);
  let q = col(collection);
  if (field) {
    if (gteValue !== null && gteValue !== undefined) q = q.where(field, '>=', widen(gteValue, -1));
    if (ltValue !== null && ltValue !== undefined) q = q.where(field, '<', widen(ltValue, 1));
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
      if (w.type === 'set') {
        // `merge` is a write option, never a stored field (the old code
        // checked w.merge but left w.data.merge in the document).
        const { merge, ...data } = w.data || {};
        batch.set(w.ref, clean(data), (w.merge || merge) ? { merge: true } : undefined);
      }
      else if (w.type === 'update') batch.update(w.ref, clean(w.data));
      else if (w.type === 'delete') batch.delete(w.ref);
    }
    await batch.commit();
  }
}

/* --------------------- transactions & uniqueness ------------------------ */
/**
 * Firestore has no UNIQUE constraints and no multi-document atomicity unless
 * you use transactions. Every money/stock mutation and every "unique value"
 * (user email, customer phone, coupon code, table number, one open session
 * per table, one attendance row per user per day, ...) therefore goes
 * through the helpers below, which run inside db.runTransaction().
 *
 * Uniqueness is enforced with claim documents in `unique_keys`:
 *   id    = `<collection>.<field>.<encoded value>`
 *   data  = { collection, field, value, entity_id, created_at }
 * insertUnique/updateWithUniques create/move claims in the SAME transaction
 * as the entity write, so two concurrent creates cannot both win. A legacy
 * pre-check (findOneWhere) also runs first, which covers documents created
 * before claims existed (imported SQLite data has no claims).
 *
 * IMPORTANT transaction discipline: Firestore transaction reads do not see
 * the transaction's own writes, so every helper below performs ALL reads
 * before ANY writes. Also reserve each collection's id counter at most once
 * per transaction (txReserveIds reads the counter doc, then writes it).
 */

const transact = (fn) => db.runTransaction(fn);

function encodeKeyPart(v) {
  let out = '';
  for (const ch of String(v)) {
    if (/[A-Za-z0-9-]/.test(ch)) out += ch;
    else if (ch === '_') out += '__';
    else out += `_x${ch.codePointAt(0).toString(16)}_`;
  }
  return out;
}

const uniqueRefId = (collection, field, value) =>
  `${collection}.${field}.${encodeKeyPart(value)}`;
const uniqueRef = (collection, field, value) => ref('unique_keys', uniqueRefId(collection, field, value));

function duplicateError(field) {
  const e = new Error(`Duplicate value for unique field "${field}"`);
  e.code = 'DUPLICATE_UNIQUE';
  e.field = field;
  return e;
}
const isDuplicateError = (e) => !!e && e.code === 'DUPLICATE_UNIQUE';

const isBlankUnique = (v) => v === null || v === undefined || v === '';

async function assertNoLegacyDuplicate(collection, field, value, excludeId) {
  if (isBlankUnique(value)) return;
  const existing = await findOneWhere(collection, field, value);
  if (existing && Number(existing.id) !== Number(excludeId)) throw duplicateError(field);
}

/** Reserve `count` ids for a collection inside transaction `tx`. Returns the first id. */
async function txReserveIds(tx, collection, count = 1) {
  const counterRef = ref('counters', `id_${collection}`);
  const snap = await tx.get(counterRef);
  const current = snap.exists ? Number(snap.data().value || 0) : 0;
  tx.set(counterRef, { name: `id_${collection}`, value: current + count });
  return current + 1;
}

/**
 * Atomically create a document with the next numeric id AND claim each
 * unique field. `uniques`: [{ field, value }] with already-normalised
 * values (lower-cased email, upper-cased coupon code, digits-only phone…).
 * Throws a DUPLICATE_UNIQUE error (err.field set) when a value is taken.
 */
async function insertUnique(collection, data, uniques = []) {
  const active = (uniques || []).filter((u) => !isBlankUnique(u.value));
  for (const u of active) await assertNoLegacyDuplicate(collection, u.field, u.value, null);
  return db.runTransaction(async (tx) => {
    const claims = [];
    for (const u of active) {
      const r = uniqueRef(collection, u.field, u.value);
      const s = await tx.get(r);
      if (s.exists) throw duplicateError(u.field);
      claims.push({ u, r });
    }
    const id = await txReserveIds(tx, collection, 1);
    const doc = { ...clean(data), id };
    tx.create(ref(collection, id), doc);
    for (const { u, r } of claims) {
      tx.create(r, { collection, field: u.field, value: String(u.value), entity_id: id, created_at: nowISO() });
    }
    return doc;
  });
}

/**
 * Atomically patch a document and move/remove unique claims.
 * `changes`: [{ field, oldValue, newValue }] — only fields whose stored
 * unique value actually changes need to be listed. All reads happen before
 * all writes (see transaction discipline above).
 */
async function updateWithUniques(collection, id, patch, changes = []) {
  const active = (changes || [])
    .filter((c) => String(c.newValue ?? '') !== String(c.oldValue ?? ''));
  for (const c of active) {
    if (!isBlankUnique(c.newValue)) await assertNoLegacyDuplicate(collection, c.field, c.newValue, id);
  }
  return db.runTransaction(async (tx) => {
    const entityRef = ref(collection, id);
    const snap = await tx.get(entityRef);
    if (!snap.exists) {
      const e = new Error('Document not found');
      e.code = 5; // NOT_FOUND, matches Firestore's missing-doc error
      throw e;
    }
    // ---- read phase ----
    const plans = [];
    for (const c of active) {
      let newSnap = null;
      let oldSnap = null;
      if (!isBlankUnique(c.newValue)) {
        newSnap = await tx.get(uniqueRef(collection, c.field, c.newValue));
        if (newSnap.exists && Number(newSnap.data().entity_id) !== Number(id)) throw duplicateError(c.field);
      }
      if (!isBlankUnique(c.oldValue)) {
        oldSnap = await tx.get(uniqueRef(collection, c.field, c.oldValue));
      }
      plans.push({ c, newSnap, oldSnap });
    }
    // ---- write phase ----
    const cleaned = clean(patch);
    if (Object.keys(cleaned).length) tx.update(entityRef, cleaned);
    for (const { c, newSnap, oldSnap } of plans) {
      if (oldSnap && oldSnap.exists && Number(oldSnap.data().entity_id) === Number(id)) {
        tx.delete(uniqueRef(collection, c.field, c.oldValue));
      }
      if (!isBlankUnique(c.newValue) && !(newSnap && newSnap.exists)) {
        tx.create(uniqueRef(collection, c.field, c.newValue), {
          collection, field: c.field, value: String(c.newValue),
          entity_id: Number(id), created_at: nowISO(),
        });
      }
    }
    return { ...parseSnap(snap), ...cleaned, id: Number(id) };
  });
}

/**
 * Release unique claims owned by a document (call BEFORE deleting the
 * document, so a crash cannot leak a claim that blocks the value forever —
 * a missing claim only risks a duplicate, which the legacy pre-check in
 * insertUnique still catches).
 */
async function releaseUniques(collection, id, uniques = []) {
  const active = (uniques || []).filter((u) => !isBlankUnique(u.value));
  if (!active.length) return;
  await db.runTransaction(async (tx) => {
    const plans = [];
    for (const u of active) {
      const r = uniqueRef(collection, u.field, u.value);
      plans.push({ r, s: await tx.get(r) });
    }
    for (const { r, s } of plans) {
      if (s.exists && Number(s.data().entity_id) === Number(id)) tx.delete(r);
    }
  });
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
  CAFE_TIMEZONE, isValidTimezone, dateInTz, timeHMInTz, minutesInTz, addDaysToDateStr,
  reserveIds, setEntityCounter, getEntityCounter, nextNumber, setNumberCounter, getNumberCounter,
  getById, setWithId, add, update, remove, list, findWhere, findOneWhere, findArrayContains,
  findWhereIn, queryRange, countWhere, countCollection, getMany,
  deleteAll, commitWrites, sortByIdAsc,
  transact, txReserveIds, insertUnique, updateWithUniques, releaseUniques,
  uniqueRef, uniqueRefId, duplicateError, isDuplicateError,
  uploadBuffer, loadLogoBuffer, ah,
};
