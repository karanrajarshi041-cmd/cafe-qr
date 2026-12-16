/**
 * Staff Management — accounts, roles & permissions, activity logs, attendance,
 * order assignment and performance reports.
 */
const express = require('express');
const db = require('../db');
const { hashPassword, requireAuth, requireRole, audit, ROLES } = require('../auth');
const { notify } = require('../util');

const router = express.Router();
const OWNER_ROLES = ['owner', 'manager'];

function serialize(u) {
  const { password_hash, ...rest } = u;
  return rest;
}

/** GET /api/staff — list staff accounts. */
router.get('/', requireAuth, requireRole(...OWNER_ROLES), (_req, res) => {
  const rows = db.prepare(`
    SELECT u.*, b.name AS branch_name,
      (SELECT COUNT(*) FROM attendance a WHERE a.user_id = u.id AND a.day = date('now')) AS checked_in_today,
      (SELECT COUNT(*) FROM orders o WHERE o.waiter_id = u.id AND date(o.created_at) = date('now')) AS orders_today
    FROM users u LEFT JOIN branches b ON b.id = u.branch_id
    ORDER BY CASE u.role WHEN 'super_admin' THEN 0 WHEN 'owner' THEN 1 WHEN 'manager' THEN 2 WHEN 'waiter' THEN 3 WHEN 'kitchen' THEN 4 ELSE 5 END, u.name`).all();
  res.json(rows.map(serialize));
});

/** POST /api/staff — create a staff account. */
router.post('/', requireAuth, requireRole(...OWNER_ROLES), (req, res) => {
  const { name, email, password, phone, role, branch_id, avatar_color } = req.body || {};
  if (!name || !email || !password || !role) return res.status(400).json({ error: 'Name, email, password and role are required' });
  if (!ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role' });
  if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  // Managers cannot create owners/super admins
  if (req.user.role === 'manager' && ['owner', 'super_admin'].includes(role)) {
    return res.status(403).json({ error: 'Only the owner can create owner accounts' });
  }
  try {
    const info = db.prepare(`
      INSERT INTO users (name, email, phone, password_hash, role, branch_id, avatar_color)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(String(name).trim(), String(email).trim().toLowerCase(), phone || null,
        hashPassword(password), role, branch_id || null, avatar_color || '#7c4a21');
    audit(req, 'staff_create', `${name} as ${role}`);
    notify('staff', 'New staff account created', `${name} joined as ${role}`, { user_id: info.lastInsertRowid });
    res.status(201).json(serialize(db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid)));
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'An account with this email already exists' });
    throw e;
  }
});

/** PUT /api/staff/:id — update staff profile / role / active flag / reset password. */
router.put('/:id', requireAuth, requireRole(...OWNER_ROLES), (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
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
  if (user.id === req.user.id && is_active === false) return res.status(400).json({ error: 'You cannot deactivate your own account' });

  try {
    db.prepare(`
      UPDATE users SET name = ?, email = ?, phone = ?, role = ?, is_active = ?, avatar_color = ?, branch_id = ? WHERE id = ?`)
      .run(name !== undefined ? String(name).trim() : user.name,
        email !== undefined ? String(email).trim().toLowerCase() : user.email,
        phone !== undefined ? phone : user.phone,
        role !== undefined ? role : user.role,
        is_active !== undefined ? (is_active ? 1 : 0) : user.is_active,
        avatar_color !== undefined ? (avatar_color || user.avatar_color) : user.avatar_color,
        branch_id !== undefined ? (branch_id || null) : user.branch_id,
        user.id);
    if (password) {
      if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), user.id);
    }
    audit(req, 'staff_update', `${user.name}${role && role !== user.role ? ` role ${user.role} → ${role}` : ''}`);
    res.json(serialize(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)));
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'Email already in use' });
    throw e;
  }
});

/** DELETE /api/staff/:id — super admin / owner only. */
router.delete('/:id', requireAuth, requireRole('owner', 'super_admin'), (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'Staff member not found' });
  if (user.id === req.user.id) return res.status(400).json({ error: 'You cannot delete your own account' });
  if (user.role === 'super_admin' && req.user.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only a super admin can delete a super admin' });
  }
  const hasOrders = db.prepare('SELECT COUNT(*) c FROM orders WHERE waiter_id = ?').get(user.id).c;
  if (hasOrders > 0) {
    db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(user.id);
    audit(req, 'staff_deactivate', user.name);
    return res.json({ message: `${user.name} deactivated (has order history)` });
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  audit(req, 'staff_delete', user.name);
  res.json({ message: `${user.name} removed` });
});

/** GET /api/staff/activity — activity/audit log. */
router.get('/activity', requireAuth, requireRole(...OWNER_ROLES), (req, res) => {
  const { limit, user_id, q } = req.query;
  const where = [];
  const params = [];
  if (user_id) { where.push('a.user_id = ?'); params.push(Number(user_id)); }
  if (q) { where.push('(a.action LIKE ? OR a.details LIKE ? OR u.name LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const rows = db.prepare(`
    SELECT a.*, u.name AS user_name, u.role AS user_role FROM activity_logs a
    LEFT JOIN users u ON u.id = a.user_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY a.id DESC LIMIT ?`).all(...params, Math.min(500, Number(limit) || 200));
  res.json(rows);
});

/** GET /api/staff/attendance?date= */
router.get('/attendance', requireAuth, requireRole(...OWNER_ROLES), (req, res) => {
  const day = req.query.date || new Date().toISOString().slice(0, 10);
  const rows = db.prepare(`
    SELECT a.*, u.name, u.role FROM attendance a JOIN users u ON u.id = a.user_id
    WHERE a.day = ? ORDER BY a.id`).all(day);
  res.json(rows);
});

/** POST /api/staff/:id/attendance — check-in / check-out. */
router.post('/:id/attendance', requireAuth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'Staff member not found' });
  if (req.user.id !== user.id && !['owner', 'manager', 'super_admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'You can only mark your own attendance' });
  }
  const { action } = req.body || {};
  if (!['in', 'out'].includes(action)) return res.status(400).json({ error: 'action must be "in" or "out"' });
  const today = new Date().toISOString().slice(0, 10);
  let row = db.prepare('SELECT * FROM attendance WHERE user_id = ? AND day = ?').get(user.id, today);
  if (action === 'in') {
    if (row && row.check_in) return res.status(400).json({ error: 'Already checked in today' });
    if (row) db.prepare('UPDATE attendance SET check_in = datetime(\'now\'), status = ? WHERE id = ?').run('present', row.id);
    else db.prepare('INSERT INTO attendance (user_id, check_in) VALUES (?, datetime(\'now\'))').run(user.id);
    audit(req, 'attendance_in', user.name);
    return res.json({ message: `${user.name} checked in` });
  }
  if (!row || !row.check_in) return res.status(400).json({ error: 'Not checked in today' });
  if (row.check_out) return res.status(400).json({ error: 'Already checked out today' });
  db.prepare('UPDATE attendance SET check_out = datetime(\'now\') WHERE id = ?').run(row.id);
  audit(req, 'attendance_out', user.name);
  res.json({ message: `${user.name} checked out` });
});

/** GET /api/staff/:id/performance — orders handled, revenue, ratings. */
router.get('/:id/performance', requireAuth, requireRole(...OWNER_ROLES), (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'Staff member not found' });
  const { from, to } = req.query;
  const where = ['o.waiter_id = ?'];
  const params = [user.id];
  if (from) { where.push('date(o.created_at) >= date(?)'); params.push(from); }
  if (to) { where.push('date(o.created_at) <= date(?)'); params.push(to); }
  const stats = db.prepare(`
    SELECT COUNT(*) AS orders_handled,
      SUM(CASE WHEN o.status = 'completed' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN o.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
      COALESCE(SUM(CASE WHEN o.status = 'completed' THEN o.total ELSE 0 END), 0) AS revenue
    FROM orders o WHERE ${where.join(' AND ')}`).get(...params);
  const avgRating = db.prepare(`
    SELECT ROUND(AVG(f.rating), 2) AS avg_rating, COUNT(f.id) AS reviews
    FROM feedback f JOIN orders o ON o.id = f.order_id WHERE o.waiter_id = ?`).get(user.id);
  const byDay = db.prepare(`
    SELECT date(o.created_at) AS day, COUNT(*) AS orders, COALESCE(SUM(o.total),0) AS revenue
    FROM orders o WHERE ${where.join(' AND ')} GROUP BY day ORDER BY day DESC LIMIT 30`).all(...params);
  res.json({ user: serialize(user), stats, ...avgRating, by_day: byDay });
});

/** GET /api/staff/waiters — lightweight list for order assignment. */
router.get('/waiters/list', requireAuth, (req, res) => {
  const rows = db.prepare("SELECT id, name, role FROM users WHERE is_active = 1 AND role IN ('waiter','manager') ORDER BY name").all();
  res.json(rows);
});

module.exports = router;
