const express = require('express');
const store = require('../store');
const unique = require('../unique');
const { hashPassword, verifyPassword, signToken, publicUser, requireAuth, audit, invalidateUserCache } = require('../auth');

const router = express.Router();
const ah = store.ah;

/**
 * Find a user by email with one targeted query instead of listing all
 * users. Emails are stored lower-cased (register/staff create), so the
 * normalised lookup hits in the normal case. The two fallbacks only run
 * when it misses (legacy mixed-case rows) and preserve the old
 * case-insensitive behaviour exactly.
 */
async function findUserByEmail(email) {
  const raw = String(email).trim();
  const lowered = raw.toLowerCase();
  let user = await store.findOneWhere('users', 'email', lowered);
  if (!user && raw !== lowered) user = await store.findOneWhere('users', 'email', raw);
  if (!user) {
    const users = await store.list('users');
    user = users.find((u) => String(u.email || '').toLowerCase() === lowered) || null;
  }
  return user;
}

/** POST /api/auth/login */
router.post('/login', ah(async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
  const user = await findUserByEmail(email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  if (!user.is_active) return res.status(403).json({ error: 'This account has been deactivated. Contact the owner.' });

  // Persist last_login + audit entry in ONE batch write (was: update + add,
  // plus an extra getById read inside store.update).
  //
  // IMPORTANT: this bookkeeping must never block a correct password. A
  // Firestore write can legitimately fail while the app is healthy — daily
  // free-tier write quota exhausted, a transient outage, a missing counter
  // doc — and that used to bubble up as "500 Internal server error" on the
  // login screen even though the credentials were fine. Losing one audit row
  // is very much better than locking every staff member out, so failures are
  // logged and ignored.
  const now = store.nowISO();
  try {
    const activityId = await store.reserveIds('activity_logs', 1);
    await store.commitWrites([
      { type: 'update', ref: store.ref('users', user.id), data: { last_login: now } },
      {
        type: 'set', ref: store.ref('activity_logs', activityId),
        data: {
          id: activityId, user_id: user.id, action: 'login', details: `Logged in as ${user.role}`,
          ip: req.headers['x-forwarded-for'] || req.socket.remoteAddress || '',
          created_at: now,
        },
      },
    ]);
  } catch (e) {
    console.warn('[auth] login bookkeeping write failed (sign-in allowed anyway):', e && (e.code || e.message));
  }
  invalidateUserCache(user.id);
  const updated = { ...user, last_login: now };
  res.json({ token: signToken(updated), user: publicUser(updated) });
}));

/** GET /api/auth/setup — whether the first super admin still needs to be created. */
router.get('/setup', ah(async (_req, res) => {
  res.json({ needsSetup: (await store.countCollection('users')) === 0 });
}));

/** POST /api/auth/register — open only for the very first account (becomes super_admin). */
router.post('/register', ah(async (req, res) => {
  const userCount = await store.countCollection('users');
  if (userCount > 0) return res.status(403).json({ error: 'Registration is disabled. Ask an administrator to create your account.' });
  const { name, email, password } = req.body || {};
  if (!name || !email || !password) return res.status(400).json({ error: 'Name, email and password are required' });
  if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });

  // On an empty database two people could hit /register at the same moment:
  // both counted zero users and both became super_admin. The first-account
  // claim makes that impossible — one request wins, the other is refused.
  if (!await unique.claim('singleton', 'first_super_admin', null)) {
    return res.status(403).json({ error: 'Registration is disabled. Ask an administrator to create your account.' });
  }
  const stillEmpty = await store.countCollection('users');
  if (stillEmpty > 0) {
    await unique.release('singleton', 'first_super_admin', null);
    return res.status(403).json({ error: 'Registration is disabled. Ask an administrator to create your account.' });
  }

  let user;
  try {
    user = await store.add('users', {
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
    await unique.claim('user_email', user.email, user.id);
  } catch (e) {
    // Do not lock first-account registration out because of a failed write.
    await unique.release('singleton', 'first_super_admin', null);
    throw e;
  }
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
  await store.update('users', user.id, { password_hash: hashPassword(new_password) }, { readBack: false });
  invalidateUserCache(user.id);
  await audit(req, 'change_password', 'Password changed');
  res.json({ message: 'Password updated successfully' });
}));

/** POST /api/auth/logout — records the logout event (token is discarded client-side). */
router.post('/logout', requireAuth, ah(async (req, res) => {
  await audit(req, 'logout', 'Logged out');
  res.json({ message: 'Logged out' });
}));

module.exports = router;
