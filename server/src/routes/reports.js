/**
 * Reports & Analytics — daily/weekly/monthly/yearly sales, category & item-wise
 * sales, payment methods, GST, discounts, cancellations, inventory, staff
 * performance, plus Excel (.xlsx) and PDF export.
 */
const express = require('express');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const db = require('../db');
const { requireAuth, requireRole, audit } = require('../auth');
const { getSettings, money } = require('../util');

const router = express.Router();
const VIEW = ['owner', 'manager', 'cashier'];

function periodRange(period, from, to) {
  const now = new Date();
  const iso = d => d.toISOString().slice(0, 10);
  switch (period) {
    case 'daily': return { from: iso(now), to: iso(now), label: 'Today' };
    case 'weekly': { const s = new Date(now); s.setDate(now.getDate() - 6); return { from: iso(s), to: iso(now), label: 'Last 7 days' }; }
    case 'monthly': { const s = new Date(now); s.setDate(now.getDate() - 29); return { from: iso(s), to: iso(now), label: 'Last 30 days' }; }
    case 'yearly': { const s = new Date(now); s.setFullYear(now.getFullYear() - 1); s.setDate(s.getDate() + 1); return { from: iso(s), to: iso(now), label: 'Last 12 months' }; }
    case 'custom': return { from: from || iso(now), to: to || iso(now), label: `${from} → ${to}` };
    default: return { from: iso(now), to: iso(now), label: 'Today' };
  }
}

/** Base WHERE over completed revenue orders (cancelled excluded by default). */
function rangeWhere(range, { includeCancelled = false } = {}) {
  const where = ['date(o.created_at) >= date(?)', 'date(o.created_at) <= date(?)'];
  const params = [range.from, range.to];
  if (!includeCancelled) where.push("o.status != 'cancelled'");
  return { where, params };
}

/** GET /api/reports/sales?period=daily|weekly|monthly|yearly|custom — headline KPIs + time series. */
router.get('/sales', requireAuth, requireRole(...VIEW), (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const { where, params } = rangeWhere(range);
  const granularity = ['yearly'].includes(req.query.period) ? "strftime('%Y-%m', o.created_at)"
    : (range.from === range.to ? "strftime('%H', o.created_at)" : 'date(o.created_at)');
  const totals = db.prepare(`
    SELECT COUNT(*) AS orders,
      COALESCE(SUM(o.total), 0) AS revenue,
      COALESCE(SUM(o.subtotal), 0) AS subtotal,
      COALESCE(SUM(o.discount), 0) AS discount,
      COALESCE(SUM(o.tax), 0) AS tax,
      COALESCE(SUM(o.service_charge), 0) AS service_charge,
      COALESCE(AVG(o.total), 0) AS avg_order
    FROM orders o WHERE ${where.join(' AND ')}`).get(...params);
  const series = db.prepare(`
    SELECT ${granularity} AS bucket, COUNT(*) AS orders, COALESCE(SUM(o.total), 0) AS revenue
    FROM orders o WHERE ${where.join(' AND ')} GROUP BY bucket ORDER BY bucket`).all(...params);
  const byStatus = db.prepare(`
    SELECT status, COUNT(*) c FROM orders o WHERE date(o.created_at) >= date(?) AND date(o.created_at) <= date(?)
    GROUP BY status`).all(range.from, range.to);
  const payments = db.prepare(`
    SELECT p.method, COUNT(*) count, COALESCE(SUM(p.amount),0) total
    FROM payments p JOIN bills b ON b.id = p.bill_id
    WHERE p.status = 'success' AND date(p.created_at) >= date(?) AND date(p.created_at) <= date(?)
    GROUP BY p.method`).all(range.from, range.to);
  const top = db.prepare(`
    SELECT oi.dish_name, oi.food_type, SUM(oi.qty) qty, SUM(oi.total) revenue, COUNT(DISTINCT oi.order_id) orders
    FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE ${where.join(' AND ')} GROUP BY oi.dish_name ORDER BY qty DESC LIMIT 10`).all(...params);
  const today = db.prepare(`
    SELECT COUNT(*) orders, COALESCE(SUM(total),0) revenue FROM orders
    WHERE date(created_at) = date('now') AND status != 'cancelled'`).get();
  res.json({ period: req.query.period || 'daily', range, totals, series, by_status: byStatus, payments, top_items: top, today });
});

/** GET /api/reports/items — item-wise sales. */
router.get('/items', requireAuth, requireRole(...VIEW), (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const { where, params } = rangeWhere(range);
  const rows = db.prepare(`
    SELECT oi.dish_id, oi.dish_name, oi.food_type,
      SUM(oi.qty) AS quantity, SUM(oi.total) AS revenue,
      COUNT(DISTINCT oi.order_id) AS orders,
      c.name AS category
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    LEFT JOIN dishes d ON d.id = oi.dish_id
    LEFT JOIN categories c ON c.id = d.category_id
    WHERE ${where.join(' AND ')}
    GROUP BY oi.dish_name ORDER BY revenue DESC`).all(...params);
  res.json({ range, rows });
});

/** GET /api/reports/categories — category-wise sales. */
router.get('/categories', requireAuth, requireRole(...VIEW), (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const { where, params } = rangeWhere(range);
  const rows = db.prepare(`
    SELECT COALESCE(c.name, 'Uncategorised') AS category,
      SUM(oi.qty) AS quantity, SUM(oi.total) AS revenue
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    LEFT JOIN dishes d ON d.id = oi.dish_id
    LEFT JOIN categories c ON c.id = d.category_id
    WHERE ${where.join(' AND ')}
    GROUP BY category ORDER BY revenue DESC`).all(...params);
  res.json({ range, rows });
});

/** GET /api/reports/payments — payment-method breakdown. */
router.get('/payments', requireAuth, requireRole(...VIEW), (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const rows = db.prepare(`
    SELECT p.method, COUNT(*) AS transactions, COALESCE(SUM(p.amount),0) AS total
    FROM payments p JOIN bills b ON b.id = p.bill_id
    WHERE p.status = 'success' AND date(p.created_at) >= date(?) AND date(p.created_at) <= date(?)
    GROUP BY p.method ORDER BY total DESC`).all(range.from, range.to);
  const refunds = db.prepare(`
    SELECT COUNT(*) count, COALESCE(SUM(r.amount),0) total FROM refunds r
    WHERE date(r.created_at) >= date(?) AND date(r.created_at) <= date(?)`).get(range.from, range.to);
  res.json({ range, rows, refunds });
});

/** GET /api/reports/gst — GST collected (tax report). */
router.get('/gst', requireAuth, requireRole(...VIEW, 'cashier'), (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const rows = db.prepare(`
    SELECT date(b.created_at) AS day,
      b.tax_percent,
      COALESCE(SUM(b.subtotal),0) taxable_base,
      COALESCE(SUM(b.tax),0) tax_collected,
      COALESCE(SUM(b.service_charge),0) service_collected,
      COALESCE(SUM(b.total),0) gross
    FROM bills b
    WHERE b.status != 'void' AND date(b.created_at) >= date(?) AND date(b.created_at) <= date(?)
    GROUP BY day, b.tax_percent ORDER BY day`).all(range.from, range.to);
  const totals = rows.reduce((a, r) => ({
    taxable_base: money(a.taxable_base + r.taxable_base),
    tax_collected: money(a.tax_collected + r.tax_collected),
    service_collected: money(a.service_collected + r.service_collected),
    gross: money(a.gross + r.gross),
  }), { taxable_base: 0, tax_collected: 0, service_collected: 0, gross: 0 });
  res.json({ range, rows, totals, gst_percent: getSettings().gst_percent });
});

/** GET /api/reports/discounts — discount/coupon leakage. */
router.get('/discounts', requireAuth, requireRole(...VIEW), (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const orders = db.prepare(`
    SELECT COUNT(*) AS orders_with_discount, COALESCE(SUM(discount),0) AS happy_hour_discount
    FROM orders o WHERE discount > 0 AND date(o.created_at) >= date(?) AND date(o.created_at) <= date(?)`)
    .get(range.from, range.to);
  const coupons = db.prepare(`
    SELECT b.discount_code, COUNT(*) uses, COALESCE(SUM(b.discount),0) AS total_discount
    FROM bills b WHERE b.discount_code IS NOT NULL AND b.status = 'paid'
      AND date(b.created_at) >= date(?) AND date(b.created_at) <= date(?)
    GROUP BY b.discount_code ORDER BY total_discount DESC`).all(range.from, range.to);
  res.json({ range, ...orders, coupons });
});

/** GET /api/reports/cancelled — cancelled order reports. */
router.get('/cancelled', requireAuth, requireRole(...VIEW), (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const rows = db.prepare(`
    SELECT o.id, o.order_number, o.cancelled_reason, o.total, o.created_at,
      t.table_number, u.name AS cancelled_by_name
    FROM orders o LEFT JOIN tables t ON t.id = o.table_id
    LEFT JOIN activity_logs a ON a.action = 'order_status' AND a.details LIKE '%' || o.order_number || '%'
    LEFT JOIN users u ON u.id = a.user_id
    WHERE o.status = 'cancelled' AND date(o.created_at) >= date(?) AND date(o.created_at) <= date(?)
    GROUP BY o.id ORDER BY o.id DESC`).all(range.from, range.to);
  const lost = money(rows.reduce((s, r) => s + Number(r.total), 0));
  res.json({ range, rows, count: rows.length, lost_revenue: lost });
});

/** GET /api/reports/inventory — stock value, low stock, purchases. */
router.get('/inventory', requireAuth, requireRole(...VIEW, 'kitchen'), (_req, res) => {
  const stock = db.prepare(`
    SELECT i.*, s.name AS supplier_name, (i.quantity * i.cost_per_unit) AS stock_value,
      CASE WHEN i.quantity <= i.min_quantity THEN 1 ELSE 0 END AS is_low
    FROM ingredients i LEFT JOIN suppliers s ON s.id = i.supplier_id ORDER BY is_low DESC, i.name`).all();
  const stock_value = money(stock.reduce((s, i) => s + Number(i.stock_value), 0));
  const low = stock.filter(i => i.is_low);
  const usage = db.prepare(`
    SELECT i.name, i.unit, SUM(ABS(m.change)) AS used
    FROM stock_movements m JOIN ingredients i ON i.id = m.ingredient_id
    WHERE m.type = 'usage' AND date(m.created_at) >= date(date('now', '-30 days'))
    GROUP BY i.id ORDER BY used DESC LIMIT 15`).all();
  const purchases = db.prepare(`
    SELECT COALESCE(SUM(total),0) AS spend_30d FROM purchases
    WHERE date(purchased_at) >= date(date('now', '-30 days'))`).get();
  res.json({ stock, stock_value, low_stock: low, usage, purchases_30d: purchases.spend_30d });
});

/** GET /api/reports/staff — staff performance report. */
router.get('/staff', requireAuth, requireRole(...VIEW), (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const rows = db.prepare(`
    SELECT u.id, u.name, u.role,
      COUNT(o.id) AS orders_handled,
      SUM(CASE WHEN o.status = 'completed' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN o.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
      COALESCE(SUM(CASE WHEN o.status = 'completed' THEN o.total ELSE 0 END), 0) AS revenue
    FROM users u LEFT JOIN orders o ON o.waiter_id = u.id
      AND date(o.created_at) >= date(?) AND date(o.created_at) <= date(?)
    WHERE u.role IN ('waiter','manager','cashier') AND u.is_active = 1
    GROUP BY u.id ORDER BY revenue DESC`).all(range.from, range.to);
  const attendance = db.prepare(`
    SELECT u.name, a.day, a.check_in, a.check_out FROM attendance a JOIN users u ON u.id = a.user_id
    WHERE a.day >= date(?) AND a.day <= date(?) ORDER BY a.day DESC, u.name`).all(range.from, range.to);
  res.json({ range, rows, attendance });
});

/** GET /api/reports/feedback — ratings report. */
router.get('/feedback', requireAuth, requireRole(...VIEW), (req, res) => {
  const range = periodRange(req.query.period, req.query.from, req.query.to);
  const summary = db.prepare(`
    SELECT COUNT(*) count, ROUND(AVG(rating),2) avg_rating,
      SUM(CASE WHEN rating >= 4 THEN 1 ELSE 0 END) positive,
      SUM(CASE WHEN rating <= 2 THEN 1 ELSE 0 END) negative
    FROM feedback WHERE date(created_at) >= date(?) AND date(created_at) <= date(?)`).get(range.from, range.to);
  const dist = db.prepare(`
    SELECT rating, COUNT(*) count FROM feedback
    WHERE date(created_at) >= date(?) AND date(created_at) <= date(?) GROUP BY rating ORDER BY rating`).all(range.from, range.to);
  res.json({ range, summary, distribution: dist });
});

/* ------------------------------- Exports ------------------------------- */

/** Build rows for any report type (shared by JSON, Excel and PDF). */
async function buildReport(type, req) {
  switch (type) {
    case 'sales': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const { where, params } = rangeWhere(range);
      const totals = db.prepare(`SELECT COUNT(*) orders, COALESCE(SUM(o.total),0) revenue, COALESCE(SUM(o.tax),0) tax, COALESCE(AVG(o.total),0) avg_order FROM orders o WHERE ${where.join(' AND ')}`).get(...params);
      const rows = db.prepare(`SELECT date(o.created_at) day, COUNT(*) orders, COALESCE(SUM(o.total),0) revenue, COALESCE(SUM(o.tax),0) tax FROM orders o WHERE ${where.join(' AND ')} GROUP BY day ORDER BY day`).all(...params);
      return { title: 'Sales Report', range, totals, rows, columns: ['day', 'orders', 'revenue', 'tax'] };
    }
    case 'items': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const { where, params } = rangeWhere(range);
      const rows = db.prepare(`SELECT oi.dish_name AS item, SUM(oi.qty) quantity, SUM(oi.total) revenue FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE ${where.join(' AND ')} GROUP BY oi.dish_name ORDER BY revenue DESC`).all(...params);
      return { title: 'Item-wise Sales Report', range, rows, columns: ['item', 'quantity', 'revenue'] };
    }
    case 'categories': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const { where, params } = rangeWhere(range);
      const rows = db.prepare(`SELECT COALESCE(c.name,'Uncategorised') category, SUM(oi.qty) quantity, SUM(oi.total) revenue FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN dishes d ON d.id = oi.dish_id LEFT JOIN categories c ON c.id = d.category_id WHERE ${where.join(' AND ')} GROUP BY category ORDER BY revenue DESC`).all(...params);
      return { title: 'Category-wise Sales Report', range, rows, columns: ['category', 'quantity', 'revenue'] };
    }
    case 'payments': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const rows = db.prepare(`SELECT p.method, COUNT(*) transactions, COALESCE(SUM(p.amount),0) total FROM payments p JOIN bills b ON b.id = p.bill_id WHERE p.status = 'success' AND date(p.created_at) >= date(?) AND date(p.created_at) <= date(?) GROUP BY p.method ORDER BY total DESC`).all(range.from, range.to);
      return { title: 'Payment Method Report', range, rows, columns: ['method', 'transactions', 'total'] };
    }
    case 'gst': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const rows = db.prepare(`SELECT date(b.created_at) day, b.tax_percent, SUM(b.subtotal) taxable_base, SUM(b.tax) tax_collected FROM bills b WHERE b.status != 'void' AND date(b.created_at) >= date(?) AND date(b.created_at) <= date(?) GROUP BY day ORDER BY day`).all(range.from, range.to);
      return { title: 'GST Report', range, rows, columns: ['day', 'tax_percent', 'taxable_base', 'tax_collected'] };
    }
    case 'cancelled': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const rows = db.prepare(`SELECT o.order_number, t.table_number, o.cancelled_reason, o.total, o.created_at FROM orders o LEFT JOIN tables t ON t.id = o.table_id WHERE o.status = 'cancelled' AND date(o.created_at) >= date(?) AND date(o.created_at) <= date(?) ORDER BY o.id DESC`).all(range.from, range.to);
      return { title: 'Cancelled Orders Report', range, rows, columns: ['order_number', 'table_number', 'cancelled_reason', 'total', 'created_at'] };
    }
    case 'inventory': {
      const rows = db.prepare(`SELECT i.name, i.unit, i.quantity, i.min_quantity, i.cost_per_unit, (i.quantity * i.cost_per_unit) stock_value, COALESCE(s.name,'-') supplier FROM ingredients i LEFT JOIN suppliers s ON s.id = i.supplier_id ORDER BY i.name`).all();
      return { title: 'Inventory Report', range: { label: 'Current stock' }, rows, columns: ['name', 'unit', 'quantity', 'min_quantity', 'cost_per_unit', 'stock_value', 'supplier'] };
    }
    case 'staff': {
      const range = periodRange(req.query.period, req.query.from, req.query.to);
      const rows = db.prepare(`SELECT u.name, u.role, COUNT(o.id) orders_handled, COALESCE(SUM(CASE WHEN o.status='completed' THEN o.total END),0) revenue FROM users u LEFT JOIN orders o ON o.waiter_id = u.id AND date(o.created_at) >= date(?) AND date(o.created_at) <= date(?) WHERE u.role IN ('waiter','manager','cashier') GROUP BY u.id ORDER BY revenue DESC`).all(range.from, range.to);
      return { title: 'Staff Performance Report', range, rows, columns: ['name', 'role', 'orders_handled', 'revenue'] };
    }
    case 'daily':
    case 'weekly':
    case 'monthly':
    case 'yearly':
    default: {
      const range = periodRange(type === 'daily' ? 'daily' : type === 'weekly' ? 'weekly' : type === 'monthly' ? 'monthly' : 'yearly', req.query.from, req.query.to);
      const { where, params } = rangeWhere(range);
      const rows = db.prepare(`SELECT date(o.created_at) day, COUNT(*) orders, COALESCE(SUM(o.total),0) revenue, COALESCE(SUM(o.tax),0) tax FROM orders o WHERE ${where.join(' AND ')} GROUP BY day ORDER BY day`).all(...params);
      return { title: `${type[0].toUpperCase() + type.slice(1)} Sales Report`, range, rows, columns: ['day', 'orders', 'revenue', 'tax'] };
    }
  }
}

/** GET /api/reports/export?type=sales&format=xlsx|pdf */
router.get('/export', requireAuth, requireRole(...VIEW), async (req, res) => {
  const { type = 'sales', format = 'xlsx' } = req.query;
  const report = await buildReport(type, req);
  const settings = getSettings();
  audit(req, 'report_export', `${type}.${format}`);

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

  // Excel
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
  for (const r of rows) ws.addRow(cols.map(c => r[c]));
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
});

module.exports = router;
