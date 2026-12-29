/**
 * Billing & Payments — invoices, GST, service charge, coupons, split/merge,
 * cash/UPI/card payments, refunds, daily cash closing, PDF invoices.
 * Bills store their orders as an `orderIds` array; orders embed their items.
 */
const express = require('express');
const PDFDocument = require('pdfkit');
const store = require('../store');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify, getSettings, closeSession, refreshTableStatus, money, broadcastOrder } = require('../util');
const { deductInventory } = require('./orders');

const router = express.Router();
const ah = store.ah;
const BILLER_ROLES = ['cashier', 'manager', 'owner'];

async function currencySymbol() {
  const s = await getSettings();
  return s.currency === 'INR' ? '₹' : '$';
}
const CUR = currencySymbol; // async now; call sites await it

/**
 * Refunds belonging to a bill, fetched with targeted queries instead of
 * listing the whole refunds collection. Union of (bill_id == bill) and
 * (payment_id in the bill's payments) — identical set to filtering the
 * full list, including legacy refunds without a bill_id.
 */
async function refundsForBill(billId, payments) {
  const byBill = await store.findWhere('refunds', 'bill_id', Number(billId));
  const paymentIds = [...new Set((payments || []).map((p) => Number(p.id)).filter((v) => Number.isFinite(v)))];
  const byPayment = paymentIds.length ? await store.findWhereIn('refunds', 'payment_id', paymentIds) : [];
  const byId = new Map();
  for (const r of [...byBill, ...byPayment]) byId.set(Number(r.id), r);
  return [...byId.values()];
}

/** Recompute bill totals from its orders + discount. */
async function recomputeBill(billId) {
  const bill = await store.getById('bills', billId);
  if (!bill) return null;
  const settings = await getSettings();
  const orderIds = Array.isArray(bill.orderIds) ? bill.orderIds : [];
  const orders = [];
  for (const oid of orderIds) {
    const o = await store.getById('orders', oid);
    if (o) orders.push(o);
  }

  const subtotal = money(orders.reduce((s, o) => s + Number(o.subtotal), 0));
  const orderDiscount = money(orders.reduce((s, o) => s + Number(o.discount), 0));

  let couponDiscount = 0;
  let discountCode = null;
  const dc = bill.discount_code;
  if (dc && String(dc).startsWith('MANUAL ')) {
    const num = parseFloat(String(dc).replace(/[^\d.]/g, ''));
    if (Number.isFinite(num)) {
      couponDiscount = dc.includes('%')
        ? money(subtotal * Math.min(100, num) / 100)
        : money(Math.min(num, subtotal));
      discountCode = dc;
    }
  } else if (dc) {
    const c = await store.findOneWhere('coupons', 'code', dc);
    if (c && c.is_active && (!c.expires_at || new Date(c.expires_at) >= new Date()) && subtotal >= Number(c.min_order)) {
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

  const payments = await store.findWhere('payments', 'bill_id', Number(bill.id));
  const paidGross = money(payments.filter((p) => ['success', 'refunded'].includes(p.status)).reduce((s, p) => s + Number(p.amount), 0));
  const billRefunds = await refundsForBill(bill.id, payments);
  const refunded = money(billRefunds.reduce((s, r) => s + Number(r.amount), 0));
  const netPaid = money(paidGross - refunded);
  const due = money(Math.max(0, total - netPaid));
  const status = netPaid <= 0 ? 'open' : (due <= 0.009 ? 'paid' : 'partially_paid');

  const updated = await store.update('bills', billId, {
    subtotal, discount, discount_code: discountCode, tax_percent: Number(settings.gst_percent),
    tax, service_charge, round_off, total, paid: netPaid, due,
    status: bill.status === 'void' ? 'void' : status,
    updated_at: store.nowISO(),
  });
  return updated;
}

async function billFull(id) {
  const bill = await store.getById('bills', id);
  if (!bill) return null;
  const table = bill.table_id ? await store.getById('tables', bill.table_id) : null;
  const orderIds = Array.isArray(bill.orderIds) ? [...bill.orderIds].sort((a, b) => Number(a) - Number(b)) : [];
  const orders = [];
  for (const oid of orderIds) {
    const o = await store.getById('orders', oid);
    if (!o) continue;
    const ot = o.table_id ? await store.getById('tables', o.table_id) : null;
    orders.push({ ...o, table_number: ot ? ot.table_number : null });
  }
  const payments = (await store.findWhere('payments', 'bill_id', Number(bill.id)))
    .sort((a, b) => Number(a.id) - Number(b.id));
  const refundsAll = await refundsForBill(bill.id, payments);
  const refunds = [];
  for (const r of refundsAll
    .sort((a, b) => Number(a.id) - Number(b.id))) {
    const u = r.authorized_by ? await store.getById('users', r.authorized_by) : null;
    refunds.push({ ...r, authorized_by_name: u ? u.name : null });
  }
  return { ...bill, table_number: table ? table.table_number : null, orders, payments, refunds };
}

/** Load all bills with their orderIds as a Set, for open-bill lookups. */
async function openBillOrderMap(excludeBillId = null) {
  const bills = await store.list('bills');
  const map = new Map(); // orderId -> bill
  for (const b of bills) {
    if (!['open', 'partially_paid'].includes(b.status)) continue;
    if (excludeBillId != null && Number(b.id) === Number(excludeBillId)) continue;
    for (const oid of Array.isArray(b.orderIds) ? b.orderIds : []) map.set(Number(oid), b);
  }
  return map;
}

/* ------------------------------- Queries ------------------------------- */

function nextDay(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** GET /api/bills/cash-closing?date= — daily cash closing report. */
router.get('/cash-closing', requireAuth, requireRole(...BILLER_ROLES, 'manager'), ah(async (req, res) => {
  const date = req.query.date || store.todayISO();
  const tomorrow = nextDay(date);
  // Date-bounded queries instead of listing payments/refunds/bills in full.
  const [payments, refunds, paidBillsAll] = await Promise.all([
    store.queryRange('payments', 'created_at', date, tomorrow),
    store.queryRange('refunds', 'created_at', date, tomorrow),
    store.queryRange('bills', 'closed_at', date, tomorrow),
  ]);
  const [openCount, partialCount] = await Promise.all([
    store.countWhere('bills', 'status', 'open'),
    store.countWhere('bills', 'status', 'partially_paid'),
  ]);
  const paymentById = new Map(payments.map((p) => [Number(p.id), p]));
  // Refunds today may reference payments from earlier dates: fetch just those.
  const missingPaymentIds = [...new Set(refunds.map((r) => Number(r.payment_id)).filter((id) => Number.isFinite(id) && !paymentById.has(id)))];
  if (missingPaymentIds.length) {
    const extra = await store.getMany('payments', missingPaymentIds);
    for (const p of extra) paymentById.set(Number(p.id), p);
  }
  // Bill-existence check for today's payments only (was: all bill ids).
  const billDocs = await store.getMany('bills', [...new Set(payments.map((p) => p.bill_id))]);
  const billIds = new Set(billDocs.map((b) => Number(b.id)));
  const bills = paidBillsAll;

  const paidMap = new Map();
  let cashIn = 0;
  for (const p of payments) {
    if (p.status !== 'success' || store.datePart(p.created_at) !== date || !billIds.has(Number(p.bill_id))) continue;
    const cur = paidMap.get(p.method) || { method: p.method, count: 0, total: 0 };
    cur.count++; cur.total += Number(p.amount);
    paidMap.set(p.method, cur);
    if (p.method === 'cash') cashIn += Number(p.amount);
  }
  const refundMap = new Map();
  let cashRefund = 0;
  for (const r of refunds) {
    if (store.datePart(r.created_at) !== date) continue;
    const method = r.bill_id && paymentById.get(Number(r.payment_id))?.method
      || paymentById.get(Number(r.payment_id))?.method || 'unknown';
    const cur = refundMap.get(method) || { method, count: 0, total: 0 };
    cur.count++; cur.total += Number(r.amount);
    refundMap.set(method, cur);
    if (method === 'cash') cashRefund += Number(r.amount);
  }
  const paidBills = bills.filter((b) => b.status === 'paid' && store.datePart(b.closed_at) === date);
  const billsAgg = {
    count: paidBills.length,
    total: money(paidBills.reduce((s, b) => s + Number(b.total), 0)),
    discount: money(paidBills.reduce((s, b) => s + Number(b.discount), 0)),
    tax: money(paidBills.reduce((s, b) => s + Number(b.tax), 0)),
    service: money(paidBills.reduce((s, b) => s + Number(b.service_charge), 0)),
  };
  res.json({
    date,
    by_method: [...paidMap.values()],
    refunds: [...refundMap.values()],
    bills: billsAgg,
    cash_in: money(cashIn),
    cash_refunded: money(cashRefund),
    expected_cash_drawer: money(cashIn - cashRefund),
    opened_bills: openCount + partialCount,
  });
}));

/** GET /api/bills?status=&from=&to= */
router.get('/', requireAuth, ah(async (req, res) => {
  const { status, from, to, table } = req.query;
  // Single-field targeted query (status OR created_at range) when filters
  // are present; unfiltered listing only when no filters are given.
  let rows;
  if (status && status !== 'all') {
    rows = await store.findWhere('bills', 'status', status);
  } else if (from || to) {
    rows = await store.queryRange('bills', 'created_at', from || null, to ? nextDay(to) : null);
  } else {
    rows = await store.list('bills');
  }
  if (from) rows = rows.filter((b) => store.datePart(b.created_at) >= from);
  if (to) rows = rows.filter((b) => store.datePart(b.created_at) <= to);
  if (table) rows = rows.filter((b) => Number(b.table_id) === Number(table));
  const tables = await store.list('tables');
  const tableById = new Map(tables.map((t) => [Number(t.id), t]));
  rows = rows
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, 400)
    .map((b) => ({
      ...b,
      table_number: b.table_id != null && tableById.get(Number(b.table_id)) ? tableById.get(Number(b.table_id)).table_number : null,
      order_count: Array.isArray(b.orderIds) ? b.orderIds.length : 0,
    }));
  res.json(rows);
}));

/** GET /api/bills/:id — full bill detail. */
router.get('/:id', requireAuth, ah(async (req, res) => {
  const bill = await billFull(req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  res.json(bill);
}));

/** GET /api/bills/:id/invoice.pdf — downloadable GST invoice. */
router.get('/:id/invoice.pdf', requireAuth, ah(async (req, res) => {
  const bill = await billFull(req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  const settings = await getSettings();
  const c = settings.currency === 'INR' ? '₹' : '$';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${bill.bill_number}.pdf"`);
  const doc = new PDFDocument({ size: 'A4', margin: 45 });
  doc.pipe(res);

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
    [bill.table_number ? `Table: ${bill.table_number}` : `Type: ${bill.orders[0]?.type || '-'}`, `Status: ${String(bill.status).toUpperCase()}`],
  ];
  meta.forEach((row) => {
    doc.text(row[0], 45, doc.y, { continued: true }).text(row[1], 300, doc.y - doc.currentLineHeight(), { width: 250, align: 'right' });
    doc.moveDown(0.4);
  });
  doc.moveDown(0.4);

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
    for (const it of (o.items || [])) {
      if (y > 720) { doc.addPage(); y = 45; }
      doc.text(it.dish_name, 45, y, { width: 230 });
      doc.text(String(it.qty), 280, y, { width: 40, align: 'right' });
      doc.text(`${c}${Number(it.unit_price).toFixed(2)}`, 330, y, { width: 70, align: 'right' });
      doc.text(`${c}${Number(it.total).toFixed(2)}`, 410, y, { width: 95, align: 'right' });
      y += 14;
      const extras = [];
      const ad = store.parseArray(it.addons);
      if (ad.length) extras.push('Add-ons: ' + ad.map((a) => a.name).join(', '));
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
}));

/* ------------------------------ Mutations ------------------------------ */

/** POST /api/bills — create a bill for a table (merges all open orders of that table). */
router.post('/', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  const { table_id, order_ids } = req.body || {};
  let orders = [];
  if (Array.isArray(order_ids) && order_ids.length) {
    for (const oid of order_ids) {
      const o = await store.getById('orders', Number(oid));
      if (o) orders.push(o);
    }
    if (orders.length !== order_ids.length) return res.status(400).json({ error: 'Some orders no longer exist' });
  } else if (table_id) {
    const openMap = await openBillOrderMap();
    const tableOrders = await store.findWhere('orders', 'table_id', Number(table_id));
    orders = tableOrders
      .filter((o) => !['cancelled', 'completed'].includes(o.status) && !openMap.has(Number(o.id)))
      .sort((a, b) => Number(a.id) - Number(b.id));
    if (!orders.length) return res.status(400).json({ error: 'No open orders to bill for this table' });
  } else {
    return res.status(400).json({ error: 'table_id or order_ids is required' });
  }
  const cancelled = orders.filter((o) => o.status === 'cancelled');
  if (cancelled.length === orders.length) return res.status(400).json({ error: 'All selected orders are cancelled' });
  orders = orders.filter((o) => o.status !== 'cancelled');
  const tableId = orders[0].table_id;
  if (orders.some((o) => Number(o.table_id) !== Number(tableId))) return res.status(400).json({ error: 'Orders must belong to the same table to merge' });

  const openMap = await openBillOrderMap();
  const existing = openMap.get(Number(orders[0].id));
  if (existing) return res.json(await billFull(existing.id));

  const billNumber = await store.nextNumber('bill', 'INV');
  const settings = await getSettings();
  const bill = await store.add('bills', {
    bill_number: billNumber,
    table_id: tableId,
    session_id: orders[0].session_id || null,
    status: 'open',
    orderIds: orders.map((o) => Number(o.id)),
    subtotal: 0, discount: 0, discount_code: null,
    tax_percent: Number(settings.gst_percent) || 0, tax: 0,
    service_charge: 0, round_off: 0, total: 0, paid: 0, due: 0,
    split_parts: 1,
    created_at: store.nowISO(), updated_at: store.nowISO(), closed_at: null,
  });
  const updated = await recomputeBill(bill.id);
  await audit(req, 'bill_create', `${billNumber} (${orders.length} order(s))`);
  const table = tableId ? await store.getById('tables', tableId) : null;
  await notify('bill_created', `Bill ${billNumber} generated`,
    `${table ? 'Table ' + table.table_number : ''} — ${await CUR()}${Number(updated.total).toFixed(2)}`, { bill_id: bill.id });
  res.status(201).json(await billFull(bill.id));
}));

/** POST /api/bills/:id/orders — merge more orders from the same table into this bill. */
router.post('/:id/orders', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  const bill = await store.getById('bills', req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (!['open', 'partially_paid'].includes(bill.status)) return res.status(400).json({ error: 'Only open bills can receive more orders' });
  const { order_ids } = req.body || {};
  if (!Array.isArray(order_ids) || !order_ids.length) return res.status(400).json({ error: 'order_ids required' });
  const openMap = await openBillOrderMap(bill.id);
  const orderIds = new Set((bill.orderIds || []).map(Number));
  let added = 0;
  for (const rawId of order_ids) {
    const o = await store.getById('orders', Number(rawId));
    if (!o || o.status === 'cancelled') continue;
    if (Number(o.table_id) !== Number(bill.table_id)) return res.status(400).json({ error: 'Only orders from the same table can be merged' });
    const inOther = openMap.get(Number(o.id));
    if (inOther) return res.status(400).json({ error: `Order #${o.order_number} is already on another open bill` });
    if (!orderIds.has(Number(o.id))) { orderIds.add(Number(o.id)); added++; }
  }
  await store.update('bills', bill.id, { orderIds: [...orderIds], updated_at: store.nowISO() }, { readBack: false });
  await recomputeBill(bill.id);
  await audit(req, 'bill_merge', `${bill.bill_number} += ${added} order(s)`);
  res.json({ ...(await billFull(bill.id)), message: `${added} order(s) merged` });
}));

/** POST /api/bills/:id/discount — apply a coupon code or manual discount (manager+ for manual). */
router.post('/:id/discount', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  const bill = await store.getById('bills', req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (!['open', 'partially_paid'].includes(bill.status)) return res.status(400).json({ error: 'This bill is already paid' });
  const { code, percent, amount, clear } = req.body || {};

  if (clear) {
    await store.update('bills', bill.id, { discount_code: null }, { readBack: false });
    await recomputeBill(bill.id);
    await audit(req, 'bill_discount_clear', bill.bill_number);
    return res.json(await billFull(bill.id));
  }

  async function billSubtotal() {
    let s = 0;
    for (const oid of bill.orderIds || []) {
      const o = await store.getById('orders', oid);
      if (o) s += Number(o.subtotal);
    }
    return s;
  }

  if (code) {
    const coupons = await store.list('coupons');
    const c = coupons.find((x) => String(x.code).toUpperCase() === String(code).trim().toUpperCase() && x.is_active);
    if (!c) return res.status(404).json({ error: 'Invalid coupon code' });
    if (c.expires_at && new Date(c.expires_at) < new Date()) return res.status(400).json({ error: 'This coupon has expired' });
    if (Number(c.used_count) >= Number(c.max_uses)) return res.status(400).json({ error: 'This coupon has reached its usage limit' });
    const subtotal = await billSubtotal();
    if (subtotal < Number(c.min_order)) return res.status(400).json({ error: `Minimum order of ${await CUR()}${c.min_order} required for this coupon` });
    await store.update('bills', bill.id, { discount_code: c.code }, { readBack: false });
    await recomputeBill(bill.id);
    await audit(req, 'bill_coupon', `${bill.bill_number} ← ${c.code}`);
    return res.json(await billFull(bill.id));
  }

  if (percent !== undefined || amount !== undefined) {
    if (req.user.role === 'cashier') return res.status(403).json({ error: 'Only managers can apply manual discounts' });
    const subtotal = await billSubtotal();
    let manualCode;
    if (percent !== undefined) {
      const p = Math.min(100, Math.max(0, Number(percent)));
      if (!Number.isFinite(p)) return res.status(400).json({ error: 'Enter a valid percentage' });
      manualCode = `MANUAL ${p}%`;
    } else {
      const a = Math.min(Math.max(0, Number(amount) || 0), subtotal);
      if (!Number.isFinite(a)) return res.status(400).json({ error: 'Enter a valid amount' });
      manualCode = `MANUAL ${await CUR()}${a}`;
    }
    await store.update('bills', bill.id, { discount_code: manualCode, updated_at: store.nowISO() }, { readBack: false });
    await recomputeBill(bill.id);
    await audit(req, 'bill_manual_discount', `${bill.bill_number}: ${manualCode}`);
    return res.json(await billFull(bill.id));
  }

  res.status(400).json({ error: 'Provide a coupon code, percent, amount, or clear flag' });
}));

/** POST /api/bills/:id/split — split the due amount into N parts. */
router.post('/:id/split', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  const bill = await store.getById('bills', req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (bill.status === 'paid') return res.status(400).json({ error: 'Bill is already fully paid' });
  const parts = Math.max(2, Math.min(12, Number(req.body.parts) || 2));
  await store.update('bills', bill.id, { split_parts: parts, updated_at: store.nowISO() }, { readBack: false });
  const updated = await recomputeBill(bill.id);
  const perPart = money(updated.due / parts);
  await audit(req, 'bill_split', `${bill.bill_number} into ${parts} parts`);
  res.json({ ...(await billFull(bill.id)), parts: Array.from({ length: parts }, (_, i) => ({ part: i + 1, amount: perPart })) });
}));

/** POST /api/bills/:id/pay — record a payment (supports partial & split payments). */
router.post('/:id/pay', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  const bill = await store.getById('bills', req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (bill.status === 'paid') return res.status(400).json({ error: 'This bill is already fully paid' });
  const { method, amount, reference, part } = req.body || {};
  if (!['cash', 'upi', 'card', 'online'].includes(method)) return res.status(400).json({ error: 'Invalid payment method' });
  const cur = await CUR();

  const fresh = await recomputeBill(bill.id);
  let payAmount = amount === undefined || amount === null || amount === '' ? fresh.due : Number(amount);
  if (!Number.isFinite(payAmount) || payAmount <= 0) return res.status(400).json({ error: 'Enter a valid payment amount' });
  payAmount = money(Math.min(payAmount, fresh.due));
  if (payAmount <= 0) return res.status(400).json({ error: 'Nothing due on this bill' });

  const label = fresh.split_parts > 1 && part ? `Part ${part}/${fresh.split_parts}` : (payAmount < fresh.due ? 'Partial payment' : 'Full payment');
  // Reserve the id first so a generated reference can be set in the SAME
  // write (was: add + a second update for non-cash payments).
  const paymentId = await store.reserveIds('payments', 1);
  const payment = await store.setWithId('payments', paymentId, {
    bill_id: bill.id, amount: payAmount, method, status: 'success',
    reference: reference ? String(reference).slice(0, 80)
      : (method !== 'cash' ? `TXN${Date.now().toString(36).toUpperCase()}${paymentId}` : null),
    label, created_at: store.nowISO(),
  });

  const updated = await recomputeBill(bill.id);
  const full = await billFull(bill.id);

  if (updated.status === 'paid') {
    await finalizeBill(updated, req.user.id);
    const finalized = await billFull(bill.id);
    await audit(req, 'bill_paid', `${updated.bill_number} paid ${cur}${updated.total} via ${method}`);
    await notify('payment_completed', `Payment received · ${updated.bill_number}`,
      `${cur}${Number(updated.total).toFixed(2)} via ${method.toUpperCase()}${full.table_number ? ' · Table ' + full.table_number : ''}`,
      { bill_id: bill.id });
    return res.json(finalized);
  }
  await audit(req, 'bill_partial_payment', `${updated.bill_number} +${cur}${payAmount} via ${method}`);
  await notify('payment_partial', `Partial payment · ${updated.bill_number}`,
    `${cur}${payAmount.toFixed(2)} via ${method.toUpperCase()} · ${cur}${Number(updated.due).toFixed(2)} due`, { bill_id: bill.id });
  res.json(full);
}));

/** Finalize a fully paid bill: complete orders, close session, loyalty, stock. */
async function finalizeBill(bill, userId) {
  const fetched = await store.getMany('orders', bill.orderIds || []);
  const fetchedById = new Map(fetched.map((o) => [Number(o.id), o]));
  const orders = (bill.orderIds || []).map((oid) => fetchedById.get(Number(oid))).filter(Boolean);

  const completable = orders.filter((o) => o.status !== 'completed' && o.status !== 'cancelled');
  if (completable.length) {
    // One batch for all order completions (was one update per order), then
    // stock deduction + broadcast per order as before.
    await store.commitWrites(completable.map((o) => ({
      type: 'update', ref: store.ref('orders', o.id),
      data: { status: 'completed', updated_at: store.nowISO() },
    })));
    for (const o of completable) {
      await deductInventory(o.id, userId, o);
      await broadcastOrder({ id: o.id });
    }
  }

  // Bill status + coupon usage + customer loyalty updates in ONE batch.
  const writes = [{
    type: 'update', ref: store.ref('bills', bill.id),
    data: { status: 'paid', closed_at: store.nowISO(), updated_at: store.nowISO() },
  }];
  if (bill.discount_code && !String(bill.discount_code).startsWith('MANUAL')) {
    const c = await store.findOneWhere('coupons', 'code', bill.discount_code);
    if (c) writes.push({ type: 'update', ref: store.ref('coupons', c.id), data: { used_count: Number(c.used_count || 0) + 1 } });
  }

  const settings = await getSettings();
  const customerIds = [...new Set(orders.map((o) => o.customer_id).filter(Boolean))];
  const points = Math.round(Number(bill.total) * Number(settings.loyalty_percent || 0) / 100);
  const custDocs = await store.getMany('customers', customerIds);
  for (const cust of custDocs) {
    writes.push({
      type: 'update', ref: store.ref('customers', cust.id),
      data: {
        loyalty_points: Number(cust.loyalty_points || 0) + points,
        total_orders: Number(cust.total_orders || 0) + 1,
        total_spent: money(Number(cust.total_spent || 0) + Number(bill.total)),
        last_order_at: store.nowISO(),
      },
    });
  }
  await store.commitWrites(writes);

  if (bill.session_id) await closeSession(bill.session_id);
  if (bill.table_id) await refreshTableStatus(bill.table_id);
}

/** POST /api/bills/:id/refund — refund a payment (manager+ authorization). */
router.post('/:id/refund', requireAuth, requireRole('manager', 'owner'), ah(async (req, res) => {
  const bill = await store.getById('bills', req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  const { payment_id, amount, reason } = req.body || {};
  const payment = await store.getById('payments', Number(payment_id));
  if (!payment || Number(payment.bill_id) !== Number(bill.id) || payment.status === 'refunded') {
    return res.status(404).json({ error: 'Payment not found or already refunded' });
  }
  const refunds = await store.findWhere('refunds', 'payment_id', Number(payment.id));
  const alreadyRefunded = refunds.reduce((s, r) => s + Number(r.amount), 0);
  const refundable = money(Number(payment.amount) - alreadyRefunded);
  let refundAmount = amount === undefined || amount === null ? refundable : Number(amount);
  if (!Number.isFinite(refundAmount) || refundAmount <= 0) return res.status(400).json({ error: 'Enter a valid refund amount' });
  refundAmount = money(Math.min(refundAmount, refundable));
  if (!reason || !String(reason).trim()) return res.status(400).json({ error: 'A refund reason is required' });
  const cur = await CUR();

  await store.add('refunds', {
    payment_id: payment.id, bill_id: bill.id, amount: refundAmount,
    reason: String(reason).slice(0, 300), authorized_by: req.user.id,
    created_at: store.nowISO(),
  });
  if (refundable - refundAmount <= 0.009) {
    await store.update('payments', payment.id, { status: 'refunded' }, { readBack: false });
  }
  await recomputeBill(bill.id);
  await audit(req, 'refund', `${cur}${refundAmount} on ${bill.bill_number}: ${reason}`);
  await notify('refund', `Refund on ${bill.bill_number}`, `${cur}${refundAmount.toFixed(2)} · ${reason}`, { bill_id: bill.id });
  res.json(await billFull(bill.id));
}));

/** POST /api/bills/:id/void — void an unpaid bill (manager+). */
router.post('/:id/void', requireAuth, requireRole('manager', 'owner'), ah(async (req, res) => {
  const bill = await store.getById('bills', req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (bill.status === 'paid') return res.status(400).json({ error: 'Paid bills cannot be voided — issue a refund instead' });
  if (Number(bill.paid) > 0) return res.status(400).json({ error: 'Bill has payments — refund them first' });
  await store.update('bills', bill.id, { status: 'void', orderIds: [], updated_at: store.nowISO() }, { readBack: false });
  await audit(req, 'bill_void', bill.bill_number);
  res.json({ message: 'Bill voided — its orders are back on the table' });
}));

module.exports = router;
