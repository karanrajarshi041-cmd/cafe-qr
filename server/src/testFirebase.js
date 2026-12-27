require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { db, FieldValue } = require('./firebase');

async function main() {
  const ref = db.collection('_health').doc('ping');
  await ref.set({
    ok: true,
    at: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  const snap = await ref.get();
  console.log('Firebase connection successful');
  console.log('Project:', process.env.FIREBASE_PROJECT_ID || '(inferred from credentials)');
  console.log('Test document:', snap.id);
  console.log('Test document data:', snap.data());
}

main().catch((err) => {
  console.error('Firebase connection failed:', err);
  process.exit(1);
});
