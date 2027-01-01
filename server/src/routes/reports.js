/**
 * Reports & Analytics — daily/weekly/monthly/yearly sales, category & item-wise
 * sales, payment methods, GST, discounts, cancellations, inventory, staff
 * performance, plus Excel (.xlsx) and PDF export.
 *
 * Firestore has no GROUP BY, so aggregations run in memory over the
 * relevant collections (orders embed their items; bills carry orderIds).
 */
const express = require('express');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const store = require('../store');
const cafeDate = require('../cafeDate');
const { requireAuth, requireRole, audit } = require('../auth');
const { getSettings, money } = require('../util');

const router = express.Router();
const ah = store.ah;
const VIEW = ['owner', 'manager', 'cashier'];

/** Report ranges are cafe-local calendar days (see src/cafeDate.js). */
function periodRange(period, from, to) {
  const today = store.todayISO();
  switch (period) {
    case 'daily': return { from: today, to: today, label: 'Today' };
    case 'weekly': return { from: cafeDate.addDays(today, -6), to: today, label: 'Last 7 days' };
    case 'monthly': return { from: cafeDate.addDays(today, -29), to: today, label: 'Last 30 days' };
    case 'yearly': {
      // One year back from the local today, plus one day — as before, but
      // anchored to the cafe's calendar.
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCFullYear(d.getUTCFullYear() - 1);
      d.setUTCDate(d.getUTCDate() + 1);
      return { from: d.toISOString().slice(0, 10), to: today, label: 'Last 12 months' };
    }
    case 'custom': return { from: from || today, to: to || today, label: `${from} → ${to}` };
    default: return { from: today, to: today, label: 'Today' };
  }
}

const inRange = (range, v) => {
  const d = store.datePart(v);
  return d >= range.from && d <= range.to;
};
const dayOf = (v) => store.datePart(v);
const hourOf = (v) => {
  const d = store.toDate(v);
  // Cafe-local hour: the UTC hour shifted India's daily breakdown by 5.5h.
  return d ? String(cafeDate.localHour(d)).padStart(2, '0') : '';
};
const monthOf = (v) => store.datePart(v).slice(0, 7);

/**
 * Targeted loaders (read optimisation). The old loadAll() listed 15 full
 * collections on EVERY report call — opening the Reports page fires
 * several endpoints, so one page view cost many thousands of reads.
 * Now each endpoint fetches only its date range (single-field range
 * queries) plus small dimension collections, cached for 60s.
 */
async function rangeDocs(collection, field, range) {
  // Query the ISO UTC bounds of the cafe-local day range.
  return store.queryRange(collection, field, cafeDate.localDayStart(range.from), cafeDate.localDayEnd(range.to));
}

const dimCache = new Map();
async function cachedList(name) {
  const hit = dimCache.get(name);
  if (hit && Date.now() < hit.expires) return hit.value;
  const value = await store.list(name);
  dimCache.set(name, { value, expires: Date.now() + 60000 });
  return value;
}

/** Ids of bills that actually exist, fetched only for the payments at hand. */
async function billIdsForPayments(payments) {
  const ids = [...new Set((payments || []).map((p) => p.bill_id).filter((v) => v !== null && v !== undefined && v !== ''))];
  if (!ids.length) return new Set();
  const docs = await store.getMany('bills', ids);
  return new Set(docs.map((b) => Number(b.id)));
}

function revenueOrders(all, range, { includeCancelled = false } = {}) {
  return all.orders.filter((o) => inRange(range, o.created_at) && (includeCancelled || o.status !== 'cancelled'));
}

function bucketOf(o, period, range) {
  if (period === 'yearly') return monthOf(o.created_at);
  if (range.from === range.to) return hourOf(o.created_at);
  return dayOf(o.created_at);
}

const sum = (rows, f) => rows.reduce((s, r) => s + Number(r[f] || 0), 0);

function groupBy(rows, keyFn) {
  const map = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(r);
  }
  return map;
}

/** GET /api/reports/sales?period=daily|weekly|monthly|yearly|custom — headline KPIs + time series. */
router.get('/sales', requireAuth, requireRole(...VIEW), ah(async (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const todayStr = store.todayISO();
  const todayBounds = cafeDate.localDayBounds(todayStr);
  const [rangeOrdersAll, payments, todayOrdersAll] = await Promise.all([
    rangeDocs('orders', 'created_at', range),
    rangeDocs('payments', 'created_at', range),
    store.queryRange('orders', 'created_at', todayBounds.from, todayBounds.to),
  ]);
  const all = { orders: rangeOrdersAll };
  const rows = revenueOrders(all, range);
  const totals = {
    orders: rows.length,
    revenue: money(sum(rows, 'total')),
    subtotal: money(sum(rows, 'subtotal')),
    discount: money(sum(rows, 'discount')),
    tax: money(sum(rows, 'tax')),
    service_charge: money(sum(rows, 'service_charge')),
    avg_order: rows.length ? money(sum(rows, 'total') / rows.length) : 0,
  };
  const seriesMap = groupBy(rows, (o) => bucketOf(o, req.query.period, range));
  const series = [...seriesMap.entries()]
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    .map(([bucket, grp]) => ({ bucket, orders: grp.length, revenue: money(sum(grp, 'total')) }));

  const rangeOrders = all.orders.filter((o) => inRange(range, o.created_at));
  const byStatus = [...groupBy(rangeOrders, (o) => o.status).entries()]
    .map(([status, grp]) => ({ status, c: grp.length }));

  const billIds = await billIdsForPayments(payments);
  const payMap = groupBy(
    payments.filter((p) => p.status === 'success' && billIds.has(Number(p.bill_id)) && inRange(range, p.created_at)),
    (p) => p.method,
  );
  const paymentsByMethod = [...payMap.entries()].map(([method, grp]) => ({ method, count: grp.length, total: money(sum(grp, 'amount')) }));

  const itemMap = new Map();
  for (const o of rows) {
    for (const it of o.items || []) {
      const cur = itemMap.get(it.dish_name) || { dish_name: it.dish_name, food_type: it.food_type, qty: 0, revenue: 0, orderIds: new Set() };
      cur.qty += Number(it.qty);
      cur.revenue = money(cur.revenue + Number(it.total));
      cur.orderIds.add(Number(o.id));
      itemMap.set(it.dish_name, cur);
    }
  }
  const top = [...itemMap.values()]
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 10)
    .map((x) => ({ dish_name: x.dish_name, food_type: x.food_type, qty: x.qty, revenue: x.revenue, orders: x.orderIds.size }));

  const todayRows = todayOrdersAll.filter((o) => o.status !== 'cancelled');
  const today = { orders: todayRows.length, revenue: money(sum(todayRows, 'total')) };

  res.json({ period: req.query.period || 'daily', range, totals, series, by_status: byStatus, payments: paymentsByMethod, top_items: top, today });
}));

/** GET /api/reports/items — item-wise sales. */
router.get('/items', requireAuth, requireRole(...VIEW), ah(async (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const [rangeOrdersAll, dishes, categories] = await Promise.all([
    rangeDocs('orders', 'created_at', range), cachedList('dishes'), cachedList('categories'),
  ]);
  const all = { orders: rangeOrdersAll };
  const dishById = new Map(dishes.map((d) => [Number(d.id), d]));
  const catById = new Map(categories.map((c) => [Number(c.id), c]));
  const map = new Map();
  for (const o of revenueOrders(all, range)) {
    for (const it of o.items || []) {
      const cur = map.get(it.dish_name) || {
        dish_id: it.dish_id, dish_name: it.dish_name, food_type: it.food_type,
        quantity: 0, revenue: 0, orderIds: new Set(),
      };
      cur.quantity += Number(it.qty);
      cur.revenue = money(cur.revenue + Number(it.total));
      cur.orderIds.add(Number(o.id));
      map.set(it.dish_name, cur);
    }
  }
  const rows = [...map.values()]
    .sort((a, b) => b.revenue - a.revenue)
    .map((x) => {
      const dish = x.dish_id != null ? dishById.get(Number(x.dish_id)) : null;
      const cat = dish && dish.category_id != null ? catById.get(Number(dish.category_id)) : null;
      return {
        dish_id: x.dish_id, dish_name: x.dish_name, food_type: x.food_type,
        quantity: x.quantity, revenue: x.revenue, orders: x.orderIds.size,
        category: cat ? cat.name : null,
      };
    });
  res.json({ range, rows });
}));

/** GET /api/reports/categories — category-wise sales. */
router.get('/categories', requireAuth, requireRole(...VIEW), ah(async (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const [rangeOrdersAll, dishes, categories] = await Promise.all([
    rangeDocs('orders', 'created_at', range), cachedList('dishes'), cachedList('categories'),
  ]);
  const all = { orders: rangeOrdersAll };
  const dishById = new Map(dishes.map((d) => [Number(d.id), d]));
  const catById = new Map(categories.map((c) => [Number(c.id), c]));
  const map = new Map();
  for (const o of revenueOrders(all, range)) {
    for (const it of o.items || []) {
      const dish = it.dish_id != null ? dishById.get(Number(it.dish_id)) : null;
      const cat = dish && dish.category_id != null ? catById.get(Number(dish.category_id)) : null;
      const name = cat ? cat.name : 'Uncategorised';
      const cur = map.get(name) || { category: name, quantity: 0, revenue: 0 };
      cur.quantity += Number(it.qty);
      cur.revenue = money(cur.revenue + Number(it.total));
      map.set(name, cur);
    }
  }
  const rows = [...map.values()].sort((a, b) => b.revenue - a.revenue);
  res.json({ range, rows });
}));

/** GET /api/reports/payments — payment-method breakdown. */
router.get('/payments', requireAuth, requireRole(...VIEW), ah(async (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const [payments, refundsAll] = await Promise.all([
    rangeDocs('payments', 'created_at', range), rangeDocs('refunds', 'created_at', range),
  ]);
  const billIds = await billIdsForPayments(payments);
  const payMap = groupBy(
    payments.filter((p) => p.status === 'success' && billIds.has(Number(p.bill_id)) && inRange(range, p.created_at)),
    (p) => p.method,
  );
  const rows = [...payMap.entries()]
    .map(([method, grp]) => ({ method, transactions: grp.length, total: money(sum(grp, 'amount')) }))
    .sort((a, b) => b.total - a.total);
  const rangeRefunds = refundsAll.filter((r) => inRange(range, r.created_at));
  const refunds = { count: rangeRefunds.length, total: money(sum(rangeRefunds, 'amount')) };
  res.json({ range, rows, refunds });
}));

/** GET /api/reports/gst — GST collected (tax report). */
router.get('/gst', requireAuth, requireRole(...VIEW, 'cashier'), ah(async (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const all = { bills: await rangeDocs('bills', 'created_at', range) };
  const map = new Map();
  for (const b of all.bills) {
    if (b.status === 'void' || !inRange(range, b.created_at)) continue;
    const key = `${dayOf(b.created_at)}|${b.tax_percent}`;
    const cur = map.get(key) || {
      day: dayOf(b.created_at), tax_percent: b.tax_percent,
      taxable_base: 0, tax_collected: 0, service_collected: 0, gross: 0,
    };
    cur.taxable_base = money(cur.taxable_base + Number(b.subtotal));
    cur.tax_collected = money(cur.tax_collected + Number(b.tax));
    cur.service_collected = money(cur.service_collected + Number(b.service_charge));
    cur.gross = money(cur.gross + Number(b.total));
    map.set(key, cur);
  }
  const rows = [...map.values()].sort((a, b) => String(a.day).localeCompare(String(b.day)));
  const totals = rows.reduce((a, r) => ({
    taxable_base: money(a.taxable_base + r.taxable_base),
    tax_collected: money(a.tax_collected + r.tax_collected),
    service_collected: money(a.service_collected + r.service_collected),
    gross: money(a.gross + r.gross),
  }), { taxable_base: 0, tax_collected: 0, service_collected: 0, gross: 0 });
  const settings = await getSettings();
  res.json({ range, rows, totals, gst_percent: settings.gst_percent });
}));

/** GET /api/reports/discounts — discount/coupon leakage. */
router.get('/discounts', requireAuth, requireRole(...VIEW), ah(async (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const [ordersAll, billsAll] = await Promise.all([
    rangeDocs('orders', 'created_at', range), rangeDocs('bills', 'created_at', range),
  ]);
  const all = { orders: ordersAll, bills: billsAll };
  const discounted = all.orders.filter((o) => Number(o.discount) > 0 && inRange(range, o.created_at));
  const orders = {
    orders_with_discount: discounted.length,
    happy_hour_discount: money(sum(discounted, 'discount')),
  };
  const couponMap = new Map();
  for (const b of all.bills) {
    if (!b.discount_code || b.status !== 'paid' || !inRange(range, b.created_at)) continue;
    const cur = couponMap.get(b.discount_code) || { discount_code: b.discount_code, uses: 0, total_discount: 0 };
    cur.uses++;
    cur.total_discount = money(cur.total_discount + Number(b.discount));
    couponMap.set(b.discount_code, cur);
  }
  const coupons = [...couponMap.values()].sort((a, b) => b.total_discount - a.total_discount);
  res.json({ range, ...orders, coupons });
}));

/** GET /api/reports/cancelled — cancelled order reports. */
router.get('/cancelled', requireAuth, requireRole(...VIEW), ah(async (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const [ordersAll, tables, users, activity] = await Promise.all([
    rangeDocs('orders', 'created_at', range), cachedList('tables'), cachedList('users'),
    store.findWhere('activity_logs', 'action', 'order_status'),
  ]);
  const all = { orders: ordersAll, tables, users, activity };
  const tableById = new Map(all.tables.map((t) => [Number(t.id), t]));
  const userById = new Map(all.users.map((u) => [Number(u.id), u]));
  const rows = all.orders
    .filter((o) => o.status === 'cancelled' && inRange(range, o.created_at))
    .sort((a, b) => Number(b.id) - Number(a.id))
    .map((o) => {
      const t = o.table_id != null ? tableById.get(Number(o.table_id)) : null;
      const log = all.activity
        .filter((a) => a.action === 'order_status' && String(a.details || '').includes(o.order_number))
        .sort((a, b) => Number(b.id) - Number(a.id))[0];
      const u = log && log.user_id != null ? userById.get(Number(log.user_id)) : null;
      return {
        id: o.id, order_number: o.order_number, cancelled_reason: o.cancelled_reason,
        total: o.total, created_at: o.created_at,
        table_number: t ? t.table_number : null,
        cancelled_by_name: u ? u.name : null,
      };
    });
  const lost = money(rows.reduce((s, r) => s + Number(r.total), 0));
  res.json({ range, rows, count: rows.length, lost_revenue: lost });
}));

/** GET /api/reports/inventory — stock value, low stock, purchases. */
router.get('/inventory', requireAuth, requireRole(...VIEW, 'kitchen'), ah(async (_req, res) => {
  const since30 = cafeDate.addDays(store.todayISO(), -30);
  const [ingredients, suppliers, movements, purchasesList] = await Promise.all([
    cachedList('ingredients'), cachedList('suppliers'),
    store.queryRange('stock_movements', 'created_at', cafeDate.localDayStart(since30)),
    store.queryRange('purchases', 'purchased_at', cafeDate.localDayStart(since30)),
  ]);
  const all = { ingredients, suppliers, movements, purchases: purchasesList };
  const supById = new Map(all.suppliers.map((s) => [Number(s.id), s]));
  const stock = all.ingredients
    .map((i) => {
      const sup = i.supplier_id != null ? supById.get(Number(i.supplier_id)) : null;
      return {
        ...i,
        supplier_name: sup ? sup.name : null,
        stock_value: money(Number(i.quantity) * Number(i.cost_per_unit)),
        is_low: Number(i.quantity) <= Number(i.min_quantity) ? 1 : 0,
      };
    })
    .sort((a, b) => (b.is_low - a.is_low) || String(a.name).localeCompare(String(b.name)));
  const stock_value = money(stock.reduce((s, i) => s + Number(i.stock_value), 0));
  const low = stock.filter((i) => i.is_low);

  const ingById = new Map(all.ingredients.map((i) => [Number(i.id), i]));
  const usageMap = new Map();
  for (const m of all.movements) {
    if (m.type !== 'usage' || dayOf(m.created_at) < since30) continue;
    const ing = ingById.get(Number(m.ingredient_id));
    if (!ing) continue;
    const cur = usageMap.get(Number(ing.id)) || { name: ing.name, unit: ing.unit, used: 0 };
    cur.used = money(cur.used + Math.abs(Number(m.change)));
    usageMap.set(Number(ing.id), cur);
  }
  const usage = [...usageMap.values()].sort((a, b) => b.used - a.used).slice(0, 15);
  const purchases = { spend_30d: money(all.purchases.filter((p) => dayOf(p.purchased_at) >= since30).reduce((s, p) => s + Number(p.total), 0)) };
  res.json({ stock, stock_value, low_stock: low, usage, purchases_30d: purchases.spend_30d });
}));

/** GET /api/reports/staff — staff performance report. */
router.get('/staff', requireAuth, requireRole(...VIEW), ah(async (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const [users, ordersAll, attendanceAll] = await Promise.all([
    cachedList('users'), rangeDocs('orders', 'created_at', range), rangeDocs('attendance', 'day', range),
  ]);
  const all = { users, orders: ordersAll, attendance: attendanceAll };
  const userById = new Map(all.users.map((u) => [Number(u.id), u]));
  const rows = all.users
    .filter((u) => ['waiter', 'manager', 'cashier'].includes(u.role) && u.is_active)
    .map((u) => {
      const mine = all.orders.filter((o) => Number(o.waiter_id) === Number(u.id) && inRange(range, o.created_at));
      return {
        id: u.id, name: u.name, role: u.role,
        orders_handled: mine.length,
        completed: mine.filter((o) => o.status === 'completed').length,
        cancelled: mine.filter((o) => o.status === 'cancelled').length,
        revenue: money(mine.filter((o) => o.status === 'completed').reduce((s, o) => s + Number(o.total), 0)),
      };
    })
    .sort((a, b) => b.revenue - a.revenue);
  const attendance = all.attendance
    .filter((a) => a.day >= range.from && a.day <= range.to)
    .sort((a, b) => String(b.day).localeCompare(String(a.day)))
    .map((a) => {
      const u = userById.get(Number(a.user_id));
      return { name: u ? u.name : null, day: a.day, check_in: a.check_in, check_out: a.check_out };
    });
  res.json({ range, rows, attendance });
}));

/** GET /api/reports/feedback — ratings report. */
router.get('/feedback', requireAuth, requireRole(...VIEW), ah(async (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const all = { feedback: await rangeDocs('feedback', 'created_at', range) };
  const rows = all.feedback.filter((f) => inRange(range, f.created_at));
  const summary = {
    count: rows.length,
    avg_rating: rows.length ? Math.round((rows.reduce((s, f) => s + Number(f.rating), 0) / rows.length) * 100) / 100 : null,
    positive: rows.filter((f) => Number(f.rating) >= 4).length,
    negative: rows.filter((f) => Number(f.rating) <= 2).length,
  };
  const distMap = groupBy(rows, (f) => Number(f.rating));
  const distribution = [...distMap.entries()]
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([rating, grp]) => ({ rating: Number(rating), count: grp.length }));
  res.json({ range, summary, distribution });
}));

/* ------------------------------- Exports ------------------------------- */

/** Build rows for any report type (shared by JSON, Excel and PDF). */
async function buildReport(type, req) {
  function dailySeries(range, ordersRows) {
    const map = new Map();
    for (const o of revenueOrders({ orders: ordersRows }, range)) {
      const day = dayOf(o.created_at);
      const cur = map.get(day) || { day, orders: 0, revenue: 0, tax: 0 };
      cur.orders++;
      cur.revenue = money(cur.revenue + Number(o.total));
      cur.tax = money(cur.tax + Number(o.tax));
      map.set(day, cur);
    }
    return [...map.values()].sort((a, b) => String(a.day).localeCompare(String(b.day)));
  }

  const ordersInRange = (range) => rangeDocs('orders', 'created_at', range);

  switch (type) {
    case 'sales': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const ordersAll = await ordersInRange(range);
      const rowsAll = revenueOrders({ orders: ordersAll }, range);
      const totals = {
        orders: rowsAll.length,
        revenue: money(sum(rowsAll, 'total')),
        tax: money(sum(rowsAll, 'tax')),
        avg_order: rowsAll.length ? money(sum(rowsAll, 'total') / rowsAll.length) : 0,
      };
      return { title: 'Sales Report', range, totals, rows: dailySeries(range, ordersAll), columns: ['day', 'orders', 'revenue', 'tax'] };
    }
    case 'items': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const ordersAll = await ordersInRange(range);
      const map = new Map();
      for (const o of revenueOrders({ orders: ordersAll }, range)) {
        for (const it of o.items || []) {
          const cur = map.get(it.dish_name) || { item: it.dish_name, quantity: 0, revenue: 0 };
          cur.quantity += Number(it.qty);
          cur.revenue = money(cur.revenue + Number(it.total));
          map.set(it.dish_name, cur);
        }
      }
      const rows = [...map.values()].sort((a, b) => b.revenue - a.revenue);
      return { title: 'Item-wise Sales Report', range, rows, columns: ['item', 'quantity', 'revenue'] };
    }
    case 'categories': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const [ordersAll, dishes, categories] = await Promise.all([
        ordersInRange(range), cachedList('dishes'), cachedList('categories'),
      ]);
      const dishById = new Map(dishes.map((d) => [Number(d.id), d]));
      const catById = new Map(categories.map((c) => [Number(c.id), c]));
      const map = new Map();
      for (const o of revenueOrders({ orders: ordersAll }, range)) {
        for (const it of o.items || []) {
          const dish = it.dish_id != null ? dishById.get(Number(it.dish_id)) : null;
          const cat = dish && dish.category_id != null ? catById.get(Number(dish.category_id)) : null;
          const name = cat ? cat.name : 'Uncategorised';
          const cur = map.get(name) || { category: name, quantity: 0, revenue: 0 };
          cur.quantity += Number(it.qty);
          cur.revenue = money(cur.revenue + Number(it.total));
          map.set(name, cur);
        }
      }
      const rows = [...map.values()].sort((a, b) => b.revenue - a.revenue);
      return { title: 'Category-wise Sales Report', range, rows, columns: ['category', 'quantity', 'revenue'] };
    }
    case 'payments': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const payments = await rangeDocs('payments', 'created_at', range);
      const billIds = await billIdsForPayments(payments);
      const payMap = groupBy(
        payments.filter((p) => p.status === 'success' && billIds.has(Number(p.bill_id)) && inRange(range, p.created_at)),
        (p) => p.method,
      );
      const rows = [...payMap.entries()]
        .map(([method, grp]) => ({ method, transactions: grp.length, total: money(sum(grp, 'amount')) }))
        .sort((a, b) => b.total - a.total);
      return { title: 'Payment Method Report', range, rows, columns: ['method', 'transactions', 'total'] };
    }
    case 'gst': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const bills = await rangeDocs('bills', 'created_at', range);
      const map = new Map();
      for (const b of bills) {
        if (b.status === 'void' || !inRange(range, b.created_at)) continue;
        const key = `${dayOf(b.created_at)}|${b.tax_percent}`;
        const cur = map.get(key) || { day: dayOf(b.created_at), tax_percent: b.tax_percent, taxable_base: 0, tax_collected: 0 };
        cur.taxable_base = money(cur.taxable_base + Number(b.subtotal));
        cur.tax_collected = money(cur.tax_collected + Number(b.tax));
        map.set(key, cur);
      }
      const rows = [...map.values()].sort((a, b) => String(a.day).localeCompare(String(b.day)));
      return { title: 'GST Report', range, rows, columns: ['day', 'tax_percent', 'taxable_base', 'tax_collected'] };
    }
    case 'cancelled': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const [ordersAll, tables] = await Promise.all([ordersInRange(range), cachedList('tables')]);
      const tableById = new Map(tables.map((t) => [Number(t.id), t]));
      const rows = ordersAll
        .filter((o) => o.status === 'cancelled' && inRange(range, o.created_at))
        .sort((a, b) => Number(b.id) - Number(a.id))
        .map((o) => {
          const t = o.table_id != null ? tableById.get(Number(o.table_id)) : null;
          return {
            order_number: o.order_number, table_number: t ? t.table_number : null,
            cancelled_reason: o.cancelled_reason, total: o.total, created_at: o.created_at,
          };
        });
      return { title: 'Cancelled Orders Report', range, rows, columns: ['order_number', 'table_number', 'cancelled_reason', 'total', 'created_at'] };
    }
    case 'inventory': {
      const [ingredients, suppliers] = await Promise.all([cachedList('ingredients'), cachedList('suppliers')]);
      const supById = new Map(suppliers.map((s) => [Number(s.id), s]));
      const rows = [...ingredients]
        .sort((a, b) => String(a.name).localeCompare(String(b.name)))
        .map((i) => {
          const s = i.supplier_id != null ? supById.get(Number(i.supplier_id)) : null;
          return {
            name: i.name, unit: i.unit, quantity: i.quantity, min_quantity: i.min_quantity,
            cost_per_unit: i.cost_per_unit,
            stock_value: money(Number(i.quantity) * Number(i.cost_per_unit)),
            supplier: s ? s.name : '-',
          };
        });
      return { title: 'Inventory Report', range: { label: 'Current stock' }, rows, columns: ['name', 'unit', 'quantity', 'min_quantity', 'cost_per_unit', 'stock_value', 'supplier'] };
    }
    case 'staff': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const [users, ordersAll] = await Promise.all([cachedList('users'), ordersInRange(range)]);
      const rows = users
        .filter((u) => ['waiter', 'manager', 'cashier'].includes(u.role))
        .map((u) => {
          const mine = ordersAll.filter((o) => Number(o.waiter_id) === Number(u.id) && inRange(range, o.created_at));
          return {
            name: u.name, role: u.role, orders_handled: mine.length,
            revenue: money(mine.filter((o) => o.status === 'completed').reduce((s, o) => s + Number(o.total), 0)),
          };
        })
        .sort((a, b) => b.revenue - a.revenue);
      return { title: 'Staff Performance Report', range, rows, columns: ['name', 'role', 'orders_handled', 'revenue'] };
    }
    case 'daily':
    case 'weekly':
    case 'monthly':
    case 'yearly':
    default: {
      const range = periodRange(type === 'daily' ? 'daily' : type === 'weekly' ? 'weekly' : type === 'monthly' ? 'monthly' : 'yearly', req.query.from, req.query.to);
      const ordersAll = await ordersInRange(range);
      return {
        title: `${type[0].toUpperCase() + type.slice(1)} Sales Report`, range,
        rows: dailySeries(range, ordersAll), columns: ['day', 'orders', 'revenue', 'tax'],
      };
    }
  }
}

/** GET /api/reports/export?type=sales&format=xlsx|pdf */
router.get('/export', requireAuth, requireRole(...VIEW), ah(async (req, res) => {
  const { type = 'sales', format = 'xlsx' } = req.query;
  const report = await buildReport(type, req);
  const settings = await getSettings();
  await audit(req, 'report_export', `${type}.${format}`);

  if (format === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${type}-report.pdf"`);
    const doc = new PDFDocument({ size: 'A4', margin: 40, layout: 'landscape' });
    doc.pipe(res);
    doc.fillColor('#3b2314').fontSize(20).font('Helvetica-Bold').text(settings.cafe_name, { align: 'center' });
    doc.fontSize(13).fillColor('#000').text(report.title, { align: 'center' });
    doc.fontSize(9).fillColor('#666').text(`${report.range?.label || ''} · Generated ${new Date().toLocaleString('en-IN')}`, { align: 'center' });
    doc.moveDown(1.2);
    const rows = report.rows || report.series || [];
    const cols = report.columns || (rows[0] ? Object.keys(rows[0]) : []);
    const w = 760 / Math.max(1, cols.length);
    let y = doc.y;
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#3b2314');
    cols.forEach((c, i) => doc.text(String(c).toUpperCase(), 40 + i * w, y, { width: w - 6 }));
    y += 16;
    doc.moveTo(40, y - 4).lineTo(800, y - 4).strokeColor('#ccc').stroke();
    doc.font('Helvetica').fontSize(9).fillColor('#000');
    for (const r of rows.slice(0, 200)) {
      if (y > 540) { doc.addPage(); y = 40; }
      cols.forEach((c, i) => {
        const v = r[c];
        doc.text(typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(2)) : String(v ?? ''), 40 + i * w, y, { width: w - 6, ellipsis: true, truncate: true });
      });
      y += 15;
    }
    if (report.totals) {
      doc.moveDown(1);
      doc.font('Helvetica-Bold').text(`Totals → Orders: ${report.totals.orders ?? '-'}  |  Revenue: ₹${Number(report.totals.revenue ?? 0).toFixed(2)}  |  Tax: ₹${Number(report.totals.tax ?? 0).toFixed(2)}`, 40, doc.y + 6);
    }
    doc.end();
    return;
  }

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(report.title.slice(0, 31));
  ws.mergeCells('A1:D1');
  ws.getCell('A1').value = settings.cafe_name;
  ws.getCell('A1').font = { size: 16, bold: true, color: { argb: 'FF7C4A21' } };
  ws.mergeCells('A2:D2');
  ws.getCell('A2').value = `${report.title} — ${report.range?.label || ''} — generated ${new Date().toLocaleString('en-IN')}`;
  ws.getCell('A2').font = { size: 10, italic: true };
  const rows = report.rows || report.series || [];
  const cols = report.columns || (rows[0] ? Object.keys(rows[0]) : []);
  const headerRow = ws.addRow([]);
  cols.forEach((c, i) => {
    const cell = headerRow.getCell(i + 1);
    cell.value = String(c).replace(/_/g, ' ').toUpperCase();
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7C4A21' } };
  });
  for (const r of rows) ws.addRow(cols.map((c) => r[c]));
  if (report.totals) {
    ws.addRow([]);
    const t = ws.addRow(['TOTALS', report.totals.orders ?? '', report.totals.revenue ?? '', report.totals.tax ?? report.totals.tax_collected ?? '']);
    t.font = { bold: true };
  }
  cols.forEach((c, i) => { ws.getColumn(i + 1).width = Math.max(14, Math.min(32, String(c).length + 10)); });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${type}-report.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
}));

module.exports = router;
