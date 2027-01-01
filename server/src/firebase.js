const fs = require('fs');
const path = require('path');

/**
 * Firebase Admin credentials — supports every way this app is actually run:
 *
 *  1. GOOGLE_APPLICATION_CREDENTIALS_JSON / FIREBASE_SERVICE_ACCOUNT_JSON
 *     = the service-account JSON pasted as a *string* into a host env var.
 *     This is the Render case (and what DEPLOY-FREE.md tells users to do).
 *     BUG FIXED: the old code treated this value as a file path
 *     (`fs.readFileSync(path.resolve(rawJson))`) and then handed the raw
 *     JSON to `applicationDefault()`, which expects a *path* — so the
 *     server booted on Render but every Firestore call failed.
 *  2. GOOGLE_APPLICATION_CREDENTIALS = raw JSON string (starts with `{`)
 *     — same fix, for the env-var name earlier docs told users to use.
 *  3. GOOGLE_APPLICATION_CREDENTIALS = a file *path* that exists
 *     (local dev, or a Render "Secret File" at /etc/secrets/firebase-admin.json).
 *  4. server/secrets/firebase-admin.json next to the code (local Termux/dev).
 *  5. Plain Application Default Credentials (Cloud Run attached service
 *     account, `gcloud auth application-default login`, Firestore emulator).
 *
 * Priority is 1 → 2 → 3 → 4 → 5. No secret is ever logged.
 *
 * If NO credentials are found:
 *  - production: fail fast with an actionable error (a misconfigured host
 *    must not silently run on an empty in-memory database), UNLESS
 *    CAFE_LOCAL_DB=1 is explicitly set for a credential-free preview.
 *  - development / unspecified: fall back to the in-memory local database so
 *    `npm start` works out of the box instead of crashing at require time
 *    (which behind a reverse proxy surfaces as "502 Bad Gateway").
 */

function parseServiceAccount(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text.startsWith('{')) return null;
  try {
    const sa = JSON.parse(text);
    if (!sa.client_email && !sa.private_key) return null;
    // Hosts that store env vars on one line often escape newlines literally.
    if (typeof sa.private_key === 'string') {
      sa.private_key = sa.private_key.replace(/\\n/g, '\n');
    }
    return sa;
  } catch (_) {
    return null;
  }
}

function readKeyFile(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      return parseServiceAccount(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (_) { /* fall through to the next source */ }
  return null;
}

/**
 * Why a credential env var was rejected, in words a non-Google-cloud person
 * can act on. Everything here is derived from the SHAPE of the value: no
 * secret, key or email is ever printed.
 */
function describeBadJsonEnv(name, raw) {
  const text = String(raw || '').trim();
  if (!text) return `${name} is set but empty.`;
  if (!text.startsWith('{')) {
    if (/^-{0,2}[\w./\\:]+\.json$/i.test(text) || text.startsWith('/')) {
      return `${name} contains a FILE PATH, but this variable expects the JSON contents. `
        + 'Paste the whole key file instead, or rename the variable to GOOGLE_APPLICATION_CREDENTIALS and point it at the file.';
    }
    return `${name} does not start with "{" — it is not service-account JSON (a stray quote, prefix or line break?).`;
  }
  try {
    const sa = JSON.parse(text);
    if (!sa.client_email || !sa.private_key) {
      return `${name} parsed as JSON but has no "client_email"/"private_key" — is it the right key file?`;
    }
    return `${name} could not be used (unknown reason).`;
  } catch (e) {
    return `${name} is not valid JSON (${e.message}). Re-copy the key file — Render must receive it exactly as downloaded.`;
  }
}

function resolveServiceAccount() {
  // 1) Explicit JSON-string env vars (Render).
  const jsonEnv =
    parseServiceAccount(process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON) ||
    parseServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  if (jsonEnv) return { serviceAccount: jsonEnv, source: 'env JSON (GOOGLE_APPLICATION_CREDENTIALS_JSON)' };

  // A JSON env var that is present but unusable used to be ignored silently,
  // which produced the worst possible failure mode: the server boots, the
  // health check passes, and EVERY database call fails (login included)
  // because it quietly fell through to Application Default Credentials.
  // Surface it loudly instead.
  const badJson = [
    ['GOOGLE_APPLICATION_CREDENTIALS_JSON', process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON],
    ['FIREBASE_SERVICE_ACCOUNT_JSON', process.env.FIREBASE_SERVICE_ACCOUNT_JSON],
  ].find(([, raw]) => String(raw || '').trim() !== '');
  const badCredential = badJson ? badJson[0] : null;
  if (badJson) {
    console.error(`\n🚨 [firebase] ${describeBadJsonEnv(badJson[0], badJson[1])}`);
    console.error('   Continuing with the fallback credential sources below; if none of them work');
    console.error('   the site will still load but every database call (login included) fails.\n');
  }

  const gac = (process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();

  // 2) GOOGLE_APPLICATION_CREDENTIALS holding raw JSON (old docs' advice).
  const gacJson = parseServiceAccount(gac);
  if (gacJson) return { serviceAccount: gacJson, source: 'env JSON (GOOGLE_APPLICATION_CREDENTIALS)', badCredential };

  // 3) GOOGLE_APPLICATION_CREDENTIALS holding a file path
  //    (local file, or a Render Secret File such as /etc/secrets/firebase-admin.json).
  if (gac) {
    const fromPath = readKeyFile(path.resolve(gac));
    if (fromPath) return { serviceAccount: fromPath, source: `key file (${gac})`, badCredential };
    // A non-existent path must not be passed on to ADC blindly — that was
    // the original confusing "boot OK, Firestore fails later" behaviour.
    console.warn(
      `[firebase] GOOGLE_APPLICATION_CREDENTIALS points to "${gac}" but no readable key file was found there. ` +
      'Falling back to Application Default Credentials. On Render, either paste the JSON into ' +
      'GOOGLE_APPLICATION_CREDENTIALS_JSON or add a Secret File and point this var at /etc/secrets/<name>.'
    );
  }

  // 4) Local convenience file (Termux / dev): server/secrets/firebase-admin.json
  const localKey = path.join(__dirname, '..', 'secrets', 'firebase-admin.json');
  const local = readKeyFile(localKey);
  if (local) return { serviceAccount: local, source: 'server/secrets/firebase-admin.json', badCredential };

  // 5) ADC (Cloud Run service account, emulator, gcloud login).
  return { serviceAccount: null, source: 'Application Default Credentials', badCredential };
}

const useEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const forceLocal = /^(1|true|yes|on)$/i.test(String(process.env.CAFE_LOCAL_DB || '').trim());

let isLocalMode = forceLocal;
let serviceAccount = null;
let source = '';
let badCredential = null;

if (!isLocalMode) {
  const resolved = useEmulator
    ? { serviceAccount: null, source: 'Firestore emulator (no credentials needed)', badCredential: null }
    : resolveServiceAccount();
  serviceAccount = resolved.serviceAccount;
  source = resolved.source;
  badCredential = resolved.badCredential || null;
}

// Project id: explicit env wins, else the key's project, else (Cloud Run) ADC's.
if (!process.env.FIREBASE_PROJECT_ID && serviceAccount && serviceAccount.project_id) {
  process.env.FIREBASE_PROJECT_ID = serviceAccount.project_id;
}
const projectId = process.env.FIREBASE_PROJECT_ID || (useEmulator || isLocalMode ? 'cafe-qr-local' : undefined);

// Storage bucket: explicit env wins, else the conventional
// `<project>.firebasestorage.app` bucket for this project.
if (!process.env.FIREBASE_STORAGE_BUCKET && projectId && !useEmulator && !isLocalMode) {
  process.env.FIREBASE_STORAGE_BUCKET = `${projectId}.firebasestorage.app`;
}

if (!serviceAccount && !useEmulator && !projectId) {
  // Fail fast in production with an actionable message instead of booting
  // "fine" and failing on the first login / order request — or getting killed
  // by the process manager and showing a 502 Bad Gateway at the proxy.
  // In local development, an empty in-memory DB is a better default than a
  // crash; in production, CAFE_LOCAL_DB=1 opts into it explicitly.
  const hint = 'Set GOOGLE_APPLICATION_CREDENTIALS_JSON (service-account JSON pasted as one env var on Render), '
    + 'GOOGLE_APPLICATION_CREDENTIALS (path to a key file, e.g. /etc/secrets/firebase-admin.json), '
    + 'or place the key at server/secrets/firebase-admin.json for local dev. '
    + 'See DEPLOY-FREE.md → "Option A — Render". For a credential-free preview, set CAFE_LOCAL_DB=1.';
  if (process.env.NODE_ENV === 'production') throw new Error(`Firebase credentials not found. ${hint}`);
  console.warn(`\n⚠️  [firebase] Firebase credentials not found — using the in-memory local database.\n   ${hint}\n`);
  isLocalMode = true;
}

let db;
let bucket = null;
let FieldValue;
let Timestamp;
let probeFirestore;

if (isLocalMode) {
  const { FakeDb } = require('./localFirestore');

  db = new FakeDb();
  // Minimal stand-ins: src/store.js never uses these, but keeping them on the
  // export avoids breaking any module that destructures them.
  FieldValue = { serverTimestamp: () => new Date().toISOString() };
  Timestamp = { fromDate: (d) => d, now: () => new Date() };
  probeFirestore = async () => ({ ok: true, ms: 0 });
  source = 'local in-memory database (CAFE_LOCAL_DB / no credentials)';
  console.warn(
    `[firebase] mode: LOCAL IN-MEMORY DB (${source}) — data is NOT persisted across restarts. `
    + 'Set Firebase credentials for a real deployment.'
  );
} else {
  const { initializeApp, applicationDefault, cert } = require('firebase-admin/app');
  const { getFirestore, FieldValue: AdminFieldValue, Timestamp: AdminTimestamp } = require('firebase-admin/firestore');
  const { getStorage } = require('firebase-admin/storage');
  FieldValue = AdminFieldValue;
  Timestamp = AdminTimestamp;

  initializeApp({
    credential: useEmulator ? undefined
      : serviceAccount
        ? cert({
            projectId: serviceAccount.project_id || projectId,
            clientEmail: serviceAccount.client_email,
            privateKey: serviceAccount.private_key,
          })
        : applicationDefault(),
    projectId,
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET || undefined,
  });

  console.log(`[firebase] credentials: ${source}${projectId ? ` (project: ${projectId})` : ''}`);

  db = getFirestore();

  try {
    bucket = getStorage().bucket();
  } catch (_) {
    bucket = null;
  }

  /**
   * Cheap, safe round-trip used at boot and by GET /api/health?db=1: proves the
   * credentials, project and database actually work. Without this a broken key
   * looks exactly like a healthy deployment until someone tries to log in.
   */
  probeFirestore = async () => {
    const started = Date.now();
    try {
      await db.collection('counters').limit(1).get();
      return { ok: true, ms: Date.now() - started };
    } catch (error) {
      return { ok: false, ms: Date.now() - started, error };
    }
  };
}

module.exports = { db, bucket, FieldValue, Timestamp, probeFirestore, credentialSource: source, isLocalMode, badCredential };
