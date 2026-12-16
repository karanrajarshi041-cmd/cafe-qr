const express = require('express');
const db = require('../db');
const { hashPassword, verifyPassword, signToken, publicUser, requireAuth, requireRole, audit } = require('../auth');
const { notify } = require('../util');

const router = express.Router();

/** POST /api/auth/login */
router.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
  const user = db.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').get(String(email).trim());
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  if (!user.is_active) return res.status(403).json({ error: 'This account has been deactivated. Contact the owner.' });
  db.prepare('UPDATE users SET last_login = datetime(\'now\') WHERE id = ?').run(user.id);
  db.prepare('INSERT INTO activity_logs (user_id, action, details, ip) VALUES (?, ?, ?, ?)')
    .run(user.id, 'login', `Logged in as ${user.role}`, req.headers['x-forwarded-for'] || req.socket.remoteAddress || '');
  res.json({ token: signToken(user), user: publicUser(user) });
});

/** POST /api/auth/register — open only for the very first account (becomes super_admin). */
router.post('/register', (req, res) => {
  const count = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (count > 0) return res.status(403).json({ error: 'Registration is disabled. Ask an administrator to create your account.' });
  const { name, email, password } = req.body || {};
  if (!name || !email || !password) return res.status(400).json({ error: 'Name, email and password are required' });
  if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  try {
    const info = db.prepare('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)')
      .run(name.trim(), String(email).trim().toLowerCase(), hashPassword(password), 'super_admin');
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ token: signToken(user), user: publicUser(user) });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'An account with this email already exists' });
    throw e;
  }
});

/** GET /api/auth/me */
router.get('/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

/** POST /api/auth/change-password */
router.post('/change-password', requireAuth, (req, res) => {
  const { current_password, new_password } = req.body || {};
  if (!current_password || !new_password) return res.status(400).json({ error: 'Current and new password are required' });
  if (String(new_password).length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(current_password, user.password_hash)) return res.status(401).json({ error: 'Current password is incorrect' });
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(new_password), user.id);
  audit(req, 'change_password', 'Password changed');
  res.json({ message: 'Password updated successfully' });
});

/** POST /api/auth/logout — records the logout event (token is discarded client-side). */
router.post('/logout', requireAuth, (req, res) => {
  audit(req, 'logout', 'Logged out');
  res.json({ message: 'Logged out' });
});

module.exports = router;
