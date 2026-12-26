/**
 * Settings (cafe branding, tax & service config, happy hour, QR design),
 * Branch management, and system backup/restore.
 */
const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const db = require('../db');
const { requireAuth, requireRole, audit } = require('../auth');
const { getSettings, notify, getIO } = require('../util');
const { resetDemoData } = require('../demoData');

const router = express.Router();
const OWNER = ['owner', 'super_admin'];
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', '..', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const logoUpload = multer({
  storage: multer.diskStorage({
    destination: (_r, _f, cb) => cb(null, UPLOAD_DIR),
    filename: (_r, file, cb) => cb(null, `logo-${Date.now()}${path.extname(file.originalname) || '.png'}`),
  }),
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

/** GET /api/settings — full settings (staff) . */
router.get('/', requireAuth, (_req, res) => {
  res.json(getSettings());
});

/** PUT /api/settings — update cafe settings. */
router.put('/', requireAuth, requireRole(...OWNER), (req, res) => {
  const body = req.body || {};
  const current = getSettings();
  const sets = [];
  const params = [];
  for (const key of EDITABLE) {
    if (body[key] !== undefined) { sets.push(`${key} = ?`); params.push(body[key] === null ? null : String(body[key]).slice(0, 400)); }
  }
  for (const key of BOOLEAN) {
    if (body[key] !== undefined) { sets.push(`${key} = ?`); params.push(body[key] ? 1 : 0); }
  }
  for (const key of NUMERIC) {
    if (body[key] !== undefined) {
      const n = Number(body[key]);
      if (!Number.isFinite(n) || n < 0) return res.status(400).json({ error: `${key} must be a non-negative number` });
      sets.push(`${key} = ?`); params.push(n);
    }
  }
  if (body.logo !== undefined) { sets.push('logo = ?'); params.push(body.logo); }
  if (!sets.length) return res.status(400).json({ error: 'No changes provided' });
  sets.push('updated_at = datetime(\'now\')');
  db.prepare(`UPDATE settings SET ${sets.join(', ')} WHERE id = 1`).run(...params);
  audit(req, 'settings_update', Object.keys(body).join(', '));
  res.json(getSettings());
});

/** POST /api/settings/logo — upload cafe logo. */
router.post('/logo', requireAuth, requireRole(...OWNER), logoUpload.single('logo'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
  const url = `/uploads/${req.file.filename}`;
  db.prepare('UPDATE settings SET logo = ?, updated_at = datetime(\'now\') WHERE id = 1').run(url);
  audit(req, 'logo_upload', url);
  res.json({ logo: url, settings: getSettings() });
});

/* ------------------------------- Branches ------------------------------- */

/** GET /api/settings/branches */
router.get('/branches', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT b.*, (SELECT COUNT(*) FROM tables t WHERE t.branch_id = b.id) AS table_count,
      (SELECT COUNT(*) FROM users u WHERE u.branch_id = b.id) AS staff_count
    FROM branches b ORDER BY b.name`).all();
  res.json(rows);
});

/** POST /api/settings/branches */
router.post('/branches', requireAuth, requireRole(...OWNER), (req, res) => {
  const { name, address, phone } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Branch name is required' });
  const info = db.prepare('INSERT INTO branches (name, address, phone) VALUES (?, ?, ?)')
    .run(String(name).trim(), address || null, phone || null);
  audit(req, 'branch_create', name);
  res.status(201).json(db.prepare('SELECT * FROM branches WHERE id = ?').get(info.lastInsertRowid));
});

/** PUT /api/settings/branches/:id */
router.put('/branches/:id', requireAuth, requireRole(...OWNER), (req, res) => {
  const b = db.prepare('SELECT * FROM branches WHERE id = ?').get(req.params.id);
  if (!b) return res.status(404).json({ error: 'Branch not found' });
  const { name, address, phone, is_active } = req.body || {};
  db.prepare('UPDATE branches SET name = ?, address = ?, phone = ?, is_active = ? WHERE id = ?')
    .run(name !== undefined ? name : b.name, address !== undefined ? address : b.address,
      phone !== undefined ? phone : b.phone, is_active !== undefined ? (is_active ? 1 : 0) : b.is_active, b.id);
  audit(req, 'branch_update', name || b.name);
  res.json(db.prepare('SELECT * FROM branches WHERE id = ?').get(b.id));
});

/** DELETE /api/settings/branches/:id */
router.delete('/branches/:id', requireAuth, requireRole(...OWNER), (req, res) => {
  const b = db.prepare('SELECT * FROM branches WHERE id = ?').get(req.params.id);
  if (!b) return res.status(404).json({ error: 'Branch not found' });
  db.prepare('UPDATE tables SET branch_id = NULL WHERE branch_id = ?').run(b.id);
  db.prepare('UPDATE users SET branch_id = NULL WHERE branch_id = ?').run(b.id);
  db.prepare('DELETE FROM branches WHERE id = ?').run(b.id);
  audit(req, 'branch_delete', b.name);
  res.json({ message: 'Branch removed' });
});

/* ------------------------------- System ------------------------------- */

/** GET /api/system/info — app metadata for the admin footer/about. */
router.get('/system/info', requireAuth, (_req, res) => {
  const dbSize = fs.existsSync(db.DB_FILE) ? fs.statSync(db.DB_FILE).size : 0;
  res.json({
    app: 'Smart Cafe QR Menu & Ordering Management System',
    version: '1.0.0',
    database: 'SQLite',
    db_size_kb: Math.round(dbSize / 1024),
    tables: {
      dishes: db.prepare('SELECT COUNT(*) c FROM dishes WHERE deleted_at IS NULL').get().c,
      orders: db.prepare('SELECT COUNT(*) c FROM orders').get().c,
      customers: db.prepare('SELECT COUNT(*) c FROM customers').get().c,
      staff: db.prepare('SELECT COUNT(*) c FROM users').get().c,
    },
    node: process.version,
    uptime_s: Math.round(process.uptime()),
  });
});

/** GET /api/system/backup — download a full database backup. */
router.get('/system/backup', requireAuth, requireRole(...OWNER), (_req, res) => {
  audit(_req, 'backup_download', 'Database backup');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="cafe-backup-${new Date().toISOString().slice(0, 10)}.db"`);
  res.download(db.DB_FILE);
});

/** POST /api/system/restore — restore database from an uploaded .db backup. */
router.post('/system/restore', requireAuth, requireRole('super_admin'), (req, res) => {
  const up = multer({
    storage: multer.diskStorage({
      destination: (_r, _f, cb) => cb(null, os.tmpdir()),
      filename: (_r, _f, cb) => cb(null, `restore-${Date.now()}.db`),
    }),
    limits: { fileSize: 100 * 1024 * 1024 },
  }).single('backup');
  up(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'Upload a .db backup file' });
    try {
      const { DatabaseSync } = require('node:sqlite');
      const check = new DatabaseSync(req.file.path, { readOnly: true, create: false });
      const ok = check.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='orders'").get();
      check.close();
      if (!ok) { fs.unlinkSync(req.file.path); return res.status(400).json({ error: 'Not a valid cafe database backup' }); }
      db.restoreDatabase(req.file.path);
      fs.unlinkSync(req.file.path);
      audit(req, 'database_restore', 'Backup restored');
      notify('system', 'Database restored', 'A backup was restored by ' + req.user.name, null);
      res.json({ message: 'Database restored successfully', settings: getSettings() });
    } catch (e) {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
      res.status(500).json({ error: 'Restore failed: ' + e.message });
    }
  });
});

/** POST /api/system/reset-demo — wipe & regenerate demo orders/customers (owner+).
 *  Clears every order, bill, payment, review, notification and customer profile,
 *  frees all tables, then regenerates a fresh 30-day demo history using the
 *  current menu, tables and staff. Menu, staff, inventory and settings are kept. */
router.post('/system/reset-demo', requireAuth, requireRole(...OWNER), (req, res) => {
  try {
    const summary = resetDemoData();
    audit(req, 'demo_reset', `Demo data regenerated (${summary.orders} orders, ${summary.customers} customers)`);
    notify('system', 'Demo data reset', `${req.user.name} regenerated the demo orders & customers`, null);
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
    // Pre-flight problems (no dishes / no tables) come with a readable message
    const badInput = /^Add at least one/.test(e.message || '');
    res.status(badInput ? 400 : 500).json({ error: badInput ? e.message : 'Reset failed: ' + e.message });
  }
});

const os = require('os');

module.exports = router;
