/**
 * Bill maths, separated from the HTTP routes so the pricing rules live in one
 * place and can be unit tested without a database.
 *
 * Rules that used to be broken here:
 *  - `recomputeBill` summed EVERY order on the bill, cancelled ones included,
 *    so cancelling an order after billing still charged the customer.
 *  - Duplicate ids in `orderIds` were summed twice.
 *  - The status check tested `paid === 0` before `due === 0`, so a fully
 *    discounted (₹0) bill stayed `open` forever and its session never closed.
 */
const store = require('./store');
const { getSettings, money } = require('./util');
const { withLock } = require('./locks');

/** Lock key for everything that reads/writes one bill's money state. */
const billLockKey = (billId) => {
  const n = Number(billId);
  return `bill:${Number.isFinite(n) ? n : billId}`;
};

/** Refunds belonging to a bill (by bill_id, or by one of its payments). */
async function refundsForBill(billId, payments) {
  const byBill = await store.findWhere('refunds', 'bill_id', Number(billId));
  const paymentIds = [...new Set((payments || []).map((p) => Number(p.id)).filter((v) => Number.isFinite(v)))];
  const byPayment = paymentIds.length ? await store.findWhereIn('refunds', 'payment_id', paymentIds) : [];
  const byId = new Map();
  for (const r of [...byBill, ...byPayment]) byId.set(Number(r.id), r);
  return [...byId.values()];
}

/** Distinct numeric order ids, in the order they were stored. */
function uniqueOrderIds(orderIds) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(orderIds) ? orderIds : []) {
    // Number(null) is 0 — an empty id must not turn into "order 0".
    if (raw === null || raw === undefined || raw === '') continue;
    const id = Number(raw);
    if (!Number.isFinite(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Amount of a "MANUAL …" discount code, e.g. "MANUAL 10%" → 10% of subtotal,
 * "MANUAL ₹150" → 150 (never more than the subtotal, never negative).
 */
function manualDiscountAmount(discountCode, subtotal) {
  const code = String(discountCode || '');
  const match = code.match(/\d+(?:\.\d+)?/);
  if (!match) return 0;
  const num = parseFloat(match[0]);
  if (!Number.isFinite(num)) return 0;
  const base = Math.max(0, Number(subtotal) || 0);
  if (code.includes('%')) return money(base * Math.min(100, Math.max(0, num)) / 100);
  return money(Math.min(Math.max(0, num), base));
}

/**
 * Amount of a coupon's discount, or 0 when the coupon does not apply to this
 * subtotal right now.
 */
function couponDiscountAmount(coupon, subtotal, now = new Date()) {
  if (!coupon || !coupon.is_active) return 0;
  if (coupon.expires_at && new Date(coupon.expires_at) < now) return 0;
  const base = Math.max(0, Number(subtotal) || 0);
  if (base < Number(coupon.min_order || 0)) return 0;
  const value = Math.max(0, Number(coupon.value) || 0);
  if (coupon.type === 'percent') return money(base * Math.min(100, value) / 100);
  return money(Math.min(value, base));
}

/**
 * Everything `recomputeBill` writes to a bill, from data only.
 *
 * @param {object[]} orders   the bill's orders — CANCELLED ONES MUST ALREADY BE REMOVED
 * @param {string|null} discountCode  the bill's stored discount_code
 * @param {object|null} coupon        the coupon that code points at (when it is a real code)
 * @param {object} settings           cafe settings (GST / service charge)
 * @param {number} paidGross          sum of successful/refunded payments
 * @param {number} refunded           sum of refunds on those payments
 */
function computeBillTotals({ orders = [], discountCode = null, coupon = null, settings = {}, paidGross = 0, refunded = 0 }) {
  const subtotal = money(orders.reduce((s, o) => s + Number(o.subtotal || 0), 0));
  const orderDiscount = money(orders.reduce((s, o) => s + Number(o.discount || 0), 0));

  let couponDiscount = 0;
  let appliedCode = null;
  const dc = discountCode ? String(discountCode) : null;
  if (dc && dc.startsWith('MANUAL ')) {
    couponDiscount = manualDiscountAmount(dc, subtotal);
    appliedCode = dc;
  } else if (dc && coupon) {
    couponDiscount = couponDiscountAmount(coupon, subtotal);
    if (couponDiscount > 0) appliedCode = dc;
  }

  const discount = money(orderDiscount + couponDiscount);
  const taxable = money(Math.max(0, subtotal - discount));
  const taxPercent = Number(settings.gst_percent) || 0;
  const tax = settings.gst_enabled ? money(taxable * taxPercent / 100) : 0;
  const servicePercent = Number(settings.service_charge_percent) || 0;
  const service_charge = settings.service_charge_enabled ? money(taxable * servicePercent / 100) : 0;
  const raw = money(taxable + tax + service_charge);
  const total = Math.round(raw);
  const round_off = money(total - raw);

  const paid = money(Number(paidGross || 0) - Number(refunded || 0));
  const due = money(Math.max(0, total - paid));

  // `due` is checked BEFORE `paid`: a fully discounted bill (total 0, nothing
  // paid) is settled. Testing `paid <= 0` first — as the old code did — left it
  // `open` forever, so it could never be paid or closed.
  const status = due <= 0.009 ? 'paid' : (paid <= 0 ? 'open' : 'partially_paid');

  return {
    subtotal, discount, discount_code: appliedCode,
    tax_percent: taxPercent, tax,
    service_charge, round_off, total,
    paid, due, status,
  };
}

/**
 * Recompute a bill from its orders + payments and persist it.
 * Cancelled orders are ignored and duplicate order ids are counted once.
 *
 * The public `recomputeBill` serialises per bill: totals are a
 * read-modify-write cache, and two concurrent recomputes (e.g. a payment
 * and an order cancellation landing together) used to let the staler
 * snapshot overwrite the fresher one, leaving the bill showing money due
 * that had already been paid (or vice versa). Callers that already hold
 * the bill lock (pay/refund/discount/merge handlers) re-enter freely.
 */
function recomputeBill(billId) {
  return withLock(billLockKey(billId), () => recomputeBillLocked(billId));
}

async function recomputeBillLocked(billId) {
  const bill = await store.getById('bills', billId);
  if (!bill) return null;
  const settings = await getSettings();

  const orderIds = uniqueOrderIds(bill.orderIds);
  const orders = (await store.getMany('orders', orderIds))
    .filter((o) => o && o.status !== 'cancelled');

  const dc = bill.discount_code ? String(bill.discount_code) : null;
  const coupon = dc && !dc.startsWith('MANUAL ') ? await store.findOneWhere('coupons', 'code', dc) : null;

  const payments = await store.findWhere('payments', 'bill_id', Number(bill.id));
  const paidGross = money(payments
    .filter((p) => ['success', 'refunded'].includes(p.status))
    .reduce((s, p) => s + Number(p.amount || 0), 0));
  const refunded = money((await refundsForBill(bill.id, payments))
    .reduce((s, r) => s + Number(r.amount || 0), 0));

  const totals = computeBillTotals({ orders, discountCode: dc, coupon, settings, paidGross, refunded });

  return store.update('bills', bill.id, {
    ...totals,
    status: bill.status === 'void' ? 'void' : totals.status,
    updated_at: store.nowISO(),
  });
}

module.exports = {
  refundsForBill, uniqueOrderIds, manualDiscountAmount, couponDiscountAmount,
  computeBillTotals, recomputeBill, recomputeBillLocked, billLockKey,
};
