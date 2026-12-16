/**
 * Notifications — in-app notification centre for the admin dashboard.
 */
const express = require('express');
const db = require('../db');
const { requireAuth } = require('../auth');
const { unreadCount, getIO } = require('../util');

const router = express.Router();

/** GET /api/notifications?unread=1&limit= */
router.get('/', requireAuth, (req, res) => {
  const { unread, limit } = req.query;
  const where = unread === '1' ? 'WHERE is_read = 0' : '';
  const rows = db.prepare(`SELECT * FROM notifications ${where} ORDER BY id DESC LIMIT ?`)
    .all(Math.min(300, Number(limit) || 100));
  res.json({ notifications: rows, unread: unreadCount() });
});

/** GET /api/notifications/count */
router.get('/count', requireAuth, (_req, res) => {
  res.json({ count: unreadCount() });
});

/** PATCH /api/notifications/:id/read */
router.patch('/:id/read', requireAuth, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(req.params.id);
  const io = getIO();
  if (io) io.to('staff').emit('notification:count', { count: unreadCount() });
  res.json({ count: unreadCount() });
});

/** POST /api/notifications/read-all */
router.post('/read-all', requireAuth, (_req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE is_read = 0').run();
  const io = getIO();
  if (io) io.to('staff').emit('notification:count', { count: unreadCount() });
  res.json({ count: 0 });
});

/** DELETE /api/notifications/:id */
router.delete('/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM notifications WHERE id = ?').run(req.params.id);
  res.json({ count: unreadCount() });
});

module.exports = router;
