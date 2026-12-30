/**
 * Settings (cafe branding, tax & service config, happy hour, QR design),
 * Branch management, and system backup/restore.
 *
 * Backup/restore now use a JSON export of every Firestore collection
 * (the old single-file SQLite .db format no longer applies).
 */
const express = require('express');
const path = require('path');
const multer = require('multer');
const store = require('../store');
const { requireAuth, requireRole, audit, invalidateUserCache } = require('../auth');
const { getSettings, invalidateSettings, notify, getIO } = require('../util');
const { invalidateMenuCache } = require('./public');
const { resetDemoData } = require('../demoData');
const unique = require('../unique');
const { invalidateRecipeCache } = require('./orders');

const router = express.Router();
const ah = store.ah;
const OWNER = ['owner', 'super_admin'];

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_r, f, cb) => /^image\//.test(f.mimetype) ? cb(null, true) : cb(new Error('Image files only')),
});

const EDITABLE = [
  'cafe_name', 'tagline', 'address', 'phone', 'email', 'primary_color', 'accent_color', 'currency',
  'invoice_footer', 'qr_color', 'qr_bg_color', 'whatsapp_number',
  'happy_hour_start', 'happy_hour_end',
];
const BOOLEAN = ['gst_enabled', 'service_charge_enabled', 'whatsapp_enabled', 'happy_hour_enabled'];
const NUMERIC = ['gst_percent', 'service_charge_percent', 'happy_hour_percent', 'loyalty_percent', 'table_session_timeout_min'];

/** GET /api/settings — full settings (staff). */
router.get('/', requireAuth, ah(async (_req, res) => {
  res.json(await getSettings());
}));

/** PUT /api/settings — update cafe settings. */
router.put('/', requireAuth, requireRole(...OWNER), ah(async (req, res) => {
  const body = req.body || {};
  const patch = {};
  for (const key of EDITABLE) {
    if (body[key] !== undefined) patch[key] = body[key] === null ? null : String(body[key]).slice(0, 400);
  }
  for (const key of BOOLEAN) {
    if (body[key] !== undefined) patch[key] = body[key] ? 1 : 0;
  }
  for (const key of NUMERIC) {
    if (body[key] !== undefined) {
      const n = Number(body[key]);
      if (!Number.isFinite(n) || n < 0) return res.status(400).json({ error: `${key} must be a non-negative number` });
      patch[key] = n;
    }
  }
  if (body.logo !== undefined) patch.logo = body.logo;
  if (!Object.keys(patch).length) return res.status(400).json({ error: 'No changes provided' });
  patch.updated_at = store.nowISO();
  // Firestore update() on a missing document throws NOT_FOUND — on a fresh
  // database (settings never read/seeded yet) the first PUT used to 500
  // with a misleading "database not found". Ensure the singleton exists.
  await getSettings();
  await store.update('settings', 1, patch, { readBack: false });
  invalidateSettings();
  await audit(req, 'settings_update', Object.keys(body).join(', '));
  res.json(await getSettings());
}));

/** POST /api/settings/logo — upload cafe logo. */
router.post('/logo', requireAuth, requireRole(...OWNER), logoUpload.single('logo'), ah(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
  const filename = `logo-${Date.now()}${path.extname(req.file.originalname) || '.png'}`;
  const url = await store.uploadBuffer(req.file.buffer, filename, req.file.mimetype);
  await getSettings(); // ensure the singleton document exists (see PUT /)
  await store.update('settings', 1, { logo: url, updated_at: store.nowISO() }, { readBack: false });
  invalidateSettings();
  await audit(req, 'logo_upload', url);
  res.json({ logo: url, settings: await getSettings() });
}));

/* ------------------------------- Branches ------------------------------- */

/** GET /api/settings/branches */
router.get('/branches', requireAuth, ah(async (_req, res) => {
  const [branches, tables, users] = await Promise.all([
    store.list('branches'), store.list('tables'), store.list('users'),
  ]);
  const rows = branches
    .map((b) => ({
      ...b,
      table_count: tables.filter((t) => Number(t.branch_id) === Number(b.id)).length,
      staff_count: users.filter((u) => Number(u.branch_id) === Number(b.id)).length,
    }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  res.json(rows);
}));

/** POST /api/settings/branches */
router.post('/branches', requireAuth, requireRole(...OWNER), ah(async (req, res) => {
  const { name, address, phone } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Branch name is required' });
  const branch = await store.add('branches', {
    name: String(name).trim(), address: address || null, phone: phone || null,
    is_active: 1, created_at: store.nowISO(),
  });
  await audit(req, 'branch_create', name);
  res.status(201).json(branch);
}));

/** PUT /api/settings/branches/:id */
router.put('/branches/:id', requireAuth, requireRole(...OWNER), ah(async (req, res) => {
  const b = await store.getById('branches', req.params.id);
  if (!b) return res.status(404).json({ error: 'Branch not found' });
  const { name, address, phone, is_active } = req.body || {};
  const updated = await store.update('branches', b.id, {
    name: name !== undefined ? name : b.name,
    address: address !== undefined ? address : b.address,
    phone: phone !== undefined ? phone : b.phone,
    is_active: is_active !== undefined ? (is_active ? 1 : 0) : b.is_active,
  });
  await audit(req, 'branch_update', name || b.name);
  res.json(updated);
}));

/** DELETE /api/settings/branches/:id */
router.delete('/branches/:id', requireAuth, requireRole(...OWNER), ah(async (req, res) => {
  const b = await store.getById('branches', req.params.id);
  if (!b) return res.status(404).json({ error: 'Branch not found' });
  const [tables, users] = await Promise.all([
    store.findWhere('tables', 'branch_id', Number(b.id)),
    store.findWhere('users', 'branch_id', Number(b.id)),
  ]);
  await Promise.all([
    ...tables.map((t) => store.update('tables', t.id, { branch_id: null }, { readBack: false })),
    ...users.map((u) => store.update('users', u.id, { branch_id: null }, { readBack: false })),
  ]);
  users.forEach((u) => invalidateUserCache(u.id));
  await store.remove('branches', b.id);
  await audit(req, 'branch_delete', b.name);
  res.json({ message: 'Branch removed' });
}));

/* ------------------------------- System ------------------------------- */

const BACKUP_COLLECTIONS = [
  'settings', 'branches', 'users', 'activity_logs', 'attendance', 'categories', 'dishes',
  'recipes', 'tables', 'reservations', 'table_sessions', 'customers', 'orders', 'bills',
  'payments', 'refunds', 'coupons', 'feedback', 'suppliers', 'ingredients', 'purchases',
  'stock_movements', 'notifications', 'counters',
];

/** GET /api/system/info — app metadata for the admin footer/about. */
router.get('/system/info', requireAuth, ah(async (_req, res) => {
  // Only dishes need their documents (soft-delete filtering). The other
  // collections are counts, so use aggregation instead of downloading them.
  const [dishes, orders, customers, users] = await Promise.all([
    store.list('dishes'), store.countCollection('orders'),
    store.countCollection('customers'), store.countCollection('users'),
  ]);
  res.json({
    app: 'Smart Cafe QR Menu & Ordering Management System',
    version: '1.0.0',
    database: 'Cloud Firestore',
    db_size_kb: 0,
    tables: {
      dishes: dishes.filter((d) => !d.deleted_at).length,
      orders,
      customers,
      staff: users,
    },
    node: process.version,
    uptime_s: Math.round(process.uptime()),
  });
}));

/** GET /api/system/backup — download a full JSON backup of every collection. */
router.get('/system/backup', requireAuth, requireRole(...OWNER), ah(async (req, res) => {
  await audit(req, 'backup_download', 'Database backup (JSON)');
  const collections = {};
  for (const name of BACKUP_COLLECTIONS) {
    collections[name] = await store.list(name);
  }
  const payload = {
    app: 'cafe-qr',
    format: 'firestore-json-backup-v1',
    exported_at: store.nowISO(),
    use_with_caution: 'Restoring replaces ALL current data.',
    collections,
  };
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="cafe-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.send(JSON.stringify(payload, null, 2));
}));

/** POST /api/system/restore — restore from an uploaded JSON backup. */
const restoreUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 },
}).single('backup');

router.post('/system/restore', requireAuth, requireRole('super_admin'), (req, res, next) => {
  restoreUpload(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    try {
      if (!req.file) return res.status(400).json({ error: 'Upload a backup file' });
      let payload;
      try {
        payload = JSON.parse(req.file.buffer.toString('utf8'));
      } catch (_) {
        return res.status(400).json({ error: 'Not a valid Cafe QR backup. Firestore backups are JSON files (.json) downloaded from Download Backup — the old SQLite .db format is no longer supported.' });
      }
      const cols = payload && payload.collections;
      if (!cols || typeof cols !== 'object' || !Array.isArray(cols.orders) || !Array.isArray(cols.users)) {
        return res.status(400).json({ error: 'Not a valid Cafe QR backup (missing collections)' });
      }
      for (const name of BACKUP_COLLECTIONS) {
        if (!Array.isArray(cols[name])) continue;
        await store.deleteAll(name);
        const writes = [];
        for (const docData of cols[name]) {
          const id = docData.id;
          if (id === null || id === undefined) continue;
          writes.push({
            type: 'set',
            ref: store.ref(name, id),
            data: { ...docData, id: store.toNumericId(id) ?? id },
          });
        }
        await store.commitWrites(writes);
        // Keep the entity-id counters ahead of every imported numeric id.
        const maxId = cols[name].reduce((m, d) => Math.max(m, Number(d.id) || 0), 0);
        if (maxId > 0) await store.setEntityCounter(name, maxId);
      }
      // Backups exclude unique_keys (derived state). Rebuild them from the
      // restored documents and drop claims belonging to the pre-restore
      // data — stale claims otherwise block emails/table numbers/coupon
      // codes that no longer exist, forever.
      await unique.rebuildClaimsFromDb();
      invalidateSettings();
      invalidateUserCache();
      invalidateMenuCache();
      invalidateRecipeCache();
      await audit(req, 'database_restore', 'Backup restored');
      await notify('system', 'Database restored', 'A backup was restored by ' + req.user.name, null);
      res.json({ message: 'Database restored successfully', settings: await getSettings() });
    } catch (e) {
      next(e);
    }
  });
});

/** POST /api/system/reset-demo — wipe & regenerate demo orders/customers (owner+). */
router.post('/system/reset-demo', requireAuth, requireRole(...OWNER), ah(async (req, res) => {
  try {
    const summary = await resetDemoData();
    await audit(req, 'demo_reset', `Demo data regenerated (${summary.orders} orders, ${summary.customers} customers)`);
    await notify('system', 'Demo data reset', `${req.user.name} regenerated the demo orders & customers`, null);
    const io = getIO();
    if (io) {
      io.to('staff').emit('orders:changed');
      io.to('staff').emit('demo:reset', summary);
    }
    res.json({
      message: `Demo data reset — ${summary.orders} orders and ${summary.customers} customers regenerated`,
      summary,
    });
  } catch (e) {
    const badInput = /^Add at least one/.test(e.message || '');
    res.status(badInput ? 400 : 500).json({ error: badInput ? e.message : 'Reset failed: ' + e.message });
  }
}));

module.exports = router;
