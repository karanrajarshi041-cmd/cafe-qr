/**
 * Firestore / gRPC error translation.
 *
 * Why this exists: in production the API used to answer every failure with the
 * same opaque `{"error":"Internal server error"}` (the real reason only went to
 * the Render logs). A staff login then looked "broken" with no clue that the
 * database was, say, out of quota or holding an expired service-account key.
 *
 * Each helper here turns a raw driver error into a SAFE, actionable response:
 * a user-facing sentence, the gRPC status name, an HTTP status, and a short
 * "what to check" hint. Secrets are never included — only the status code,
 * which is already visible in Firebase/Google docs and logs.
 */

/** Canonical gRPC status names used by Firestore. */
const GRPC_CODES = {
  1: 'CANCELLED',
  2: 'UNKNOWN',
  3: 'INVALID_ARGUMENT',
  4: 'DEADLINE_EXCEEDED',
  5: 'NOT_FOUND',
  6: 'ALREADY_EXISTS',
  7: 'PERMISSION_DENIED',
  8: 'RESOURCE_EXHAUSTED',
  9: 'FAILED_PRECONDITION',
  10: 'ABORTED',
  11: 'OUT_OF_RANGE',
  12: 'UNIMPLEMENTED',
  13: 'INTERNAL',
  14: 'UNAVAILABLE',
  15: 'DATA_LOSS',
  16: 'UNAUTHENTICATED',
};

const HTTP_FOR_CODE = {
  CANCELLED: 503,
  UNKNOWN: 500,
  INVALID_ARGUMENT: 500,
  DEADLINE_EXCEEDED: 504,
  NOT_FOUND: 500,
  ALREADY_EXISTS: 409,
  PERMISSION_DENIED: 503,
  RESOURCE_EXHAUSTED: 503,
  FAILED_PRECONDITION: 500,
  ABORTED: 409,
  OUT_OF_RANGE: 500,
  UNIMPLEMENTED: 500,
  INTERNAL: 500,
  UNAVAILABLE: 503,
  DATA_LOSS: 500,
  UNAUTHENTICATED: 503,
};

/** Human sentence + what the operator should check, per status. */
const EXPLAIN = {
  NOT_FOUND: {
    error: 'The database was not found. Check FIREBASE_PROJECT_ID and that a Firestore database exists in that project.',
    hint: 'Firebase Console → Firestore Database → create the (default) database, or fix FIREBASE_PROJECT_ID on your host.',
  },
  PERMISSION_DENIED: {
    error: 'The database rejected this request (permission denied).',
    hint: 'The service account needs the "Cloud Datastore User" (roles/datastore.user) role on the Firebase project.',
  },
  RESOURCE_EXHAUSTED: {
    error: 'The Firestore quota for this project is used up right now, so the app cannot read or write data (this is what makes the login answer with an error).',
    hint: 'The free (Spark) tier allows ~50k reads / 20k writes / 20k deletes per day, resetting at midnight US-Pacific (08:00 UTC). '
      + 'Fastest fix: Firebase Console → ⚙ Project settings → Usage and billing → "Modify plan" → Blaze (pay as you go) — the free daily allowance still applies and a cafe demo costs a few cents a month. '
      + 'Whatever the plan, heavy actions like "Reset demo data", full reports/exports and long dashboard sessions burn the allowance quickly.',
  },
  UNAVAILABLE: {
    error: 'The database is temporarily unavailable. Please try again in a moment.',
    hint: 'Transient Firestore/network outage — retry; if it persists check status.firebase.google.com.',
  },
  DEADLINE_EXCEEDED: {
    error: 'The database did not answer in time. Please try again.',
    hint: 'Usually a cold start or slow network; retry the request.',
  },
  UNAUTHENTICATED: {
    error: 'The server could not authenticate with the database.',
    hint: 'The Firebase service-account key is missing, revoked or expired — generate a new key and redeploy it (GOOGLE_APPLICATION_CREDENTIALS_JSON).',
  },
  FAILED_PRECONDITION: {
    error: 'The database rejected the request because it is not in a valid state (often a missing index).',
    hint: 'Open the Render logs for the Firestore error and create the composite index it links to.',
  },
  INVALID_ARGUMENT: {
    error: 'The database rejected the request as invalid.',
    hint: 'Check the Render logs for the Firestore detail — usually a bad field value in stored data.',
  },
  ABORTED: {
    error: 'The request conflicted with another write. Please try again.',
    hint: 'Concurrent edits/orders — retry; the admin SDK normally retries automatically.',
  },
  INTERNAL: {
    error: 'The database reported an internal error.',
    hint: 'Check status.firebase.google.com and the Render logs.',
  },
};

/**
 * gRPC status name for an error, or null when the error did not come from the
 * database (i.e. a plain application bug).
 */
function codeName(err) {
  if (!err || typeof err !== 'object') return null;
  const raw = err.code;
  if (typeof raw === 'number' && GRPC_CODES[raw]) return GRPC_CODES[raw];
  if (typeof raw === 'string') {
    if (GRPC_CODES[Number(raw)]) return GRPC_CODES[Number(raw)];
    const upper = raw.toUpperCase();
    if (GRPC_CODES[Object.keys(GRPC_CODES).find((k) => GRPC_CODES[k] === upper)]) return upper;
  }
  // Some driver versions only carry the status inside the message:
  //   "8 RESOURCE_EXHAUSTED: Quota exceeded."
  const m = /(?:^|\s)([1-9]|1[0-6])\s+([A-Z_]+):/.exec(String(err.message || ''));
  if (m && GRPC_CODES[Number(m[1])] === m[2]) return m[2];
  return null;
}

/**
 * True when the error came from Firestore/Google Cloud rather than app code.
 * (A numeric grpc `code`, or a Firestore-ish name/message.)
 */
function isDatabaseError(err) {
  if (!err || typeof err !== 'object') return false;
  if (codeName(err)) return true;
  return /Firestore|firebase|googleapis|grpc/i.test(`${err.name || ''} ${err.stack || ''} ${err.message || ''}`);
}

/**
 * Build the JSON body + HTTP status for a database failure.
 * Returns null when the error is not database-related.
 */
function describeDatabaseError(err) {
  // "No document to update" is a missing RECORD (concurrent delete, or an
  // update against a document that was never created), not a missing
  // database. Mapping it to the NOT_FOUND explanation ("check
  // FIREBASE_PROJECT_ID") sent operators chasing credentials for what is
  // really a refresh-and-retry.
  if (err && /No document to update/i.test(String(err.message || ''))) {
    return {
      status: 404,
      body: {
        error: 'That record no longer exists. Refresh the page and try again.',
        code: 'NOT_FOUND',
        hint: 'The record was deleted, restored over, or never created — this is not a database/credentials problem.',
      },
    };
  }
  if (!isDatabaseError(err)) return null;
  const code = codeName(err) || 'UNKNOWN';
  const info = EXPLAIN[code];
  if (code === 'UNKNOWN') {
    return {
      status: 503,
      body: {
        error: 'The database is unreachable or rejected the request.',
        code,
        hint: 'Check the Firebase credentials (GOOGLE_APPLICATION_CREDENTIALS_JSON), FIREBASE_PROJECT_ID and the Render logs.',
      },
    };
  }
  return {
    status: HTTP_FOR_CODE[code] || 500,
    body: { error: info.error, code, hint: info.hint },
  };
}

module.exports = { GRPC_CODES, codeName, isDatabaseError, describeDatabaseError };
