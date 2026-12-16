/**
 * Demo seed data — run:  npm run seed        (skips if already seeded)
 *                  force:  npm run seed -- --force   (wipes & reseeds)
 */
const crypto = require('crypto');
const db = require('./db');
const { hashPassword } = require('./auth');

const FORCE = process.argv.includes('--force');

const existing = db.prepare('SELECT COUNT(*) c FROM users').get().c;
if (existing > 0 && !FORCE) {
  console.log('Database already seeded. Use `npm run seed -- --force` to wipe and reseed.');
  process.exit(0);
}
if (FORCE) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  db.pragma('foreign_keys = OFF');
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM counters').run();
    for (const t of tables) db.prepare(`DELETE FROM "${t.name}"`).run();
  });
  tx();
  db.pragma('foreign_keys = ON');
  console.log('Wiped existing data.');
}

const img = (n) => `/uploads/menu/${n}`;
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (arr) => arr[rand(0, arr.length - 1)];
const money = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const iso = (d) => d.toISOString();

/* ------------------------------- Settings ------------------------------- */
db.prepare(`INSERT OR IGNORE INTO settings (id, cafe_name, tagline, address, phone, email,
  primary_color, accent_color, currency, gst_enabled, gst_percent, service_charge_enabled,
  service_charge_percent, invoice_footer, qr_color, whatsapp_enabled, whatsapp_number,
  happy_hour_enabled, happy_hour_start, happy_hour_end, happy_hour_percent, loyalty_percent, updated_at)
  VALUES (1, 'Aroma Cafe', 'Freshly Brewed Happiness',
  '21 Park Street, Kolkata — 700016', '+91 98300 12345', 'hello@aromacafe.com',
  '#7c4a21', '#d99b2f', 'INR', 1, 5, 1, 5,
  'Thank you for visiting Aroma Cafe! Please come again.', '#3b2314', 1, '919830012345',
  1, '16:00', '18:00', 10, 2, datetime('now'))`).run();

/* ------------------------------- Branches ------------------------------- */
const branch1 = db.prepare("INSERT INTO branches (name, address, phone) VALUES ('Park Street Flagship', '21 Park Street, Kolkata', '+91 98300 12345')").run().lastInsertRowid;
db.prepare("INSERT INTO branches (name, address, phone) VALUES ('Salt Lake Outlet', 'Sector V, Salt Lake, Kolkata', '+91 98300 67890')").run();

/* -------------------------------- Staff -------------------------------- */
const PW = process.env.SEED_ADMIN_PASSWORD || 'admin123';
const users = {};
function mkUser(name, email, role, color) {
  const info = db.prepare('INSERT INTO users (name, email, password_hash, role, branch_id, avatar_color) VALUES (?, ?, ?, ?, ?, ?)')
    .run(name, email, hashPassword(PW), role, branch1, color);
  users[role + (role === 'waiter' && users['waiter'] ? '2' : '')] = { id: info.lastInsertRowid, name, role };
  db.prepare('INSERT INTO activity_logs (user_id, action, details) VALUES (?, ?, ?)')
    .run(info.lastInsertRowid, 'seed', `Demo account created (${role})`);
  return info.lastInsertRowid;
}
const adminId = mkUser('System Administrator', 'admin@aromacafe.com', 'super_admin', '#1f2937');
const ownerId = mkUser('Cafe Owner', 'owner@aromacafe.com', 'owner', '#7c4a21');
const managerId = mkUser('Store Manager', 'manager@aromacafe.com', 'manager', '#0e7490');
const waiter1Id = mkUser('Ravi Kumar', 'waiter@aromacafe.com', 'waiter', '#b45309');
const waiter2Id = mkUser('Sita Devi', 'waiter2@aromacafe.com', 'waiter', '#be185d');
const kitchenId = mkUser('Chef Mohan', 'kitchen@aromacafe.com', 'kitchen', '#15803d');
const cashierId = mkUser('Anita Sen', 'cashier@aromacafe.com', 'cashier', '#6d28d9');

/* ------------------------------ Categories ------------------------------ */
const CATS = ['Starters', 'Main Course', 'Fast Food', 'Pizza & Burger', 'Beverages', 'Desserts', 'Special Items'];
const catIds = {};
CATS.forEach((name, i) => {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  catIds[name] = db.prepare('INSERT INTO categories (name, slug, sort_order) VALUES (?, ?, ?)').run(name, slug, i + 1).lastInsertRowid;
});

/* -------------------------------- Dishes -------------------------------- */
const CHEESE = [{ name: 'Extra Cheese', price: 40 }, { name: 'Jalapeños', price: 30 }, { name: 'Butter Dip', price: 20 }];
const NAAN = [{ name: 'Extra Butter Naan', price: 30 }, { name: 'Extra Gravy', price: 40 }];
const CREAM = [{ name: 'Whipped Cream', price: 25 }, { name: 'Chocolate Sauce', price: 20 }, { name: 'Ice Cream Scoop', price: 40 }];
const PIZZA_SIZES = [{ name: 'Small 7"', price_delta: 0 }, { name: 'Medium 10"', price_delta: 80 }, { name: 'Large 13"', price_delta: 160 }];
const BEV_SIZES = [{ name: 'Regular', price_delta: 0 }, { name: 'Large', price_delta: 40 }];

const DISHES = [
  // Starters
  ['Crispy Vegetable Samosa', 'Golden fried samosas stuffed with spiced potatoes & peas, served with mint chutney.', 'Starters', 'veg', 49, null, 8, 'starter-1.png', 1, 'available', [], [], 0, 0, 0],
  ['Paneer Tikka Platter', 'Smoky charcoal-grilled cottage cheese chunks with peppers and onion.', 'Starters', 'veg', 149, 129, 15, 'starter-2.jpg', 1, 'available', [{ name: 'Extra Paneer', price: 60 }], [], 1, 1, 210],
  ['Chicken Spring Rolls', 'Crispy rolls filled with shredded chicken, cabbage and Asian sauces.', 'Starters', 'non-veg', 119, null, 12, 'starter-3.jpg', 0, 'available', [{ name: 'Schezwan Dip', price: 15 }], [], 0, 1, 0],
  ['Chilli Paneer Dry', 'Wok-tossed paneer cubes with bell peppers, garlic and chilli sauce.', 'Starters', 'veg', 159, null, 15, 'starter-2.jpg', 0, 'available', [], [], 0, 2, 0],
  ['Tandoori Chicken Wings', 'Char-grilled wings marinated overnight in yogurt & secret spices.', 'Starters', 'non-veg', 189, null, 20, 'starter-3.jpg', 0, 'temporarily_unavailable', [{ name: 'Extra Dip', price: 20 }], [], 0, 2, 0],
  // Main Course
  ['Butter Chicken', 'Our signature — tandoori chicken simmered in a velvety tomato-butter cream gravy. Served with naan.', 'Main Course', 'non-veg', 299, 269, 25, 'main-1.jpg', 1, 'available', NAAN, [{ name: 'Half', price_delta: 0 }, { name: 'Full', price_delta: 150 }], 1, 1, 320],
  ['Home-style Chicken Curry', 'Homestyle chicken curry with onions, tomatoes and whole spices — tastes like Sunday lunch.', 'Main Course', 'non-veg', 249, null, 25, 'main-3.jpg', 0, 'available', NAAN, [], 0, 1, 0],
  ['Chicken Handi & Butter Naan', 'Slow-cooked creamy chicken handi topped with kasuri methi, with two butter naans.', 'Main Course', 'non-veg', 329, null, 30, 'main-4.jpg', 0, 'available', NAAN, [], 0, 1, 0],
  ['Paneer Lababdar', 'Cottage cheese in a rich onion-tomato masala with cream and cashew paste.', 'Main Course', 'veg', 259, null, 20, 'starter-2.jpg', 0, 'available', NAAN, [], 0, 1, 0],
  ['Royal Makhani Rice Bowl', 'Butter chicken gravy over aromatic basmati rice with a garlic naan on the side.', 'Main Course', 'non-veg', 289, null, 22, 'main-2.jpg', 0, 'available', [], [], 0, 0, 0],
  // Fast Food
  ['Veg Hakka Noodles', 'Street-style stir-fried noodles with crunchy vegetables and soy-vinegar sauce.', 'Fast Food', 'veg', 149, null, 12, 'fastfood-1.jpg', 1, 'available', [{ name: 'Extra Noodles', price: 40 }, { name: 'Fried Egg', price: 25 }], [], 1, 1, 0],
  ['Chilli Garlic Noodles', 'Garlic-forward noodles tossed with chilli oil, spring onion and crunchy greens.', 'Fast Food', 'veg', 159, 139, 12, 'fastfood-2.jpg', 0, 'available', [{ name: 'Extra Veggies', price: 30 }], [], 0, 2, 0],
  ['Chicken Fried Rice', 'Wok-fried long-grain rice with shredded chicken, egg and scallions.', 'Fast Food', 'non-veg', 179, null, 15, 'fastfood-3.jpg', 0, 'available', [{ name: 'Fried Egg', price: 25 }], [], 0, 0, 0],
  ['Veg Manchurian Combo', 'Veg manchurian dry with fried rice — the classic Indo-Chinese duo.', 'Fast Food', 'veg', 169, null, 18, 'fastfood-4.jpg', 0, 'sold_out', [], [], 0, 2, 0],
  // Pizza & Burger
  ['Margherita Pizza', 'Classic wood-fired pizza with San Marzano tomato, mozzarella and fresh basil.', 'Pizza & Burger', 'veg', 219, 189, 20, 'pizza-1.jpg', 1, 'available', CHEESE, PIZZA_SIZES, 1, 0, 260],
  ['Farmhouse Pizza', 'Loaded with onion, capsicum, mushroom, corn and extra mozzarella.', 'Pizza & Burger', 'veg', 299, null, 22, 'pizza-2.jpg', 0, 'available', CHEESE, PIZZA_SIZES, 0, 0, 0],
  ['Chicken Pepperoni Pizza', 'Double pepperoni, oregano and mozzarella on our signature crust.', 'Pizza & Burger', 'non-veg', 349, 319, 22, 'pizza-3.jpg', 1, 'available', CHEESE, PIZZA_SIZES, 1, 0, 0],
  ['Classic Cheese Burger', 'Toasted bun, melted cheese, lettuce, tomato and our secret sauce.', 'Pizza & Burger', 'veg', 149, null, 10, 'burger-1.jpg', 1, 'available', [{ name: 'Extra Patty', price: 50 }, { name: 'Cheese Slice', price: 30 }], [], 1, 0, 0],
  ['Crispy Chicken Burger', 'Golden fried chicken fillet with mayo and pickles in a brioche bun.', 'Pizza & Burger', 'non-veg', 189, 159, 12, 'burger-2.jpg', 1, 'available', [{ name: 'Extra Patty', price: 60 }, { name: 'Cheese Slice', price: 30 }], [], 1, 1, 0],
  ['Peri Peri Paneer Burger', 'Grilled paneer steak with fiery peri peri sauce and crunchy onions.', 'Pizza & Burger', 'veg', 169, null, 12, 'burger-3.jpg', 0, 'available', [{ name: 'Extra Paneer', price: 50 }], [], 0, 2, 0],
  ['Grilled Chicken Burger', 'Smoky grilled chicken patty, caramelised onion and cheddar.', 'Pizza & Burger', 'non-veg', 209, null, 14, 'burger-4.jpg', 0, 'available', [{ name: 'Extra Patty', price: 60 }], [], 0, 1, 0],
  // Beverages
  ['Cappuccino', 'Double espresso with steamed milk foam — dusted with cocoa.', 'Beverages', 'veg', 139, null, 5, 'coffee-1.jpg', 1, 'available', [{ name: 'Extra Shot', price: 40 }, { name: 'Oat Milk', price: 30 }], BEV_SIZES, 1, 0, 0],
  ['Classic Latte', 'Smooth, milky and mellow — our house blend with velvety microfoam.', 'Beverages', 'veg', 149, null, 5, 'coffee-2.jpg', 0, 'available', [{ name: 'Extra Shot', price: 40 }, { name: 'Oat Milk', price: 30 }], BEV_SIZES, 0, 0, 0],
  ['Cold Coffee Frappe', 'Blended iced coffee with ice cream and a swirl of chocolate.', 'Beverages', 'veg', 179, 159, 6, 'coffee-3.jpg', 1, 'available', CREAM, BEV_SIZES, 1, 0, 0],
  ['Fresh Strawberry Juice', 'Cold-pressed strawberries — no sugar, no water, all fruit.', 'Beverages', 'veg', 129, null, 5, 'juice-1.jpg', 0, 'available', [{ name: 'Honey', price: 15 }], [], 0, 0, 0],
  ['Green Detox Smoothie', 'Spinach, apple, cucumber and mint blended with yogurt.', 'Beverages', 'veg', 159, null, 6, 'juice-3.jpg', 0, 'available', [], [], 0, 0, 0],
  ['Berry Blast Smoothie', 'Mixed berries, banana and almond milk — thick and refreshing.', 'Beverages', 'veg', 169, null, 6, 'juice-4.jpg', 0, 'available', [{ name: 'Chia Seeds', price: 25 }], [], 0, 0, 0],
  // Desserts
  ['Dark Chocolate Cake Slice', '70% dark chocolate sponge layered with ganache and a raspberry hint.', 'Desserts', 'veg', 179, 149, 8, 'dessert-1.jpg', 1, 'available', CREAM, [], 1, 0, 240],
  ['Molten Chocolate Cake', 'Warm fondant cake with a gooey chocolate centre — served with vanilla scoop.', 'Desserts', 'veg', 199, null, 12, 'dessert-2.jpg', 0, 'available', CREAM, [], 1, 0, 0],
  ['Chocolate Chip Pastry', 'Buttery pastry packed with dark chocolate chips.', 'Desserts', 'veg', 99, null, 5, 'dessert-3.jpg', 0, 'sold_out', [], [], 0, 0, 0],
  ['Belgian Chocolate Brownie', 'Fudgy brownie topped with Belgian chocolate drizzle and nuts.', 'Desserts', 'veg', 169, null, 8, 'dessert-4.jpg', 0, 'available', [{ name: 'Ice Cream Scoop', price: 40 }], [], 0, 0, 0],
  // Special Items
  ["Chef's Special Chicken Platter", 'A royal platter of butter chicken, handi curry, 2 naans, rice and dessert.', 'Special Items', 'non-veg', 499, 449, 30, 'main-2.jpg', 1, 'available', [], [{ name: 'For 1', price_delta: 0 }, { name: 'For 2', price_delta: 350 }], 1, 1, 0],
  ['Aroma Signature Combo', 'Grilled chicken burger + fries + cold coffee — the café bestseller combo.', 'Special Items', 'non-veg', 349, 299, 18, 'burger-4.jpg', 1, 'available', [], [], 1, 0, 0],
  ['Birthday Brownie Sundae', 'Brownie, two scoops, whipped cream, sprinkles and a candle on request.', 'Special Items', 'veg', 249, null, 10, 'dessert-4.jpg', 0, 'available', CREAM, [], 0, 0, 0],
  ['Happy Hour Coffee Combo', 'Any cold coffee + 2 samosas at happy-hour pricing (4–6 PM).', 'Special Items', 'veg', 199, 149, 8, 'coffee-4.jpg', 0, 'available', [], [], 0, 0, 0],
  ['Secret Off-Menu Burger', 'Ask your waiter — the kitchen experiments only.', 'Special Items', 'veg', 259, null, 15, 'burger-3.jpg', 0, 'hidden', [], [], 0, 0, 0],
];

const dishIds = [];
for (const [name, desc, cat, foodType, price, disc, prep, image, best, avail, addons, sizes, spicy, lvl, cals] of DISHES) {
  const info = db.prepare(`
    INSERT INTO dishes (dish_name, description, category_id, food_type, price, discount_price,
      preparation_time, availability_status, dish_image, addons, sizes, is_bestseller, spicy_level, calories, rating)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(name, desc, catIds[cat], foodType, price, disc, prep, avail, img(image),
      JSON.stringify(addons), JSON.stringify(sizes), best, lvl, cals || null,
      (3.9 + Math.random() * 1.1).toFixed(1));
  dishIds.push({ id: info.lastInsertRowid, name, cat, foodType, price, disc: disc ?? price, prep });
}
const dishByName = Object.fromEntries(dishIds.map(d => [d.name, d]));

/* -------------------------------- Tables -------------------------------- */
const tableIds = [];
const AREA = ['Indoor', 'Indoor', 'Indoor', 'Terrace', 'Terrace', 'Outdoor'];
for (let i = 1; i <= 12; i++) {
  const token = `tbl${String(i).padStart(2, '0')}_${crypto.randomBytes(8).toString('hex')}`;
  const seats = i % 4 === 0 ? 6 : (i % 3 === 0 ? 2 : 4);
  const id = db.prepare('INSERT INTO tables (table_number, seats, area, branch_id, token) VALUES (?, ?, ?, ?, ?)')
    .run(`T${i}`, seats, AREA[i % AREA.length], branch1, token).lastInsertRowid;
  tableIds.push(id);
}

/* --------------------------- Suppliers & Stock --------------------------- */
const sup1 = db.prepare("INSERT INTO suppliers (name, phone, email, address) VALUES ('FreshFarm Produce', '+91 98000 11111', 'orders@freshfarm.in', 'Howrah Mandi, Kolkata')").run().lastInsertRowid;
const sup2 = db.prepare("INSERT INTO suppliers (name, phone, email, address) VALUES ('Dairy Day Foods', '+91 98000 22222', 'sales@dairyday.in', 'Behala, Kolkata')").run().lastInsertRowid;
const sup3 = db.prepare("INSERT INTO suppliers (name, phone, email, address) VALUES ('Sunrise Beverages', '+91 98000 33333', 'hello@sunrise.co.in', 'Salt Lake Sector V')").run().lastInsertRowid;

const INGREDIENTS = [
  ['Paneer', 'kg', 14, 5, 340, sup2], ['Chicken (Whole)', 'kg', 22, 8, 260, sup1],
  ['Butter', 'kg', 9, 3, 520, sup2], ['Fresh Cream', 'l', 7, 4, 90, sup2],
  ['Tomatoes', 'kg', 16, 6, 40, sup1], ['Onions', 'kg', 18, 6, 35, sup1],
  ['Maida (Flour)', 'kg', 25, 8, 45, sup1], ['Mozzarella Cheese', 'kg', 6, 3, 620, sup2],
  ['Basmati Rice', 'kg', 30, 10, 95, sup1], ['Noodles', 'kg', 12, 5, 80, sup1],
  ['Coffee Beans', 'kg', 3.5, 2, 1200, sup3], ['Milk', 'l', 24, 10, 56, sup2],
  ['Sugar', 'kg', 20, 5, 48, sup1], ['Cooking Oil', 'l', 15, 5, 130, sup1],
  ['Masala Mix', 'kg', 4, 2, 450, sup1], ['Dark Chocolate', 'kg', 1.6, 2, 780, sup2],
  ['Pizza Base', 'pcs', 40, 15, 32, sup1], ['Burger Buns', 'pcs', 48, 20, 14, sup1],
  ['Potatoes', 'kg', 12, 5, 28, sup1], ['Mint & Coriander', 'kg', 2.4, 1, 120, sup1],
];
const ingIds = {};
for (const [name, unit, qty, min, cost, sup] of INGREDIENTS) {
  const id = db.prepare('INSERT INTO ingredients (name, unit, quantity, min_quantity, cost_per_unit, supplier_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run(name, unit, qty, min, cost, sup).lastInsertRowid;
  ingIds[name] = id;
  db.prepare("INSERT INTO stock_movements (ingredient_id, change, type, note) VALUES (?, ?, 'initial', 'Opening stock')").run(id, qty);
}

/* Recipes (ingredient usage per serving) */
const RECIPES = [
  ['Butter Chicken', [['Chicken (Whole)', 0.3], ['Butter', 0.05], ['Fresh Cream', 0.1], ['Tomatoes', 0.15], ['Masala Mix', 0.02]]],
  ['Paneer Lababdar', [['Paneer', 0.2], ['Tomatoes', 0.1], ['Onions', 0.08], ['Fresh Cream', 0.05]]],
  ['Margherita Pizza', [['Pizza Base', 1], ['Mozzarella Cheese', 0.15], ['Tomatoes', 0.1]]],
  ['Chicken Pepperoni Pizza', [['Pizza Base', 1], ['Mozzarella Cheese', 0.18], ['Chicken (Whole)', 0.1]]],
  ['Classic Cheese Burger', [['Burger Buns', 1], ['Mozzarella Cheese', 0.04], ['Potatoes', 0.1]]],
  ['Crispy Chicken Burger', [['Burger Buns', 1], ['Chicken (Whole)', 0.12], ['Potatoes', 0.08]]],
  ['Veg Hakka Noodles', [['Noodles', 0.2], ['Cooking Oil', 0.02], ['Onions', 0.05]]],
  ['Crispy Vegetable Samosa', [['Potatoes', 0.1], ['Maida (Flour)', 0.06], ['Cooking Oil', 0.03]]],
  ['Dark Chocolate Cake Slice', [['Dark Chocolate', 0.08], ['Sugar', 0.05], ['Maida (Flour)', 0.06], ['Milk', 0.1]]],
  ['Cappuccino', [['Coffee Beans', 0.02], ['Milk', 0.2], ['Sugar', 0.01]]],
  ['Cold Coffee Frappe', [['Coffee Beans', 0.02], ['Milk', 0.15], ['Sugar', 0.03], ['Dark Chocolate', 0.01]]],
  ['Home-style Chicken Curry', [['Chicken (Whole)', 0.25], ['Onions', 0.1], ['Tomatoes', 0.1], ['Masala Mix', 0.02]]],
];
for (const [dishName, items] of RECIPES) {
  const d = dishByName[dishName];
  if (!d) continue;
  for (const [ing, qty] of items) {
    if (ingIds[ing]) db.prepare('INSERT OR IGNORE INTO recipes (dish_id, ingredient_id, quantity) VALUES (?, ?, ?)').run(d.id, ingIds[ing], qty);
  }
}

/* -------------------------------- Coupons -------------------------------- */
db.prepare("INSERT INTO coupons (code, type, value, min_order, max_uses, expires_at) VALUES ('WELCOME10', 'percent', 10, 199, 500, '2027-12-31')").run();
db.prepare("INSERT INTO coupons (code, type, value, min_order, max_uses, expires_at) VALUES ('FLAT50', 'flat', 50, 499, 200, '2027-12-31')").run();
db.prepare("INSERT INTO coupons (code, type, value, min_order, max_uses, expires_at) VALUES ('HUNGRY20', 'percent', 20, 799, 50, '2027-06-30')").run();

/* -------------------------------- Customers -------------------------------- */
const CUSTOMERS = [
  ['Rahul Sharma', '9830011111', 'rahul@example.com', 240],
  ['Priya Verma', '9830022222', 'priya@example.com', 165],
  ['Amit Ghosh', '9830033333', null, 90],
  ['Sneha Roy', '9830044444', 'sneha@example.com', 310],
  ['Arjun Patel', '9830055555', null, 45],
  ['Neha Singh', '9830066666', 'neha@example.com', 120],
];
const customerIds = CUSTOMERS.map(([n, p, e, pts]) =>
  db.prepare('INSERT INTO customers (name, phone, email, loyalty_points, total_orders, total_spent) VALUES (?, ?, ?, ?, ?, ?)')
    .run(n, p, e, pts, rand(2, 12), money(rand(800, 9000))).lastInsertRowid);

/* ------------------------- Historical orders (30 days) ------------------------- */
const waiters = [waiter1Id, waiter2Id, managerId];
const METHODS = ['cash', 'upi', 'upi', 'upi', 'cash', 'cash', 'card', 'online'];
let orderSeq = 0, billSeq = 0;
const nextOrderNo = () => `ORD-${String(++orderSeq).padStart(4, '0')}`;
const nextBillNo = () => `INV-${String(++billSeq).padStart(4, '0')}`;

function createOrder({ tableId, sessionId, dishList, when, status = 'completed', customerId, waiterId, notes, type = 'dine_in' }) {
  let subtotal = 0;
  const items = dishList.map(({ d, qty }) => {
    const unit = d.disc;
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
      customerId ? (CUSTOMERS[customerIds.indexOf(customerId)] || [])[0] : null,
      waiterId || null, subtotal, discount, tax, service, total, happy ? 1 : 0,
      notes || null, iso(when), iso(when));
  const orderId = info.lastInsertRowid;
  const ins = db.prepare(`
    INSERT INTO order_items (order_id, dish_id, dish_name, dish_image, food_type, unit_price, qty, total, notes, addons, size)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', NULL)`);
  for (const it of items) {
    ins.run(orderId, it.d.id, it.d.name, img(DISHES[dishIds.indexOf(it.d)][7]), it.d.foodType, it.unit, it.qty, it.total);
  }
  return { id: orderId, orderNumber, subtotal, discount, tax, service, total, roundOff, when, tableId, customerId, waiterId, status };
}

function createPaidBill(orderList, when, { method, voided = false } = {}) {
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
    const tableId = pick(tableIds);
    const nDishes = rand(1, 4);
    const dishList = [];
    for (let k = 0; k < nDishes; k++) {
      const d = pick(dishIds.filter(x => x.cat !== 'Special Items' || Math.random() < 0.3));
      if (!dishList.find(x => x.d.id === d.id)) dishList.push({ d, qty: rand(1, 3) });
    }
    const useCustomer = Math.random() < 0.5;
    const order = createOrder({
      tableId, sessionId: null, dishList, when, status: 'completed',
      customerId: useCustomer ? pick(customerIds) : null,
      waiterId: pick(waiters),
      type: Math.random() < 0.12 ? (Math.random() < 0.5 ? 'takeaway' : 'delivery') : 'dine_in',
    });
    createPaidBill([order], new Date(when.getTime() + rand(25, 70) * 60000), {});
  }
}

/* ------------------------------ Today's live data ------------------------------ */
const nowDate = new Date();
function todayAt(h, m) { const d = new Date(); d.setHours(h, m, rand(0, 50), 0); return d; }

// A few completed orders earlier today
{
  const startH = Math.max(0, nowDate.getHours() - 7);
  const endH = Math.max(startH + 1, nowDate.getHours());
  for (let i = 0; i < 6; i++) {
    const when = todayAt(rand(startH, endH), rand(0, 59));
    if (when > nowDate) continue;
  const tableId = pick(tableIds);
  const dishList = [];
  for (let k = 0; k < rand(1, 3); k++) {
    const d = pick(dishIds);
    if (!dishList.find(x => x.d.id === d.id)) dishList.push({ d, qty: rand(1, 2) });
  }
  const order = createOrder({
    tableId, sessionId: null, dishList, when, status: 'completed',
    customerId: Math.random() < 0.6 ? pick(customerIds) : null, waiterId: pick(waiters),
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
const dish = (n) => dishByName[n];

// Table T3 — brand new order (status: new) → shows up on KDS immediately
const s3 = openSession(tableIds[2]);
const oNew = createOrder({
  tableId: tableIds[2], sessionId: s3, when: new Date(nowDate.getTime() - 2 * 60000), status: 'new',
  dishList: [{ d: dish('Margherita Pizza'), qty: 1 }, { d: dish('Cappuccino'), qty: 2 }],
  notes: 'Please serve fast, table is in a hurry.',
});
db.prepare('UPDATE orders SET customer_name = ?, customer_phone = ? WHERE id = ?').run('Walk-in Guest', '9830077777', oNew.id);

// Table T5 — preparing
const s5 = openSession(tableIds[4]);
const oPrep = createOrder({
  tableId: tableIds[4], sessionId: s5, when: new Date(nowDate.getTime() - 8 * 60000), status: 'preparing',
  dishList: [{ d: dish('Butter Chicken'), qty: 1 }, { d: dish('Veg Hakka Noodles'), qty: 1 }, { d: dish('Cold Coffee Frappe'), qty: 1 }],
  waiterId: waiter1Id, customerId: customerIds[0],
});
// Table T7 — ready to serve
const s7 = openSession(tableIds[6]);
const oReady = createOrder({
  tableId: tableIds[6], sessionId: s7, when: new Date(nowDate.getTime() - 18 * 60000), status: 'ready',
  dishList: [{ d: dish('Crispy Chicken Burger'), qty: 2 }, { d: dish('Classic Cheese Burger'), qty: 1 }],
  waiterId: waiter2Id,
});
// Table T2 — open bill (2 orders, one already accepted) + an unpaid bill
const s2 = openSession(tableIds[1]);
const oA = createOrder({
  tableId: tableIds[1], sessionId: s2, when: new Date(nowDate.getTime() - 25 * 60000), status: 'served',
  dishList: [{ d: dish('Paneer Tikka Platter'), qty: 1 }, { d: dish('Chicken Spring Rolls'), qty: 1 }],
  waiterId: waiter1Id, customerId: customerIds[3],
});
const oB = createOrder({
  tableId: tableIds[1], sessionId: s2, when: new Date(nowDate.getTime() - 12 * 60000), status: 'served',
  dishList: [{ d: dish('Farmhouse Pizza'), qty: 1 }, { d: dish('Classic Latte'), qty: 2 }],
  waiterId: waiter1Id,
});
// Create the open bill for T2 (unpaid — great for billing demo)
{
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
    .run(billNumber, tableIds[1], s2, subtotal, discount, tax, service, money(total - raw), total, total);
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
      .run(customerIds[i], tableIds[i], 4 + (i % 2), ['Great food!', 'Loved the ambience.', 'Quick service, tasty food.'][i]);
  }
}

/* ------------------------------ Notifications ------------------------------ */
db.prepare("INSERT INTO notifications (type, title, message, data) VALUES ('low_stock', 'Low stock: Dark Chocolate', '1.6 kg remaining (min 2 kg)', '{\"ingredient_id\":16}')").run();
db.prepare("INSERT INTO notifications (type, title, message, data) VALUES ('bill_request', 'Bill requested · Table T9', 'Customer is ready to pay', NULL)").run();
db.prepare("INSERT INTO notifications (type, title, message, data) VALUES ('waiter_request', 'Waiter requested · Table T4', 'Customer needs assistance', NULL)").run();
db.prepare("INSERT INTO notifications (type, title, message, data) VALUES ('payment_completed', 'Payment received · INV-0001', '₹847.00 via UPI', NULL)").run();

/* ------------------------------ Reservations ------------------------------ */
{
  const tonight = new Date(); tonight.setHours(19, 30, 0, 0);
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(13, 0, 0, 0);
  db.prepare("INSERT INTO reservations (customer_name, phone, party_size, reserved_for, table_id, status, notes) VALUES ('Kabir Malhotra', '9830088888', 4, ?, ?, 'confirmed', 'Window seat preferred')")
    .run(iso(tonight), tableIds[5]);
  db.prepare("INSERT INTO reservations (customer_name, phone, party_size, reserved_for, table_id, status) VALUES ('Office Lunch Gang', '9830099999', 6, ?, ?, 'confirmed')")
    .run(iso(tomorrow), tableIds[7]);
}

/* -------------------------------- Attendance -------------------------------- */
for (const uid of [ownerId, managerId, waiter1Id, waiter2Id, kitchenId, cashierId]) {
  const h = rand(8, 10);
  db.prepare("INSERT INTO attendance (user_id, check_in, day) VALUES (?, datetime('now', ?), date('now'))")
    .run(uid, `-${Math.max(0, nowDate.getHours() - h)} hours`);
}

/* -------------------------------- Sync counters -------------------------------- */
{
  const maxOrder = db.prepare("SELECT COALESCE(MAX(CAST(SUBSTR(order_number, 5) AS INTEGER)), 0) m FROM orders").get().m;
  const maxBill = db.prepare("SELECT COALESCE(MAX(CAST(SUBSTR(bill_number, 5) AS INTEGER)), 0) m FROM bills").get().m;
  db.prepare("INSERT INTO counters (name, value) VALUES ('order', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value").run(maxOrder);
  db.prepare("INSERT INTO counters (name, value) VALUES ('bill', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value").run(maxBill);
}

/* -------------------------------- Summary -------------------------------- */
const summary = {
  users: db.prepare('SELECT COUNT(*) c FROM users').get().c,
  categories: db.prepare('SELECT COUNT(*) c FROM categories').get().c,
  dishes: db.prepare('SELECT COUNT(*) c FROM dishes').get().c,
  tables: db.prepare('SELECT COUNT(*) c FROM tables').get().c,
  orders: db.prepare('SELECT COUNT(*) c FROM orders').get().c,
  bills: db.prepare('SELECT COUNT(*) c FROM bills').get().c,
  payments: db.prepare('SELECT COUNT(*) c FROM payments').get().c,
  customers: db.prepare('SELECT COUNT(*) c FROM customers').get().c,
  ingredients: db.prepare('SELECT COUNT(*) c FROM ingredients').get().c,
};
console.log('\n✅ Seed complete:', JSON.stringify(summary, null, 2));
console.log(`\n🔐 Admin login: admin@aromacafe.com / ${PW}`);
console.log('   Roles: owner@aromacafe.com · manager@ · waiter@ · kitchen@ · cashier@ (same password)\n');
console.log('Table QR menu URLs:');
for (const t of db.prepare('SELECT table_number, token FROM tables ORDER BY id LIMIT 4').all()) {
  console.log(`   Table ${t.table_number}: /#/t/${t.token}`);
}
console.log('');
