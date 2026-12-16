/**
 * Billing & Payments — invoices, GST, service charge, coupons, split/merge,
 * cash/UPI/card payments, refunds, daily cash closing, PDF invoices.
 */
const express = require('express');
const PDFDocument = require('pdfkit');
const db = require('../db');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify, getSettings, closeSession, refreshTableStatus, money, broadcastOrder } = require('../util');
const { deductInventory } = require('./orders');

const router = express.Router();
const BILLER_ROLES = ['cashier', 'manager', 'owner'];
const CUR = () => { const s = getSettings(); return s.currency === 'INR' ? '₹' : '$'; };

/** Recompute bill totals from its orders + discount. */
function recomputeBill(billId) {
  const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
  if (!bill) return null;
  const orders = db.prepare(`
    SELECT o.* FROM bill_orders bo JOIN orders o ON o.id = bo.order_id WHERE bo.bill_id = ?`).all(billId);
  const settings = getSettings();

  const subtotal = money(orders.reduce((s, o) => s + Number(o.subtotal), 0));
  const orderDiscount = money(orders.reduce((s, o) => s + Number(o.discount), 0));

  let couponDiscount = 0;
  let discountCode = null;
  const dc = bill.discount_code;
  if (dc && String(dc).startsWith('MANUAL ')) {
    // Manual manager discount stored as "MANUAL 10%" or "MANUAL ₹500"
    const num = parseFloat(String(dc).replace(/[^\d.]/g, ''));
    if (Number.isFinite(num)) {
      couponDiscount = dc.includes('%')
        ? money(subtotal * Math.min(100, num) / 100)
        : money(Math.min(num, subtotal));
      discountCode = dc;
    }
  } else if (dc) {
    const c = db.prepare('SELECT * FROM coupons WHERE code = ? AND is_active = 1').get(dc);
    if (c && (!c.expires_at || new Date(c.expires_at) >= new Date()) && subtotal >= Number(c.min_order)) {
      couponDiscount = c.type === 'percent' ? money(subtotal * Number(c.value) / 100) : Math.min(Number(c.value), subtotal);
      discountCode = c.code;
    }
  }
  const discount = money(orderDiscount + couponDiscount);
  const taxable = money(Math.max(0, subtotal - discount));
  const tax = settings.gst_enabled ? money(taxable * Number(settings.gst_percent) / 100) : 0;
  const service_charge = settings.service_charge_enabled ? money(taxable * Number(settings.service_charge_percent) / 100) : 0;
  const raw = money(taxable + tax + service_charge);
  const total = Math.round(raw);
  const round_off = money(total - raw);

  // Gross paid counts refunded payments too (they were really received); the
  // refunds table then subtracts them back out — otherwise a refund would be
  // double-counted and drive `paid` negative.
  const paid = money(db.prepare("SELECT COALESCE(SUM(amount),0) s FROM payments WHERE bill_id = ? AND status IN ('success','refunded')").get(billId).s);
  const refunded = money(db.prepare(`
    SELECT COALESCE(SUM(r.amount),0) s FROM refunds r JOIN payments p ON p.id = r.payment_id
    WHERE p.bill_id = ?`).get(billId).s);
  const netPaid = money(paid - refunded);
  const due = money(Math.max(0, total - netPaid));
  const status = netPaid <= 0 ? 'open' : (due <= 0.009 ? 'paid' : 'partially_paid');

  db.prepare(`
    UPDATE bills SET subtotal = ?, discount = ?, discount_code = ?, tax_percent = ?, tax = ?,
      service_charge = ?, round_off = ?, total = ?, paid = ?, due = ?, status = ?,
      updated_at = datetime('now') WHERE id = ?`)
    .run(subtotal, discount, discountCode, Number(settings.gst_percent), tax, service_charge,
      round_off, total, netPaid, due, bill.status === 'void' ? 'void' : status, billId);

  return db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
}

function billFull(id) {
  const bill = db.prepare(`
    SELECT b.*, t.table_number FROM bills b LEFT JOIN tables t ON t.id = b.table_id WHERE b.id = ?`).get(id);
  if (!bill) return null;
  bill.orders = db.prepare(`
    SELECT o.*, t.table_number FROM bill_orders bo
    JOIN orders o ON o.id = bo.order_id LEFT JOIN tables t ON t.id = o.table_id
    WHERE bo.bill_id = ? ORDER BY o.id`).all(id);
  for (const o of bill.orders) o.items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(o.id);
  bill.payments = db.prepare('SELECT * FROM payments WHERE bill_id = ? ORDER BY id').all(id);
  bill.refunds = db.prepare(`
    SELECT r.*, u.name AS authorized_by_name FROM refunds r LEFT JOIN users u ON u.id = r.authorized_by
    JOIN payments p ON p.id = r.payment_id WHERE p.bill_id = ? ORDER BY r.id`).all(id);
  return bill;
}

/* ------------------------------- Queries ------------------------------- */

/** GET /api/bills/cash-closing?date= — daily cash closing report. */
router.get('/cash-closing', requireAuth, requireRole(...BILLER_ROLES, 'manager'), (req, res) => {
  const date = req.query.date || new Date().toISOString().slice(0, 10);
  const paid = db.prepare(`
    SELECT p.method, COUNT(*) count, COALESCE(SUM(p.amount),0) total
    FROM payments p JOIN bills b ON b.id = p.bill_id
    WHERE p.status = 'success' AND date(p.created_at) = date(?) GROUP BY p.method`).all(date);
  const refundsByMethod = db.prepare(`
    SELECT p.method, COUNT(*) count, COALESCE(SUM(r.amount),0) total
    FROM refunds r JOIN payments p ON p.id = r.payment_id
    WHERE date(r.created_at) = date(?) GROUP BY p.method`).all(date);
  const bills = db.prepare(`
    SELECT COUNT(*) count, COALESCE(SUM(total),0) total, COALESCE(SUM(discount),0) discount,
      COALESCE(SUM(tax),0) tax, COALESCE(SUM(service_charge),0) service
    FROM bills WHERE status = 'paid' AND date(closed_at) = date(?)`).get(date);
  const cashIn = paid.find(p => p.method === 'cash')?.total || 0;
  const cashRefund = refundsByMethod.find(p => p.method === 'cash')?.total || 0;
  res.json({
    date,
    by_method: paid,
    refunds: refundsByMethod,
    bills,
    cash_in: money(cashIn),
    cash_refunded: money(cashRefund),
    expected_cash_drawer: money(cashIn - cashRefund),
    opened_bills: db.prepare("SELECT COUNT(*) c FROM bills WHERE status IN ('open','partially_paid')").get().c,
  });
});

/** GET /api/bills?status=&from=&to= */
router.get('/', requireAuth, (req, res) => {
  const { status, from, to, table } = req.query;
  const where = [];
  const params = [];
  if (status && status !== 'all') { where.push('b.status = ?'); params.push(status); }
  if (from) { where.push('date(b.created_at) >= date(?)'); params.push(from); }
  if (to) { where.push('date(b.created_at) <= date(?)'); params.push(to); }
  if (table) { where.push('b.table_id = ?'); params.push(Number(table)); }
  const rows = db.prepare(`
    SELECT b.*, t.table_number,
      (SELECT COUNT(*) FROM bill_orders bo WHERE bo.bill_id = b.id) AS order_count
    FROM bills b LEFT JOIN tables t ON t.id = b.table_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY b.id DESC LIMIT 400`).all(...params);
  res.json(rows);
});

/** GET /api/bills/:id — full bill detail. */
router.get('/:id', requireAuth, (req, res) => {
  const bill = billFull(req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  res.json(bill);
});

/** GET /api/bills/:id/invoice.pdf — downloadable GST invoice. */
router.get('/:id/invoice.pdf', requireAuth, (req, res) => {
  const bill = billFull(req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  const settings = getSettings();
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${bill.bill_number}.pdf"`);
  const doc = new PDFDocument({ size: 'A4', margin: 45 });
  doc.pipe(res);
  const c = CUR();

  doc.fillColor('#3b2314').fontSize(22).font('Helvetica-Bold').text(settings.cafe_name, { align: 'center' });
  doc.fontSize(9).font('Helvetica').fillColor('#666').text(settings.tagline || '', { align: 'center' });
  if (settings.address) doc.text(settings.address, { align: 'center' });
  if (settings.phone) doc.text(`Phone: ${settings.phone}`, { align: 'center' });
  doc.moveDown(0.6);
  doc.moveTo(45, doc.y).lineTo(550, doc.y).strokeColor('#d99b2f').stroke();
  doc.moveDown(0.6);

  doc.fillColor('#000').fontSize(13).font('Helvetica-Bold').text('TAX INVOICE', { align: 'center' });
  doc.moveDown(0.5);
  doc.fontSize(10).font('Helvetica');
  const meta = [
    [`Invoice No: ${bill.bill_number}`, `Date: ${new Date(bill.created_at).toLocaleString('en-IN')}`],
    [bill.table_number ? `Table: ${bill.table_number}` : `Type: ${bill.orders[0]?.type || '-'}`, `Status: ${bill.status.toUpperCase()}`],
  ];
  meta.forEach(row => {
    doc.text(row[0], 45, doc.y, { continued: true }).text(row[1], 300, doc.y - doc.currentLineHeight(), { width: 250, align: 'right' });
    doc.moveDown(0.4);
  });
  doc.moveDown(0.4);

  // Items table
  let y = doc.y;
  doc.font('Helvetica-Bold').fontSize(10);
  doc.text('Item', 45, y, { width: 230 });
  doc.text('Qty', 280, y, { width: 40, align: 'right' });
  doc.text('Rate', 330, y, { width: 70, align: 'right' });
  doc.text('Amount', 410, y, { width: 95, align: 'right' });
  y += 16;
  doc.moveTo(45, y - 4).lineTo(505, y - 4).strokeColor('#ccc').stroke();
  doc.font('Helvetica').fontSize(9.5);
  for (const o of bill.orders) {
    for (const it of o.items) {
      if (y > 720) { doc.addPage(); y = 45; }
      doc.text(it.dish_name, 45, y, { width: 230 });
      doc.text(String(it.qty), 280, y, { width: 40, align: 'right' });
      doc.text(`${c}${Number(it.unit_price).toFixed(2)}`, 330, y, { width: 70, align: 'right' });
      doc.text(`${c}${Number(it.total).toFixed(2)}`, 410, y, { width: 95, align: 'right' });
      y += 14;
      const extras = [];
      try { const ad = JSON.parse(it.addons || '[]'); if (ad.length) extras.push('Add-ons: ' + ad.map(a => a.name).join(', ')); } catch {}
      if (it.size) extras.push(`Size: ${it.size}`);
      if (it.notes) extras.push(`Note: ${it.notes}`);
      if (extras.length) { doc.fillColor('#888').fontSize(8).text(extras.join('  ·  '), 55, y - 10, { width: 440 }); doc.fillColor('#000').fontSize(9.5); y += 6; }
    }
    if (o.happy_hour_applied) { doc.fillColor('#b45309').fontSize(8).text('Happy hour discount applied', 45, y - 10, { width: 400 }); doc.fillColor('#000').fontSize(9.5); y += 6; }
  }
  doc.moveTo(45, y).lineTo(505, y).strokeColor('#ccc').stroke();
  y += 10;

  const line = (label, value, bold = false) => {
    if (y > 760) { doc.addPage(); y = 45; }
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 10);
    doc.text(label, 300, y, { width: 130 });
    doc.text(`${c}${Number(value).toFixed(2)}`, 435, y, { width: 70, align: 'right' });
    y += 16;
  };
  line('Subtotal', bill.subtotal);
  if (Number(bill.discount) > 0) line(`Discount${bill.discount_code ? ` (${bill.discount_code})` : ''}`, -bill.discount);
  if (Number(bill.tax) > 0) line(`GST @ ${bill.tax_percent}%`, bill.tax);
  if (Number(bill.service_charge) > 0) line('Service Charge', bill.service_charge);
  if (Number(bill.round_off) !== 0) line('Round Off', bill.round_off);
  doc.moveTo(300, y - 12).lineTo(505, y - 12).strokeColor('#3b2314').stroke();
  line('TOTAL', bill.total, true);

  y += 6;
  doc.font('Helvetica').fontSize(10).fillColor('#000');
  for (const p of bill.payments) {
    doc.text(`Paid via ${p.method.toUpperCase()}${p.reference ? ` (${p.reference})` : ''}`, 300, y, { width: 140 });
    doc.text(`${c}${Number(p.amount).toFixed(2)}`, 435, y, { width: 70, align: 'right' });
    y += 14;
  }
  if (Number(bill.due) > 0) {
    doc.font('Helvetica-Bold').fillColor('#b91c1c');
    doc.text('DUE', 300, y, { width: 140 });
    doc.text(`${c}${Number(bill.due).toFixed(2)}`, 435, y, { width: 70, align: 'right' });
    y += 16;
  }
  doc.fillColor('#666').fontSize(9).font('Helvetica');
  doc.text(settings.invoice_footer || '', 45, 760, { width: 460, align: 'center' });
  doc.fontSize(8).text('This is a computer-generated invoice.', 45, 774, { width: 460, align: 'center' });
  doc.end();
});

/* ------------------------------ Mutations ------------------------------ */

/** POST /api/bills — create a bill for a table (merges all open orders of that table). */
router.post('/', requireAuth, requireRole(...BILLER_ROLES), (req, res) => {
  const { table_id, order_ids } = req.body || {};
  let orders = [];
  if (Array.isArray(order_ids) && order_ids.length) {
    const ph = order_ids.map(() => '?').join(',');
    orders = db.prepare(`SELECT * FROM orders WHERE id IN (${ph})`).all(...order_ids.map(Number));
    if (orders.length !== order_ids.length) return res.status(400).json({ error: 'Some orders no longer exist' });
  } else if (table_id) {
    orders = db.prepare(`
      SELECT o.* FROM orders o
      WHERE o.table_id = ? AND o.status NOT IN ('cancelled','completed')
        AND NOT EXISTS (SELECT 1 FROM bill_orders bo JOIN bills b ON b.id = bo.bill_id
                        WHERE bo.order_id = o.id AND b.status IN ('open','partially_paid'))
      ORDER BY o.id`).all(Number(table_id));
    if (!orders.length) return res.status(400).json({ error: 'No open orders to bill for this table' });
  } else {
    return res.status(400).json({ error: 'table_id or order_ids is required' });
  }
  const cancelled = orders.filter(o => o.status === 'cancelled');
  if (cancelled.length === orders.length) return res.status(400).json({ error: 'All selected orders are cancelled' });
  orders = orders.filter(o => o.status !== 'cancelled');
  const tableId = orders[0].table_id;
  if (orders.some(o => o.table_id !== tableId)) return res.status(400).json({ error: 'Orders must belong to the same table to merge' });

  // If an open bill already exists for any of these orders, return it instead
  const existing = db.prepare(`
    SELECT b.id FROM bill_orders bo JOIN bills b ON b.id = bo.bill_id
    WHERE bo.order_id = ? AND b.status IN ('open','partially_paid') LIMIT 1`).get(orders[0].id);
  if (existing) return res.json(billFull(existing.id));

  const billNumber = db.nextNumber('bill', 'INV');
  const sessionId = orders[0].session_id;
  const info = db.prepare('INSERT INTO bills (bill_number, table_id, session_id) VALUES (?, ?, ?)')
    .run(billNumber, tableId, sessionId);
  const billId = info.lastInsertRowid;
  const link = db.prepare('INSERT INTO bill_orders (bill_id, order_id) VALUES (?, ?)');
  for (const o of orders) link.run(billId, o.id);
  const bill = recomputeBill(billId);
  audit(req, 'bill_create', `${billNumber} (${orders.length} order(s))`);
  notify('bill_created', `Bill ${billNumber} generated`, `${bill.table_number ? 'Table ' + bill.table_number : ''} — ${CUR()}${bill.total.toFixed(2)}`, { bill_id: billId });
  res.status(201).json(billFull(billId));
});

/** POST /api/bills/:id/orders — merge more orders from the same table into this bill. */
router.post('/:id/orders', requireAuth, requireRole(...BILLER_ROLES), (req, res) => {
  const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (!['open', 'partially_paid'].includes(bill.status)) return res.status(400).json({ error: 'Only open bills can receive more orders' });
  const { order_ids } = req.body || {};
  if (!Array.isArray(order_ids) || !order_ids.length) return res.status(400).json({ error: 'order_ids required' });
  const link = db.prepare('INSERT OR IGNORE INTO bill_orders (bill_id, order_id) VALUES (?, ?)');
  let added = 0;
  for (const rawId of order_ids) {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(rawId));
    if (!o || o.status === 'cancelled') continue;
    if (o.table_id !== bill.table_id) return res.status(400).json({ error: 'Only orders from the same table can be merged' });
    const inOther = db.prepare(`
      SELECT bo.bill_id FROM bill_orders bo JOIN bills b ON b.id = bo.bill_id
      WHERE bo.order_id = ? AND b.status IN ('open','partially_paid') AND b.id != ?`).get(o.id, bill.id);
    if (inOther) return res.status(400).json({ error: `Order #${o.order_number} is already on another open bill` });
    if (link.run(bill.id, o.id).changes) added++;
  }
  const updated = recomputeBill(bill.id);
  audit(req, 'bill_merge', `${bill.bill_number} += ${added} order(s)`);
  res.json({ ...billFull(bill.id), message: `${added} order(s) merged` });
});

/** POST /api/bills/:id/discount — apply a coupon code or manual discount (manager+ for manual). */
router.post('/:id/discount', requireAuth, requireRole(...BILLER_ROLES), (req, res) => {
  const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (!['open', 'partially_paid'].includes(bill.status)) return res.status(400).json({ error: 'This bill is already paid' });
  const { code, percent, amount, clear } = req.body || {};

  if (clear) {
    db.prepare('UPDATE bills SET discount_code = NULL WHERE id = ?').run(bill.id);
    const b = recomputeBill(bill.id);
    audit(req, 'bill_discount_clear', bill.bill_number);
    return res.json(billFull(bill.id));
  }

  if (code) {
    const c = db.prepare('SELECT * FROM coupons WHERE upper(code) = upper(?) AND is_active = 1').get(String(code).trim());
    if (!c) return res.status(404).json({ error: 'Invalid coupon code' });
    if (c.expires_at && new Date(c.expires_at) < new Date()) return res.status(400).json({ error: 'This coupon has expired' });
    if (Number(c.used_count) >= Number(c.max_uses)) return res.status(400).json({ error: 'This coupon has reached its usage limit' });
    const subtotal = Number(db.prepare(`SELECT COALESCE(SUM(o.subtotal),0) s FROM bill_orders bo JOIN orders o ON o.id = bo.order_id WHERE bo.bill_id = ?`).get(bill.id).s);
    if (subtotal < Number(c.min_order)) return res.status(400).json({ error: `Minimum order of ${CUR()}${c.min_order} required for this coupon` });
    db.prepare('UPDATE bills SET discount_code = ? WHERE id = ?').run(c.code, bill.id);
    recomputeBill(bill.id);
    audit(req, 'bill_coupon', `${bill.bill_number} ← ${c.code}`);
    return res.json(billFull(bill.id));
  }

  // Manual discount (percent or flat), managers and above only
  if (percent !== undefined || amount !== undefined) {
    if (req.user.role === 'cashier') return res.status(403).json({ error: 'Only managers can apply manual discounts' });
    const subtotal = Number(db.prepare(`SELECT COALESCE(SUM(o.subtotal),0) s FROM bill_orders bo JOIN orders o ON o.id = bo.order_id WHERE bo.bill_id = ?`).get(bill.id).s);
    let code;
    if (percent !== undefined) {
      const p = Math.min(100, Math.max(0, Number(percent)));
      if (!Number.isFinite(p)) return res.status(400).json({ error: 'Enter a valid percentage' });
      code = `MANUAL ${p}%`;
    } else {
      const a = Math.min(Math.max(0, Number(amount) || 0), subtotal);
      if (!Number.isFinite(a)) return res.status(400).json({ error: 'Enter a valid amount' });
      code = `MANUAL ${CUR()}${a}`;
    }
    db.prepare('UPDATE bills SET discount_code = ?, updated_at = datetime(\'now\') WHERE id = ?').run(code, bill.id);
    recomputeBill(bill.id);
    audit(req, 'bill_manual_discount', `${bill.bill_number}: ${code}`);
    return res.json(billFull(bill.id));
  }

  res.status(400).json({ error: 'Provide a coupon code, percent, amount, or clear flag' });
});

/** POST /api/bills/:id/split — split the due amount into N parts. */
router.post('/:id/split', requireAuth, requireRole(...BILLER_ROLES), (req, res) => {
  const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (bill.status === 'paid') return res.status(400).json({ error: 'Bill is already fully paid' });
  const parts = Math.max(2, Math.min(12, Number(req.body.parts) || 2));
  db.prepare('UPDATE bills SET split_parts = ?, updated_at = datetime(\'now\') WHERE id = ?').run(parts, bill.id);
  const updated = recomputeBill(bill.id);
  const perPart = money(updated.due / parts);
  audit(req, 'bill_split', `${bill.bill_number} into ${parts} parts`);
  res.json({ ...billFull(bill.id), parts: Array.from({ length: parts }, (_, i) => ({ part: i + 1, amount: perPart })) });
});

/** POST /api/bills/:id/pay — record a payment (supports partial & split payments). */
router.post('/:id/pay', requireAuth, requireRole(...BILLER_ROLES), (req, res) => {
  const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (bill.status === 'paid') return res.status(400).json({ error: 'This bill is already fully paid' });
  const { method, amount, reference, part } = req.body || {};
  if (!['cash', 'upi', 'card', 'online'].includes(method)) return res.status(400).json({ error: 'Invalid payment method' });

  const fresh = recomputeBill(bill.id);
  let payAmount = amount === undefined || amount === null || amount === '' ? fresh.due : Number(amount);
  if (!Number.isFinite(payAmount) || payAmount <= 0) return res.status(400).json({ error: 'Enter a valid payment amount' });
  payAmount = money(Math.min(payAmount, fresh.due));
  if (payAmount <= 0) return res.status(400).json({ error: 'Nothing due on this bill' });

  const label = fresh.split_parts > 1 && part ? `Part ${part}/${fresh.split_parts}` : (payAmount < fresh.due ? 'Partial payment' : 'Full payment');
  const info = db.prepare(`
    INSERT INTO payments (bill_id, amount, method, status, reference, label) VALUES (?, ?, ?, 'success', ?, ?)`)
    .run(bill.id, payAmount, method, reference ? String(reference).slice(0, 80) : null, label);
  if (method !== 'cash') {
    // Mock online-gateway verification: non-cash payments get a reference id
    db.prepare('UPDATE payments SET reference = COALESCE(reference, ?) WHERE id = ?')
      .run(`TXN${Date.now().toString(36).toUpperCase()}${info.lastInsertRowid}`, info.lastInsertRowid);
  }

  const updated = recomputeBill(bill.id);

  if (updated.status === 'paid') {
    finalizeBill(updated, req.user.id);
    audit(req, 'bill_paid', `${updated.bill_number} paid ${CUR()}${updated.total} via ${method}`);
    notify('payment_completed', `Payment received · ${updated.bill_number}`,
      `${CUR()}${updated.total.toFixed(2)} via ${method.toUpperCase()}${updated.table_number ? ' · Table ' + updated.table_number : ''}`,
      { bill_id: bill.id });
  } else {
    audit(req, 'bill_partial_payment', `${updated.bill_number} +${CUR()}${payAmount} via ${method}`);
    notify('payment_partial', `Partial payment · ${updated.bill_number}`,
      `${CUR()}${payAmount.toFixed(2)} via ${method.toUpperCase()} · ${CUR()}${updated.due.toFixed(2)} due`, { bill_id: bill.id });
  }
  res.json(billFull(bill.id));
});

/** Finalize a fully paid bill: complete orders, close session, loyalty, stock. */
function finalizeBill(bill, userId) {
  const orders = db.prepare('SELECT * FROM bill_orders WHERE bill_id = ?').all(bill.id)
    .map(r => db.prepare('SELECT * FROM orders WHERE id = ?').get(r.order_id));
  for (const o of orders) {
    if (o.status !== 'completed' && o.status !== 'cancelled') {
      db.prepare("UPDATE orders SET status = 'completed', updated_at = datetime('now') WHERE id = ?").run(o.id);
      deductInventory(o.id, userId);
      broadcastOrder({ id: o.id });
    }
  }
  db.prepare("UPDATE bills SET status = 'paid', closed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(bill.id);

  // Coupon usage
  if (bill.discount_code && !String(bill.discount_code).startsWith('MANUAL')) {
    db.prepare('UPDATE coupons SET used_count = used_count + 1 WHERE code = ?').run(bill.discount_code);
  }

  // Customer loyalty & stats
  const customerIds = [...new Set(orders.map(o => o.customer_id).filter(Boolean))];
  const points = Math.round(Number(bill.total) * Number(getSettings().loyalty_percent || 0) / 100);
  for (const cid of customerIds) {
    db.prepare(`
      UPDATE customers SET loyalty_points = loyalty_points + ?, total_orders = total_orders + 1,
        total_spent = total_spent + ?, last_order_at = datetime('now') WHERE id = ?`)
      .run(points, bill.total, cid);
  }

  // Close table session → table becomes available
  if (bill.session_id) closeSession(bill.session_id);
  if (bill.table_id) refreshTableStatus(bill.table_id);
}

/** POST /api/bills/:id/refund — refund a payment (manager+ authorization). */
router.post('/:id/refund', requireAuth, requireRole('manager', 'owner'), (req, res) => {
  const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  const { payment_id, amount, reason } = req.body || {};
  const payment = db.prepare('SELECT * FROM payments WHERE id = ? AND bill_id = ?').get(Number(payment_id), bill.id);
  if (!payment || payment.status === 'refunded') return res.status(404).json({ error: 'Payment not found or already refunded' });
  const alreadyRefunded = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM refunds WHERE payment_id = ?').get(payment.id).s;
  const refundable = money(Number(payment.amount) - alreadyRefunded);
  let refundAmount = amount === undefined || amount === null ? refundable : Number(amount);
  if (!Number.isFinite(refundAmount) || refundAmount <= 0) return res.status(400).json({ error: 'Enter a valid refund amount' });
  refundAmount = money(Math.min(refundAmount, refundable));
  if (!reason || !String(reason).trim()) return res.status(400).json({ error: 'A refund reason is required' });

  db.prepare('INSERT INTO refunds (payment_id, bill_id, amount, reason, authorized_by) VALUES (?, ?, ?, ?, ?)')
    .run(payment.id, bill.id, refundAmount, String(reason).slice(0, 300), req.user.id);
  if (refundable - refundAmount <= 0.009) {
    db.prepare("UPDATE payments SET status = 'refunded' WHERE id = ?").run(payment.id);
  }
  const updated = recomputeBill(bill.id);
  audit(req, 'refund', `${CUR()}${refundAmount} on ${bill.bill_number}: ${reason}`);
  notify('refund', `Refund on ${bill.bill_number}`, `${CUR()}${refundAmount.toFixed(2)} · ${reason}`, { bill_id: bill.id });
  res.json(billFull(bill.id));
});

/** POST /api/bills/:id/void — void an unpaid bill (manager+). */
router.post('/:id/void', requireAuth, requireRole('manager', 'owner'), (req, res) => {
  const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (bill.status === 'paid') return res.status(400).json({ error: 'Paid bills cannot be voided — issue a refund instead' });
  if (bill.paid > 0) return res.status(400).json({ error: 'Bill has payments — refund them first' });
  db.prepare("UPDATE bills SET status = 'void', updated_at = datetime('now') WHERE id = ?").run(bill.id);
  const orders = db.prepare('SELECT order_id FROM bill_orders WHERE bill_id = ?').all(bill.id);
  const unlink = db.prepare('DELETE FROM bill_orders WHERE bill_id = ?');
  for (const r of orders) unlink.run(bill.id);
  audit(req, 'bill_void', bill.bill_number);
  res.json({ message: 'Bill voided — its orders are back on the table' });
});

module.exports = router;
