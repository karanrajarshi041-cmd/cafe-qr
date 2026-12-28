/**
 * Smart Cafe Table QR Menu & Ordering Management System — API server.
 * Express + Socket.IO + Cloud Firestore + JWT auth.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');

const store = require('./store');
const { JWT_SECRET, optionalAuth, getCachedUser } = require('./auth');
const { setIO, unreadCount, getOrder } = require('./util');

const PORT = Number(process.env.PORT) || 3001;
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : true, methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] },
  maxHttpBufferSize: 1e6,
});
setIO(io);

/* --------------------------------- Middleware --------------------------------- */
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: false }));
app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : true }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(optionalAuth);

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d', immutable: true }));

/* ---------------------------------- Routes ----------------------------------- */
app.get('/api/health', (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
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
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON in request body' });
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'File too large (max 5MB)' });
  if (err.name === 'MulterError') return res.status(400).json({ error: err.message });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large' });
  console.error('[ERROR]', err);
  res.status(500).json({ error: process.env.NODE_ENV === 'production' ? 'Internal server error' : (err.message || 'Internal server error') });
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

io.on('connection', (socket) => {
  if (socket.data.user) {
    socket.join('staff');
    unreadCount().then((count) => socket.emit('notification:count', { count })).catch(() => {});
  }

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
    console.log(`  → Database:   Cloud Firestore (project: ${process.env.FIREBASE_PROJECT_ID || '(from service account)'})`);
    console.log(`  → Default login: ${process.env.SEED_ADMIN_EMAIL || 'admin@aromacafe.com'} / ${process.env.SEED_ADMIN_PASSWORD || 'admin123'}\n`);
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
