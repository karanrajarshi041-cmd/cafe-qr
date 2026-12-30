/**
 * Unique-key claims.
 *
 * Firestore has no unique indexes, so the usual "SELECT then INSERT" check in
 * a route is a race: two concurrent requests both see "not taken" and both
 * insert. Emails, phone numbers, coupon codes, category slugs, table numbers,
 * open table sessions and order→bill links all relied on that pattern.
 *
 * The fix is a `unique_keys` collection holding one document per unique
 * value. The document id is derived from the value, so the two writers fight
 * over the SAME document, and Firestore's transaction retry logic serialises
 * them: exactly one claim succeeds.
 *
 * Every claim is owned by the row that claimed it (owner_id), which makes
 * release safe and makes "re-claim with the same value from the same row" a
 * no-op — that is what an update that does not change the value needs.
 *
 * Usage (create):
 *   const id = await store.reserveIds('users', 1);
 *   if (!await claim('user_email', email, id)) return 409;
 *   await store.setWithId('users', id, { ... });
 */
const store = require('./store');

const COLLECTION = 'unique_keys';

/** Firestore-safe document id for a (scope, value) pair. */
function claimId(scope, value) {
  return `${scope}__${Buffer.from(String(value).trim().toLowerCase(), 'utf8').toString('base64url')}`;
}

function normalise(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim().toLowerCase();
}

/**
 * Orphan-claim healing.
 *
 * Every create path here is two-phase (claim the value, then write the
 * owning document), so a crash in between leaves a claim whose owner
 * document never appears — and the value (an email, a table number, a
 * coupon code) stays "already exists" forever, because the claim check
 * runs before any look at whether the owner actually exists.
 *
 * A claim is considered stale (safe to take over) when:
 *  - the owner document exists but no longer holds the claimed value
 *    (it was edited, anonymised, or this claim survived a restore), or
 *  - the owner document is gone AND the claim is older than 30s.
 * The age guard matters: a claim can legitimately precede its document by
 * a few hundred ms while the winner is mid-create, and stealing that
 * claim would reopen the exact duplicate race the claim exists to close.
 * Scopes without a `field` (bill_order, table_session, attendance) use
 * the age rule only. Singleton claims (owner_id null) never heal.
 */
const HEALING = {
  user_email: { collection: 'users', field: 'email' },
  category_slug: { collection: 'categories', field: 'slug' },
  table_number: { collection: 'tables', field: 'table_number' },
  table_token: { collection: 'tables', field: 'token' },
  coupon_code: { collection: 'coupons', field: 'code' },
  customer_phone: { collection: 'customers', field: 'phone' },
  bill_order: { collection: 'bills' },
  table_session: { collection: 'table_sessions' },
  attendance_user_day: { collection: 'attendance' },
};
const STALE_CLAIM_MS = 30000;

async function isStaleClaim(scope, claimData, normalised) {
  const spec = HEALING[scope];
  if (!spec || !claimData) return false;
  if (claimData.owner_id === null || claimData.owner_id === undefined) return false;
  const owner = await store.getById(spec.collection, claimData.owner_id).catch(() => null);
  if (!owner) {
    const created = store.toDate(claimData.created_at);
    return !created || (Date.now() - created.getTime() > STALE_CLAIM_MS);
  }
  if (spec.field) {
    const ownerValue = owner[spec.field];
    if (ownerValue === null || ownerValue === undefined) return true;
    if (normalise(ownerValue) !== normalised) return true;
  }
  return false;
}

/**
 * Try to claim `value` for `ownerId`.
 * Returns true when the claim is (or already was) held by this owner.
 */
async function claim(scope, value, ownerId = null) {
  const normalised = normalise(value);
  if (!normalised) return true; // nothing to protect (NULL/empty is not unique)
  const ref = store.ref(COLLECTION, claimId(scope, normalised));

  // Heal a stale claim left by a crashed create or a restore (see above).
  // The transaction below re-checks ownership, so two healers racing to
  // take over still produce exactly one winner.
  const existing = await store.getById(COLLECTION, claimId(scope, normalised)).catch(() => null);
  if (existing && !(ownerId !== null && ownerId !== undefined
    && existing.owner_id !== null && existing.owner_id !== undefined
    && Number(existing.owner_id) === Number(ownerId))
    && await isStaleClaim(scope, existing, normalised)) {
    await ref.delete().catch(() => {});
  }
  return store.db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const data = snap.data() || {};
      // Same owner re-claiming its own value (an update that did not change
      // the field) is always fine.
      return ownerId !== null && data.owner_id !== null && data.owner_id !== undefined
        && Number(data.owner_id) === Number(ownerId);
    }
    tx.set(ref, {
      scope,
      value: normalised,
      owner_id: ownerId === null || ownerId === undefined ? null : ownerId,
      created_at: store.nowISO(),
    });
    return true;
  });
}

/** Give a claim back (row deleted / field cleared). Only the owner may release. */
async function release(scope, value, ownerId = null) {
  const normalised = normalise(value);
  if (!normalised) return false;
  const ref = store.ref(COLLECTION, claimId(scope, normalised));
  return store.db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const data = snap.data() || {};
    const owns = ownerId === null || ownerId === undefined
      ? data.owner_id === null || data.owner_id === undefined
      : data.owner_id !== null && data.owner_id !== undefined && Number(data.owner_id) === Number(ownerId);
    if (!owns) return false;
    tx.delete(ref);
    return true;
  });
}

/**
 * Drop a claim regardless of who holds it. Only for recovering a claim whose
 * owner vanished without writing its row (a crash between claim and create).
 */
async function forceRelease(scope, value) {
  const normalised = normalise(value);
  if (!normalised) return false;
  await store.ref(COLLECTION, claimId(scope, normalised)).delete();
  return true;
}

/**
 * Claim several values for one owner, all-or-nothing: if any value is already
 * taken by somebody else, the ones just claimed are released again so no
 * half-claimed order stays locked out of billing.
 */
async function claimAll(scope, values, ownerId = null) {
  const taken = [];
  for (const value of values) {
    const ok = await claim(scope, value, ownerId);
    if (!ok) {
      for (const held of taken) await release(scope, held, ownerId);
      return { ok: false, value };
    }
    taken.push(value);
  }
  return { ok: true, value: null };
}

async function releaseAll(scope, values, ownerId = null) {
  for (const value of values) await release(scope, value, ownerId);
}

/**
 * Rebuild every claim from the documents currently in the database.
 *
 * Backups deliberately exclude `unique_keys` (they are derived state), so
 * a restore — or the one-off SQLite import — must recreate them, and must
 * also DROP claims left over from whatever data was there before:
 * otherwise values that no longer exist stay blocked forever ("already
 * exists" for an email/table/coupon that is nowhere in the database),
 * while values that do exist have no claim protecting them. Call after
 * any bulk rewrite of the collections (restore, migrate:sqlite).
 */
async function rebuildClaimsFromDb() {
  await store.deleteAll(COLLECTION);
  const [users, categories, tables, coupons, customers, bills, sessions, attendance] = await Promise.all([
    store.list('users'), store.list('categories'), store.list('tables'),
    store.list('coupons'), store.list('customers'), store.list('bills'),
    store.list('table_sessions'), store.list('attendance'),
  ]);
  for (const u of users) if (u.email) await claim('user_email', u.email, u.id);
  for (const c of categories) if (c.slug) await claim('category_slug', c.slug, c.id);
  for (const t of tables) {
    if (t.table_number) await claim('table_number', t.table_number, t.id);
    if (t.token) await claim('table_token', t.token, t.id);
  }
  for (const c of coupons) if (c.code) await claim('coupon_code', c.code, c.id);
  for (const c of customers) if (c.phone) await claim('customer_phone', c.phone, c.id);
  for (const b of bills) {
    for (const oid of Array.isArray(b.orderIds) ? b.orderIds : []) await claim('bill_order', oid, b.id);
  }
  for (const s of sessions) {
    if (s.status === 'open' && s.table_id != null) await claim('table_session', s.table_id, s.id);
  }
  for (const a of attendance) {
    if (a.user_id != null && a.day) await claim('attendance_user_day', `${a.user_id}:${a.day}`, a.id);
  }
}

module.exports = {
  COLLECTION, claimId, normalise, claim, release, forceRelease,
  claimAll, releaseAll, rebuildClaimsFromDb,
};
