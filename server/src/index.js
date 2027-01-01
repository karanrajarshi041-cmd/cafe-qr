/**
 * Smart Cafe Table QR Menu & Ordering Management System — API server.
 * Express + Socket.IO + Cloud Firestore + JWT auth.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
require('./timezone');
const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');

const store = require('./store');
const { JWT_SECRET, optionalAuth, getCachedUser } = require('./auth');
const { setIO, unreadCount, getOrder } = require('./util');
const { describeDatabaseError } = require('./dbErrors');
const { probeFirestore, isLocalMode } = require('./firebase');
const { maybeCleanDemoData } = require('./cleanDemoData');

const PORT = Number(process.env.PORT) || 3001;
const app = express();
const server = http.createServer(app);
// Cross-origin access is OFF unless CORS_ORIGIN lists the origins explicitly.
// The SPA is served from the same origin as the API, so it needs no CORS.
const ALLOWED_ORIGINS = String(process.env.CORS_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
const CORS_ORIGIN = ALLOWED_ORIGINS.length ? ALLOWED_ORIGINS : false;
const io = new Server(server, {
  cors: { origin: CORS_ORIGIN, methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] },
  maxHttpBufferSize: 1e6,
});
setIO(io);

/* --------------------------------- Middleware --------------------------------- */
app.set('trust proxy', 1);
app.use(helmet({
  crossOriginResourcePolicy: false,
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      // Tailwind, Recharts and the motion helpers set inline style attributes.
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      fontSrc: ["'self'", 'data:'],
      connectSrc: ["'self'", 'ws:', 'wss:'],
      workerSrc: ["'self'", 'blob:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
    },
  },
}));
app.use(cors({ origin: CORS_ORIGIN }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(optionalAuth);

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d', immutable: true }));

/* ---------------------------------- Routes ----------------------------------- */
/**
 * GET /api/health                      → liveness (no database touch, so a
 *                                        Render health check never restarts the
 *                                        service because Firestore hiccups).
 * GET /api/health?db=1                 → liveness + a real Firestore read, to
 *                                        tell "app is down" apart from
 *                                        "database/credentials are broken".
 */
app.get('/api/health', async (req, res) => {
  const payload = { ok: true, time: new Date().toISOString(), mode: isLocalMode ? 'local-demo' : 'firestore' };
  if (req.query.db === undefined) return res.json(payload);
  const result = await probeFirestore();
  if (result.ok) return res.json({ ...payload, db: { ok: true, ms: result.ms } });
  const described = describeDatabaseError(result.error);
  console.error('[health] database probe failed:', result.error);
  return res.status(503).json({
    ...payload,
    ok: false,
    db: {
      ok: false,
      ms: result.ms,
      code: described ? described.body.code : 'UNKNOWN',
      error: described ? described.body.error : 'Database unreachable',
      hint: described ? described.body.hint : undefined,
    },
  });
});
// Brute-force protection for staff sign-in (per client IP; trust proxy is on).
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.LOGIN_RATE_LIMIT) || 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many sign-in attempts. Wait a few minutes and try again.' },
});
app.use('/api/auth/login', loginLimiter);
app.use('/api/auth', require('./routes/auth'));
app.use('/api/menu', require('./routes/menu'));
app.use('/api/public', require('./routes/public'));
app.use('/api/orders', require('./routes/orders'));
app.use('/api/bills', require('./routes/billing'));
app.use('/api/tables', require('./routes/tables'));
app.use('/api/staff', require('./routes/staff'));
app.use('/api/inventory', require('./routes/inventory'));
app.use('/api/customers', require('./routes/customers'));
app.use('/api/coupons', require('./routes/customers').couponsRouter);
app.use('/api/reports', require('./routes/reports'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api', require('./routes/settings')); // also exposes /api/system/*
app.use('/api/dashboard', require('./routes/dashboard'));

/* -------------------------------- Static client -------------------------------- */
const CLIENT_DIST = process.env.CLIENT_DIST || path.join(__dirname, '..', '..', 'client', 'dist');
const hasClient = fs.existsSync(path.join(CLIENT_DIST, 'index.html'));
if (hasClient) {
  app.use(express.static(CLIENT_DIST, { index: false, maxAge: '1h' }));
  app.get(/^\/(?!api|uploads|socket\.io).*/, (_req, res) => {
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => res.json({
    message: 'Cafe QR API is running. Frontend not built yet — run `npm run build` in client/ or use Vite dev server.',
  }));
}

/* --------------------------------- Errors ------------------------------------ */
app.use((req, res) => res.status(404).json({ error: `Not found: ${req.method} ${req.path}` }));
app.use((err, req, res, _next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON in request body' });
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'File too large (max 5MB)' });
  if (err.name === 'MulterError') return res.status(400).json({ error: err.message });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large' });

  // Database failures (bad/expired credentials, quota, missing database, …)
  // used to surface as an anonymous "Internal server error" while the real
  // reason stayed in the logs. Answer with the status code + what to check so
  // a staff member (or whoever can read the screen) can report something
  // actionable. No secrets are exposed — only the gRPC status name.
  const dbError = describeDatabaseError(err);
  if (dbError) {
    console.error(`[ERROR] ${req.method} ${req.originalUrl} → ${dbError.body.code}:`, err.message);
    return res.status(dbError.status).json(dbError.body);
  }

  console.error('[ERROR]', err);
  res.status(500).json({
    error: process.env.NODE_ENV === 'production' ? 'Internal server error' : (err.message || 'Internal server error'),
    ...(process.env.NODE_ENV === 'production' ? {} : { name: err.name, stack: err.stack }),
  });
});

/* -------------------------------- Socket.IO ----------------------------------- */
io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    if (token) {
      const payload = jwt.verify(token, JWT_SECRET);
      const user = await getCachedUser(payload.id);
      if (user && user.is_active) {
        socket.data.user = { id: user.id, name: user.name, role: user.role };
      }
    }
  } catch (_) { /* anonymous table clients are fine */ }
  next();
});

/** Put a staff socket into the room and tell it the current unread count. */
function joinStaffRoom(socket) {
  socket.join('staff');
  unreadCount().then((count) => socket.emit('notification:count', { count })).catch(() => {});
}

io.on('connection', (socket) => {
  if (socket.data.user) joinStaffRoom(socket);

  /**
   * Explicit (re-)authentication of a LIVE socket, emitted by the client's
   * refreshSocketAuth() after login / logout / account switch.
   *
   * The handshake middleware above only runs when the connection is CREATED,
   * but the SPA opens its socket singleton on page load — before anyone has
   * signed in. Updating socket.auth alone never re-runs it, so a signed-in
   * staff member stayed anonymous on the wire: no 'staff' room seat, and the
   * KDS received none of the new-order notifications.
   */
  socket.on('authenticate', async (token, ack) => {
    const done = (result) => { if (typeof ack === 'function') ack(result); };
    try {
      if (typeof token !== 'string' || !token) throw new Error('no token');
      const payload = jwt.verify(token, JWT_SECRET);
      const user = await getCachedUser(payload.id);
      if (!user || !user.is_active) throw new Error('inactive user');
      // Switching accounts on the same connection must not keep the old seat.
      if (socket.data.user && Number(socket.data.user.id) !== Number(user.id)) socket.leave('staff');
      socket.data.user = { id: user.id, name: user.name, role: user.role };
      joinStaffRoom(socket);
      done({ ok: true, user: socket.data.user });
    } catch (_) {
      // Missing/expired/revoked token (e.g. after logout): drop the seat.
      socket.data.user = null;
      socket.leave('staff');
      done({ ok: false });
    }
  });

  socket.on('subscribe:table', async ({ token } = {}) => {
    try {
      if (token && /^[A-Za-z0-9_-]{8,64}$/.test(String(token))) {
        const table = await store.findOneWhere('tables', 'token', String(token));
        if (table) {
          socket.join(`table:${token}`);
          socket.emit('subscribed', { table: { id: table.id, table_number: table.table_number } });
        }
      }
    } catch (_) { /* ignore lookup errors for anonymous sockets */ }
  });

  socket.on('unsubscribe:table', ({ token } = {}) => { if (token) socket.leave(`table:${token}`); });

  socket.on('disconnect', () => {});
});

/* ---------------------------------- Start ------------------------------------- */
if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`\n  ☕ Cafe QR server running → open in your browser: http://localhost:${PORT}`);
    console.log(`  → API:        http://localhost:${PORT}/api/health`);
    console.log(`  → Frontend:   ${hasClient ? `served from ${CLIENT_DIST}` : 'not built (run npm run build in client/)'}`);
    console.log(`  → Database:   ${isLocalMode
      ? 'LOCAL IN-MEMORY DEMO (data is lost on restart; set Firebase credentials for real data)'
      : `Cloud Firestore (project: ${process.env.FIREBASE_PROJECT_ID || '(from service account)'})`}\n`);

    // Remove the original seeded demo dataset once on first boot, so the
    // deployed site never keeps fictional staff accounts, menus or orders.
    maybeCleanDemoData();

    // Prove the database really works, instead of discovering it on the first
    // login attempt. A broken key / wrong project / exhausted quota would
    // otherwise look like a perfectly healthy deployment whose login "just
    // says Internal server error".
    probeFirestore().then((result) => {
      if (result.ok) {
        console.log(`  ✓ [firebase] Firestore reachable (${result.ms} ms)`);
        return;
      }
      const described = describeDatabaseError(result.error);
      console.error('\n🚨 [firebase] Firestore is NOT reachable — every database call will fail');
      console.error(`   (staff login, menus, orders) although /api/health stays green.`);
      console.error(`   code: ${described ? described.body.code : 'UNKNOWN'}`);
      console.error(`   ${described ? described.body.error : (result.error && result.error.message) || result.error}`);
      if (described) console.error(`   fix:  ${described.body.hint}`);
      console.error('   Re-check FIREBASE_PROJECT_ID + GOOGLE_APPLICATION_CREDENTIALS_JSON');
      console.error('   (DEPLOY-FREE.md → Troubleshooting) and run GET /api/health?db=1.\n');
    });
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[shutdown] Received ${signal}, draining connections...`);
    const force = setTimeout(() => {
      console.error('[shutdown] Timed out, forcing exit');
      process.exit(1);
    }, 10000);
    try { io.disconnectSockets(true); } catch (_) { /* ignore */ }
    server.close((err) => {
      clearTimeout(force);
      if (err) console.error('[shutdown] HTTP server close error:', err.message);
      console.log('[shutdown] Complete');
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

module.exports = { app, server, io };
module.exports.getOrder = getOrder;
