/**
 * Table & QR Code Management — CRUD, unique secret tokens, QR PNG/PDF,
 * printable QR sheets, occupancy, session reset, table transfer.
 */
const express = require('express');
const crypto = require('crypto');
const QRCode = require('qrcode');
const PDFDocument = require('pdfkit');
const store = require('../store');
const unique = require('../unique');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify, getSettings, closeSession, refreshTableStatus, findOpenSession } = require('../util');

const router = express.Router();
const ah = store.ah;
const MANAGER = ['owner', 'manager'];
const newToken = () => crypto.randomBytes(16).toString('base64url');

/**
 * A table's QR token IS the credential the public API trusts (it identifies
 * the table for ordering and billing). Only the roles that manage tables and
 * print QR codes may see it — a kitchen screen has no business holding it.
 */
const TOKEN_ROLES = ['owner', 'manager', 'super_admin'];
const canSeeToken = (user) => TOKEN_ROLES.includes(user && user.role);

/** Strip the secret token for roles that must not receive it. */
function redactToken(row, user) {
  if (!row || canSeeToken(user)) return row;
  const { token, ...safe } = row;
  return safe;
}

/** Reserve a fresh, unclaimed table token (claimed by the table's own id). */
async function reserveToken(tableId) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const token = newToken();
    if (await unique.claim('table_token', token, tableId)) return token;
  }
  throw new Error('Could not generate a unique table token');
}
const baseUrl = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
const menuUrl = (req, token) => `${baseUrl(req)}/#/t/${token}`;

/** SQLite CAST(table_number AS INTEGER) semantics, then lexical. */
function tableSort(a, b) {
  const cast = (v) => { const m = String(v).match(/^\s*-?\d+/); return m ? parseInt(m[0], 10) : 0; };
  return cast(a.table_number) - cast(b.table_number)
    || String(a.table_number).localeCompare(String(b.table_number));
}

async function tableFull(t) {
  const session = await findOpenSession(t.id);
  let openOrders = [];
  let openBill = null;
  if (session) {
    const rows = await store.findWhere('orders', 'session_id', Number(session.id));
    openOrders = rows.sort((a, b) => Number(a.id) - Number(b.id)).map((o) => ({
      id: o.id, order_number: o.order_number, status: o.status, total: o.total,
      type: o.type, created_at: o.created_at,
      items: Array.isArray(o.items) ? o.items.length : 0,
    }));
    if (openOrders.length) {
      // Targeted array-contains lookups for this session's orders instead
      // of downloading every bill in the database — this runs once per
      // table on GET /api/tables, so the full scan cost multiplied by the
      // table count on every dashboard load.
      const billLists = await Promise.all(openOrders.map((o) => store.findArrayContains('bills', 'orderIds', Number(o.id))));
      const found = billLists.flat().find((b) => ['open', 'partially_paid'].includes(b.status));
      if (found) openBill = {
        id: found.id, bill_number: found.bill_number, total: found.total, due: found.due, status: found.status,
      };
    }
  }
  const billsForTable = await store.findWhere('bills', 'table_id', Number(t.id));
  const lastBill = billsForTable.length ? billsForTable[billsForTable.length - 1] : null;
  return { ...t, session, open_orders: openOrders, open_bill: openBill, last_bill: lastBill };
}

/** GET /api/tables — all tables with live occupancy. */
router.get('/', requireAuth, ah(async (req, res) => {
  const rows = await store.list('tables');
  rows.sort(tableSort);
  const out = [];
  for (const t of rows) out.push(redactToken(await tableFull(t), req.user));
  res.json(out);
}));

/** POST /api/tables/free-all — close open sessions and mark every table available. */
router.post('/free-all', requireAuth, requireRole(...MANAGER, 'cashier'), ah(async (req, res) => {
  const force = !!(req.body && req.body.force);
  const [allTables, sessions, orders, bills] = await Promise.all([
    store.list('tables'),
    store.list('table_sessions'),
    store.list('orders'),
    store.list('bills'),
  ]);
  const tables = allTables.sort(tableSort);

  const openByTable = new Map();
  for (const s of sessions.filter((x) => x.status === 'open')) {
    const key = Number(s.table_id);
    if (!openByTable.has(key)) openByTable.set(key, []);
    openByTable.get(key).push(s);
  }

  if (!force) {
    const blockers = [];
    for (const t of tables) {
      const open = openByTable.get(Number(t.id)) || [];
      for (const session of open) {
        const sessionOrders = orders.filter((o) => Number(o.session_id) === Number(session.id));
        const orderIds = new Set(sessionOrders.map((o) => Number(o.id)));
        const hasOpenBill = bills.some((b) => ['open', 'partially_paid'].includes(b.status)
          && (b.orderIds || []).some((oid) => orderIds.has(Number(oid))));
        const hasActiveOrder = sessionOrders.some((o) => !['completed', 'cancelled'].includes(o.status));
        if (hasOpenBill || hasActiveOrder) blockers.push(String(t.table_number));
      }
    }
    if (blockers.length) {
      return res.status(400).json({
        error: `Table(s) ${blockers.join(', ')} have open bills or active orders. Settle them first, or confirm the force reset.`,
      });
    }
  }

  const now = store.nowISO();
  const writes = [];
  const closedPairs = []; // { tableId, sessionId } — their session claims must go too
  let closedSessions = 0;
  let freedTables = 0;
  for (const t of tables) {
    const open = openByTable.get(Number(t.id)) || [];
    for (const session of open) {
      writes.push({ type: 'update', ref: store.ref('table_sessions', session.id), data: { status: 'closed', closed_at: now } });
      closedPairs.push({ tableId: Number(t.id), sessionId: session.id });
      closedSessions += 1;
    }
    if (t.status !== 'available') {
      writes.push({ type: 'update', ref: store.ref('tables', t.id), data: { status: 'available' } });
    }
    if (open.length || t.status !== 'available') freedTables += 1;
  }
  await store.commitWrites(writes);
  // A closed session must give its table back, otherwise the next guest could
  // never open a session on it.
  for (const pair of closedPairs) await unique.release('table_session', pair.tableId, pair.sessionId);
  await audit(req, 'tables_free_all', `${freedTables} table(s) freed, ${closedSessions} session(s) closed${force ? ' (force)' : ''}`);
  await notify('table_reset', 'All tables are now available', `${freedTables} table(s) freed · ${closedSessions} session(s) closed`, { tables: freedTables, sessions: closedSessions });
  res.json({
    message: 'All tables are now available',
    total_tables: tables.length,
    available_tables: tables.length,
    freed_tables: freedTables,
    closed_sessions: closedSessions,
  });
}));

/** POST /api/tables */
router.post('/', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const { table_number, seats, area, branch_id, is_active } = req.body || {};
  const num = String(table_number || '').trim();
  if (!num) return res.status(400).json({ error: 'Table number is required' });
  if (num.length > 20) return res.status(400).json({ error: 'Table number must be 20 characters or fewer' });
  const clash = await store.findOneWhere('tables', 'table_number', num);
  if (clash) return res.status(409).json({ error: `Table "${num}" already exists` });

  // Claim the number atomically: two managers creating "T1" at the same moment
  // used to produce two T1 tables.
  const tableId = await store.reserveIds('tables', 1);
  if (!await unique.claim('table_number', num, tableId)) {
    return res.status(409).json({ error: `Table "${num}" already exists` });
  }
  let table;
  let token = null;
  try {
    token = await reserveToken(tableId);
    table = await store.setWithId('tables', tableId, {
      table_number: num,
      seats: Math.max(1, Number(seats) || 4),
      area: area || 'Indoor',
      branch_id: branch_id ? Number(branch_id) : null,
      is_active: is_active === false ? 0 : 1,
      status: 'available',
      token,
      created_at: store.nowISO(),
    });
  } catch (e) {
    // Do not leave a half-created table holding a number or token.
    await unique.release('table_number', num, tableId);
    if (token) await unique.release('table_token', token, tableId);
    throw e;
  }
  await audit(req, 'table_create', num);
  res.status(201).json(redactToken(await tableFull(table), req.user));
}));

/** PUT /api/tables/:id */
router.put('/:id', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const t = await store.getById('tables', req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const { table_number, seats, area, is_active, branch_id } = req.body || {};
  const num = table_number !== undefined ? String(table_number).trim() : t.table_number;
  const clash = await store.findOneWhere('tables', 'table_number', num);
  if (clash && Number(clash.id) !== Number(t.id)) return res.status(409).json({ error: 'Table number already exists' });
  // Claims are keyed by the normalised (trimmed/lowercased) number, so
  // "renamed" must compare normalised values: a case-only edit (T1 -> t1)
  // previously claimed the same key for the same owner and then RELEASED
  // it as the "old" value, leaving the number unclaimed for a duplicate.
  const renamed = unique.normalise(num) !== unique.normalise(t.table_number);
  if (renamed && !await unique.claim('table_number', num, t.id)) {
    return res.status(409).json({ error: 'Table number already exists' });
  }
  try {
    await store.update('tables', t.id, {
      table_number: num,
      seats: seats !== undefined ? Math.max(1, Number(seats) || 1) : t.seats,
      area: area !== undefined ? (area || 'Indoor') : t.area,
      is_active: is_active !== undefined ? (is_active ? 1 : 0) : t.is_active,
      branch_id: branch_id !== undefined ? (branch_id ? Number(branch_id) : null) : t.branch_id,
    }, { readBack: false });
  } catch (e) {
    if (renamed) await unique.release('table_number', num, t.id);
    throw e;
  }
  if (renamed) await unique.release('table_number', t.table_number, t.id);
  await audit(req, 'table_update', table_number || t.table_number);
  res.json(redactToken(await tableFull(await store.getById('tables', t.id)), req.user));
}));

/** DELETE /api/tables/:id — deactivates if it has order history, otherwise removes it. */
router.delete('/:id', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const t = await store.getById('tables', req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const orders = await store.findWhere('orders', 'table_id', Number(t.id));
  if (orders.length > 0) {
    const open = await findOpenSession(t.id);
    if (open) return res.status(400).json({ error: 'This table has an active session — settle the bill first' });
    await store.update('tables', t.id, { is_active: 0, status: t.status === 'reserved' ? 'reserved' : 'available' }, { readBack: false });
    await audit(req, 'table_deactivate', t.table_number);
    return res.json({ message: `Table ${t.table_number} deactivated (order history preserved)` });
  }
  await store.remove('tables', t.id);
  await unique.release('table_number', t.table_number, t.id);
  if (t.token) await unique.release('table_token', t.token, t.id);
  await unique.forceRelease('table_session', t.id);
  await audit(req, 'table_delete', t.table_number);
  res.json({ message: `Table ${t.table_number} deleted` });
}));

/** POST /api/tables/:id/regenerate — new secret token (old QR stops working). */
router.post('/:id/regenerate', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const t = await store.getById('tables', req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const token = await reserveToken(t.id);
  const updated = await store.update('tables', t.id, { token });
  if (t.token && t.token !== token) await unique.release('table_token', t.token, t.id);
  await audit(req, 'table_qr_regenerate', t.table_number);
  res.json({ message: 'New QR code generated — the old QR code no longer works', table: await tableFull(updated), url: menuUrl(req, updated.token) });
}));

/** GET /api/tables/qr-sheet.pdf — printable sheet with QR codes of ALL active tables. */
router.get('/qr-sheet.pdf', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const settings = await getSettings();
  const tables = (await store.list('tables'))
    .filter((t) => t.is_active)
    .sort(tableSort);
  if (!tables.length) return res.status(400).json({ error: 'No active tables yet' });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="cafe-qr-sheet.pdf"');
  const doc = new PDFDocument({ size: 'A4', margin: 30, layout: 'portrait' });
  doc.pipe(res);

  const perPage = 8, cols = 2, cellW = 260, cellH = 330;
  const qrCache = {};
  for (const t of tables) {
    qrCache[t.id] = (await QRCode.toDataURL(menuUrl(req, t.token), { width: 400, margin: 1, color: { dark: settings.qr_color || '#3b2314', light: '#ffffff' } })).split(',')[1];
  }
  const drawHeader = () => {
    doc.fillColor(settings.primary_color || '#3b2314').fontSize(18).font('Helvetica-Bold')
      .text(`${settings.cafe_name} — Table QR Codes`, 30, 25, { align: 'center', width: 535 });
    doc.fontSize(9).font('Helvetica').fillColor('#888')
      .text(`Print date: ${new Date().toLocaleString('en-IN')}`, 30, 48, { align: 'center', width: 535 });
  };
  drawHeader();
  for (let i = 0; i < tables.length; i++) {
    if (i > 0 && i % perPage === 0) { doc.addPage(); drawHeader(); }
    const slot = i % perPage;
    const colIdx = slot % cols, row = Math.floor(slot / cols);
    const x = 35 + colIdx * (cellW + 25);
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
}));

/** GET /api/tables/:id/qr.png — QR code image for the customer menu. */
router.get('/:id/qr.png', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const t = await store.getById('tables', req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const settings = await getSettings();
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
}));

/** GET /api/tables/:id/qr.pdf — printable branded QR poster for one table. */
router.get('/:id/qr.pdf', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const t = await store.getById('tables', req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const settings = await getSettings();
  const url = menuUrl(req, t.token);
  const qrDataUrl = await QRCode.toDataURL(url, { width: 600, margin: 1, color: { dark: settings.qr_color || '#3b2314', light: '#ffffff' } });
  const qrBase64 = qrDataUrl.split(',')[1];
  const logoBuffer = await store.loadLogoBuffer(settings.logo);

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="table-${t.table_number}-qr.pdf"`);
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  doc.pipe(res);
  const cx = 297;
  let topY = 60;
  if (logoBuffer) {
    try { doc.image(logoBuffer, cx - 35, topY, { width: 70 }); topY += 85; } catch (_) {}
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
}));

/** GET /api/tables/:id/orders — orders for this table (current + recent). */
router.get('/:id/orders', requireAuth, ah(async (req, res) => {
  const t = await store.getById('tables', req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const session = await findOpenSession(t.id);
  let current = [];
  if (session) {
    const rows = await store.findWhere('orders', 'session_id', Number(session.id));
    current = rows.sort((a, b) => Number(a.id) - Number(b.id));
  }
  const historyRaw = (await store.findWhere('orders', 'table_id', Number(t.id)))
    .filter((o) => o.session_id == null || Number(o.session_id) !== Number(session ? session.id : -1))
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, 25);
  // Bills for just these 25 orders (array-contains), not every bill ever.
  const billLists = await Promise.all(historyRaw.map((o) => store.findArrayContains('bills', 'orderIds', Number(o.id))));
  const billForOrder = new Map(historyRaw.map((o, i) => {
    const arr = billLists[i];
    return [Number(o.id), arr.length ? arr[arr.length - 1] : null];
  }));
  const history = historyRaw.map((o) => {
    const b = billForOrder.get(Number(o.id));
    return { ...o, bill_number: b ? b.bill_number : null, bill_status: b ? b.status : null };
  });
  res.json({ table: redactToken(await tableFull(t), req.user), current, history });
}));

/** POST /api/tables/:id/reset — close session & free the table (after billing). */
router.post('/:id/reset', requireAuth, requireRole(...MANAGER, 'cashier'), ah(async (req, res) => {
  const t = await store.getById('tables', req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const session = await findOpenSession(t.id);
  if (!session) return res.status(400).json({ error: 'This table has no open session' });
  const sessionOrders = await store.findWhere('orders', 'session_id', Number(session.id));
  const billLists = await Promise.all(sessionOrders.map((o) => store.findArrayContains('bills', 'orderIds', Number(o.id))));
  const openBill = billLists.flat().find((b) => ['open', 'partially_paid'].includes(b.status));
  if (openBill) return res.status(400).json({ error: `Bill ${openBill.bill_number} is still open (due ₹${openBill.due}) — settle it first` });
  const activeOrders = sessionOrders.filter((o) => !['completed', 'cancelled'].includes(o.status)).length;
  if (activeOrders > 0 && !(req.body && req.body.force)) {
    return res.status(400).json({ error: `${activeOrders} order(s) are still in progress. Complete or cancel them first (or force reset).` });
  }
  await closeSession(session.id);
  await audit(req, 'table_reset', t.table_number);
  await notify('table_reset', `Table ${t.table_number} is now available`, 'Session closed', { table_id: t.id });
  res.json({ message: `Table ${t.table_number} reset and available`, table: await tableFull(await store.getById('tables', t.id)) });
}));

/** POST /api/tables/:id/transfer — move the open session to another table. */
router.post('/:id/transfer', requireAuth, requireRole(...MANAGER, 'waiter'), ah(async (req, res) => {
  const from = await store.getById('tables', req.params.id);
  const to = await store.getById('tables', req.body.to_table_id);
  if (!from || !to) return res.status(404).json({ error: 'Table not found' });
  if (Number(from.id) === Number(to.id)) return res.status(400).json({ error: 'Choose a different table' });
  if (!to.is_active) return res.status(400).json({ error: 'Target table is inactive' });
  if (to.status === 'occupied') return res.status(400).json({ error: `Table ${to.table_number} is already occupied` });
  const session = await findOpenSession(from.id);
  if (!session) return res.status(400).json({ error: 'Source table has no open session' });

  const writes = [
    { type: 'update', ref: store.ref('table_sessions', session.id), data: { table_id: to.id } },
    { type: 'update', ref: store.ref('tables', from.id), data: { status: 'available' } },
    { type: 'update', ref: store.ref('tables', to.id), data: { status: 'occupied' } },
  ];
  const sessionOrders = await store.findWhere('orders', 'session_id', Number(session.id));
  for (const o of sessionOrders) writes.push({ type: 'update', ref: store.ref('orders', o.id), data: { table_id: to.id } });
  const bills = await store.findWhere('bills', 'session_id', Number(session.id));
  for (const b of bills.filter((x) => ['open', 'partially_paid'].includes(x.status))) {
    writes.push({ type: 'update', ref: store.ref('bills', b.id), data: { table_id: to.id } });
  }
  await store.commitWrites(writes);
  // The session now occupies the target table, so the per-table session claim
  // has to move with it — otherwise the old table stays locked for ever and a
  // stale claim could never be released by closeSession().
  if (!await unique.claim('table_session', to.id, session.id)) {
    await unique.forceRelease('table_session', to.id);
    await unique.claim('table_session', to.id, session.id);
  }
  await unique.release('table_session', from.id, session.id);

  await audit(req, 'table_transfer', `${from.table_number} → ${to.table_number}`);
  await notify('table_transfer', 'Table transferred', `Session moved from ${from.table_number} to ${to.table_number}`, { from: from.id, to: to.id });
  await refreshTableStatus(from.id);
  await refreshTableStatus(to.id);
  res.json({
    message: `Session transferred to Table ${to.table_number}`,
    from: await tableFull(await store.getById('tables', from.id)),
    to: await tableFull(await store.getById('tables', to.id)),
  });
}));

/** PATCH /api/tables/:id/reserve — mark table reserved / confirmed seating. */
router.patch('/:id/reserve', requireAuth, requireRole(...MANAGER, 'waiter'), ah(async (req, res) => {
  const t = await store.getById('tables', req.params.id);
  if (!t) return res.status(404).json({ error: 'Table not found' });
  const { status } = req.body || {};
  if (!['available', 'reserved'].includes(status)) return res.status(400).json({ error: 'Status must be available or reserved' });
  if (status === 'available' && t.status === 'occupied') return res.status(400).json({ error: 'Table is occupied — settle the session first' });
  await store.update('tables', t.id, { status }, { readBack: false });
  res.json(await tableFull(await store.getById('tables', t.id)));
}));

/* ------------------------------ Reservations ------------------------------ */

/** GET /api/tables/reservations?status= */
router.get('/reservations', requireAuth, ah(async (req, res) => {
  const { status, date } = req.query;
  let rows = await store.list('reservations');
  if (status && status !== 'all') rows = rows.filter((r) => r.status === status);
  if (date) rows = rows.filter((r) => store.datePart(r.reserved_for) === date);
  const tables = await store.list('tables');
  const tableById = new Map(tables.map((t) => [Number(t.id), t]));
  rows = rows
    .sort((a, b) => String(b.reserved_for).localeCompare(String(a.reserved_for)))
    .slice(0, 200)
    .map((r) => ({ ...r, table_number: r.table_id != null && tableById.get(Number(r.table_id)) ? tableById.get(Number(r.table_id)).table_number : null }));
  res.json(rows);
}));

/** POST /api/tables/reservations */
router.post('/reservations', requireAuth, requireRole(...MANAGER, 'waiter'), ah(async (req, res) => {
  const { customer_name, phone, party_size, reserved_for, table_id, notes } = req.body || {};
  if (!customer_name || !String(customer_name).trim()) return res.status(400).json({ error: 'Customer name is required' });
  if (!reserved_for) return res.status(400).json({ error: 'Reservation date & time is required' });
  if (table_id) {
    const t = await store.getById('tables', Number(table_id));
    if (!t) return res.status(400).json({ error: 'Selected table not found' });
    if (Number(party_size || 0) > t.seats) return res.status(400).json({ error: `Table ${t.table_number} seats only ${t.seats}` });
  }
  const reservation = await store.add('reservations', {
    customer_name: String(customer_name).trim(),
    phone: phone || null,
    party_size: Number(party_size) || 2,
    reserved_for,
    table_id: table_id ? Number(table_id) : null,
    status: 'confirmed',
    notes: notes || null,
    created_at: store.nowISO(),
  });
  await audit(req, 'reservation_create', `${customer_name} @ ${reserved_for}`);
  await notify('reservation', 'New reservation', `${customer_name} · ${party_size || 2} guests · ${new Date(reserved_for).toLocaleString('en-IN')}`, { reservation_id: reservation.id });
  res.status(201).json(reservation);
}));

/** PUT /api/tables/reservations/:id — update status (confirmed/seated/cancelled/completed). */
router.put('/reservations/:id', requireAuth, requireRole(...MANAGER, 'waiter'), ah(async (req, res) => {
  const r = await store.getById('reservations', req.params.id);
  if (!r) return res.status(404).json({ error: 'Reservation not found' });
  const { status, table_id, notes, reserved_for, party_size } = req.body || {};
  if (status && !['confirmed', 'seated', 'cancelled', 'completed'].includes(status)) {
    return res.status(400).json({ error: 'Invalid reservation status' });
  }
  const updated = await store.update('reservations', r.id, {
    status: status !== undefined ? status : r.status,
    table_id: table_id !== undefined ? (table_id ? Number(table_id) : null) : r.table_id,
    notes: notes !== undefined ? notes : r.notes,
    reserved_for: reserved_for !== undefined ? reserved_for : r.reserved_for,
    party_size: party_size !== undefined ? Number(party_size) : r.party_size,
  });
  if (status === 'seated' && r.table_id) {
    const t = await store.getById('tables', r.table_id);
    if (t && t.status === 'available') await store.update('tables', t.id, { status: 'reserved' });
  }
  await audit(req, 'reservation_update', `#${r.id} → ${status || r.status}`);
  res.json(updated);
}));

/** DELETE /api/tables/reservations/:id */
router.delete('/reservations/:id', requireAuth, requireRole(...MANAGER), ah(async (req, res) => {
  const r = await store.getById('reservations', req.params.id);
  if (!r) return res.status(404).json({ error: 'Reservation not found' });
  await store.remove('reservations', r.id);
  await audit(req, 'reservation_delete', `#${r.id}`);
  res.json({ message: 'Reservation deleted' });
}));

module.exports = router;
