/**
 * Table & QR Code Management — CRUD, unique secret tokens, QR PNG/PDF,
 * printable QR sheets, occupancy, session reset, table transfer.
 */
const express = require('express');
const crypto = require('crypto');
const QRCode = require('qrcode');
const PDFDocument = require('pdfkit');
const db = require('../db');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify, getSettings, closeSession, refreshTableStatus, broadcastOrder } = require('../util');

const router = express.Router();
const MANAGER = ['owner', 'manager'];
const newToken = () => crypto.randomBytes(16).toString('base64url');
const baseUrl = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
const menuUrl = (req, token) => `${baseUrl(req)}/#/t/${token}`;

function tableFull(t) {
  const session = db.prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(t.id);
  const openOrders = session ? db.prepare(`
    SELECT o.id, o.order_number, o.status, o.total, o.type, o.created_at,
      (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS items
    FROM orders o WHERE o.session_id = ? ORDER BY o.id`).all(session.id) : [];
  const openBill = db.prepare(`
    SELECT b.id, b.bill_number, b.total, b.due, b.status FROM bill_orders bo
    JOIN bills b ON b.id = bo.bill_id
    JOIN orders o ON o.id = bo.order_id
    WHERE o.session_id = ? AND b.status IN ('open','partially_paid') LIMIT 1`).get(session ? session.id : -1);
  const lastBill = db.prepare('SELECT * FROM bills WHERE table_id = ? ORDER BY id DESC LIMIT 1').get(t.id);
  return { ...t, session, open_orders: openOrders, open_bill: openBill || null, last_bill: lastBill || null };
}

/** GET /api/tables — all tables with live occupancy. */
router.get('/', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT * FROM tables ORDER BY CAST(table_number AS INTEGER), table_number').all();
  res.json(rows.map(tableFull));
});

/** POST /api/tables */
router.post('/', requireAuth, requireRole(...MANAGER), (req, res) => {
  const { table_number, seats, area, branch_id, is_active } = req.body || {};
  const num = String(table_number || '').trim();
  if (!num) return res.status(400).json({ error: 'Table number is required' });
  if (num.length > 20) return res.status(400).json({ error: 'Table number must be 20 characters or fewer' });
  try {
    const info = db.prepare('INSERT INTO tables (table_number, seats, area, branch_id, is_active, token) VALUES (?, ?, ?, ?, ?, ?)')
      .run(num, Math.max(1, Number(seats) || 4), area || 'Indoor', branch_id || null, is_active === false ? 0 : 1, newToken());
    audit(req, 'table_create', num);
    res.status(201).json(tableFull(db.prepare('SELECT * FROM tables WHERE id = ?').get(info.lastInsertRowid)));
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: `Table "${num}" already exists` });
    throw e;
  }
});

/** PUT /api/tables/:id */
router.put('/:id', requireAuth, requireRole(...MANAGER), (req, res) => {
  const t = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const { table_number, seats, area, is_active, branch_id } = req.body || {};
  try {
    db.prepare('UPDATE tables SET table_number = ?, seats = ?, area = ?, is_active = ?, branch_id = ? WHERE id = ?')
      .run(table_number !== undefined ? String(table_number).trim() : t.table_number,
        seats !== undefined ? Math.max(1, Number(seats) || 1) : t.seats,
        area !== undefined ? (area || 'Indoor') : t.area,
        is_active !== undefined ? (is_active ? 1 : 0) : t.is_active,
        branch_id !== undefined ? (branch_id || null) : t.branch_id, t.id);
    audit(req, 'table_update', table_number || t.table_number);
    res.json(tableFull(db.prepare('SELECT * FROM tables WHERE id = ?').get(t.id)));
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'Table number already exists' });
    throw e;
  }
});

/** DELETE /api/tables/:id — deactivates if it has order history, otherwise removes it. */
router.delete('/:id', requireAuth, requireRole(...MANAGER), (req, res) => {
  const t = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const used = db.prepare('SELECT COUNT(*) c FROM orders WHERE table_id = ?').get(t.id).c;
  if (used > 0) {
    const open = db.prepare("SELECT COUNT(*) c FROM table_sessions WHERE table_id = ? AND status = 'open'").get(t.id).c;
    if (open) return res.status(400).json({ error: 'This table has an active session — settle the bill first' });
    db.prepare('UPDATE tables SET is_active = 0, status = ? WHERE id = ?').run(t.status === 'reserved' ? 'reserved' : 'available', t.id);
    audit(req, 'table_deactivate', t.table_number);
    return res.json({ message: `Table ${t.table_number} deactivated (order history preserved)` });
  }
  db.prepare('DELETE FROM tables WHERE id = ?').run(t.id);
  audit(req, 'table_delete', t.table_number);
  res.json({ message: `Table ${t.table_number} deleted` });
});

/** POST /api/tables/:id/regenerate — new secret token (old QR stops working). */
router.post('/:id/regenerate', requireAuth, requireRole(...MANAGER), (req, res) => {
  const t = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  db.prepare('UPDATE tables SET token = ? WHERE id = ?').run(newToken(), t.id);
  audit(req, 'table_qr_regenerate', t.table_number);
  const updated = db.prepare('SELECT * FROM tables WHERE id = ?').get(t.id);
  res.json({ message: 'New QR code generated — the old QR code no longer works', table: tableFull(updated), url: menuUrl(req, updated.token) });
});

/** GET /api/tables/:id/qr.png — QR code image for the customer menu. */
router.get('/:id/qr.png', requireAuth, async (req, res) => {
  const t = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const settings = getSettings();
  const size = Math.min(1024, Math.max(256, Number(req.query.size) || 512));
  try {
    const buf = await QRCode.toBuffer(menuUrl(req, t.token), {
      width: size, margin: 2,
      color: { dark: req.query.mono === '1' ? '#000000' : (settings.qr_color || '#3b2314'), light: '#ffffff' },
    });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', `inline; filename="table-${t.table_number}-qr.png"`);
    res.send(buf);
  } catch (e) { res.status(500).json({ error: 'Failed to generate QR code' }); }
});

/** GET /api/tables/:id/qr.pdf — printable branded QR poster for one table. */
router.get('/:id/qr.pdf', requireAuth, async (req, res) => {
  const t = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const settings = getSettings();
  const url = menuUrl(req, t.token);
  const qrDataUrl = await QRCode.toDataURL(url, { width: 600, margin: 1, color: { dark: settings.qr_color || '#3b2314', light: '#ffffff' } });
  const qrBase64 = qrDataUrl.split(',')[1];

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="table-${t.table_number}-qr.pdf"`);
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  doc.pipe(res);
  const cx = 297;
  let topY = 60;
  if (settings.logo) {
    try { doc.image(settings.logo, cx - 35, topY, { width: 70 }); topY += 85; } catch (_) {}
  }
  doc.fillColor(settings.primary_color || '#3b2314').fontSize(26).font('Helvetica-Bold')
    .text(settings.cafe_name, 40, topY, { align: 'center', width: 515 });
  doc.fontSize(11).font('Helvetica').fillColor('#666')
    .text(settings.tagline || '', 40, topY + 34, { align: 'center', width: 515 });
  const boxY = topY + 70;
  doc.roundedRect(cx - 130, boxY, 260, 260, 12).fillAndStroke('#fff', '#e5d9c8');
  doc.image(Buffer.from(qrBase64, 'base64'), cx - 115, boxY + 15, { width: 230, height: 230 });
  doc.fillColor('#3b2314').fontSize(30).font('Helvetica-Bold')
    .text(`TABLE ${t.table_number}`, 40, boxY + 280, { align: 'center', width: 515 });
  doc.fontSize(12).font('Helvetica').fillColor('#888')
    .text(`${t.seats} seats · ${t.area}`, 40, boxY + 320, { align: 'center', width: 515 });
  doc.fontSize(14).fillColor('#b45309').font('Helvetica-Bold')
    .text('Scan to view the menu & order', 40, boxY + 350, { align: 'center', width: 515 });
  doc.fontSize(10).font('Helvetica').fillColor('#666')
    .text('No app needed — point your camera at the code', 40, boxY + 374, { align: 'center', width: 515 });
  doc.fontSize(8).fillColor('#aaa').text(url, 40, 770, { align: 'center', width: 515 });
  doc.end();
});

/** GET /api/tables/qr-sheet.pdf — printable sheet with QR codes of ALL active tables. */
router.get('/qr-sheet.pdf', requireAuth, async (req, res) => {
  const settings = getSettings();
  const tables = db.prepare('SELECT * FROM tables WHERE is_active = 1 ORDER BY CAST(table_number AS INTEGER), table_number').all();
  if (!tables.length) return res.status(400).json({ error: 'No active tables yet' });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="cafe-qr-sheet.pdf"');
  const doc = new PDFDocument({ size: 'A4', margin: 30, layout: 'portrait' });
  doc.pipe(res);

  const perPage = 8, cols = 2, cellW = 260, cellH = 330;
  let index = 0;
  const qrCache = {};
  for (const t of tables) {
    qrCache[t.id] = (await QRCode.toDataURL(menuUrl(req, t.token), { width: 400, margin: 1, color: { dark: settings.qr_color || '#3b2314', light: '#ffffff' } })).split(',')[1];
  }
  let pageNum = 0;
  const drawHeader = () => {
    doc.fillColor(settings.primary_color || '#3b2314').fontSize(18).font('Helvetica-Bold')
      .text(`${settings.cafe_name} — Table QR Codes`, 30, 25, { align: 'center', width: 535 });
    doc.fontSize(9).font('Helvetica').fillColor('#888')
      .text(`Print date: ${new Date().toLocaleString('en-IN')}`, 30, 48, { align: 'center', width: 535 });
  };
  drawHeader();
  for (let i = 0; i < tables.length; i++) {
    if (i > 0 && i % perPage === 0) { doc.addPage(); pageNum++; drawHeader(); }
    const slot = i % perPage;
    const col = slot % cols, row = Math.floor(slot / cols);
    const x = 35 + col * (cellW + 25);
    const y = 75 + row * cellH;
    doc.roundedRect(x, y, cellW, cellH - 15, 10).fillAndStroke('#fffaf3', '#e0d3bf');
    const t = tables[i];
    doc.fillColor('#3b2314').fontSize(20).font('Helvetica-Bold').text(`Table ${t.table_number}`, x, y + 12, { align: 'center', width: cellW });
    doc.image(Buffer.from(qrCache[t.id], 'base64'), x + (cellW - 190) / 2, y + 45, { width: 190, height: 190 });
    doc.fontSize(9).font('Helvetica').fillColor('#777')
      .text(`${t.seats} seats · ${t.area}`, x, y + 245, { align: 'center', width: cellW });
    doc.fontSize(10).font('Helvetica-Bold').fillColor('#b45309')
      .text('Scan · Browse · Order', x, y + 262, { align: 'center', width: cellW });
  }
  doc.end();
});

/** GET /api/tables/:id/orders — orders for this table (current + recent). */
router.get('/:id/orders', requireAuth, (req, res) => {
  const t = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const session = db.prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(t.id);
  const current = session ? db.prepare('SELECT * FROM orders WHERE session_id = ? ORDER BY id').all(session.id) : [];
  for (const o of current) o.items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(o.id);
  const history = db.prepare(`
    SELECT o.*, b.bill_number, b.status AS bill_status FROM orders o
    LEFT JOIN bill_orders bo ON bo.order_id = o.id LEFT JOIN bills b ON b.id = bo.bill_id
    WHERE o.table_id = ? AND (o.session_id IS NULL OR o.session_id != ?)
    ORDER BY o.id DESC LIMIT 25`).all(t.id, session ? session.id : -1);
  res.json({ table: tableFull(t), current, history });
});

/** POST /api/tables/:id/reset — close a session, optionally discarding an erroneous unpaid session. */
router.post('/:id/reset', requireAuth, requireRole(...MANAGER, 'cashier'), (req, res) => {
  const discard = req.body?.discard_unpaid === true;
  if (discard && !['super_admin', ...MANAGER].includes(req.user.role)) {
    return res.status(403).json({ error: 'Only a manager or owner can discard an unpaid session' });
  }
  const fail = (message, status = 400) => { const e = new Error(message); e.status = status; throw e; };
  let result;
  try {
    result = db.transaction(() => {
      const t = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id);
      if (!t) fail('Table not found', 404);
      const sessions = db.prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status = 'open' ORDER BY id DESC").all(t.id);
      if (sessions.length !== 1) fail(sessions.length ? 'Multiple open sessions found; resolve them before resetting' : 'This table has no open session');
      const session = sessions[0];
      if (discard && Number(req.body.session_id) !== session.id) fail('The session has changed. Refresh the table and try again.', 409);
      const bills = db.prepare(`SELECT DISTINCT b.* FROM bills b
        LEFT JOIN bill_orders bo ON bo.bill_id = b.id LEFT JOIN orders o ON o.id = bo.order_id
        WHERE (b.session_id = ? OR o.session_id = ?) AND b.status IN ('open','partially_paid')`).all(session.id, session.id);
      const activeOrders = db.prepare("SELECT id FROM orders WHERE session_id = ? AND status NOT IN ('completed','cancelled')").all(session.id);
      if (!discard && bills.length) fail(`Bill ${bills[0].bill_number} is still open (due ₹${bills[0].due}) — settle it first`);
      if (!discard && activeOrders.length) fail(`${activeOrders.length} order(s) are still in progress. Complete or cancel them first.`);
      if (discard) {
        const expectedBills = Array.isArray(req.body.bill_ids) ? req.body.bill_ids.map(Number).sort((a,b) => a-b) : null;
        const expectedOrders = Array.isArray(req.body.order_ids) ? req.body.order_ids.map(Number).sort((a,b) => a-b) : null;
        if (!expectedBills || !expectedOrders || JSON.stringify(expectedBills) !== JSON.stringify(bills.map(b => b.id).sort((a,b) => a-b)) ||
            JSON.stringify(expectedOrders) !== JSON.stringify(activeOrders.map(o => o.id).sort((a,b) => a-b))) {
          fail('The bills or orders have changed. Refresh the table and try again.', 409);
        }
        for (const bill of bills) {
          if (Number(bill.paid) !== 0 || db.prepare('SELECT 1 FROM payments WHERE bill_id = ? LIMIT 1').get(bill.id)) {
            fail(`Bill ${bill.bill_number} has payment history. Resolve it in Billing before resetting.`);
          }
          if (db.prepare(`SELECT 1 FROM bill_orders bo JOIN orders o ON o.id = bo.order_id
              WHERE bo.bill_id = ? AND (o.session_id IS NULL OR o.session_id != ?) LIMIT 1`).get(bill.id, session.id)) {
            fail(`Bill ${bill.bill_number} includes orders from another session. Resolve it in Billing first.`);
          }
          db.prepare("UPDATE bills SET status = 'void', updated_at = datetime('now') WHERE id = ?").run(bill.id);
        }
        db.prepare("UPDATE orders SET status = 'cancelled', cancelled_reason = ?, updated_at = datetime('now') WHERE session_id = ? AND status NOT IN ('completed','cancelled')")
          .run('Unpaid session discarded during table reset', session.id);
      }
      closeSession(session.id);
      return { t, session, bills, activeOrders };
    })();
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    throw e;
  }
  audit(req, discard ? 'table_reset_discard_unpaid' : 'table_reset',
    `${result.t.table_number}; session ${result.session.id}; voided bills: ${result.bills.map(b => b.bill_number).join(', ') || 'none'}; cancelled orders: ${result.activeOrders.map(o => o.id).join(', ') || 'none'}`);
  for (const order of result.activeOrders) if (discard) broadcastOrder(order);
  notify('table_reset', `Table ${result.t.table_number} is now available`, discard ? 'Unpaid session discarded' : 'Session closed', { table_id: result.t.id });
  res.json({ message: `Table ${result.t.table_number} reset and available`, table: tableFull(db.prepare('SELECT * FROM tables WHERE id = ?').get(result.t.id)) });
});

/** POST /api/tables/:id/transfer — move the open session to another table. */
router.post('/:id/transfer', requireAuth, requireRole(...MANAGER, 'waiter'), (req, res) => {
  const from = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id);
  const to = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.body.to_table_id);
  if (!from || !to) return res.status(404).json({ error: 'Table not found' });
  if (from.id === to.id) return res.status(400).json({ error: 'Choose a different table' });
  if (!to.is_active) return res.status(400).json({ error: 'Target table is inactive' });
  if (to.status === 'occupied') return res.status(400).json({ error: `Table ${to.table_number} is already occupied` });
  const session = db.prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(from.id);
  if (!session) return res.status(400).json({ error: 'Source table has no open session' });

  const tx = db.transaction(() => {
    db.prepare('UPDATE table_sessions SET table_id = ? WHERE id = ?').run(to.id, session.id);
    db.prepare('UPDATE orders SET table_id = ? WHERE session_id = ?').run(to.id, session.id);
    db.prepare('UPDATE bills SET table_id = ? WHERE session_id = ? AND status IN (?, ?)')
      .run(to.id, session.id, 'open', 'partially_paid');
    db.prepare("UPDATE tables SET status = 'available' WHERE id = ?").run(from.id);
    db.prepare("UPDATE tables SET status = 'occupied' WHERE id = ?").run(to.id);
  });
  tx();
  audit(req, 'table_transfer', `${from.table_number} → ${to.table_number}`);
  notify('table_transfer', `Table transferred`, `Session moved from ${from.table_number} to ${to.table_number}`, { from: from.id, to: to.id });
  refreshTableStatus(from.id); refreshTableStatus(to.id);
  res.json({ message: `Session transferred to Table ${to.table_number}`, from: tableFull(from), to: tableFull(to) });
});

/** PATCH /api/tables/:id/reserve — mark table reserved / confirmed seating. */
router.patch('/:id/reserve', requireAuth, requireRole(...MANAGER, 'waiter'), (req, res) => {
  const t = db.prepare('SELECT * FROM tables WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const { status } = req.body || {};
  if (!['available', 'reserved'].includes(status)) return res.status(400).json({ error: 'Status must be available or reserved' });
  if (status === 'available' && t.status === 'occupied') return res.status(400).json({ error: 'Table is occupied — settle the session first' });
  db.prepare('UPDATE tables SET status = ? WHERE id = ?').run(status, t.id);
  res.json(tableFull(db.prepare('SELECT * FROM tables WHERE id = ?').get(t.id)));
});

/* ------------------------------ Reservations ------------------------------ */

/** GET /api/tables/reservations?status= */
router.get('/reservations', requireAuth, (req, res) => {
  const { status, date } = req.query;
  const where = [];
  const params = [];
  if (status && status !== 'all') { where.push('r.status = ?'); params.push(status); }
  if (date) { where.push('date(r.reserved_for) = date(?)'); params.push(date); }
  const rows = db.prepare(`
    SELECT r.*, t.table_number FROM reservations r LEFT JOIN tables t ON t.id = r.table_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY r.reserved_for DESC LIMIT 200`).all(...params);
  res.json(rows);
});

/** POST /api/tables/reservations */
router.post('/reservations', requireAuth, requireRole(...MANAGER, 'waiter'), (req, res) => {
  const { customer_name, phone, party_size, reserved_for, table_id, notes } = req.body || {};
  if (!customer_name || !String(customer_name).trim()) return res.status(400).json({ error: 'Customer name is required' });
  if (!reserved_for) return res.status(400).json({ error: 'Reservation date & time is required' });
  if (table_id) {
    const t = db.prepare('SELECT * FROM tables WHERE id = ?').get(Number(table_id));
    if (!t) return res.status(400).json({ error: 'Selected table not found' });
    if (Number(party_size || 0) > t.seats) return res.status(400).json({ error: `Table ${t.table_number} seats only ${t.seats}` });
  }
  const info = db.prepare('INSERT INTO reservations (customer_name, phone, party_size, reserved_for, table_id, notes) VALUES (?, ?, ?, ?, ?, ?)')
    .run(String(customer_name).trim(), phone || null, Number(party_size) || 2, reserved_for, table_id || null, notes || null);
  audit(req, 'reservation_create', `${customer_name} @ ${reserved_for}`);
  notify('reservation', 'New reservation', `${customer_name} · ${party_size || 2} guests · ${new Date(reserved_for).toLocaleString('en-IN')}`, { reservation_id: info.lastInsertRowid });
  res.status(201).json(db.prepare('SELECT * FROM reservations WHERE id = ?').get(info.lastInsertRowid));
});

/** PUT /api/tables/reservations/:id — update status (confirmed/seated/cancelled/completed). */
router.put('/reservations/:id', requireAuth, requireRole(...MANAGER, 'waiter'), (req, res) => {
  const r = db.prepare('SELECT * FROM reservations WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Reservation not found' });
  const { status, table_id, notes, reserved_for, party_size } = req.body || {};
  if (status && !['confirmed', 'seated', 'cancelled', 'completed'].includes(status)) {
    return res.status(400).json({ error: 'Invalid reservation status' });
  }
  db.prepare('UPDATE reservations SET status = ?, table_id = ?, notes = ?, reserved_for = ?, party_size = ? WHERE id = ?')
    .run(status !== undefined ? status : r.status,
      table_id !== undefined ? (table_id || null) : r.table_id,
      notes !== undefined ? notes : r.notes,
      reserved_for !== undefined ? reserved_for : r.reserved_for,
      party_size !== undefined ? Number(party_size) : r.party_size, r.id);
  if (status === 'seated' && r.table_id) {
    db.prepare("UPDATE tables SET status = 'reserved' WHERE id = ? AND status = 'available'").run(r.table_id);
  }
  audit(req, 'reservation_update', `#${r.id} → ${status || r.status}`);
  res.json(db.prepare('SELECT * FROM reservations WHERE id = ?').get(r.id));
});

/** DELETE /api/tables/reservations/:id */
router.delete('/reservations/:id', requireAuth, requireRole(...MANAGER), (req, res) => {
  const r = db.prepare('SELECT * FROM reservations WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Reservation not found' });
  db.prepare('DELETE FROM reservations WHERE id = ?').run(r.id);
  audit(req, 'reservation_delete', `#${r.id}`);
  res.json({ message: 'Reservation deleted' });
});

module.exports = router;
