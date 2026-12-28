/**
 * One-command health diagnosis:  npm run doctor
 *
 * Hits GET /api/health?db=1 on this server (or on PUBLIC_URL when set) and
 * prints liveness + a real Firestore round-trip. Use it after deploying to
 * answer "is the site down, or are the database/credentials down?" without
 * digging through logs.
 *
 *   PUBLIC_URL=https://cafe-qr-wdwv.onrender.com npm run doctor
 *   npm run doctor                       # local server on PORT / 3001
 */
const base = (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3001}`).replace(/\/+$/, '');
const url = `${base}/api/health?db=1`;

(async () => {
  console.log(`→ ${url}`);
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(90000) }); // free tier can cold-start
    const body = await res.json().catch(() => null);
    console.log(`HTTP ${res.status}`);
    console.log(JSON.stringify(body, null, 2));
    if (res.ok && body && body.db && body.db.ok) {
      console.log('\n✅ App and database are healthy.');
      process.exit(0);
    }
    console.log('\n❌ The app answered, but the database check failed — see "hint" above.');
    process.exit(1);
  } catch (e) {
    console.error(`\n❌ Could not reach the server: ${e.message}`);
    console.error('   If this is the Render URL, the free instance may still be waking — retry in ~50 s.');
    process.exit(2);
  }
})();
