/**
 * Billing & Payments — invoices, GST, service charge, coupons, split/merge,
 * cash/UPI/card payments, refunds, daily cash closing, PDF invoices.
 * Bills store their orders as an `orderIds` array; orders embed their items.
 */
const express = require('express');
const PDFDocument = require('pdfkit');
const store = require('../store');
const unique = require('../unique');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify, getSettings, closeSession, refreshTableStatus, money, broadcastOrder } = require('../util');
const { deductInventory } = require('./orders');
const { recomputeBill, refundsForBill, uniqueOrderIds, billLockKey } = require('../billingCalc');
const { withLock } = require('../locks');

const router = express.Router();
const ah = store.ah;
const BILLER_ROLES = ['cashier', 'manager', 'owner'];

async function currencySymbol() {
  const s = await getSettings();
  return s.currency === 'INR' ? '₹' : '$';
}
const CUR = currencySymbol; // async now; call sites await it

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

/**
 * orderId -> bill for the GIVEN order ids only, via each bill's `orderIds`
 * array (array-contains). Used to spot orders that are already on an open
 * bill (return that bill) or on a paid one (refuse to bill them again).
 *
 * This used to download EVERY bill ever written to answer the question —
 * several times per create/merge request — which is how a quiet afternoon
 * burned the daily Firestore read quota. An order can appear in many
 * bills' arrays over its life (voided/re-billed), but only a handful
 * match any one order id, so targeted lookups return the same answer.
 */
async function billsForOrders(orderIds, statuses = ['open', 'partially_paid']) {
  const ids = uniqueOrderIds(orderIds);
  const lists = await Promise.all(ids.map((oid) => store.findArrayContains('bills', 'orderIds', oid)));
  const map = new Map(); // orderId -> bill
  for (const arr of lists) {
    for (const b of arr) {
      if (!statuses.includes(b.status)) continue;
      for (const oid of uniqueOrderIds(b.orderIds)) {
        if (!map.has(Number(oid))) map.set(Number(oid), b);
      }
    }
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
    // Newest 400 reached in the database, not downloaded-then-sliced.
    rows = await store.findWhere('bills', 'status', status, { orderByField: 'id', orderDirection: 'desc', limit: 400 });
  } else if (from || to) {
    rows = await store.queryRange('bills', 'created_at', from || null, to ? nextDay(to) : null);
  } else {
    rows = await store.queryRange('bills', null, null, null, { orderByField: 'id', orderDirection: 'desc', limit: 400 });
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

/**
 * POST /api/bills — create a bill for a table (or for an explicit list of
 * orders, which is how the KDS/billing screen merges a table's orders).
 *
 * Guards that used to be missing here:
 *  - `order_ids` was not deduplicated, so `[5, 5]` put the same order on the
 *    bill twice and charged it twice.
 *  - Only `orders[0]` was checked against open bills; every other order could
 *    already be on one — or on a bill that has been paid.
 *  - Two cashiers submitting at the same time created two bills for the same
 *    orders. Each order is now claimed atomically for the new bill.
 */
router.post('/', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  const { table_id, order_ids } = req.body || {};
  let orders = [];
  if (Array.isArray(order_ids) && order_ids.length) {
    // Duplicates are dropped before anything else: one order is one charge
    // (the merge route already behaved this way).
    const ids = uniqueOrderIds(order_ids);
    const found = await store.getMany('orders', ids);
    if (found.length !== ids.length) return res.status(400).json({ error: 'Some orders no longer exist' });
    const byId = new Map(found.map((o) => [Number(o.id), o]));
    orders = ids.map((id) => byId.get(id)).filter(Boolean);
  } else if (table_id) {
    const tableOrders = await store.findWhere('orders', 'table_id', Number(table_id));
    const candidates = tableOrders
      .filter((o) => !['cancelled', 'completed'].includes(o.status))
      .sort((a, b) => Number(a.id) - Number(b.id));
    const openMap = await billsForOrders(candidates.map((o) => o.id), ['open', 'partially_paid']);
    orders = candidates.filter((o) => !openMap.has(Number(o.id)));
    if (!orders.length) return res.status(400).json({ error: 'No open orders to bill for this table' });
  } else {
    return res.status(400).json({ error: 'table_id or order_ids is required' });
  }
  const cancelled = orders.filter((o) => o.status === 'cancelled');
  if (cancelled.length === orders.length) return res.status(400).json({ error: 'All selected orders are cancelled' });
  orders = orders.filter((o) => o.status !== 'cancelled');

  // A completed order has already been paid for (billing completes orders).
  const completed = orders.filter((o) => o.status === 'completed');
  if (completed.length) {
    return res.status(400).json({
      error: `Order ${completed[0].order_number} is already completed/paid and cannot be billed again`,
    });
  }

  const tableId = orders[0].table_id;
  if (orders.some((o) => Number(o.table_id) !== Number(tableId))) return res.status(400).json({ error: 'Orders must belong to the same table to merge' });

  // Any order already on an open bill -> that bill IS the bill for this table.
  const openMap = await billsForOrders(orders.map((o) => o.id), ['open', 'partially_paid']);
  for (const o of orders) {
    const existing = openMap.get(Number(o.id));
    if (existing) return res.json(await billFull(existing.id));
  }
  // Any order on a PAID bill must never be billed a second time.
  const paidMap = await billsForOrders(orders.map((o) => o.id), ['paid']);
  for (const o of orders) {
    const paidBill = paidMap.get(Number(o.id));
    if (paidBill) {
      return res.status(400).json({
        error: `Order ${o.order_number} is already on paid bill ${paidBill.bill_number}`,
      });
    }
  }

  // Reserve the bill id first: the per-order claims below are owned by it.
  const billId = await store.reserveIds('bills', 1);
  const claimed = await unique.claimAll('bill_order', orders.map((o) => o.id), billId);
  if (!claimed.ok) {
    // Somebody else billed one of these orders a moment ago.
    const winner = (await billsForOrders([claimed.value], ['open', 'partially_paid', 'paid'])).get(Number(claimed.value));
    if (winner && winner.status !== 'paid') return res.json(await billFull(winner.id));
    return res.status(409).json({
      error: winner ? `Order is already on paid bill ${winner.bill_number}` : 'Those orders are already being billed',
    });
  }

  let bill;
  try {
    const billNumber = await store.nextNumber('bill', 'INV');
    const settings = await getSettings();
    bill = await store.setWithId('bills', billId, {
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
      finalized_at: null,
    });
  } catch (e) {
    // Never leave orders locked to a bill that does not exist.
    await unique.releaseAll('bill_order', orders.map((o) => o.id), billId);
    throw e;
  }

  const updated = await recomputeBill(bill.id);
  await finalizeIfPaid(updated, req.user.id);
  await audit(req, 'bill_create', `${bill.bill_number} (${orders.length} order(s))`);
  const table = tableId ? await store.getById('tables', tableId) : null;
  await notify('bill_created', `Bill ${bill.bill_number} generated`,
    `${table ? 'Table ' + table.table_number : ''} — ${await CUR()}${Number(updated.total).toFixed(2)}`, { bill_id: bill.id });
  res.status(201).json(await billFull(bill.id));
}));

/** POST /api/bills/:id/orders — merge more orders from the same table into this bill. */
router.post('/:id/orders', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  // Held under the per-bill lock: two merges computed their new orderIds
  // from the same snapshot and the later write silently dropped the
  // earlier merge (whose claims stayed held by this bill forever).
  await withLock(billLockKey(req.params.id), async () => {
  const bill = await store.getById('bills', req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (!['open', 'partially_paid'].includes(bill.status)) return res.status(400).json({ error: 'Only open bills can receive more orders' });
  const { order_ids } = req.body || {};
  if (!Array.isArray(order_ids) || !order_ids.length) return res.status(400).json({ error: 'order_ids required' });
  const requestedIds = uniqueOrderIds(order_ids);
  const openMap = await billsForOrders(requestedIds, ['open', 'partially_paid']);
  const paidMap = await billsForOrders(requestedIds, ['paid']);
  const orderIds = new Set((bill.orderIds || []).map(Number));
  const newlyAdded = [];
  for (const rawId of requestedIds) {
    const o = await store.getById('orders', Number(rawId));
    if (!o || o.status === 'cancelled') continue;
    if (Number(o.table_id) !== Number(bill.table_id)) return res.status(400).json({ error: 'Only orders from the same table can be merged' });
    if (o.status === 'completed') return res.status(400).json({ error: `Order #${o.order_number} is already completed/paid` });
    const inOther = openMap.get(Number(o.id));
    if (inOther && Number(inOther.id) !== Number(bill.id)) return res.status(400).json({ error: `Order #${o.order_number} is already on another open bill` });
    const onPaid = paidMap.get(Number(o.id));
    if (onPaid) return res.status(400).json({ error: `Order #${o.order_number} is already on paid bill ${onPaid.bill_number}` });
    if (!orderIds.has(Number(o.id))) { orderIds.add(Number(o.id)); newlyAdded.push(Number(o.id)); }
  }

  // Claim the new orders for this bill so a concurrent merge/create cannot put
  // the same order on two bills.
  const claimed = await unique.claimAll('bill_order', newlyAdded, bill.id);
  if (!claimed.ok) {
    return res.status(409).json({ error: 'One of those orders is already being billed somewhere else' });
  }
  try {
    await store.update('bills', bill.id, { orderIds: [...orderIds], updated_at: store.nowISO() }, { readBack: false });
  } catch (e) {
    // The bill does not hold these orders — do not leave them claimed.
    await unique.releaseAll('bill_order', newlyAdded, bill.id);
    throw e;
  }
  const updated = await recomputeBill(bill.id);
  await finalizeIfPaid(updated, req.user.id);
  await audit(req, 'bill_merge', `${bill.bill_number} += ${newlyAdded.length} order(s)`);
  res.json({ ...(await billFull(bill.id)), message: `${newlyAdded.length} order(s) merged` });
  });
}));

/** POST /api/bills/:id/discount — apply a coupon code or manual discount (manager+ for manual). */
router.post('/:id/discount', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  await withLock(billLockKey(req.params.id), async () => {
  const bill = await store.getById('bills', req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (!['open', 'partially_paid'].includes(bill.status)) return res.status(400).json({ error: 'This bill is already paid' });
  const { code, percent, amount, clear } = req.body || {};

  if (clear) {
    await store.update('bills', bill.id, { discount_code: null }, { readBack: false });
    await finalizeIfPaid(await recomputeBill(bill.id), req.user.id);
    await audit(req, 'bill_discount_clear', bill.bill_number);
    return res.json(await billFull(bill.id));
  }

  async function billSubtotal() {
    // Cancelled orders are excluded from the bill total by recomputeBill,
    // so they must not count towards a coupon minimum (or a manual
    // discount cap) either — this used to sum every order on the bill,
    // letting a coupon pass its minimum on money no longer owed.
    const orders = await store.getMany('orders', bill.orderIds || []);
    return money(orders.filter((o) => o.status !== 'cancelled').reduce((s, o) => s + Number(o.subtotal || 0), 0));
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
    // A coupon worth 100% settles the bill with no money at all: finalise it so
    // the session closes and the orders complete instead of sitting `open`.
    await finalizeIfPaid(await recomputeBill(bill.id), req.user.id);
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
    await finalizeIfPaid(await recomputeBill(bill.id), req.user.id);
    await audit(req, 'bill_manual_discount', `${bill.bill_number}: ${manualCode}`);
    return res.json(await billFull(bill.id));
  }

  res.status(400).json({ error: 'Provide a coupon code, percent, amount, or clear flag' });
  });
}));

/** POST /api/bills/:id/split — split the due amount into N parts. */
router.post('/:id/split', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  await withLock(billLockKey(req.params.id), async () => {
  const bill = await store.getById('bills', req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (bill.status === 'paid') return res.status(400).json({ error: 'Bill is already fully paid' });
  const parts = Math.max(2, Math.min(12, Number(req.body.parts) || 2));
  await store.update('bills', bill.id, { split_parts: parts, updated_at: store.nowISO() }, { readBack: false });
  const updated = await recomputeBill(bill.id);
  const perPart = money(updated.due / parts);
  await audit(req, 'bill_split', `${bill.bill_number} into ${parts} parts`);
  res.json({ ...(await billFull(bill.id)), parts: Array.from({ length: parts }, (_, i) => ({ part: i + 1, amount: perPart })) });
  });
}));

/** POST /api/bills/:id/pay — record a payment (supports partial & split payments). */
router.post('/:id/pay', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  // The whole check-due -> record-payment -> recompute -> finalise sequence
  // runs under the per-bill lock: two cashiers settling the same bill at
  // once both read the same due amount and both recorded a full payment.
  await withLock(billLockKey(req.params.id), async () => {
  const bill = await store.getById('bills', req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (bill.status === 'void') return res.status(400).json({ error: 'This bill has been voided' });
  const { method, amount, reference, part } = req.body || {};
  if (!['cash', 'upi', 'card', 'online'].includes(method)) return res.status(400).json({ error: 'Invalid payment method' });
  const cur = await CUR();

  if (bill.status === 'paid') {
    // Fully paid but never finalised (a failure between "money received" and
    // "stock/loyalty/session updated"). Retrying the payment finishes the job
    // instead of the bill being stuck forever.
    if (bill.finalized_at) return res.status(400).json({ error: 'This bill is already fully paid' });
    await finalizeBill(bill, req.user.id);
    await audit(req, 'bill_finalize_retry', bill.bill_number);
    return res.json(await billFull(bill.id));
  }

  const fresh = await recomputeBill(bill.id);
  if (fresh.status === 'paid') {
    // Nothing to charge: the bill is fully discounted (₹0). It still has to be
    // finalised, otherwise its session never closes and its orders never
    // complete.
    await finalizeBill(fresh, req.user.id);
    const finalized = await billFull(bill.id);
    await audit(req, 'bill_paid', `${fresh.bill_number} settled with no amount due (${cur}0.00)`);
    await notify('payment_completed', `Bill closed · ${fresh.bill_number}`,
      `No amount due — ${cur}0.00${finalized.table_number ? ' · Table ' + finalized.table_number : ''}`,
      { bill_id: bill.id });
    return res.json(finalized);
  }

  let payAmount = amount === undefined || amount === null || amount === '' ? fresh.due : Number(amount);
  if (!Number.isFinite(payAmount) || payAmount <= 0) return res.status(400).json({ error: 'Enter a valid payment amount' });
  payAmount = money(Math.min(payAmount, fresh.due));
  if (payAmount <= 0) return res.status(400).json({ error: 'Nothing due on this bill' });

  const label = fresh.split_parts > 1 && part ? `Part ${part}/${fresh.split_parts}` : (payAmount < fresh.due ? 'Partial payment' : 'Full payment');
  // Reserve the id first so a generated reference can be set in the SAME
  // write (was: add + a second update for non-cash payments).
  const paymentId = await store.reserveIds('payments', 1);
  await store.setWithId('payments', paymentId, {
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
  });
}));

/**
 * Finalise a bill whose money side is settled (due <= 0).
 *
 * Runs the side effects of "this bill is done": stock leaves the shelf, the
 * orders are completed, the coupon is counted, loyalty points are awarded and
 * the table session is closed.
 *
 * It is IDEMPOTENT and RETRYABLE, which it was not before:
 *  - the old version marked the bill paid first and then wrote everything
 *    else, so a failure in the middle left a paid bill with no stock movement
 *    and no way to retry;
 *  - a refund followed by a new payment ran the whole thing again, counting
 *    the coupon and crediting loyalty points twice.
 *
 * Each step is guarded by a marker on the bill (or on the order, for stock),
 * so a retry only performs the steps that did not finish, and a re-payment
 * can never credit anything twice. The closing write happens last.
 */
async function finalizeBill(billRef, userId) {
  const billId = billRef && typeof billRef === 'object' ? billRef.id : billRef;
  const bill = await store.getById('bills', billId);
  if (!bill) return null;
  const orderIds = uniqueOrderIds(bill.orderIds);
  const orders = (await store.getMany('orders', orderIds)).filter((o) => o && o.status !== 'cancelled');

  // 1. Stock first. If this fails the order is NOT completed, so the action
  //    can be retried (deductInventory is idempotent per order).
  for (const o of orders) {
    await deductInventory(o.id, userId, o);
  }

  // 2. Complete the orders — only now that their stock really moved.
  const completable = orders.filter((o) => o.status !== 'completed');
  if (completable.length) {
    await store.commitWrites(completable.map((o) => ({
      type: 'update', ref: store.ref('orders', o.id),
      data: { status: 'completed', updated_at: store.nowISO() },
    })));
    for (const o of completable) await broadcastOrder({ id: o.id });
  }

  // 3. Coupon usage — counted at most once per bill, checked and written in
  //    one transaction so a re-payment cannot bump it again.
  const discountCode = bill.discount_code ? String(bill.discount_code) : null;
  if (discountCode && !discountCode.startsWith('MANUAL')) {
    const coupon = await store.findOneWhere('coupons', 'code', discountCode);
    if (coupon) {
      await store.db.runTransaction(async (tx) => {
        const billSnap = await tx.get(store.ref('bills', bill.id));
        const couponSnap = await tx.get(store.ref('coupons', coupon.id));
        if (!billSnap.exists || !couponSnap.exists) return;
        const freshBill = billSnap.data() || {};
        if (freshBill.coupon_counted_at) return;
        const freshCoupon = couponSnap.data() || {};
        tx.update(store.ref('coupons', coupon.id), { used_count: Number(freshCoupon.used_count || 0) + 1 });
        tx.update(store.ref('bills', bill.id), { coupon_counted_at: store.nowISO() });
      });
    }
  }

  // 4. Loyalty — likewise once per bill.
  const settings = await getSettings();
  const customerIds = [...new Set(orders.map((o) => o.customer_id).filter(Boolean))];
  const points = Math.round(Number(bill.total) * Number(settings.loyalty_percent || 0) / 100);
  if (customerIds.length) {
    const custDocs = await store.getMany('customers', customerIds);
    const custRefs = custDocs.map((c) => ({ id: c.id, ref: store.ref('customers', c.id) }));
    await store.db.runTransaction(async (tx) => {
      const billSnap = await tx.get(store.ref('bills', bill.id));
      if (!billSnap.exists) return;
      const freshBill = billSnap.data() || {};
      if (freshBill.loyalty_credited_at) return;
      const snaps = await Promise.all(custRefs.map((c) => tx.get(c.ref)));
      snaps.forEach((snap, idx) => {
        if (!snap.exists) return;
        const cust = snap.data() || {};
        tx.update(custRefs[idx].ref, {
          loyalty_points: Number(cust.loyalty_points || 0) + points,
          total_orders: Number(cust.total_orders || 0) + 1,
          total_spent: money(Number(cust.total_spent || 0) + Number(bill.total)),
          last_order_at: store.nowISO(),
        });
      });
      tx.update(store.ref('bills', bill.id), { loyalty_credited_at: store.nowISO() });
    });
  }

  // 5. Close the bill — written LAST, so a crash before this point leaves the
  //    bill retryable rather than "paid but never finalised".
  const now = store.nowISO();
  await store.db.runTransaction(async (tx) => {
    const billSnap = await tx.get(store.ref('bills', bill.id));
    if (!billSnap.exists) return;
    const freshBill = billSnap.data() || {};
    if (freshBill.finalized_at) return;
    tx.update(store.ref('bills', bill.id), {
      status: 'paid',
      closed_at: freshBill.closed_at || now,
      finalized_at: now,
      updated_at: now,
    });
  });

  // 6. Free the table (both helpers are idempotent).
  if (bill.session_id) await closeSession(bill.session_id);
  if (bill.table_id) await refreshTableStatus(bill.table_id);
  return bill.id;
}

/** Finalise a bill if its money side is settled and it is not finalised yet. */
async function finalizeIfPaid(bill, userId) {
  if (!bill || bill.status !== 'paid' || bill.finalized_at) return bill;
  await finalizeBill(bill, userId);
  return store.getById('bills', bill.id);
}

/** POST /api/bills/:id/refund — refund a payment (manager+ authorization). */
router.post('/:id/refund', requireAuth, requireRole('manager', 'owner'), ah(async (req, res) => {
  // Under the per-bill lock: the refundable amount is computed from the
  // refunds already recorded, so two concurrent refunds both saw the full
  // amount as refundable and paid it out twice.
  await withLock(billLockKey(req.params.id), async () => {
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
  });
}));

/** POST /api/bills/:id/void — void an unpaid bill (manager+). */
router.post('/:id/void', requireAuth, requireRole('manager', 'owner'), ah(async (req, res) => {
  await withLock(billLockKey(req.params.id), async () => {
  const bill = await store.getById('bills', req.params.id);
  if (!bill) return res.status(404).json({ error: 'Bill not found' });
  if (bill.status === 'paid') return res.status(400).json({ error: 'Paid bills cannot be voided — issue a refund instead' });
  if (Number(bill.paid) > 0) return res.status(400).json({ error: 'Bill has payments — refund them first' });
  const released = uniqueOrderIds(bill.orderIds);
  await store.update('bills', bill.id, { status: 'void', orderIds: [], updated_at: store.nowISO() }, { readBack: false });
  // The orders are back on the table, so they must be billable again.
  await unique.releaseAll('bill_order', released, bill.id);
  await audit(req, 'bill_void', bill.bill_number);
  res.json({ message: 'Bill voided — its orders are back on the table' });
  });
}));

module.exports = router;
module.exports.finalizeBill = finalizeBill;
module.exports.finalizeIfPaid = finalizeIfPaid;
module.exports.recomputeBill = recomputeBill;
