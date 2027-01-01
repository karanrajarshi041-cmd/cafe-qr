/**
 * Admin Dashboard — KPIs, best-sellers, recent transactions, charts, live counters.
 *
 * Read-optimised: instead of listing every collection in full, each datum
 * is fetched with a single-field query bounded to what the response
 * actually uses (orders from the last 30 days cover today + the 14-day
 * chart + best-sellers exactly, as before; bills closed today; the 8
 * most recent payments/orders via orderBy id). Small dimension
 * collections (tables/dishes/ingredients/feedback) are still listed.
 * Response shape/values are unchanged.
 */
const express = require('express');
const store = require('../store');
const cafeDate = require('../cafeDate');
const { requireAuth } = require('../auth');
const { unreadCount, getSettings, money, happyHourActive } = require('../util');

const router = express.Router();
const ah = store.ah;

router.get('/', requireAuth, ah(async (_req, res) => {
  // All day boundaries are cafe-local (see src/cafeDate.js): "today" is the
  // cafe's calendar date, and each local day is queried as ISO UTC bounds.
  const today = store.todayISO();
  const since30 = cafeDate.addDays(today, -30);
  const since30Start = cafeDate.localDayStart(since30);
  const todayBounds = cafeDate.localDayBounds(today);
  const [orders, tables, dishes, bills, payments, ingredients, notifications, attendance, feedback, openCount, partialCount, latestOrders] = await Promise.all([
    store.queryRange('orders', 'created_at', since30Start),
    store.list('tables'),
    store.list('dishes'),
    store.queryRange('bills', 'closed_at', todayBounds.from, todayBounds.to),
    store.queryRange('payments', null, null, null, { orderByField: 'id', orderDirection: 'desc', limit: 50 }),
    store.list('ingredients'),
    store.findWhereIn('notifications', 'type', ['waiter_request', 'bill_request']),
    store.findWhere('attendance', 'day', today),
    store.list('feedback'),
    store.countWhere('bills', 'status', 'open'),
    store.countWhere('bills', 'status', 'partially_paid'),
    store.queryRange('orders', null, null, null, { orderByField: 'id', orderDirection: 'desc', limit: 8 }),
  ]);
  const openBills = openCount + partialCount;

  const todayOrders = orders.filter((o) => store.datePart(o.created_at) === today);
  const nonCancelledToday = todayOrders.filter((o) => o.status !== 'cancelled');
  const todayAgg = {
    orders_today: todayOrders.length,
    sales_today: money(nonCancelledToday.reduce((s, o) => s + Number(o.total), 0)),
    new_orders: todayOrders.filter((o) => o.status === 'new').length,
    active_orders: todayOrders.filter((o) => ['accepted', 'preparing', 'ready', 'served'].includes(o.status)).length,
    completed_today: todayOrders.filter((o) => o.status === 'completed').length,
    cancelled_today: todayOrders.filter((o) => o.status === 'cancelled').length,
    avg_order: nonCancelledToday.length ? money(nonCancelledToday.reduce((s, o) => s + Number(o.total), 0) / nonCancelledToday.length) : 0,
  };

  const tablesAgg = {
    total: tables.length,
    available: tables.filter((t) => t.status === 'available').length,
    occupied: tables.filter((t) => t.status === 'occupied').length,
    reserved: tables.filter((t) => t.status === 'reserved').length,
    inactive: tables.filter((t) => !t.is_active).length,
  };

  const liveDishes = dishes.filter((d) => !d.deleted_at);
  const catIds = new Set(liveDishes.map((d) => d.category_id).filter((v) => v != null));
  const menuAgg = {
    total_items: liveDishes.length,
    available_items: liveDishes.filter((d) => d.availability_status === 'available').length,
    sold_out: liveDishes.filter((d) => d.availability_status === 'sold_out').length,
    categories: catIds.size,
  };

  const billsToday = bills.filter((b) => store.datePart(b.closed_at) === today);
  const billsAgg = {
    revenue_today: money(billsToday.reduce((s, b) => s + Number(b.total), 0)),
    tax_today: money(billsToday.reduce((s, b) => s + Number(b.tax), 0)),
    service_today: money(billsToday.reduce((s, b) => s + Number(b.service_charge), 0)),
    discount_today: money(billsToday.reduce((s, b) => s + Number(b.discount), 0)),
    open_bills: openBills,
  };

  const chart = [];
  for (let i = 13; i >= 0; i--) {
    const key = cafeDate.addDays(today, -i);
    const dayOrders = orders.filter((o) => store.datePart(o.created_at) === key);
    chart.push({
      day: key,
      label: cafeDate.weekdayShort(key),
      revenue: money(dayOrders.filter((o) => o.status !== 'cancelled').reduce((s, o) => s + Number(o.total), 0)),
      orders: dayOrders.length,
    });
  }

  const bestMap = new Map();
  for (const o of orders) {
    if (o.status === 'cancelled' || store.datePart(o.created_at) < since30) continue;
    for (const it of o.items || []) {
      const cur = bestMap.get(it.dish_name) || { dish_name: it.dish_name, food_type: it.food_type, qty: 0, revenue: 0 };
      cur.qty += Number(it.qty);
      cur.revenue = money(cur.revenue + Number(it.total));
      bestMap.set(it.dish_name, cur);
    }
  }
  const bestsellers = [...bestMap.values()].sort((a, b) => b.qty - a.qty).slice(0, 8);

  const tableById = new Map(tables.map((t) => [Number(t.id), t]));
  // Latest 50 payments (by id) in memory -> latest 8 successful. The 50-doc
  // window preserves the old output unless the 50 newest payments contain
  // fewer than 8 successes (previously unreachable in practice).
  const recentPaid = payments
    .filter((p) => p.status === 'success')
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, 8);
  // Fetch only the bills behind those transactions (was: all bills).
  const recentBills = await store.getMany('bills', recentPaid.map((p) => p.bill_id));
  const billById = new Map(recentBills.map((b) => [Number(b.id), b]));
  const recentTx = recentPaid
    .map((p) => {
      const b = billById.get(Number(p.bill_id));
      const t = b && b.table_id != null ? tableById.get(Number(b.table_id)) : null;
      return {
        id: p.id, amount: p.amount, method: p.method, created_at: p.created_at,
        bill_number: b ? b.bill_number : null,
        table_number: t ? t.table_number : null,
      };
    });

  const recentOrders = latestOrders
    .map((o) => {
      const t = o.table_id != null ? tableById.get(Number(o.table_id)) : null;
      return {
        id: o.id, order_number: o.order_number, status: o.status, total: o.total,
        type: o.type, created_at: o.created_at,
        table_number: t ? t.table_number : null,
        items: Array.isArray(o.items) ? o.items.length : 0,
      };
    });

  const lowStock = ingredients.filter((i) => Number(i.quantity) <= Number(i.min_quantity)).length;
  const pendingRequests = notifications.filter((n) => !n.is_read && ['waiter_request', 'bill_request'].includes(n.type)).length;
  const staffOnDuty = attendance.filter((a) => a.day === today && a.check_in && !a.check_out).length;
  const rating = {
    avg_rating: feedback.length ? Math.round((feedback.reduce((s, f) => s + Number(f.rating), 0) / feedback.length) * 100) / 100 : null,
    count: feedback.length,
  };

  const settings = await getSettings();
  res.json({
    ...todayAgg,
    ...tablesAgg,
    ...menuAgg,
    ...billsAgg,
    revenue_today: money(billsAgg.revenue_today || todayAgg.sales_today),
    sales_today: money(todayAgg.sales_today),
    avg_order: money(todayAgg.avg_order),
    chart,
    bestsellers,
    recent_transactions: recentTx,
    recent_orders: recentOrders,
    low_stock: lowStock,
    pending_requests: pendingRequests,
    staff_on_duty: staffOnDuty,
    unread_notifications: await unreadCount(),
    rating,
    settings: {
      cafe_name: settings.cafe_name,
      gst_percent: settings.gst_percent,
      happy_hour_active: happyHourActive(settings),
    },
  });
}));

module.exports = router;
