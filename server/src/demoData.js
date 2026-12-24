/**
 * Demo data generator — shared by `npm run seed` (first install) and the
 * "Reset demo data" admin action (POST /api/system/reset-demo).
 *
 * Generates: customer profiles, 30 days of historical orders + paid bills /
 * payments, today's completed orders, live table sessions (new / preparing /
 * ready / open-bill), feedback, notifications and document counters.
 *
 * The menu, tables, staff and settings are READ from the database and left
 * untouched, so resetting keeps the cafe's real configuration intact.
 */
const db = require('./db');

const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (arr) => arr[rand(0, arr.length - 1)];
const money = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const iso = (d) => d.toISOString();

const CUSTOMERS = [
  ['Rahul Sharma', '9830011111', 'rahul@example.com', 240],
  ['Priya Verma', '9830022222', 'priya@example.com', 165],
  ['Amit Ghosh', '9830033333', null, 90],
  ['Sneha Roy', '9830044444', 'sneha@example.com', 310],
  ['Arjun Patel', '9830055555', null, 45],
  ['Neha Singh', '9830066666', 'neha@example.com', 120],
];

const METHODS = ['cash', 'upi', 'upi', 'upi', 'cash', 'cash', 'card', 'online'];

/**
 * Generate the demo dataset.
 * @param {Object} ctx
 * @param {Array<{id:number,name:string,food_type:string,price:number,discount_price:number,image:string,category:string}>} ctx.dishes
 * @param {Array<{id:number,table_number:string}>} ctx.tables
 * @param {number[]} [ctx.waiters]  staff user ids allowed to serve orders
 * @param {boolean} [ctx.includeReservations=true]
 * @returns {Object} summary counts
 */
function generateDemoData({ dishes, tables, waiters = [], includeReservations = true } = {}) {
  if (!Array.isArray(dishes) || !dishes.length) throw new Error('Demo data needs at least one dish');
  if (!Array.isArray(tables) || !tables.length) throw new Error('Demo data needs at least one table');

  for (const d of dishes) d.disc = d.discount_price != null ? d.discount_price : d.price;
  const dishByName = Object.fromEntries(dishes.map(d => [d.name, d]));
  const dish = (n) => dishByName[n];
  const tableByNo = (no) => tables.find(t => String(t.table_number) === String(no));
  const waiterIds = waiters.length ? waiters : [null];
  // Dishes that are safe to demo with; items in a "Special Items" category are
  // picked less often (they are usually premium-priced), but never to exclusion.
  const regular = dishes.filter(x => x.category !== 'Special Items');
  const demoDishes = regular.length ? dishes.filter(x => x.category === 'Special Items') : [];
  const pickDish = () => (regular.length && !(demoDishes.length && Math.random() < 0.3)) ? pick(regular) : pick(demoDishes.length ? demoDishes : dishes);
  // A named dish from the stock demo menu, otherwise any dish from the real menu.
  const namedDish = (n) => dish(n) || pickDish();

  /* -------------------------------- Customers ------------------------------- */
  const customerIds = [];
  const customerName = {};
  for (const [name, phone, email, pts] of CUSTOMERS) {
    const id = db.prepare('INSERT INTO customers (name, phone, email, loyalty_points, total_orders, total_spent) VALUES (?, ?, ?, ?, ?, ?)')
      .run(name, phone, email, pts, rand(2, 12), money(rand(800, 9000))).lastInsertRowid;
    customerIds.push(id);
    customerName[id] = name;
  }

  /* ------------------------- Historical orders (30 days) ------------------------ */
  let orderSeq = 0, billSeq = 0;
  const nextOrderNo = () => `ORD-${String(++orderSeq).padStart(4, '0')}`;
  const nextBillNo = () => `INV-${String(++billSeq).padStart(4, '0')}`;
  let firstBill = null;

  function createOrder({ tableId, sessionId, dishList, when, status = 'completed', customerId, waiterId, notes, type = 'dine_in' }) {
    let subtotal = 0;
    const items = dishList.map(({ d, qty }) => {
      const unit = Number.isFinite(Number(d.disc)) ? Number(d.disc) : 0;
      const total = money(unit * qty);
      subtotal = money(subtotal + total);
      return { d, qty, unit, total };
    });
    const happy = Math.random() < 0.15;
    const discount = happy ? money(subtotal * 0.1) : 0;
    const taxable = money(subtotal - discount);
    const tax = money(taxable * 0.05);
    const service = money(taxable * 0.05);
    const raw = money(taxable + tax + service);
    const total = Math.round(raw);
    const roundOff = money(total - raw);
    const orderNumber = nextOrderNo();
    const info = db.prepare(`
      INSERT INTO orders (order_number, table_id, session_id, type, status, customer_id, customer_name,
        waiter_id, subtotal, discount, tax, service_charge, total, happy_hour_applied, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(orderNumber, tableId, sessionId, type, status, customerId || null,
        customerId ? customerName[customerId] || null : null,
        waiterId || null, subtotal, discount, tax, service, total, happy ? 1 : 0,
        notes || null, iso(when), iso(when));
    const orderId = info.lastInsertRowid;
    const ins = db.prepare(`
      INSERT INTO order_items (order_id, dish_id, dish_name, dish_image, food_type, unit_price, qty, total, notes, addons, size)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', NULL)`);
    for (const it of items) {
      ins.run(orderId, it.d.id, it.d.name, it.d.image || null, it.d.food_type, it.unit, it.qty, it.total);
    }
    return { id: orderId, orderNumber, subtotal, discount, tax, service, total, roundOff, when, tableId, customerId, waiterId, status };
  }

  function createPaidBill(orderList, when, { method } = {}) {
    const billNumber = nextBillNo();
    const subtotal = money(orderList.reduce((s, o) => s + o.subtotal, 0));
    const discount = money(orderList.reduce((s, o) => s + o.discount, 0));
    const taxable = money(subtotal - discount);
    const tax = money(taxable * 0.05);
    const service = money(taxable * 0.05);
    const raw = money(taxable + tax + service);
    const total = Math.round(raw);
    const roundOff = money(total - raw);
    const info = db.prepare(`INSERT INTO bills (bill_number, table_id, session_id, status, subtotal, discount, tax_percent, tax,
      service_charge, round_off, total, paid, due, created_at, updated_at, closed_at)
      VALUES (?, ?, NULL, 'paid', ?, ?, 5, ?, ?, ?, ?, ?, 0, ?, ?, ?)`)
      .run(billNumber, orderList[0].tableId, subtotal, discount, tax, service, roundOff, total, total, iso(when), iso(when), iso(when));
    const billId = info.lastInsertRowid;
    for (const o of orderList) {
      db.prepare('INSERT INTO bill_orders (bill_id, order_id) VALUES (?, ?)').run(billId, o.id);
      db.prepare("UPDATE orders SET status = 'completed' WHERE id = ?").run(o.id);
    }
    const m = method || pick(METHODS);
    db.prepare("INSERT INTO payments (bill_id, amount, method, status, reference, created_at) VALUES (?, ?, ?, 'success', ?, ?)")
      .run(billId, total, m, m === 'upi' ? `UPI${Date.now().toString().slice(-8)}` : m === 'card' ? `CARD****${rand(1000, 9999)}` : null, iso(when));
    if (!firstBill) firstBill = { number: billNumber, total };
    return billId;
  }

  const daysBack = 30;
  for (let d = daysBack; d >= 1; d--) {
    const day = new Date(); day.setDate(day.getDate() - d);
    const weekend = [0, 6].includes(day.getDay());
    const nOrders = weekend ? rand(7, 13) : rand(3, 8);
    for (let i = 0; i < nOrders; i++) {
      const when = new Date(day);
      when.setHours(rand(9, 21), rand(0, 59), 0, 0);
      const tableId = pick(tables).id;
      const nDishes = rand(1, 4);
      const dishList = [];
      for (let k = 0; k < nDishes; k++) {
        const dd = pickDish();
        if (!dishList.find(x => x.d.id === dd.id)) dishList.push({ d: dd, qty: rand(1, 3) });
      }
      const useCustomer = Math.random() < 0.5;
      const order = createOrder({
        tableId, sessionId: null, dishList, when, status: 'completed',
        customerId: useCustomer ? pick(customerIds) : null,
        waiterId: pick(waiterIds),
        type: Math.random() < 0.12 ? (Math.random() < 0.5 ? 'takeaway' : 'delivery') : 'dine_in',
      });
      createPaidBill([order], new Date(when.getTime() + rand(25, 70) * 60000), {});
    }
  }

  /* ------------------------------ Today's live data ---------------------------- */
  const nowDate = new Date();
  function todayAt(h, m) { const d = new Date(); d.setHours(h, m, rand(0, 50), 0); return d; }

  // A few completed orders earlier today
  {
    const startH = Math.max(0, nowDate.getHours() - 7);
    const endH = Math.max(startH + 1, nowDate.getHours());
    for (let i = 0; i < 6; i++) {
      const when = todayAt(rand(startH, endH), rand(0, 59));
      if (when > nowDate) continue;
      const tableId = pick(tables).id;
      const dishList = [];
      for (let k = 0; k < rand(1, 3); k++) {
        const dd = pickDish();
        if (!dishList.find(x => x.d.id === dd.id)) dishList.push({ d: dd, qty: rand(1, 2) });
      }
      const order = createOrder({
        tableId, sessionId: null, dishList, when, status: 'completed',
        customerId: Math.random() < 0.6 ? pick(customerIds) : null, waiterId: pick(waiterIds),
      });
      createPaidBill([order], new Date(when.getTime() + rand(20, 50) * 60000), {});
    }
  }

  // Live occupied sessions
  function openSession(tableId) {
    const id = db.prepare("INSERT INTO table_sessions (table_id) VALUES (?)").run(tableId).lastInsertRowid;
    db.prepare("UPDATE tables SET status = 'occupied' WHERE id = ?").run(tableId);
    return id;
  }

  // Spread the live sessions over distinct tables: the familiar T2 / T3 / T5 / T7
  // when they exist, otherwise whatever tables the cafe actually has.
  const usedTables = new Set();
  function liveTable(no, fallbackIndex) {
    let t = tableByNo(no) || tables[fallbackIndex];
    if (!t || usedTables.has(t.id)) t = tables.find(x => !usedTables.has(x.id)) || null;
    if (t) usedTables.add(t.id);
    return t;
  }

  // Table T3 — brand new order (status: new) → shows up on KDS immediately
  const t3 = liveTable('T3', 2);
  if (t3) {
    const s3 = openSession(t3.id);
    const oNew = createOrder({
      tableId: t3.id, sessionId: s3, when: new Date(nowDate.getTime() - 2 * 60000), status: 'new',
      dishList: [{ d: namedDish('Margherita Pizza'), qty: 1 }, { d: namedDish('Cappuccino'), qty: 2 }],
      notes: 'Please serve fast, table is in a hurry.',
    });
    db.prepare('UPDATE orders SET customer_name = ?, customer_phone = ? WHERE id = ?').run('Walk-in Guest', '9830077777', oNew.id);
  }

  // Table T5 — preparing
  const t5 = liveTable('T5', 4);
  if (t5) {
    const s5 = openSession(t5.id);
    createOrder({
      tableId: t5.id, sessionId: s5, when: new Date(nowDate.getTime() - 8 * 60000), status: 'preparing',
      dishList: [{ d: namedDish('Butter Chicken'), qty: 1 }, { d: namedDish('Veg Hakka Noodles'), qty: 1 }, { d: namedDish('Cold Coffee Frappe'), qty: 1 }],
      waiterId: waiterIds[0], customerId: customerIds[0],
    });
  }

  // Table T7 — ready to serve
  const t7 = liveTable('T7', 6);
  if (t7) {
    const s7 = openSession(t7.id);
    createOrder({
      tableId: t7.id, sessionId: s7, when: new Date(nowDate.getTime() - 18 * 60000), status: 'ready',
      dishList: [{ d: namedDish('Crispy Chicken Burger'), qty: 2 }, { d: namedDish('Classic Cheese Burger'), qty: 1 }],
      waiterId: waiterIds[1] || waiterIds[0],
    });
  }

  // Table T2 — open bill (2 orders, one already accepted) + an unpaid bill
  const t2 = liveTable('T2', 1);
  if (t2) {
    const s2 = openSession(t2.id);
    const oA = createOrder({
      tableId: t2.id, sessionId: s2, when: new Date(nowDate.getTime() - 25 * 60000), status: 'served',
      dishList: [{ d: namedDish('Paneer Tikka Platter'), qty: 1 }, { d: namedDish('Chicken Spring Rolls'), qty: 1 }],
      waiterId: waiterIds[0], customerId: customerIds[3],
    });
    const oB = createOrder({
      tableId: t2.id, sessionId: s2, when: new Date(nowDate.getTime() - 12 * 60000), status: 'served',
      dishList: [{ d: namedDish('Farmhouse Pizza'), qty: 1 }, { d: namedDish('Classic Latte'), qty: 2 }],
      waiterId: waiterIds[0],
    });
    const billNumber = nextBillNo();
    const subtotal = money(oA.subtotal + oB.subtotal);
    const discount = money(oA.discount + oB.discount);
    const taxable = money(subtotal - discount);
    const tax = money(taxable * 0.05);
    const service = money(taxable * 0.05);
    const raw = money(taxable + tax + service);
    const total = Math.round(raw);
    const info = db.prepare(`INSERT INTO bills (bill_number, table_id, session_id, status, subtotal, discount, tax_percent, tax,
      service_charge, round_off, total, paid, due, created_at) VALUES (?, ?, ?, 'open', ?, ?, 5, ?, ?, ?, ?, 0, ?, datetime('now', '-6 minutes'))`)
      .run(billNumber, t2.id, s2, subtotal, discount, tax, service, money(total - raw), total, total);
    db.prepare('INSERT INTO bill_orders (bill_id, order_id) VALUES (?, ?)').run(info.lastInsertRowid, oA.id);
    db.prepare('INSERT INTO bill_orders (bill_id, order_id) VALUES (?, ?)').run(info.lastInsertRowid, oB.id);
  }

  /* -------------------------------- Feedback -------------------------------- */
  const feedbackRows = [
    [customerIds[0], 5, 'Butter chicken was outstanding and the service was quick!'],
    [customerIds[1], 4, 'Lovely coffee, cozy corner seats. Will come again.'],
    [customerIds[3], 4, 'Pizza was wood-fired perfection. Slight wait though.'],
    [customerIds[2], 3, 'Noodles were a bit oily, everything else was great.'],
    [customerIds[4], 5, 'Best brownie in the city, no contest.'],
  ];
  for (const [cid, rating, comment] of feedbackRows) {
    const fbStart = Math.max(0, nowDate.getHours() - 8);
    const when = todayAt(rand(fbStart, Math.max(fbStart + 1, nowDate.getHours())), rand(0, 59));
    if (when > nowDate) continue;
    db.prepare('INSERT INTO feedback (order_id, customer_id, table_id, rating, comment, created_at) VALUES ((SELECT id FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 1), ?, (SELECT table_id FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 1), ?, ?, ?)')
      .run(cid, cid, cid, rating, comment, iso(when));
  }
  // ensure at least a couple of reviews exist even if the random window skipped
  const fbCount = db.prepare('SELECT COUNT(*) c FROM feedback').get().c;
  if (fbCount < 3) {
    for (let i = 0; i < 3; i++) {
      db.prepare('INSERT INTO feedback (customer_id, table_id, rating, comment) VALUES (?, ?, ?, ?)')
        .run(customerIds[i], tables[i % tables.length].id, 4 + (i % 2), ['Great food!', 'Loved the ambience.', 'Quick service, tasty food.'][i]);
    }
  }

  /* ------------------------------ Notifications ------------------------------ */
  const low = db.prepare('SELECT id, name, quantity, min_quantity FROM ingredients WHERE min_quantity > 0 ORDER BY (quantity / min_quantity) ASC LIMIT 1').get();
  if (low && low.quantity < low.min_quantity) {
    db.prepare("INSERT INTO notifications (type, title, message, data) VALUES ('low_stock', ?, ?, ?)")
      .run(`Low stock: ${low.name}`, `${low.quantity} remaining (min ${low.min_quantity})`, JSON.stringify({ ingredient_id: low.id }));
  }
  const t9 = tableByNo('T9') || tables[Math.min(8, tables.length - 1)];
  const t4 = tableByNo('T4') || tables[Math.min(3, tables.length - 1)];

  db.prepare("INSERT INTO notifications (type, title, message, data) VALUES ('bill_request', ?, 'Customer is ready to pay', NULL)")
    .run(`Bill requested · Table ${t9.table_number}`);
  db.prepare("INSERT INTO notifications (type, title, message, data) VALUES ('waiter_request', ?, 'Customer needs assistance', NULL)")
    .run(`Waiter requested · Table ${t4.table_number}`);
  db.prepare("INSERT INTO notifications (type, title, message, data) VALUES ('payment_completed', ?, ?, NULL)")
    .run(`Payment received · ${firstBill ? firstBill.number : 'INV-0001'}`, firstBill ? `₹${firstBill.total.toFixed(2)} via UPI` : 'Payment settled via UPI');

  /* ------------------------------ Reservations ------------------------------- */
  if (includeReservations) {
    const r1 = tableByNo('T6') || tables[5 % tables.length];
    const r2 = tableByNo('T8') || tables[7 % tables.length];
    const tonight = new Date(); tonight.setHours(19, 30, 0, 0);
    const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(13, 0, 0, 0);
    db.prepare("INSERT INTO reservations (customer_name, phone, party_size, reserved_for, table_id, status, notes) VALUES ('Kabir Malhotra', '9830088888', 4, ?, ?, 'confirmed', 'Window seat preferred')")
      .run(iso(tonight), r1.id);
    db.prepare("INSERT INTO reservations (customer_name, phone, party_size, reserved_for, table_id, status) VALUES ('Office Lunch Gang', '9830099999', 6, ?, ?, 'confirmed')")
      .run(iso(tomorrow), r2.id);
  }

  /* -------------------------------- Sync counters ---------------------------- */
  {
    const maxOrder = db.prepare("SELECT COALESCE(MAX(CAST(SUBSTR(order_number, 5) AS INTEGER)), 0) m FROM orders").get().m;
    const maxBill = db.prepare("SELECT COALESCE(MAX(CAST(SUBSTR(bill_number, 5) AS INTEGER)), 0) m FROM bills").get().m;
    db.prepare("INSERT INTO counters (name, value) VALUES ('order', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value").run(maxOrder);
    db.prepare("INSERT INTO counters (name, value) VALUES ('bill', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value").run(maxBill);
  }

  return {
    customers: customerIds.length,
    orders: orderSeq,
    bills: billSeq,
    payments: billSeq,
    feedback: db.prepare('SELECT COUNT(*) c FROM feedback').get().c,
    notifications: db.prepare('SELECT COUNT(*) c FROM notifications').get().c,
  };
}

/**
 * Wipe every order / bill / payment / customer / review / notification / table
 * session and regenerate the demo dataset on top of the CURRENT menu, tables
 * and staff. Runs in a single transaction — either everything resets or
 * nothing does.
 */
function resetDemoData() {
  const dishes = db.prepare(`
    SELECT d.id, d.dish_name AS name, d.food_type, d.price, d.discount_price,
           d.dish_image AS image, c.name AS category
    FROM dishes d LEFT JOIN categories c ON c.id = d.category_id
    WHERE d.deleted_at IS NULL AND d.availability_status != 'hidden'
    ORDER BY d.id`).all();
  const tables = db.prepare('SELECT id, table_number FROM tables ORDER BY id').all();
  // Prefer waiters & managers; fall back to owners if the cafe has none yet.
  const active = db.prepare("SELECT id, role FROM users WHERE is_active = 1 ORDER BY id").all();
  let waiters = active.filter(u => ['waiter', 'manager'].includes(u.role)).map(u => u.id);
  if (!waiters.length) waiters = active.filter(u => ['owner', 'super_admin'].includes(u.role)).map(u => u.id);

  if (!dishes.length) throw new Error('Add at least one dish to the menu first — demo orders need menu items.');
  if (!tables.length) throw new Error('Add at least one table first — demo orders are placed on tables.');

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM refunds').run();
    db.prepare('DELETE FROM payments').run();
    db.prepare('DELETE FROM bill_orders').run();
    db.prepare('DELETE FROM bills').run();
    db.prepare('DELETE FROM feedback').run();
    db.prepare('DELETE FROM order_items').run();
    db.prepare('DELETE FROM orders').run();
    db.prepare('DELETE FROM customers').run();
    db.prepare('DELETE FROM notifications').run();
    db.prepare('DELETE FROM table_sessions').run();
    db.prepare("UPDATE tables SET status = 'available'").run();
    return generateDemoData({ dishes, tables, waiters, includeReservations: false });
  });
  return tx();
}

module.exports = { generateDemoData, resetDemoData };
