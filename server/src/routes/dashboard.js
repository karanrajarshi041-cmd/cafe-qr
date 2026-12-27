/**
 * Admin Dashboard — KPIs, best-sellers, recent transactions, charts, live counters.
 * Aggregated in memory from Firestore collections (cafe-scale data volumes).
 */
const express = require('express');
const store = require('../store');
const { requireAuth } = require('../auth');
const { unreadCount, getSettings, money } = require('../util');

const router = express.Router();
const ah = store.ah;

router.get('/', requireAuth, ah(async (_req, res) => {
  const today = store.todayISO();
  const [orders, tables, dishes, bills, payments, ingredients, notifications, attendance, feedback] = await Promise.all([
    store.list('orders'), store.list('tables'), store.list('dishes'), store.list('bills'),
    store.list('payments'), store.list('ingredients'), store.list('notifications'),
    store.list('attendance'), store.list('feedback'),
  ]);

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
    open_bills: bills.filter((b) => ['open', 'partially_paid'].includes(b.status)).length,
  };

  const chart = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const dayOrders = orders.filter((o) => store.datePart(o.created_at) === key);
    chart.push({
      day: key,
      label: d.toLocaleDateString('en-IN', { weekday: 'short' }),
      revenue: money(dayOrders.filter((o) => o.status !== 'cancelled').reduce((s, o) => s + Number(o.total), 0)),
      orders: dayOrders.length,
    });
  }

  const since30 = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString().slice(0, 10);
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

  const billById = new Map(bills.map((b) => [Number(b.id), b]));
  const tableById = new Map(tables.map((t) => [Number(t.id), t]));
  const recentTx = payments
    .filter((p) => p.status === 'success')
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, 8)
    .map((p) => {
      const b = billById.get(Number(p.bill_id));
      const t = b && b.table_id != null ? tableById.get(Number(b.table_id)) : null;
      return {
        id: p.id, amount: p.amount, method: p.method, created_at: p.created_at,
        bill_number: b ? b.bill_number : null,
        table_number: t ? t.table_number : null,
      };
    });

  const recentOrders = [...orders]
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, 8)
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
      happy_hour_active: false,
    },
  });
}));

module.exports = router;
