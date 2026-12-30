/**
 * Staff Management — accounts, roles & permissions, activity logs, attendance,
 * order assignment and performance reports.
 */
const express = require('express');
const store = require('../store');
const unique = require('../unique');
const { hashPassword, requireAuth, requireRole, audit, ROLES, invalidateUserCache } = require('../auth');
const { notify } = require('../util');

const router = express.Router();
const ah = store.ah;
const OWNER_ROLES = ['owner', 'manager'];

function serialize(u) {
  const { password_hash, ...rest } = u;
  return rest;
}
const byId = (rows) => new Map(rows.map((r) => [Number(r.id), r]));

/** GET /api/staff — list staff accounts. */
router.get('/', requireAuth, requireRole(...OWNER_ROLES), ah(async (_req, res) => {
  const [users, branches, attendance, orders] = await Promise.all([
    store.list('users'), store.list('branches'), store.list('attendance'), store.list('orders'),
  ]);
  const branchById = byId(branches);
  const today = store.todayISO();
  const roleRank = { super_admin: 0, owner: 1, manager: 2, waiter: 3, kitchen: 4 };
  const rows = users
    .map((u) => ({
      ...serialize(u),
      branch_name: u.branch_id != null && branchById.get(Number(u.branch_id)) ? branchById.get(Number(u.branch_id)).name : null,
      checked_in_today: attendance.filter((a) => Number(a.user_id) === Number(u.id) && a.day === today).length,
      orders_today: orders.filter((o) => Number(o.waiter_id) === Number(u.id) && store.datePart(o.created_at) === today).length,
    }))
    .sort((a, b) => ((roleRank[a.role] ?? 5) - (roleRank[b.role] ?? 5)) || String(a.name).localeCompare(String(b.name)));
  res.json(rows);
}));

/** POST /api/staff — create a staff account. */
router.post('/', requireAuth, requireRole(...OWNER_ROLES), ah(async (req, res) => {
  const { name, email, password, phone, role, branch_id, avatar_color } = req.body || {};
  if (!name || !email || !password || !role) return res.status(400).json({ error: 'Name, email, password and role are required' });
  if (!ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role' });
  if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  if (req.user.role === 'manager' && ['owner', 'super_admin'].includes(role)) {
    return res.status(403).json({ error: 'Only the owner can create owner accounts' });
  }
  const emailNorm = String(email).trim().toLowerCase();
  const clash = await store.findOneWhere('users', 'email', emailNorm);
  if (clash) return res.status(409).json({ error: 'An account with this email already exists' });

  // Two owners adding the same person at the same moment both passed the
  // check above. The email is claimed atomically, so only one user row wins.
  const userId = await store.reserveIds('users', 1);
  if (!await unique.claim('user_email', emailNorm, userId)) {
    return res.status(409).json({ error: 'An account with this email already exists' });
  }
  let user;
  try {
    user = await store.setWithId('users', userId, {
      name: String(name).trim(),
      email: emailNorm,
      phone: phone || null,
      password_hash: hashPassword(password),
      role,
      branch_id: branch_id ? Number(branch_id) : null,
      is_active: 1,
      avatar_color: avatar_color || '#7c4a21',
      created_at: store.nowISO(),
      last_login: null,
    });
  } catch (e) {
    await unique.release('user_email', emailNorm, userId);
    throw e;
  }
  await audit(req, 'staff_create', `${name} as ${role}`);
  await notify('staff', 'New staff account created', `${name} joined as ${role}`, { user_id: user.id });
  res.status(201).json(serialize(user));
}));

/** PUT /api/staff/:id — update staff profile / role / active flag / reset password. */
router.put('/:id', requireAuth, requireRole(...OWNER_ROLES), ah(async (req, res) => {
  const user = await store.getById('users', req.params.id);
  if (!user) return res.status(404).json({ error: 'Staff member not found' });
  const { name, email, phone, role, is_active, password, avatar_color, branch_id } = req.body || {};

  if (role && role !== user.role) {
    if (!ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role' });
    if (user.role === 'super_admin' && req.user.role !== 'super_admin') {
      return res.status(403).json({ error: 'Only a super admin can change a super admin' });
    }
    if (req.user.role === 'manager' && ['owner', 'super_admin'].includes(user.role)) {
      return res.status(403).json({ error: 'You cannot modify owner accounts' });
    }
    if (['owner', 'super_admin'].includes(role) && req.user.role !== 'super_admin' && req.user.role !== 'owner') {
      return res.status(403).json({ error: 'Insufficient permission to grant this role' });
    }
  }
  if (Number(user.id) === Number(req.user.id) && is_active === false) return res.status(400).json({ error: 'You cannot deactivate your own account' });
  if (password && String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });

  const emailNorm = email !== undefined ? String(email).trim().toLowerCase() : user.email;
  // Compare normalised-to-normalised: a legacy mixed-case stored email must
  // not look "changed" (claim + release of the same normalised key would
  // delete the claim the update just made).
  const emailChanged = emailNorm !== String(user.email || '').trim().toLowerCase();
  if (emailChanged) {
    const clash = await store.findOneWhere('users', 'email', emailNorm);
    if (clash && Number(clash.id) !== Number(user.id)) return res.status(409).json({ error: 'Email already in use' });
    if (!await unique.claim('user_email', emailNorm, user.id)) return res.status(409).json({ error: 'Email already in use' });
  }

  const patch = {
    name: name !== undefined ? String(name).trim() : user.name,
    email: emailNorm,
    phone: phone !== undefined ? phone : user.phone,
    role: role !== undefined ? role : user.role,
    is_active: is_active !== undefined ? (is_active ? 1 : 0) : user.is_active,
    avatar_color: avatar_color !== undefined ? (avatar_color || user.avatar_color) : user.avatar_color,
    branch_id: branch_id !== undefined ? (branch_id ? Number(branch_id) : null) : user.branch_id,
  };
  if (password) patch.password_hash = hashPassword(password);
  let updated;
  try {
    updated = await store.update('users', user.id, patch);
  } catch (e) {
    if (emailChanged) await unique.release('user_email', emailNorm, user.id);
    throw e;
  }
  if (emailChanged) await unique.release('user_email', user.email, user.id);
  invalidateUserCache(user.id);
  await audit(req, 'staff_update', `${user.name}${role && role !== user.role ? ` role ${user.role} → ${role}` : ''}`);
  res.json(serialize(updated));
}));

/** DELETE /api/staff/:id — super admin / owner only. */
router.delete('/:id', requireAuth, requireRole('owner', 'super_admin'), ah(async (req, res) => {
  const user = await store.getById('users', req.params.id);
  if (!user) return res.status(404).json({ error: 'Staff member not found' });
  if (Number(user.id) === Number(req.user.id)) return res.status(400).json({ error: 'You cannot delete your own account' });
  if (user.role === 'super_admin' && req.user.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only a super admin can delete a super admin' });
  }
  const orders = await store.findWhere('orders', 'waiter_id', Number(user.id));
  if (orders.length > 0) {
    await store.update('users', user.id, { is_active: 0 }, { readBack: false });
    invalidateUserCache(user.id);
    await audit(req, 'staff_deactivate', user.name);
    return res.json({ message: `${user.name} deactivated (has order history)` });
  }
  await store.remove('users', user.id);
  await unique.release('user_email', user.email, user.id);
  invalidateUserCache(user.id);
  await audit(req, 'staff_delete', user.name);
  res.json({ message: `${user.name} removed` });
}));

/** GET /api/staff/activity — activity/audit log. */
router.get('/activity', requireAuth, requireRole(...OWNER_ROLES), ah(async (req, res) => {
  const { limit, user_id, q } = req.query;
  const effectiveLimit = Math.min(500, Number(limit) || 200);
  // Bounded in the database (newest first). Only the free-text search
  // falls back to listing — it has to scan details either way.
  let rows;
  if (user_id) {
    rows = await store.findWhere('activity_logs', 'user_id', Number(user_id), { orderByField: 'id', orderDirection: 'desc', limit: effectiveLimit });
  } else if (!q) {
    rows = await store.queryRange('activity_logs', null, null, null, { orderByField: 'id', orderDirection: 'desc', limit: effectiveLimit });
  } else {
    rows = await store.list('activity_logs');
  }
  const users = byId(await store.list('users'));
  if (q) {
    const needle = String(q).toLowerCase();
    rows = rows.filter((a) => {
      const u = users.get(Number(a.user_id));
      return [a.action, a.details, u && u.name].some((v) => v && String(v).toLowerCase().includes(needle));
    });
  }
  rows = rows
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, Math.min(500, Number(limit) || 200))
    .map((a) => {
      const u = users.get(Number(a.user_id));
      return { ...a, user_name: u ? u.name : null, user_role: u ? u.role : null };
    });
  res.json(rows);
}));

/** GET /api/staff/attendance?date= */
router.get('/attendance', requireAuth, requireRole(...OWNER_ROLES), ah(async (req, res) => {
  const day = req.query.date || store.todayISO();
  const rowsRaw = await store.findWhere('attendance', 'day', day);
  const users = byId(await store.list('users'));
  const rows = rowsRaw
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((a) => {
      const u = users.get(Number(a.user_id));
      return { ...a, name: u ? u.name : null, role: u ? u.role : null };
    });
  res.json(rows);
}));

/** POST /api/staff/:id/attendance — check-in / check-out. */
router.post('/:id/attendance', requireAuth, ah(async (req, res) => {
  const user = await store.getById('users', req.params.id);
  if (!user) return res.status(404).json({ error: 'Staff member not found' });
  if (Number(req.user.id) !== Number(user.id) && !['owner', 'manager', 'super_admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'You can only mark your own attendance' });
  }
  const { action } = req.body || {};
  if (!['in', 'out'].includes(action)) return res.status(400).json({ error: 'action must be "in" or "out"' });
  const today = store.todayISO();
  const rows = await store.findWhere('attendance', 'user_id', Number(user.id));
  let row = rows.find((a) => a.day === today) || null;
  if (action === 'in') {
    if (row && row.check_in) return res.status(400).json({ error: 'Already checked in today' });
    if (row) await store.update('attendance', row.id, { check_in: store.nowISO(), status: 'present' });
    else {
      // One claim per (user, day): concurrent check-ins used to both pass
      // the "no row yet" check and create duplicate attendance rows.
      const attendanceId = await store.reserveIds('attendance', 1);
      if (!await unique.claim('attendance_user_day', `${user.id}:${today}`, attendanceId)) {
        return res.status(400).json({ error: 'Already checked in today' });
      }
      try {
        await store.setWithId('attendance', attendanceId, {
          user_id: user.id, check_in: store.nowISO(), check_out: null,
          status: 'present', day: today, created_at: store.nowISO(),
        });
      } catch (e) {
        await unique.release('attendance_user_day', `${user.id}:${today}`, attendanceId);
        throw e;
      }
    }
    await audit(req, 'attendance_in', user.name);
    return res.json({ message: `${user.name} checked in` });
  }
  if (!row || !row.check_in) return res.status(400).json({ error: 'Not checked in today' });
  if (row.check_out) return res.status(400).json({ error: 'Already checked out today' });
  await store.update('attendance', row.id, { check_out: store.nowISO() });
  await audit(req, 'attendance_out', user.name);
  res.json({ message: `${user.name} checked out` });
}));

/** GET /api/staff/:id/performance — orders handled, revenue, ratings. */
router.get('/:id/performance', requireAuth, requireRole(...OWNER_ROLES), ah(async (req, res) => {
  const user = await store.getById('users', req.params.id);
  if (!user) return res.status(404).json({ error: 'Staff member not found' });
  const { from, to } = req.query;
  let orders = await store.findWhere('orders', 'waiter_id', Number(user.id));
  if (from) orders = orders.filter((o) => store.datePart(o.created_at) >= from);
  if (to) orders = orders.filter((o) => store.datePart(o.created_at) <= to);
  const stats = {
    orders_handled: orders.length,
    completed: orders.filter((o) => o.status === 'completed').length,
    cancelled: orders.filter((o) => o.status === 'cancelled').length,
    revenue: orders.filter((o) => o.status === 'completed').reduce((s, o) => s + Number(o.total), 0),
  };
  const orderIds = new Set(orders.map((o) => Number(o.id)));
  // Feedback for just this waiter's orders, not every review in the cafe.
  const feedbackLists = await Promise.all([...orderIds].map((oid) => store.findWhere('feedback', 'order_id', oid)));
  const mine = feedbackLists.flat().filter((f) => f.order_id != null);
  const avgRating = {
    avg_rating: mine.length ? Math.round((mine.reduce((s, f) => s + Number(f.rating), 0) / mine.length) * 100) / 100 : null,
    reviews: mine.length,
  };
  const byDayMap = new Map();
  for (const o of orders) {
    const day = store.datePart(o.created_at);
    const cur = byDayMap.get(day) || { day, orders: 0, revenue: 0 };
    cur.orders++; cur.revenue += Number(o.total);
    byDayMap.set(day, cur);
  }
  const by_day = [...byDayMap.values()].sort((a, b) => String(b.day).localeCompare(String(a.day))).slice(0, 30);
  res.json({ user: serialize(user), stats, ...avgRating, by_day });
}));

/** GET /api/staff/waiters — lightweight list for order assignment. */
router.get('/waiters/list', requireAuth, ah(async (_req, res) => {
  const users = await store.list('users');
  const rows = users
    .filter((u) => u.is_active && ['waiter', 'manager'].includes(u.role))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))
    .map((u) => ({ id: u.id, name: u.name, role: u.role }));
  res.json(rows);
}));

module.exports = router;
