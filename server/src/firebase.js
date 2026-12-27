const fs = require('fs');
const path = require('path');
const { initializeApp, applicationDefault } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');

// Local development convenience: if the service-account key is placed at
// server/secrets/firebase-admin.json, use it automatically. In production
// (Cloud Run), leave GOOGLE_APPLICATION_CREDENTIALS unset and attach a
// service account to the service instead — never commit a key file.
const defaultKeyPath = path.join(__dirname, '..', 'secrets', 'firebase-admin.json');
if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && fs.existsSync(defaultKeyPath)) {
  process.env.GOOGLE_APPLICATION_CREDENTIALS = defaultKeyPath;
}

if (!process.env.FIREBASE_PROJECT_ID && process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  try {
    const keyPath = path.resolve(process.env.GOOGLE_APPLICATION_CREDENTIALS);
    const serviceAccount = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
    if (serviceAccount.project_id) process.env.FIREBASE_PROJECT_ID = serviceAccount.project_id;
  } catch (_) {
    // Application Default Credentials will infer the project where possible.
  }
}

// The Firestore emulator needs no credentials; production/local use ADC
// (the service-account key file above, or the Cloud Run service account).
const useEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
initializeApp({
  credential: useEmulator ? undefined : applicationDefault(),
  projectId: process.env.FIREBASE_PROJECT_ID || (useEmulator ? 'demo-cafe-qr' : undefined),
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET || undefined,
});

const db = getFirestore();

let bucket = null;
try {
  bucket = getStorage().bucket();
} catch (_) {
  bucket = null;
}

module.exports = { db, bucket, FieldValue, Timestamp };
