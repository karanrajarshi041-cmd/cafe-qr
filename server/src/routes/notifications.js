/**
 * Notifications — in-app notification centre for the admin dashboard.
 */
const express = require('express');
const store = require('../store');
const { requireAuth } = require('../auth');
const { unreadCount, getIO } = require('../util');

const router = express.Router();
const ah = store.ah;

/** GET /api/notifications?unread=1&limit= */
router.get('/', requireAuth, ah(async (req, res) => {
  const { unread, limit } = req.query;
  const effectiveLimit = Math.min(300, Number(limit) || 100);
  // Bounded newest-first in the database — notifications accumulate
  // forever, so listing the collection to return the latest 100 burned
  // more reads every day the cafe operated.
  let rows = unread === '1'
    ? await store.findWhere('notifications', 'is_read', 0, { orderByField: 'id', orderDirection: 'desc', limit: effectiveLimit })
    : await store.queryRange('notifications', null, null, null, { orderByField: 'id', orderDirection: 'desc', limit: effectiveLimit });
  rows = rows.sort((a, b) => Number(b.id) - Number(a.id)).slice(0, Math.min(300, Number(limit) || 100));
  res.json({ notifications: rows, unread: await unreadCount() });
}));

/** GET /api/notifications/count */
router.get('/count', requireAuth, ah(async (_req, res) => {
  res.json({ count: await unreadCount() });
}));

/** PATCH /api/notifications/:id/read */
router.patch('/:id/read', requireAuth, ah(async (req, res) => {
  const n = await store.getById('notifications', req.params.id);
  if (n) {
    await store.commitWrites([{
      type: 'update', ref: store.ref('notifications', n.id), data: { is_read: 1 },
    }]);
  }
  const count = await unreadCount();
  const io = getIO();
  if (io) io.to('staff').emit('notification:count', { count });
  res.json({ count });
}));

/** POST /api/notifications/read-all */
router.post('/read-all', requireAuth, ah(async (_req, res) => {
  const rows = await store.findWhere('notifications', 'is_read', 0);
  // One batch avoids N update + N read-back round trips. The response still
  // reports zero unread notifications after the commit succeeds.
  await store.commitWrites(rows.map((n) => ({
    type: 'update', ref: store.ref('notifications', n.id), data: { is_read: 1 },
  })));
  const io = getIO();
  if (io) io.to('staff').emit('notification:count', { count: 0 });
  res.json({ count: 0 });
}));

/** DELETE /api/notifications/:id */
router.delete('/:id', requireAuth, ah(async (req, res) => {
  const n = await store.getById('notifications', req.params.id);
  if (n) await store.remove('notifications', n.id);
  res.json({ count: await unreadCount() });
}));

module.exports = router;
