/**
 * Authentication & Role-Based Access Control (JWT + bcrypt).
 * User accounts live in Firestore; password hashes never leave the server.
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const store = require('./store');
const cache = require('./cache');
const { isLocalMode } = require('./firebase');

/**
 * JWT signing key.
 *
 * There used to be a hard-coded fallback secret committed to this repo: if
 * JWT_SECRET was missing, tokens were signed with a value anybody could read,
 * so anyone could mint a `super_admin` token and take over the cafe. A missing
 * secret is now fatal in production and a random per-process value in
 * development (the only downside is that staff log in again after a restart,
 * which is far better than a forgeable token).
 */
function resolveJwtSecret() {
  const fromEnv = String(process.env.JWT_SECRET || '').trim();
  if (fromEnv) {
    if (fromEnv.length < 16) {
      console.warn('[auth] JWT_SECRET is shorter than 16 characters — use `openssl rand -hex 32`.');
    }
    return fromEnv;
  }
  if (isLocalMode) {
    console.warn('[auth] Local in-memory demo mode — using a random per-process JWT_SECRET.');
    return crypto.randomBytes(48).toString('hex');
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'JWT_SECRET is not set. Refusing to start in production without a signing key — '
      + 'set JWT_SECRET to a long random value (openssl rand -hex 32).',
    );
  }
  console.warn('[auth] JWT_SECRET is not set — using a random per-process secret for this '
    + 'development run. Staff sessions will not survive a restart.');
  return crypto.randomBytes(48).toString('hex');
}

const JWT_SECRET = resolveJwtSecret();
const JWT_EXPIRES = process.env.JWT_EXPIRES || '12h';

const ROLES = ['super_admin', 'owner', 'manager', 'waiter', 'kitchen', 'cashier'];

function hashPassword(plain) { return bcrypt.hashSync(plain, 10); }
function verifyPassword(plain, hash) { return hash ? bcrypt.compareSync(plain, hash) : false; }

function signToken(user) {
  return jwt.sign({ id: user.id, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: JWT_EXPIRES });
}

function publicUser(u) {
  if (!u) return null;
  const { password_hash, ...rest } = u;
  return rest;
}

const USER_CACHE_TTL = 60000;

/**
 * Fetch a user by id, cached in memory for 60s. optionalAuth runs on every
 * request, so this avoids a Firestore read per API call. Any code that
 * changes a user (staff edit/deactivate, password change, login) must call
 * invalidateUserCache(id) — the TTL is only a backstop.
 */
async function getCachedUser(id) {
  const key = `user:${id}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const user = await store.getById('users', id);
  cache.set(key, user, USER_CACHE_TTL);
  return user;
}

function invalidateUserCache(id) {
  if (id === undefined || id === null) cache.clearAll();
  else cache.invalidate(`user:${id}`);
}

/** Attaches req.user when a valid token is present (never rejects). */
async function optionalAuth(req, _res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (token) {
      const payload = jwt.verify(token, JWT_SECRET);
      const user = await getCachedUser(payload.id);
      if (user && user.is_active) req.user = user;
    }
  } catch (_) { /* invalid token = anonymous */ }
  next();
}

/** Requires a valid token. */
function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  next();
}

/** Requires one of the listed roles (super_admin always passes). */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    if (req.user.role === 'super_admin' || roles.includes(req.user.role)) return next();
    return res.status(403).json({ error: 'You do not have permission to perform this action' });
  };
}

/** Write an audit-log entry for sensitive actions. */
async function audit(req, action, details = '') {
  try {
    await store.add('activity_logs', {
      user_id: req.user ? req.user.id : null,
      action,
      details: typeof details === 'string' ? details : JSON.stringify(details),
      ip: req.headers['x-forwarded-for'] || req.socket.remoteAddress || '',
      created_at: store.nowISO(),
    });
  } catch (e) { console.error('audit failed', e.message); }
}

module.exports = { JWT_SECRET, ROLES, hashPassword, verifyPassword, signToken, publicUser, optionalAuth, requireAuth, requireRole, audit, getCachedUser, invalidateUserCache };
