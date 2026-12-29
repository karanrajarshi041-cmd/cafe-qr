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
 * Try to claim `value` for `ownerId`.
 * Returns true when the claim is (or already was) held by this owner.
 */
async function claim(scope, value, ownerId = null) {
  const normalised = normalise(value);
  if (!normalised) return true; // nothing to protect (NULL/empty is not unique)
  const ref = store.ref(COLLECTION, claimId(scope, normalised));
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

module.exports = { COLLECTION, claimId, claim, release, forceRelease, claimAll, releaseAll };
