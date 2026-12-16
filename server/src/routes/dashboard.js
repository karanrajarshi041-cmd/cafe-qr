/**
 * Admin Dashboard — KPIs, best-sellers, recent transactions, charts, live counters.
 */
const express = require('express');
const db = require('../db');
const { requireAuth } = require('../auth');
const { unreadCount, getSettings, money } = require('../util');

const router = express.Router();

router.get('/', requireAuth, (_req, res) => {
  const today = db.prepare(`
    SELECT
      COUNT(*) AS orders_today,
      COALESCE(SUM(CASE WHEN status != 'cancelled' THEN total ELSE 0 END), 0) AS sales_today,
      SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) AS new_orders,
      SUM(CASE WHEN status IN ('accepted','preparing','ready','served') THEN 1 ELSE 0 END) AS active_orders,
      SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_today,
      SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_today,
      COALESCE(AVG(CASE WHEN status != 'cancelled' THEN total END), 0) AS avg_order
    FROM orders WHERE date(created_at) = date('now')`).get();

  const tables = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN status = 'available' THEN 1 ELSE 0 END) AS available,
      SUM(CASE WHEN status = 'occupied' THEN 1 ELSE 0 END) AS occupied,
      SUM(CASE WHEN status = 'reserved' THEN 1 ELSE 0 END) AS reserved,
      SUM(CASE WHEN is_active = 0 THEN 1 ELSE 0 END) AS inactive
    FROM tables`).get();

  const menu = db.prepare(`
    SELECT COUNT(*) AS total_items,
      SUM(CASE WHEN availability_status = 'available' THEN 1 ELSE 0 END) AS available_items,
      SUM(CASE WHEN availability_status = 'sold_out' THEN 1 ELSE 0 END) AS sold_out,
      COUNT(DISTINCT category_id) AS categories
    FROM dishes WHERE deleted_at IS NULL`).get();

  const bills = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN date(closed_at) = date('now') THEN total END), 0) AS revenue_today,
      COALESCE(SUM(CASE WHEN date(closed_at) = date('now') THEN tax END), 0) AS tax_today,
      COALESCE(SUM(CASE WHEN date(closed_at) = date('now') THEN service_charge END), 0) AS service_today,
      COALESCE(SUM(CASE WHEN date(closed_at) = date('now') THEN discount END), 0) AS discount_today,
      SUM(CASE WHEN status IN ('open','partially_paid') THEN 1 ELSE 0 END) AS open_bills
    FROM bills`).get();

  const revenue14 = db.prepare(`
    SELECT date(created_at) AS day,
      COALESCE(SUM(CASE WHEN status != 'cancelled' THEN total END), 0) AS revenue,
      COUNT(*) AS orders
    FROM orders WHERE date(created_at) >= date('now', '-13 days')
    GROUP BY day ORDER BY day`).all();
  // fill missing days
  const chart = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const found = revenue14.find(r => r.day === key);
    chart.push({ day: key, label: d.toLocaleDateString('en-IN', { weekday: 'short' }), revenue: found ? found.revenue : 0, orders: found ? found.orders : 0 });
  }

  const bestsellers = db.prepare(`
    SELECT oi.dish_name, oi.food_type, SUM(oi.qty) AS qty, SUM(oi.total) AS revenue
    FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE date(o.created_at) >= date('now', '-30 days') AND o.status != 'cancelled'
    GROUP BY oi.dish_name ORDER BY qty DESC LIMIT 8`).all();

  const recentTx = db.prepare(`
    SELECT p.id, p.amount, p.method, p.created_at, b.bill_number, t.table_number
    FROM payments p JOIN bills b ON b.id = p.bill_id LEFT JOIN tables t ON t.id = b.table_id
    WHERE p.status = 'success' ORDER BY p.id DESC LIMIT 8`).all();

  const recentOrders = db.prepare(`
    SELECT o.id, o.order_number, o.status, o.total, o.type, o.created_at, t.table_number,
      (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS items
    FROM orders o LEFT JOIN tables t ON t.id = o.table_id
    ORDER BY o.id DESC LIMIT 8`).all();

  const lowStock = db.prepare('SELECT COUNT(*) c FROM ingredients WHERE quantity <= min_quantity').get().c;
  const pendingRequests = db.prepare(`
    SELECT COUNT(*) c FROM notifications WHERE is_read = 0 AND type IN ('waiter_request','bill_request')`).get().c;
  const staffOnDuty = db.prepare(`
    SELECT COUNT(*) c FROM attendance WHERE day = date('now') AND check_in IS NOT NULL AND check_out IS NULL`).get().c;
  const feedback = db.prepare('SELECT ROUND(AVG(rating),2) AS avg_rating, COUNT(*) AS count FROM feedback').get();

  res.json({
    ...today,
    ...tables,
    ...menu,
    ...bills,
    revenue_today: money(bills.revenue_today || today.sales_today),
    sales_today: money(today.sales_today),
    avg_order: money(today.avg_order),
    chart,
    bestsellers,
    recent_transactions: recentTx,
    recent_orders: recentOrders,
    low_stock: lowStock,
    pending_requests: pendingRequests,
    staff_on_duty: staffOnDuty,
    unread_notifications: unreadCount(),
    rating: feedback,
    settings: {
      cafe_name: getSettings().cafe_name,
      gst_percent: getSettings().gst_percent,
      happy_hour_active: false,
    },
  });
});

module.exports = router;
