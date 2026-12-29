/**
 * Staff Management — accounts, roles & permissions, activity logs, attendance,
 * order assignment and performance reports.
 */
const express = require('express');
const store = require('../store');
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

function httpError(status, message) {
  const e = new Error(message);
  e.httpStatus = status;
  return e;
}

/** GET /api/staff — list staff accounts. */
router.get('/', requireAuth, requireRole(...OWNER_ROLES), ah(async (_req, res) => {
  const today = store.todayISO();
  // Targeted reads only (was: every attendance row and every order ever):
  // today's attendance by day, today's orders by created_at range
  // (queryRange widens the UTC window a day; datePart re-filters exactly).
  const [users, branches, attendance, orders] = await Promise.all([
    store.list('users'), store.list('branches'),
    store.findWhere('attendance', 'day', today),
    store.queryRange('orders', 'created_at', today, store.addDaysToDateStr(today, 1)),
  ]);
  const branchById = byId(branches);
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
  // Atomic email claim + insert (was check-then-add, which raced).
  let user;
  try {
    user = await store.insertUnique('users', {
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
    }, [{ field: 'email', value: emailNorm }]);
  } catch (e) {
    if (store.isDuplicateError(e)) return res.status(409).json({ error: 'An account with this email already exists' });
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
  // Email claim moves atomically with the patch (was check-then-update race).
  let updated;
  try {
    updated = await store.updateWithUniques('users', user.id, patch,
      [{ field: 'email', oldValue: user.email, newValue: emailNorm }]);
  } catch (e) {
    if (store.isDuplicateError(e)) return res.status(409).json({ error: 'Email already in use' });
    throw e;
  }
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
  await store.releaseUniques('users', user.id, [{ field: 'email', value: user.email }]);
  await store.remove('users', user.id);
  invalidateUserCache(user.id);
  await audit(req, 'staff_delete', user.name);
  res.json({ message: `${user.name} removed` });
}));

/** GET /api/staff/activity — activity/audit log. */
router.get('/activity', requireAuth, requireRole(...OWNER_ROLES), ah(async (req, res) => {
  const { limit, user_id, q } = req.query;
  const lim = Math.min(500, Number(limit) || 200);
  // Bounded newest-first query (was: download the whole audit log, then
  // slice). Free-text search still scans — it is an occasional admin action.
  let rows;
  if (user_id) rows = await store.findWhere('activity_logs', 'user_id', Number(user_id));
  else if (q) rows = await store.list('activity_logs');
  else rows = await store.queryRange('activity_logs', null, null, null, { orderByField: 'id', orderDirection: 'desc', limit: lim });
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
    .slice(0, lim)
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
  // One attendance row per user per day, enforced atomically: new rows are
  // created via insertUnique with a `user_day` claim, and updates re-validate
  // inside a transaction (double-tap check-in/out can no longer double-apply).
  const txUpdateRow = async (patch, guard) => {
    await store.db.runTransaction(async (tx) => {
      const s = await tx.get(store.ref('attendance', row.id));
      if (!s.exists) throw httpError(400, 'Not checked in today');
      const cur = store.parseSnap(s);
      guard(cur);
      tx.update(store.ref('attendance', row.id), patch(cur));
    });
  };
  try {
    if (action === 'in') {
      if (row && row.check_in) return res.status(400).json({ error: 'Already checked in today' });
      if (row) {
        await txUpdateRow(
          () => ({ check_in: store.nowISO(), status: 'present' }),
          (cur) => { if (cur.check_in) throw httpError(400, 'Already checked in today'); });
      } else {
        try {
          await store.insertUnique('attendance', {
            user_id: user.id, check_in: store.nowISO(), check_out: null,
            status: 'present', day: today, created_at: store.nowISO(),
          }, [{ field: 'user_day', value: `${user.id}|${today}` }]);
        } catch (e) {
          if (!store.isDuplicateError(e)) throw e;
          // Lost the race: another request created today's row first.
          const fresh = (await store.findWhere('attendance', 'user_id', Number(user.id))).find((a) => a.day === today);
          if (!fresh || fresh.check_in) return res.status(400).json({ error: 'Already checked in today' });
          row = fresh;
          await txUpdateRow(
            () => ({ check_in: store.nowISO(), status: 'present' }),
            (cur) => { if (cur.check_in) throw httpError(400, 'Already checked in today'); });
        }
      }
      await audit(req, 'attendance_in', user.name);
      return res.json({ message: `${user.name} checked in` });
    }
    if (!row || !row.check_in) return res.status(400).json({ error: 'Not checked in today' });
    if (row.check_out) return res.status(400).json({ error: 'Already checked out today' });
    await txUpdateRow(
      () => ({ check_out: store.nowISO() }),
      (cur) => {
        if (!cur.check_in) throw httpError(400, 'Not checked in today');
        if (cur.check_out) throw httpError(400, 'Already checked out today');
      });
  } catch (e) {
    if (e.httpStatus) return res.status(e.httpStatus).json({ error: e.message });
    throw e;
  }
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
  const orderIds = [...new Set(orders.map((o) => Number(o.id)))];
  const mine = orderIds.length ? await store.findWhereIn('feedback', 'order_id', orderIds) : [];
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
