const express = require('express');
const store = require('../store');
const { hashPassword, verifyPassword, signToken, publicUser, requireAuth, audit } = require('../auth');

const router = express.Router();
const ah = store.ah;

/** POST /api/auth/login */
router.post('/login', ah(async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
  const users = await store.list('users');
  const user = users.find((u) => String(u.email || '').toLowerCase() === String(email).trim().toLowerCase());
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  if (!user.is_active) return res.status(403).json({ error: 'This account has been deactivated. Contact the owner.' });
  const updated = await store.update('users', user.id, { last_login: store.nowISO() });
  await store.add('activity_logs', {
    user_id: user.id, action: 'login', details: `Logged in as ${user.role}`,
    ip: req.headers['x-forwarded-for'] || req.socket.remoteAddress || '',
    created_at: store.nowISO(),
  });
  res.json({ token: signToken(updated), user: publicUser(updated) });
}));

/** POST /api/auth/register — open only for the very first account (becomes super_admin). */
router.post('/register', ah(async (req, res) => {
  const users = await store.list('users');
  if (users.length > 0) return res.status(403).json({ error: 'Registration is disabled. Ask an administrator to create your account.' });
  const { name, email, password } = req.body || {};
  if (!name || !email || !password) return res.status(400).json({ error: 'Name, email and password are required' });
  if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  const user = await store.add('users', {
    name: String(name).trim(),
    email: String(email).trim().toLowerCase(),
    phone: null,
    password_hash: hashPassword(password),
    role: 'super_admin',
    branch_id: null,
    is_active: 1,
    avatar_color: '#7c4a21',
    created_at: store.nowISO(),
    last_login: null,
  });
  res.status(201).json({ token: signToken(user), user: publicUser(user) });
}));

/** GET /api/auth/me */
router.get('/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

/** POST /api/auth/change-password */
router.post('/change-password', requireAuth, ah(async (req, res) => {
  const { current_password, new_password } = req.body || {};
  if (!current_password || !new_password) return res.status(400).json({ error: 'Current and new password are required' });
  if (String(new_password).length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
  const user = await store.getById('users', req.user.id);
  if (!user || !verifyPassword(current_password, user.password_hash)) return res.status(401).json({ error: 'Current password is incorrect' });
  await store.update('users', user.id, { password_hash: hashPassword(new_password) });
  await audit(req, 'change_password', 'Password changed');
  res.json({ message: 'Password updated successfully' });
}));

/** POST /api/auth/logout — records the logout event (token is discarded client-side). */
router.post('/logout', requireAuth, ah(async (req, res) => {
  await audit(req, 'logout', 'Logged out');
  res.json({ message: 'Logged out' });
}));

module.exports = router;
