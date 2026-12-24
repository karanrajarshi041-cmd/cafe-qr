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

/* ----------------------- Demo customers, orders & bills ---------------------- */
/* Generated by src/demoData.js — the exact dataset the "Reset demo data"      */
/* admin action regenerates, so the seed and the reset button stay in sync.     */
const nowDate = new Date();
const { generateDemoData } = require('./demoData');
const demoSummary = generateDemoData({
  dishes: dishIds.map((d, i) => ({ ...d, image: img(DISHES[i][7]) })),
  tables: tableIds.map((id, i) => ({ id, table_number: `T${i + 1}` })),
  waiters: [waiter1Id, waiter2Id, managerId],
});
console.log('Demo data generated:', JSON.stringify(demoSummary));

/* -------------------------------- Attendance -------------------------------- */
for (const uid of [ownerId, managerId, waiter1Id, waiter2Id, kitchenId, cashierId]) {
  const h = rand(8, 10);
  db.prepare("INSERT INTO attendance (user_id, check_in, day) VALUES (?, datetime('now', ?), date('now'))")
    .run(uid, `-${Math.max(0, nowDate.getHours() - h)} hours`);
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
