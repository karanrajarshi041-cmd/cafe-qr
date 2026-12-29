/**
 * Billing & Payments — invoices, GST, service charge, coupons, split/merge,
 * cash/UPI/card payments, refunds, daily cash closing, PDF invoices.
 * Bills store their orders as an `orderIds` array; orders embed their items.
 */
const express = require('express');
const PDFDocument = require('pdfkit');
const store = require('../store');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify, getSettings, money, broadcastOrder, flagOn, SETTINGS_DEFAULTS } = require('../util');
const { buildDeduction, deductionIngredientIds, writeDeduction, notifyLowStock, getRecipesCached } = require('./orders');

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

/* ------------------------------------------------------------------------ */
/* Transactional billing core.
 *
 * Every bill mutation (create / discount / merge / split / pay / refund /
 * void / recompute) runs in ONE Firestore transaction that reads the bill
 * document first and writes it back. The bill doc is therefore the
 * serializer: two concurrent pays (double-click, two cashiers) conflict on
 * it, one retries on fresh state and is rejected/clamped correctly —
 * instead of both recording a full payment against the same stale `due`.
 * Finalising a payment (complete orders, deduct stock, coupon usage,
 * loyalty, close session) happens in the SAME transaction, so it can also
 * only ever happen once.
 * All reads in each transaction happen before any writes (Firestore
 * transaction reads do not see the transaction's own writes).
 */
/* ------------------------------------------------------------------------ */

function httpError(status, message) {
  const e = new Error(message);
  e.httpStatus = status;
  return e;
}

/** Pure totals computation — same arithmetic as the old recomputeBill. */
function computeBillTotals({ bill, orders, payments, refunds, settings, coupon }) {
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
    const c = coupon;
    if (c && flagOn(c.is_active) && (!c.expires_at || new Date(c.expires_at) >= new Date()) && subtotal >= Number(c.min_order)) {
      couponDiscount = c.type === 'percent' ? money(subtotal * Number(c.value) / 100) : Math.min(Number(c.value), subtotal);
      discountCode = c.code;
    }
  }
  const discount = money(orderDiscount + couponDiscount);
  const taxable = money(Math.max(0, subtotal - discount));
  const tax = flagOn(settings.gst_enabled) ? money(taxable * Number(settings.gst_percent) / 100) : 0;
  const service_charge = flagOn(settings.service_charge_enabled) ? money(taxable * Number(settings.service_charge_percent) / 100) : 0;
  const raw = money(taxable + tax + service_charge);
  const total = Math.round(raw);
  const round_off = money(total - raw);

  const paidGross = money(payments.filter((p) => ['success', 'refunded'].includes(p.status)).reduce((s, p) => s + Number(p.amount), 0));
  const refunded = money(refunds.reduce((s, r) => s + Number(r.amount), 0));
  const netPaid = money(paidGross - refunded);
  const due = money(Math.max(0, total - netPaid));
  const status = netPaid <= 0 ? 'open' : (due <= 0.009 ? 'paid' : 'partially_paid');

  return {
    subtotal, discount, discount_code: discountCode,
    tax_percent: Number(settings.gst_percent) || 0,
    tax, service_charge, round_off, total,
    paid: netPaid, due,
    status: bill.status === 'void' ? 'void' : status,
  };
}

function computedBillPatch(computed, now) {
  return {
    subtotal: computed.subtotal, discount: computed.discount,
    discount_code: computed.discount_code, tax_percent: computed.tax_percent,
    tax: computed.tax, service_charge: computed.service_charge,
    round_off: computed.round_off, total: computed.total,
    paid: computed.paid, due: computed.due, status: computed.status,
    updated_at: now,
  };
}

/** Read docs by id inside tx (sequential; transaction reads must precede writes). */
async function txGetAllDocs(tx, collection, ids) {
  const out = [];
  for (const id of [...new Set((ids || []).filter((v) => v !== null && v !== undefined && v !== ''))]) {
    const s = await tx.get(store.ref(collection, id));
    if (s.exists) out.push(store.parseSnap(s));
  }
  return out;
}

async function txSettings(tx) {
  const s = await tx.get(store.ref('settings', 1));
  return { ...SETTINGS_DEFAULTS, ...(s.exists ? s.data() : {}) };
}

/** Refunds for a bill inside tx: union of bill_id == bill and payment_id in the bill's payments. */
async function txRefundsForBill(tx, billId, payments) {
  const byId = new Map();
  const byBill = await tx.get(store.col('refunds').where('bill_id', '==', Number(billId)));
  for (const d of byBill.docs) { const r = store.parseSnap(d); byId.set(Number(r.id), r); }
  const paymentIds = [...new Set((payments || []).map((p) => Number(p.id)).filter((v) => Number.isFinite(v)))];
  for (let i = 0; i < paymentIds.length; i += 30) {
    const snap = await tx.get(store.col('refunds').where('payment_id', 'in', paymentIds.slice(i, i + 30)));
    for (const d of snap.docs) { const r = store.parseSnap(d); byId.set(Number(r.id), r); }
  }
  return [...byId.values()];
}

/** Load everything computeBillTotals needs for `bill` — reads only. */
async function txLoadBillContext(tx, bill) {
  const orders = await txGetAllDocs(tx, 'orders', Array.isArray(bill.orderIds) ? bill.orderIds : []);
  const paySnap = await tx.get(store.col('payments').where('bill_id', '==', Number(bill.id)));
  const payments = paySnap.docs.map(store.parseSnap);
  const refunds = await txRefundsForBill(tx, bill.id, payments);
  let coupon = null;
  const dc = bill.discount_code;
  if (dc && !String(dc).startsWith('MANUAL ')) {
    const cs = await tx.get(store.col('coupons').where('code', '==', String(dc)));
    coupon = cs.docs.length ? store.parseSnap(cs.docs[0]) : null;
  }
  const settings = await txSettings(tx);
  return { orders, payments, refunds, coupon, settings };
}

/** Recompute bill totals from its orders + discount (transactional). */
async function recomputeBill(billId) {
  return store.db.runTransaction(async (tx) => {
    const billRef = store.ref('bills', billId);
    const snap = await tx.get(billRef);
    if (!snap.exists) return null;
    const bill = store.parseSnap(snap);
    const ctx = await txLoadBillContext(tx, bill);
    const computed = computeBillTotals({ bill, ...ctx });
    const patch = computedBillPatch(computed, store.nowISO());
    tx.update(billRef, patch);
    return { ...bill, ...patch };
  });
}

/**
 * Run a bill mutation atomically: read bill + context, let `mutator`
 * adjust a draft (discount_code / split_parts / orderIds / status) using
 * in-transaction reads, recompute totals, write once. Mutators may throw
 * httpError(4xx, ...) — it becomes the route's response.
 */
async function mutateBill(billId, mutator) {
  return store.db.runTransaction(async (tx) => {
    const billRef = store.ref('bills', billId);
    const snap = await tx.get(billRef);
    if (!snap.exists) throw httpError(404, 'Bill not found');
    const bill = store.parseSnap(snap);
    const draft = { ...bill };
    let ctx = await txLoadBillContext(tx, bill);
    await mutator({ tx, bill, draft, ctx });
    const contextChanged =
      String(draft.discount_code ?? '') !== String(bill.discount_code ?? '') ||
      JSON.stringify(draft.orderIds || []) !== JSON.stringify(bill.orderIds || []);
    if (contextChanged) ctx = await txLoadBillContext(tx, draft);
    const computed = computeBillTotals({ bill: draft, ...ctx });
    const patch = computedBillPatch(computed, store.nowISO());
    for (const k of ['discount_code', 'split_parts', 'orderIds']) {
      if (JSON.stringify(draft[k] ?? null) !== JSON.stringify(bill[k] ?? null)) patch[k] = draft[k];
    }
    patch.status = draft.status === 'void' ? 'void' : computed.status;
    tx.update(billRef, patch);
    return { ...draft, ...patch };
  });
}

async function sendHttpError(res, e) {
  if (e && e.httpStatus) return res.status(e.httpStatus).json({ error: e.message });
  throw e;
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
  if (table) {
    rows = await store.findWhere('bills', 'table_id', Number(table));
    if (status && status !== 'all') rows = rows.filter((b) => b.status === status);
  } else if (status && status !== 'all') {
    rows = await store.findWhere('bills', 'status', status);
  } else if (from || to) {
    rows = await store.queryRange('bills', 'created_at', from || null, to ? nextDay(to) : null);
  } else {
    // Unfiltered: newest 400 bills (the response slices to 400 anyway)
    // instead of downloading every bill ever written.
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

/** POST /api/bills — create a bill for a table (merges all open orders of that table).
 *  Transactional: duplicate-open-bill check (targeted array-contains queries,
 *  was: list every bill), INV number + bill id allocation, and the bill
 *  document itself commit atomically — two cashiers billing the same table
 *  can no longer create two open bills for the same orders. */
router.post('/', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  const { table_id, order_ids } = req.body || {};
  if (!((Array.isArray(order_ids) && order_ids.length) || table_id)) {
    return res.status(400).json({ error: 'table_id or order_ids is required' });
  }
  await getSettings(); // ensure the settings doc exists before tx reads it
  let result;
  try {
    result = await store.db.runTransaction(async (tx) => {
      // ---- read phase ----
      let orders = [];
      if (Array.isArray(order_ids) && order_ids.length) {
        const uniqIds = [...new Set(order_ids.map((v) => Number(v)))];
        for (const oid of uniqIds) {
          const s = await tx.get(store.ref('orders', oid));
          if (!s.exists) throw httpError(400, 'Some orders no longer exist');
          orders.push(store.parseSnap(s));
        }
      } else {
        const qs = await tx.get(store.col('orders').where('table_id', '==', Number(table_id)));
        const tableOrders = qs.docs.map(store.parseSnap).sort((a, b) => Number(a.id) - Number(b.id));
        for (const o of tableOrders) {
          if (['cancelled', 'completed'].includes(o.status)) continue;
          const bs = await tx.get(store.col('bills').where('orderIds', 'array-contains', Number(o.id)));
          const onOpenBill = bs.docs.map(store.parseSnap).some((b) => ['open', 'partially_paid'].includes(b.status));
          if (!onOpenBill) orders.push(o);
        }
        if (!orders.length) throw httpError(400, 'No open orders to bill for this table');
      }
      const cancelled = orders.filter((o) => o.status === 'cancelled');
      if (cancelled.length === orders.length) throw httpError(400, 'All selected orders are cancelled');
      orders = orders.filter((o) => o.status !== 'cancelled');
      const tableId = orders[0].table_id;
      if (orders.some((o) => Number(o.table_id) !== Number(tableId))) {
        throw httpError(400, 'Orders must belong to the same table to merge');
      }
      const bs0 = await tx.get(store.col('bills').where('orderIds', 'array-contains', Number(orders[0].id)));
      const existing = bs0.docs.map(store.parseSnap)
        .filter((b) => ['open', 'partially_paid'].includes(b.status))
        .sort((a, b) => Number(a.id) - Number(b.id))[0];
      if (existing) return { existingId: existing.id };
      const settings = await txSettings(tx);
      const numSnap = await tx.get(store.ref('counters', 'num_bill'));
      const idSnap = await tx.get(store.ref('counters', 'id_bills'));
      // ---- write phase ----
      const billNumVal = (numSnap.exists ? Number(numSnap.data().value || 0) : 0) + 1;
      const billId = (idSnap.exists ? Number(idSnap.data().value || 0) : 0) + 1;
      const billNumber = `INV-${String(billNumVal).padStart(4, '0')}`;
      const now = store.nowISO();
      const draft = {
        id: billId, bill_number: billNumber, table_id: tableId,
        session_id: orders[0].session_id || null, status: 'open',
        orderIds: orders.map((o) => Number(o.id)), discount_code: null, split_parts: 1,
      };
      const computed = computeBillTotals({ bill: draft, orders, payments: [], refunds: [], settings, coupon: null });
      const billDoc = {
        ...draft,
        subtotal: computed.subtotal, discount: computed.discount, discount_code: null,
        tax_percent: computed.tax_percent, tax: computed.tax,
        service_charge: computed.service_charge, round_off: computed.round_off,
        total: computed.total, paid: 0, due: computed.due, split_parts: 1,
        created_at: now, updated_at: now, closed_at: null,
      };
      tx.create(store.ref('bills', billId), billDoc);
      tx.set(store.ref('counters', 'num_bill'), { name: 'num_bill', value: billNumVal });
      tx.set(store.ref('counters', 'id_bills'), { name: 'id_bills', value: billId });
      return { billId, billNumber, total: computed.total, orderCount: orders.length, tableId };
    });
  } catch (e) {
    return sendHttpError(res, e);
  }
  if (result.existingId) return res.json(await billFull(result.existingId));
  await audit(req, 'bill_create', `${result.billNumber} (${result.orderCount} order(s))`);
  const table = result.tableId ? await store.getById('tables', result.tableId) : null;
  await notify('bill_created', `Bill ${result.billNumber} generated`,
    `${table ? 'Table ' + table.table_number : ''} — ${await CUR()}${Number(result.total).toFixed(2)}`, { bill_id: result.billId });
  res.status(201).json(await billFull(result.billId));
}));

/** POST /api/bills/:id/orders — merge more orders from the same table into this bill.
 *  Transactional (mutateBill): the "already on another open bill" check uses
 *  targeted array-contains queries inside the transaction (was: list every
 *  bill, then a separate update + recompute). */
router.post('/:id/orders', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  const pre = await store.getById('bills', req.params.id);
  if (!pre) return res.status(404).json({ error: 'Bill not found' });
  if (!['open', 'partially_paid'].includes(pre.status)) return res.status(400).json({ error: 'Only open bills can receive more orders' });
  const { order_ids } = req.body || {};
  if (!Array.isArray(order_ids) || !order_ids.length) return res.status(400).json({ error: 'order_ids required' });
  let added = 0;
  try {
    await mutateBill(pre.id, async ({ tx, bill, draft }) => {
      if (!['open', 'partially_paid'].includes(bill.status)) throw httpError(400, 'Only open bills can receive more orders');
      const orderIds = new Set((draft.orderIds || []).map(Number));
      added = 0;
      for (const rawId of order_ids) {
        const os = await tx.get(store.ref('orders', Number(rawId)));
        if (!os.exists) continue;
        const o = store.parseSnap(os);
        if (o.status === 'cancelled') continue;
        if (Number(o.table_id) !== Number(bill.table_id)) throw httpError(400, 'Only orders from the same table can be merged');
        const qs = await tx.get(store.col('bills').where('orderIds', 'array-contains', Number(o.id)));
        const inOther = qs.docs.map(store.parseSnap)
          .find((b) => ['open', 'partially_paid'].includes(b.status) && Number(b.id) !== Number(bill.id));
        if (inOther) throw httpError(400, `Order #${o.order_number} is already on another open bill`);
        if (!orderIds.has(Number(o.id))) { orderIds.add(Number(o.id)); added++; }
      }
      draft.orderIds = [...orderIds];
    });
  } catch (e) {
    return sendHttpError(res, e);
  }
  await audit(req, 'bill_merge', `${pre.bill_number} += ${added} order(s)`);
  res.json({ ...(await billFull(pre.id)), message: `${added} order(s) merged` });
}));

/** POST /api/bills/:id/discount — apply a coupon code or manual discount (manager+ for manual).
 *  Transactional (mutateBill): coupon validation reads the coupon inside the
 *  transaction and the new discount + recomputed totals write atomically. */
router.post('/:id/discount', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  const pre = await store.getById('bills', req.params.id);
  if (!pre) return res.status(404).json({ error: 'Bill not found' });
  if (!['open', 'partially_paid'].includes(pre.status)) return res.status(400).json({ error: 'This bill is already paid' });
  const { code, percent, amount, clear } = req.body || {};
  if (!clear && !code && percent === undefined && amount === undefined) {
    return res.status(400).json({ error: 'Provide a coupon code, percent, amount, or clear flag' });
  }
  let auditAction = 'bill_discount_clear';
  let auditDetails = pre.bill_number;
  try {
    await mutateBill(pre.id, async ({ tx, bill, draft, ctx }) => {
      if (!['open', 'partially_paid'].includes(bill.status)) throw httpError(400, 'This bill is already paid');
      const billSubtotal = () => money(ctx.orders.reduce((s, o) => s + Number(o.subtotal), 0));
      if (clear) {
        draft.discount_code = null;
        auditAction = 'bill_discount_clear';
        auditDetails = bill.bill_number;
        return;
      }
      if (code) {
        const codeNorm = String(code).trim().toUpperCase();
        const cs = await tx.get(store.col('coupons').where('code', '==', codeNorm));
        const c = cs.docs.length ? store.parseSnap(cs.docs[0]) : null;
        if (!c || !flagOn(c.is_active)) throw httpError(404, 'Invalid coupon code');
        if (c.expires_at && new Date(c.expires_at) < new Date()) throw httpError(400, 'This coupon has expired');
        if (Number(c.used_count) >= Number(c.max_uses)) throw httpError(400, 'This coupon has reached its usage limit');
        if (billSubtotal() < Number(c.min_order)) {
          throw httpError(400, `Minimum order of ${await CUR()}${c.min_order} required for this coupon`);
        }
        draft.discount_code = c.code;
        auditAction = 'bill_coupon';
        auditDetails = `${bill.bill_number} ← ${c.code}`;
        return;
      }
      if (req.user.role === 'cashier') throw httpError(403, 'Only managers can apply manual discounts');
      let manualCode;
      if (percent !== undefined) {
        const p = Math.min(100, Math.max(0, Number(percent)));
        if (!Number.isFinite(p)) throw httpError(400, 'Enter a valid percentage');
        manualCode = `MANUAL ${p}%`;
      } else {
        const a = Math.min(Math.max(0, Number(amount) || 0), billSubtotal());
        if (!Number.isFinite(a)) throw httpError(400, 'Enter a valid amount');
        manualCode = `MANUAL ${await CUR()}${a}`;
      }
      draft.discount_code = manualCode;
      auditAction = 'bill_manual_discount';
      auditDetails = `${bill.bill_number}: ${manualCode}`;
    });
  } catch (e) {
    return sendHttpError(res, e);
  }
  await audit(req, auditAction, auditDetails);
  res.json(await billFull(pre.id));
}));

/** POST /api/bills/:id/split — split the due amount into N parts. */
router.post('/:id/split', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  const pre = await store.getById('bills', req.params.id);
  if (!pre) return res.status(404).json({ error: 'Bill not found' });
  if (pre.status === 'paid') return res.status(400).json({ error: 'Bill is already fully paid' });
  const parts = Math.max(2, Math.min(12, Number(req.body.parts) || 2));
  let updated;
  try {
    updated = await mutateBill(pre.id, async ({ bill, draft }) => {
      if (bill.status === 'paid') throw httpError(400, 'Bill is already fully paid');
      draft.split_parts = parts;
    });
  } catch (e) {
    return sendHttpError(res, e);
  }
  const perPart = money(updated.due / parts);
  await audit(req, 'bill_split', `${pre.bill_number} into ${parts} parts`);
  res.json({ ...(await billFull(pre.id)), parts: Array.from({ length: parts }, (_, i) => ({ part: i + 1, amount: perPart })) });
}));

/** POST /api/bills/:id/pay — record a payment (supports partial & split payments).
 *
 * ONE transaction: read bill → compute fresh due → create payment → update
 * bill totals → (if fully paid) complete orders, deduct stock, increment
 * coupon usage, award loyalty, close the session — all atomically. The
 * bill document serialises concurrent payments: a double-click or two
 * cashiers racing the same bill can no longer both pay the full due, and
 * finalisation (stock/loyalty/coupon) can only happen once. Notifications
 * and audit entries happen after commit. */
router.post('/:id/pay', requireAuth, requireRole(...BILLER_ROLES), ah(async (req, res) => {
  const pre = await store.getById('bills', req.params.id);
  if (!pre) return res.status(404).json({ error: 'Bill not found' });
  if (pre.status === 'paid') return res.status(400).json({ error: 'This bill is already fully paid' });
  const { method, amount, reference, part } = req.body || {};
  if (!['cash', 'upi', 'card', 'online'].includes(method)) return res.status(400).json({ error: 'Invalid payment method' });
  const cur = await CUR();
  await getSettings(); // ensure the settings doc exists before tx reads it

  let outcome = null;
  try {
    await store.db.runTransaction(async (tx) => {
      outcome = null;
      const now = store.nowISO();
      const billRef = store.ref('bills', pre.id);
      // ---- read phase ----
      const billSnap = await tx.get(billRef);
      if (!billSnap.exists) throw httpError(404, 'Bill not found');
      const bill = store.parseSnap(billSnap);
      if (bill.status === 'paid') throw httpError(400, 'This bill is already fully paid');
      const ctx = await txLoadBillContext(tx, bill);
      const fresh = computeBillTotals({ bill, ...ctx });
      let payAmount = amount === undefined || amount === null || amount === '' ? fresh.due : Number(amount);
      if (!Number.isFinite(payAmount) || payAmount <= 0) throw httpError(400, 'Enter a valid payment amount');
      payAmount = money(Math.min(payAmount, fresh.due));
      if (payAmount <= 0) throw httpError(400, 'Nothing due on this bill');
      const payCounterRef = store.ref('counters', 'id_payments');
      const payCounterSnap = await tx.get(payCounterRef);
      const paymentId = (payCounterSnap.exists ? Number(payCounterSnap.data().value || 0) : 0) + 1;
      const payment = {
        id: paymentId, bill_id: bill.id, amount: payAmount, method, status: 'success',
        reference: reference ? String(reference).slice(0, 80)
          : (method !== 'cash' ? `TXN${Date.now().toString(36).toUpperCase()}${paymentId}` : null),
        label: fresh.split_parts > 1 && part ? `Part ${part}/${fresh.split_parts}` : (payAmount < fresh.due ? 'Partial payment' : 'Full payment'),
        created_at: now,
      };
      const computed = computeBillTotals({ bill, ...ctx, payments: [...ctx.payments, payment] });
      const willComplete = computed.status === 'paid';
      const completable = ctx.orders.filter((o) => o.status !== 'completed' && o.status !== 'cancelled');

      let deductionPlan = null;
      let movCounterSnap = null;
      let lowList = [];
      const fin = {};
      if (willComplete) {
        const recipes = await getRecipesCached();
        const entries = completable.map((o) => ({ orderId: Number(o.id), items: Array.isArray(o.items) ? o.items : [] }));
        const ingIds = deductionIngredientIds(entries, recipes);
        const ingById = new Map();
        for (const iid of ingIds) {
          const s = await tx.get(store.ref('ingredients', iid));
          if (s.exists) ingById.set(Number(iid), store.parseSnap(s));
        }
        if (ingIds.size) movCounterSnap = await tx.get(store.ref('counters', 'id_stock_movements'));
        deductionPlan = buildDeduction(entries, recipes, ingById);
        lowList = deductionPlan.lowStock;
        const custIds = [...new Set(ctx.orders.map((o) => o.customer_id).filter((v) => v !== null && v !== undefined && v !== ''))];
        fin.custById = new Map();
        for (const cid of custIds) {
          const s = await tx.get(store.ref('customers', cid));
          if (s.exists) fin.custById.set(Number(cid), store.parseSnap(s));
        }
        if (bill.session_id) {
          const ss = await tx.get(store.ref('table_sessions', bill.session_id));
          fin.session = ss.exists ? store.parseSnap(ss) : null;
        }
        if (bill.table_id) {
          const ts = await tx.get(store.ref('tables', bill.table_id));
          fin.table = ts.exists ? store.parseSnap(ts) : null;
        }
        if (fin.session) {
          fin.claimRef = store.uniqueRef('table_sessions', 'table_id', fin.session.table_id);
          fin.claimSnap = await tx.get(fin.claimRef);
        }
      }

      // ---- write phase ----
      tx.create(store.ref('payments', paymentId), payment);
      tx.set(payCounterRef, { name: 'id_payments', value: paymentId });
      const billPatch = computedBillPatch(computed, now);
      if (willComplete) billPatch.closed_at = now;
      tx.update(billRef, billPatch);

      if (willComplete) {
        for (const o of completable) {
          tx.update(store.ref('orders', o.id), { status: 'completed', updated_at: now });
        }
        if (deductionPlan && deductionPlan.movements.length) {
          writeDeduction(tx, deductionPlan, movCounterSnap, req.user.id);
        }
        if (computed.discount_code && !String(computed.discount_code).startsWith('MANUAL')
          && ctx.coupon && ctx.coupon.code === computed.discount_code) {
          tx.update(store.ref('coupons', ctx.coupon.id), { used_count: Number(ctx.coupon.used_count || 0) + 1 });
        }
        // Loyalty: proportional to each customer's share of this bill
        // (was: every customer on the bill got the FULL bill's points and
        // spend, and +1 order regardless of how many orders were theirs).
        const ordersTotalSum = ctx.orders.reduce((s, o) => s + Number(o.total || 0), 0);
        const byCust = new Map();
        for (const o of ctx.orders) {
          if (o.customer_id == null) continue;
          const agg = byCust.get(Number(o.customer_id)) || { totalSum: 0, count: 0 };
          agg.totalSum += Number(o.total || 0);
          agg.count++;
          byCust.set(Number(o.customer_id), agg);
        }
        for (const [cid, agg] of byCust) {
          const cust = fin.custById.get(cid);
          if (!cust) continue;
          const share = ordersTotalSum > 0 ? agg.totalSum / ordersTotalSum : 0;
          const points = Math.round(Number(computed.total) * share * Number(ctx.settings.loyalty_percent || 0) / 100);
          tx.update(store.ref('customers', cid), {
            loyalty_points: Number(cust.loyalty_points || 0) + points,
            total_orders: Number(cust.total_orders || 0) + agg.count,
            total_spent: money(Number(cust.total_spent || 0) + money(Number(computed.total) * share)),
            last_order_at: now,
          });
        }
        if (fin.session && fin.session.status === 'open') {
          tx.update(store.ref('table_sessions', fin.session.id), { status: 'closed', closed_at: now });
        }
        if (fin.session && fin.claimSnap && fin.claimSnap.exists
          && Number(fin.claimSnap.data().entity_id) === Number(fin.session.id)) {
          tx.delete(fin.claimRef);
        }
        if (fin.table) {
          const st = fin.table.status === 'reserved' ? 'reserved' : 'available';
          if (st !== fin.table.status) tx.update(store.ref('tables', fin.table.id), { status: st });
        }
      }

      outcome = {
        paymentId, payAmount, willComplete, lowList,
        completableIds: completable.map((o) => Number(o.id)),
        billNumber: bill.bill_number, total: computed.total, due: computed.due,
      };
    });
  } catch (e) {
    return sendHttpError(res, e);
  }

  if (outcome.lowList && outcome.lowList.length) await notifyLowStock(outcome.lowList);
  const full = await billFull(pre.id);
  if (outcome.willComplete) {
    for (const oid of outcome.completableIds) await broadcastOrder({ id: oid });
    await audit(req, 'bill_paid', `${outcome.billNumber} paid ${cur}${outcome.total} via ${method}`);
    await notify('payment_completed', `Payment received · ${outcome.billNumber}`,
      `${cur}${Number(outcome.total).toFixed(2)} via ${method.toUpperCase()}${full.table_number ? ' · Table ' + full.table_number : ''}`,
      { bill_id: pre.id });
    return res.json(await billFull(pre.id));
  }
  await audit(req, 'bill_partial_payment', `${outcome.billNumber} +${cur}${outcome.payAmount} via ${method}`);
  await notify('payment_partial', `Partial payment · ${outcome.billNumber}`,
    `${cur}${outcome.payAmount.toFixed(2)} via ${method.toUpperCase()} · ${cur}${Number(outcome.due).toFixed(2)} due`, { bill_id: pre.id });
  res.json(full);
}));

/** POST /api/bills/:id/refund — refund a payment (manager+ authorization).
 *  Transactional: refundable-amount check, refund record, payment status,
 *  and bill recompute commit atomically (two concurrent refunds of the same
 *  payment can no longer both succeed against the same refundable balance). */
router.post('/:id/refund', requireAuth, requireRole('manager', 'owner'), ah(async (req, res) => {
  const pre = await store.getById('bills', req.params.id);
  if (!pre) return res.status(404).json({ error: 'Bill not found' });
  const { payment_id, amount, reason } = req.body || {};
  const cur = await CUR();
  await getSettings();
  let refundAmountFinal = 0;
  try {
    await store.db.runTransaction(async (tx) => {
      const now = store.nowISO();
      const billRef = store.ref('bills', pre.id);
      // ---- read phase ----
      const billSnap = await tx.get(billRef);
      if (!billSnap.exists) throw httpError(404, 'Bill not found');
      const bill = store.parseSnap(billSnap);
      const paySnap = await tx.get(store.ref('payments', Number(payment_id)));
      if (!paySnap.exists) throw httpError(404, 'Payment not found or already refunded');
      const payment = store.parseSnap(paySnap);
      if (Number(payment.bill_id) !== Number(bill.id) || payment.status === 'refunded') {
        throw httpError(404, 'Payment not found or already refunded');
      }
      const ctx = await txLoadBillContext(tx, bill);
      const counterRef = store.ref('counters', 'id_refunds');
      const counterSnap = await tx.get(counterRef);

      const alreadyRefunded = ctx.refunds
        .filter((r) => Number(r.payment_id) === Number(payment.id))
        .reduce((s, r) => s + Number(r.amount), 0);
      const refundable = money(Number(payment.amount) - alreadyRefunded);
      let refundAmount = amount === undefined || amount === null ? refundable : Number(amount);
      if (!Number.isFinite(refundAmount) || refundAmount <= 0) throw httpError(400, 'Enter a valid refund amount');
      refundAmount = money(Math.min(refundAmount, refundable));
      refundAmountFinal = refundAmount;
      if (!reason || !String(reason).trim()) throw httpError(400, 'A refund reason is required');

      const refundId = (counterSnap.exists ? Number(counterSnap.data().value || 0) : 0) + 1;
      const refundDoc = {
        id: refundId, payment_id: payment.id, bill_id: bill.id, amount: refundAmount,
        reason: String(reason).slice(0, 300), authorized_by: req.user.id,
        created_at: now,
      };
      const fullyRefunded = refundable - refundAmount <= 0.009;
      const newPayments = ctx.payments.map((p) => (Number(p.id) === Number(payment.id) && fullyRefunded ? { ...p, status: 'refunded' } : p));
      const computed = computeBillTotals({ bill, ...ctx, payments: newPayments, refunds: [...ctx.refunds, refundDoc] });

      // ---- write phase ----
      tx.create(store.ref('refunds', refundId), refundDoc);
      tx.set(counterRef, { name: 'id_refunds', value: refundId });
      if (fullyRefunded) tx.update(store.ref('payments', payment.id), { status: 'refunded' });
      tx.update(billRef, computedBillPatch(computed, now));
    });
  } catch (e) {
    return sendHttpError(res, e);
  }
  await audit(req, 'refund', `${cur}${refundAmountFinal} on ${pre.bill_number}: ${reason}`);
  await notify('refund', `Refund on ${pre.bill_number}`, `${cur}${refundAmountFinal.toFixed(2)} · ${reason}`, { bill_id: pre.id });
  res.json(await billFull(pre.id));
}));

/** POST /api/bills/:id/void — void an unpaid bill (manager+). Transactional:
 *  the paid/has-payments checks run on fresh in-transaction totals. */
router.post('/:id/void', requireAuth, requireRole('manager', 'owner'), ah(async (req, res) => {
  let billNumber = null;
  try {
    await store.db.runTransaction(async (tx) => {
      const billRef = store.ref('bills', req.params.id);
      const snap = await tx.get(billRef);
      if (!snap.exists) throw httpError(404, 'Bill not found');
      const bill = store.parseSnap(snap);
      billNumber = bill.bill_number;
      if (bill.status === 'paid') throw httpError(400, 'Paid bills cannot be voided — issue a refund instead');
      const ctx = await txLoadBillContext(tx, bill);
      const computed = computeBillTotals({ bill, ...ctx });
      if (computed.paid > 0) throw httpError(400, 'Bill has payments — refund them first');
      tx.update(billRef, { status: 'void', orderIds: [], updated_at: store.nowISO() });
    });
  } catch (e) {
    return sendHttpError(res, e);
  }
  await audit(req, 'bill_void', billNumber);
  res.json({ message: 'Bill voided — its orders are back on the table' });
}));

module.exports = router;
