/**
 * Boot tests for the credential-free local mode — the failure mode behind
 * "502 Bad Gateway" when a host starts the server without Firebase secrets.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');

const cwd = path.join(__dirname, '..');
const cleanEnv = {
  ...process.env,
  NODE_ENV: 'production',
  JWT_SECRET: '',
  FIREBASE_PROJECT_ID: '',
  FIREBASE_STORAGE_BUCKET: '',
  GOOGLE_APPLICATION_CREDENTIALS: '',
  GOOGLE_APPLICATION_CREDENTIALS_JSON: '',
  FIREBASE_SERVICE_ACCOUNT_JSON: '',
  FIRESTORE_EMULATOR_HOST: '',
  CAFE_LOCAL_DB: '',
};

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(url, child, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early with ${child.exitCode}`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(500) });
      if (res.ok) return res.json();
    } catch (_) { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not become healthy in time');
}

test('production without credentials fails fast with an actionable message', () => {
  const res = spawnSync(process.execPath, ['-e', "require('./src/firebase')"], {
    cwd, encoding: 'utf8', env: cleanEnv,
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /Firebase credentials not found/);
  assert.match(res.stderr, /CAFE_LOCAL_DB=1/);
});

test('CAFE_LOCAL_DB=1 boots in production and serves the app without credentials', async (t) => {
  const port = await freePort();
  // The server CI job does not build client/dist. Provide a minimal fixture so
  // this test checks static serving without depending on a client build.
  const clientDist = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-qr-client-'));
  fs.writeFileSync(path.join(clientDist, 'index.html'), '<!doctype html><div id="root"></div>');
  t.after(() => fs.rmSync(clientDist, { recursive: true, force: true }));

  const child = spawn(process.execPath, ['src/index.js'], {
    cwd,
    env: { ...cleanEnv, CAFE_LOCAL_DB: '1', CLIENT_DIST: clientDist, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (d) => { logs += d.toString(); });
  child.stderr.on('data', (d) => { logs += d.toString(); });

  try {
    const base = `http://127.0.0.1:${port}`;
    const health = await waitForHealth(`${base}/api/health`, child);
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'local-demo');

    const setup = await (await fetch(`${base}/api/auth/setup`)).json();
    assert.equal(setup.needsSetup, true);

    const index = await fetch(`${base}/`);
    assert.equal(index.status, 200);
    assert.match(await index.text(), /<div id="root"/);

    assert.match(logs, /LOCAL IN-MEMORY DB/);
    assert.match(logs, /data is NOT persisted/);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
});
