/**
 * Authentication & Role-Based Access Control (JWT + bcrypt).
 */
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const db = require('./db');

const JWT_SECRET = process.env.JWT_SECRET || 'cafe-qr-dev-secret-change-me-in-production';
const JWT_EXPIRES = process.env.JWT_EXPIRES || '12h';

const ROLES = ['super_admin', 'owner', 'manager', 'waiter', 'kitchen', 'cashier'];

function hashPassword(plain) { return bcrypt.hashSync(plain, 10); }
function verifyPassword(plain, hash) { return bcrypt.compareSync(plain, hash); }

function signToken(user) {
  return jwt.sign({ id: user.id, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: JWT_EXPIRES });
}

function publicUser(u) {
  if (!u) return null;
  const { password_hash, ...rest } = u;
  return rest;
}

/** Attaches req.user when a valid token is present (never rejects). */
function optionalAuth(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      const user = db.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').get(payload.id);
      if (user) req.user = user;
    } catch (_) { /* invalid token = anonymous */ }
  }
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
function audit(req, action, details = '') {
  try {
    db.prepare('INSERT INTO activity_logs (user_id, action, details, ip) VALUES (?, ?, ?, ?)')
      .run(req.user ? req.user.id : null, action, typeof details === 'string' ? details : JSON.stringify(details),
        req.headers['x-forwarded-for'] || req.socket.remoteAddress || '');
  } catch (e) { console.error('audit failed', e.message); }
}

module.exports = { JWT_SECRET, ROLES, hashPassword, verifyPassword, signToken, publicUser, optionalAuth, requireAuth, requireRole, audit };
