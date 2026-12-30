/**
 * Demo data generator — shared by `npm run seed` (first install) and the
 * "Reset demo data" admin action (POST /api/system/reset-demo).
 *
 * Generates: customer profiles, 30 days of historical orders + paid bills /
 * payments, today's completed orders, live table sessions (new / preparing /
 * ready / open-bill), feedback, notifications and document counters.
 *
 * The menu, tables, staff and settings are READ from Firestore and left
 * untouched, so resetting keeps the cafe's real configuration intact.
 */
const store = require('./store');
const unique = require('./unique');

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
 * @param {Array<{id:number,name:string,food_type?:string,foodType?:string,price:number,discount_price?:number,disc?:number,image?:string,category:string}>} ctx.dishes
 * @param {Array<{id:number,table_number:string}>} ctx.tables
 * @param {number[]} [ctx.waiters]  staff user ids allowed to serve orders
 * @param {boolean} [ctx.includeReservations=true]
 * @returns {Promise<Object>} summary counts
 */
async function generateDemoData({ dishes, tables, waiters = [], includeReservations = true } = {}) {
  if (!Array.isArray(dishes) || !dishes.length) throw new Error('Demo data needs at least one dish');
  if (!Array.isArray(tables) || !tables.length) throw new Error('Demo data needs at least one table');

  for (const d of dishes) {
    d.disc = d.discount_price != null ? d.discount_price : (d.disc != null ? d.disc : d.price);
    d.food_type = d.food_type || d.foodType || 'veg';
    d.image = d.image || d.dish_image || null;
  }
  const dishByName = Object.fromEntries(dishes.map((d) => [d.name, d]));
  const dish = (n) => dishByName[n];
  const tableByNo = (no) => tables.find((t) => String(t.table_number) === String(no));
  const waiterIds = waiters.length ? waiters : [null];
  const regular = dishes.filter((x) => x.category !== 'Special Items');
  const demoDishes = regular.length ? dishes.filter((x) => x.category === 'Special Items') : [];
  const pickDish = () => (regular.length && !(demoDishes.length && Math.random() < 0.3)) ? pick(regular) : pick(demoDishes.length ? demoDishes : dishes);
  const namedDish = (n) => dish(n) || pickDish();

  /* -------------------------------- Customers ------------------------------- */
  const customerIds = [];
  const customerName = {};
  for (const [name, phone, email, pts] of CUSTOMERS) {
    const c = await store.add('customers', {
      name, phone, email,
      loyalty_points: pts,
      total_orders: rand(2, 12),
      total_spent: money(rand(800, 9000)),
      created_at: iso(new Date(Date.now() - rand(5, 60) * 24 * 3600 * 1000)),
      last_order_at: null,
    });
    customerIds.push(c.id);
    customerName[c.id] = name;
    // Same claim the live paths take — demo customers must not be
    // re-creatable as duplicates by a real order with the same phone.
    await unique.claim('customer_phone', phone, c.id);
  }

  /* ------------------------- Historical orders (30 days) ------------------------ */
  let orderSeq = 0, billSeq = 0;
  let itemSeq = 0;
  const nextOrderNo = () => `ORD-${String(++orderSeq).padStart(4, '0')}`;
  const nextBillNo = () => `INV-${String(++billSeq).padStart(4, '0')}`;
  let firstBill = null;
  const createdOrders = [];
  const lastOrderByCustomer = {};

  async function createOrder({ tableId, sessionId, dishList, when, status = 'completed', customerId, waiterId, notes, type = 'dine_in', customerNameOverride, customerPhone }) {
    let subtotal = 0;
    const items = dishList.map(({ d, qty }) => {
      const unit = Number.isFinite(Number(d.disc)) ? Number(d.disc) : 0;
      const total = money(unit * qty);
      subtotal = money(subtotal + total);
      return {
        id: ++itemSeq,
        dish_id: d.id,
        dish_name: d.name,
        dish_image: d.image || null,
        food_type: d.food_type,
        unit_price: unit,
        qty,
        total,
        notes: null,
        addons: [],
        size: null,
      };
    });
    const happy = Math.random() < 0.15;
    const discount = happy ? money(subtotal * 0.1) : 0;
    const taxable = money(subtotal - discount);
    const tax = money(taxable * 0.05);
    const service = money(taxable * 0.05);
    const raw = money(taxable + tax + service);
    const total = Math.round(raw);
    const orderNumber = nextOrderNo();
    const order = await store.add('orders', {
      order_number: orderNumber,
      table_id: tableId,
      session_id: sessionId || null,
      branch_id: null,
      type,
      status,
      customer_id: customerId || null,
      customer_name: customerNameOverride !== undefined ? customerNameOverride : (customerId ? customerName[customerId] || null : null),
      customer_phone: customerPhone || null,
      waiter_id: waiterId || null,
      subtotal, discount, tax, service_charge: service, total,
      happy_hour_applied: happy ? 1 : 0,
      notes: notes || null,
      cancelled_reason: null,
      created_at: iso(when),
      updated_at: iso(when),
      items,
    });
    if (customerId) {
      lastOrderByCustomer[customerId] = order;
      const cust = await store.getById('customers', customerId);
      if (cust) await store.update('customers', customerId, { last_order_at: iso(when) }, { readBack: false });
    }
    createdOrders.push(order);
    return { ...order, orderNumber, subtotal, discount, tax, service, total, when, tableId, customerId, waiterId, status };
  }

  async function createPaidBill(orderList, when) {
    const billNumber = nextBillNo();
    const subtotal = money(orderList.reduce((s, o) => s + o.subtotal, 0));
    const discount = money(orderList.reduce((s, o) => s + o.discount, 0));
    const taxable = money(subtotal - discount);
    const tax = money(taxable * 0.05);
    const service = money(taxable * 0.05);
    const raw = money(taxable + tax + service);
    const total = Math.round(raw);
    const roundOff = money(total - raw);
    const bill = await store.add('bills', {
      bill_number: billNumber,
      table_id: orderList[0].tableId,
      session_id: null,
      status: 'paid',
      orderIds: orderList.map((o) => Number(o.id)),
      subtotal, discount, discount_code: null,
      tax_percent: 5, tax,
      service_charge: service, round_off: roundOff,
      total, paid: total, due: 0,
      split_parts: 1,
      created_at: iso(when), updated_at: iso(when), closed_at: iso(when),
    });
    for (const o of orderList) {
      if (o.status !== 'completed') await store.update('orders', o.id, { status: 'completed' }, { readBack: false });
      // Claim the order for this bill, exactly like POST /api/bills does,
      // so the demo bills participate in the double-billing protection.
      await unique.claim('bill_order', o.id, bill.id);
    }
    const m = pick(METHODS);
    await store.add('payments', {
      bill_id: bill.id, amount: total, method: m, status: 'success',
      reference: m === 'upi' ? `UPI${Date.now().toString().slice(-8)}` : m === 'card' ? `CARD****${rand(1000, 9999)}` : null,
      label: 'Full payment',
      created_at: iso(when),
    });
    if (!firstBill) firstBill = { number: billNumber, total };
    return bill.id;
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
      const dishList = [];
      for (let k = 0; k < rand(1, 4); k++) {
        const dd = pickDish();
        if (!dishList.find((x) => x.d.id === dd.id)) dishList.push({ d: dd, qty: rand(1, 3) });
      }
      const useCustomer = Math.random() < 0.5;
      const order = await createOrder({
        tableId, sessionId: null, dishList, when, status: 'completed',
        customerId: useCustomer ? pick(customerIds) : null,
        waiterId: pick(waiterIds),
        type: Math.random() < 0.12 ? (Math.random() < 0.5 ? 'takeaway' : 'delivery') : 'dine_in',
      });
      await createPaidBill([order], new Date(when.getTime() + rand(25, 70) * 60000));
    }
  }

  /* ------------------------------ Today's live data ---------------------------- */
  const nowDate = new Date();
  function todayAt(h, m) { const d = new Date(); d.setHours(h, m, rand(0, 50), 0); return d; }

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
        if (!dishList.find((x) => x.d.id === dd.id)) dishList.push({ d: dd, qty: rand(1, 2) });
      }
      const order = await createOrder({
        tableId, sessionId: null, dishList, when, status: 'completed',
        customerId: Math.random() < 0.6 ? pick(customerIds) : null, waiterId: pick(waiterIds),
      });
      await createPaidBill([order], new Date(when.getTime() + rand(20, 50) * 60000));
    }
  }

  async function openSession(tableId) {
    const session = await store.add('table_sessions', {
      table_id: tableId, status: 'open', opened_at: store.nowISO(), closed_at: null,
    });
    // Claim the table's one open session, like getOpenSession does —
    // without it, closeSession() could not release the claim and a real
    // order after the demo session closed hit a stale lock.
    await unique.claim('table_session', tableId, session.id);
    await store.update('tables', tableId, { status: 'occupied' }, { readBack: false });
    return session.id;
  }

  const usedTables = new Set();
  function liveTable(no, fallbackIndex) {
    let t = tableByNo(no) || tables[fallbackIndex];
    if (!t || usedTables.has(t.id)) t = tables.find((x) => !usedTables.has(x.id)) || null;
    if (t) usedTables.add(t.id);
    return t;
  }

  const t3 = liveTable('T3', 2);
  if (t3) {
    const s3 = await openSession(t3.id);
    await createOrder({
      tableId: t3.id, sessionId: s3, when: new Date(nowDate.getTime() - 2 * 60000), status: 'new',
      dishList: [{ d: namedDish('Margherita Pizza'), qty: 1 }, { d: namedDish('Cappuccino'), qty: 2 }],
      notes: 'Please serve fast, table is in a hurry.',
      customerNameOverride: 'Walk-in Guest', customerPhone: '9830077777',
    });
  }

  const t5 = liveTable('T5', 4);
  if (t5) {
    const s5 = await openSession(t5.id);
    await createOrder({
      tableId: t5.id, sessionId: s5, when: new Date(nowDate.getTime() - 8 * 60000), status: 'preparing',
      dishList: [{ d: namedDish('Butter Chicken'), qty: 1 }, { d: namedDish('Veg Hakka Noodles'), qty: 1 }, { d: namedDish('Cold Coffee Frappe'), qty: 1 }],
      waiterId: waiterIds[0], customerId: customerIds[0],
    });
  }

  const t7 = liveTable('T7', 6);
  if (t7) {
    const s7 = await openSession(t7.id);
    await createOrder({
      tableId: t7.id, sessionId: s7, when: new Date(nowDate.getTime() - 18 * 60000), status: 'ready',
      dishList: [{ d: namedDish('Crispy Chicken Burger'), qty: 2 }, { d: namedDish('Classic Cheese Burger'), qty: 1 }],
      waiterId: waiterIds[1] || waiterIds[0],
    });
  }

  const t2 = liveTable('T2', 1);
  if (t2) {
    const s2 = await openSession(t2.id);
    const oA = await createOrder({
      tableId: t2.id, sessionId: s2, when: new Date(nowDate.getTime() - 25 * 60000), status: 'served',
      dishList: [{ d: namedDish('Paneer Tikka Platter'), qty: 1 }, { d: namedDish('Chicken Spring Rolls'), qty: 1 }],
      waiterId: waiterIds[0], customerId: customerIds[3],
    });
    const oB = await createOrder({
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
    const liveBill = await store.add('bills', {
      bill_number: billNumber,
      table_id: t2.id, session_id: s2, status: 'open',
      orderIds: [Number(oA.id), Number(oB.id)],
      subtotal, discount, discount_code: null,
      tax_percent: 5, tax,
      service_charge: service, round_off: money(total - raw),
      total, paid: 0, due: total,
      split_parts: 1,
      created_at: iso(new Date(nowDate.getTime() - 6 * 60000)),
      updated_at: iso(new Date(nowDate.getTime() - 6 * 60000)),
      closed_at: null,
    });
    await unique.claim('bill_order', oA.id, liveBill.id);
    await unique.claim('bill_order', oB.id, liveBill.id);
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
    const last = lastOrderByCustomer[cid];
    await store.add('feedback', {
      order_id: last ? last.id : null,
      bill_id: null,
      customer_id: cid,
      table_id: last ? last.table_id : null,
      rating, comment,
      created_at: iso(when),
    });
  }
  let fbCount = await store.countCollection('feedback');
  if (fbCount < 3) {
    for (let i = 0; i < 3; i++) {
      await store.add('feedback', {
        order_id: null, bill_id: null,
        customer_id: customerIds[i],
        table_id: tables[i % tables.length].id,
        rating: 4 + (i % 2),
        comment: ['Great food!', 'Loved the ambience.', 'Quick service, tasty food.'][i],
        created_at: store.nowISO(),
      });
    }
    fbCount = await store.countCollection('feedback');
  }

  /* ------------------------------ Notifications ------------------------------ */
  const ingredients = await store.list('ingredients');
  const low = [...ingredients]
    .filter((i) => Number(i.min_quantity) > 0)
    .sort((a, b) => (Number(a.quantity) / Number(a.min_quantity)) - (Number(b.quantity) / Number(b.min_quantity)))[0];
  if (low && Number(low.quantity) < Number(low.min_quantity)) {
    await store.add('notifications', {
      type: 'low_stock',
      title: `Low stock: ${low.name}`,
      message: `${low.quantity} remaining (min ${low.min_quantity})`,
      data: { ingredient_id: low.id },
      is_read: 0,
      created_at: store.nowISO(),
    });
  }
  const t9 = tableByNo('T9') || tables[Math.min(8, tables.length - 1)];
  const t4 = tableByNo('T4') || tables[Math.min(3, tables.length - 1)];

  await store.add('notifications', {
    type: 'bill_request', title: `Bill requested · Table ${t9.table_number}`,
    message: 'Customer is ready to pay', data: null, is_read: 0, created_at: store.nowISO(),
  });
  await store.add('notifications', {
    type: 'waiter_request', title: `Waiter requested · Table ${t4.table_number}`,
    message: 'Customer needs assistance', data: null, is_read: 0, created_at: store.nowISO(),
  });
  await store.add('notifications', {
    type: 'payment_completed',
    title: `Payment received · ${firstBill ? firstBill.number : 'INV-0001'}`,
    message: firstBill ? `₹${firstBill.total.toFixed(2)} via UPI` : 'Payment settled via UPI',
    data: null, is_read: 0, created_at: store.nowISO(),
  });

  /* ------------------------------ Reservations ------------------------------- */
  if (includeReservations) {
    const r1 = tableByNo('T6') || tables[5 % tables.length];
    const r2 = tableByNo('T8') || tables[7 % tables.length];
    const tonight = new Date(); tonight.setHours(19, 30, 0, 0);
    const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(13, 0, 0, 0);
    await store.add('reservations', {
      customer_name: 'Kabir Malhotra', phone: '9830088888', party_size: 4,
      reserved_for: iso(tonight), table_id: r1.id, status: 'confirmed',
      notes: 'Window seat preferred', created_at: store.nowISO(),
    });
    await store.add('reservations', {
      customer_name: 'Office Lunch Gang', phone: '9830099999', party_size: 6,
      reserved_for: iso(tomorrow), table_id: r2.id, status: 'confirmed',
      notes: null, created_at: store.nowISO(),
    });
  }

  /* -------------------------------- Sync counters ---------------------------- */
  await store.setNumberCounter('order', orderSeq);
  await store.setNumberCounter('bill', billSeq);
  // Item ids in embedded orders used a local sequence; keep the counter ahead.
  await store.setEntityCounter('order_items', itemSeq);

  return {
    customers: customerIds.length,
    orders: orderSeq,
    bills: billSeq,
    payments: billSeq,
    feedback: fbCount,
    notifications: await store.countCollection('notifications'),
  };
}

/**
 * Wipe every order / bill / payment / customer / review / notification / table
 * session and regenerate the demo dataset on top of the CURRENT menu, tables
 * and staff.
 */
async function resetDemoData() {
  const [dishesAll, categories, tables, users] = await Promise.all([
    store.list('dishes'), store.list('categories'), store.list('tables'), store.list('users'),
  ]);
  const catById = new Map(categories.map((c) => [Number(c.id), c]));
  const dishes = dishesAll
    .filter((d) => !d.deleted_at && d.availability_status !== 'hidden')
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((d) => ({
      id: d.id,
      name: d.dish_name,
      food_type: d.food_type,
      price: d.price,
      discount_price: d.discount_price,
      image: d.dish_image,
      category: d.category_id != null && catById.get(Number(d.category_id)) ? catById.get(Number(d.category_id)).name : null,
    }));
  const sortedTables = [...tables].sort((a, b) => Number(a.id) - Number(b.id))
    .map((t) => ({ id: t.id, table_number: t.table_number }));
  const active = users.filter((u) => u.is_active).sort((a, b) => Number(a.id) - Number(b.id));
  let waiters = active.filter((u) => ['waiter', 'manager'].includes(u.role)).map((u) => u.id);
  if (!waiters.length) waiters = active.filter((u) => ['owner', 'super_admin'].includes(u.role)).map((u) => u.id);

  if (!dishes.length) throw new Error('Add at least one dish to the menu first — demo orders need menu items.');
  if (!sortedTables.length) throw new Error('Add at least one table first — demo orders are placed on tables.');

  for (const name of ['refunds', 'payments', 'bills', 'feedback', 'orders', 'customers', 'notifications', 'table_sessions']) {
    await store.deleteAll(name);
  }
  // The wiped documents owned unique claims (bill_order, table_session,
  // customer_phone). Drop those claims with their owners, or the values
  // stay locked to deleted bills/sessions/customers. Number counters are
  // deliberately NOT reset to 0 any more: doing so (plus the demo's local
  // sequence being written back at the end) could move ORD-/INV- counters
  // backwards underneath orders placed during/after the reset.
  const staleKeys = (await store.list('unique_keys'))
    .filter((k) => ['bill_order', 'table_session', 'customer_phone'].includes(k.scope));
  await Promise.all(staleKeys.map((k) => store.remove('unique_keys', k.id)));
  for (const t of sortedTables) {
    await store.update('tables', t.id, { status: 'available' }, { readBack: false });
  }
  return generateDemoData({ dishes, tables: sortedTables, waiters, includeReservations: false });
}

module.exports = { generateDemoData, resetDemoData };
