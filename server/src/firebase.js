const fs = require('fs');
const path = require('path');
const { initializeApp, applicationDefault, cert } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');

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

function resolveServiceAccount() {
  // 1) Explicit JSON-string env vars (Render).
  const jsonEnv =
    parseServiceAccount(process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON) ||
    parseServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  if (jsonEnv) return { serviceAccount: jsonEnv, source: 'env JSON (GOOGLE_APPLICATION_CREDENTIALS_JSON)' };

  const gac = (process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();

  // 2) GOOGLE_APPLICATION_CREDENTIALS holding raw JSON (old docs' advice).
  const gacJson = parseServiceAccount(gac);
  if (gacJson) return { serviceAccount: gacJson, source: 'env JSON (GOOGLE_APPLICATION_CREDENTIALS)' };

  // 3) GOOGLE_APPLICATION_CREDENTIALS holding a file path
  //    (local file, or a Render Secret File such as /etc/secrets/firebase-admin.json).
  if (gac) {
    const fromPath = readKeyFile(path.resolve(gac));
    if (fromPath) return { serviceAccount: fromPath, source: `key file (${gac})` };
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
  if (local) return { serviceAccount: local, source: 'server/secrets/firebase-admin.json' };

  // 5) ADC (Cloud Run service account, emulator, gcloud login).
  return { serviceAccount: null, source: 'Application Default Credentials' };
}

const useEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const { serviceAccount, source } = useEmulator
  ? { serviceAccount: null, source: 'Firestore emulator (no credentials needed)' }
  : resolveServiceAccount();

// Project id: explicit env wins, else the key's project, else (Cloud Run) ADC's.
if (!process.env.FIREBASE_PROJECT_ID && serviceAccount && serviceAccount.project_id) {
  process.env.FIREBASE_PROJECT_ID = serviceAccount.project_id;
}
const projectId = process.env.FIREBASE_PROJECT_ID || (useEmulator ? 'demo-cafe-qr' : undefined);

// Storage bucket: explicit env wins, else the conventional
// `<project>.firebasestorage.app` bucket for this project.
if (!process.env.FIREBASE_STORAGE_BUCKET && projectId && !useEmulator) {
  process.env.FIREBASE_STORAGE_BUCKET = `${projectId}.firebasestorage.app`;
}

if (!serviceAccount && !useEmulator && !projectId) {
  // Fail fast with an actionable message instead of booting "fine" and
  // failing on the first login / order request. (Values are never printed.)
  throw new Error(
    'Firebase credentials not found. Set one of: ' +
    'GOOGLE_APPLICATION_CREDENTIALS_JSON (service-account JSON pasted as one env var on Render), ' +
    'GOOGLE_APPLICATION_CREDENTIALS (path to a key file, e.g. /etc/secrets/firebase-admin.json), ' +
    'or place the key at server/secrets/firebase-admin.json for local dev. ' +
    'See DEPLOY-FREE.md → "Option A — Render".'
  );
}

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

const db = getFirestore();

let bucket = null;
try {
  bucket = getStorage().bucket();
} catch (_) {
  bucket = null;
}

module.exports = { db, bucket, FieldValue, Timestamp };
