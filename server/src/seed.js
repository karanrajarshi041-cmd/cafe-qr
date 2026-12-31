/**
 * Demo seed data for Firestore — run:  npm run seed        (skips if already seeded)
 *                                   force:  npm run seed -- --force   (wipes & reseeds)
 *
 * The menu/staff/tables below are the same dataset the old SQLite seed used;
 * dish images are the files committed under server/uploads/menu/ (served at
 * /uploads/menu/...). Upload those to Firebase Storage later if you want
 * them to survive an ephemeral filesystem — see README/Firebase guide.
 */
require('./timezone');
const crypto = require('crypto');
const store = require('./store');
const unique = require('./unique');
const { hashPassword } = require('./auth');

const FORCE = process.argv.includes('--force');
const img = (n) => `/uploads/menu/${n}`;
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const now = store.nowISO;

async function wipeAll() {
  for (const name of store.COLLECTIONS) {
    await store.deleteAll(name);
  }
  console.log('Wiped existing data.');
}

async function main() {
  const existingUsers = await store.list('users');
  if (existingUsers.length > 0 && !FORCE) {
    console.log('Database already seeded. Use `npm run seed -- --force` to wipe and reseed.');
    return;
  }
  if (FORCE) await wipeAll();

  /* ------------------------------- Settings ------------------------------- */
  await store.setWithId('settings', 1, {
    cafe_name: 'G.D. & Co. Cafe',
    tagline: 'Freshly Brewed Happiness',
    logo: '/uploads/logo.png',
    address: '21 Park Street, Kolkata — 700016',
    phone: '+91 98300 12345',
    email: 'hello@aromacafe.com',
    primary_color: '#7c4a21',
    accent_color: '#d99b2f',
    currency: 'INR',
    gst_enabled: 1, gst_percent: 5,
    service_charge_enabled: 1, service_charge_percent: 5,
    invoice_footer: 'Thank you for visiting G.D. & Co. Cafe! Please come again.',
    qr_color: '#3b2314', qr_bg_color: '#ffffff',
    whatsapp_enabled: 1, whatsapp_number: '919830012345',
    happy_hour_enabled: 1, happy_hour_start: '16:00', happy_hour_end: '18:00', happy_hour_percent: 10,
    loyalty_percent: 2,
    table_session_timeout_min: 180,
    updated_at: now(),
  });

  /* ------------------------------- Branches ------------------------------- */
  const branch1 = await store.add('branches', {
    name: 'Park Street Flagship', address: '21 Park Street, Kolkata', phone: '+91 98300 12345',
    is_active: 1, created_at: now(),
  });
  await store.add('branches', {
    name: 'Salt Lake Outlet', address: 'Sector V, Salt Lake, Kolkata', phone: '+91 98300 67890',
    is_active: 1, created_at: now(),
  });

  /* -------------------------------- Staff -------------------------------- */
  const PW = process.env.SEED_ADMIN_PASSWORD || 'admin123';
  async function mkUser(name, email, role, color) {
    const user = await store.add('users', {
      name, email, phone: null,
      password_hash: hashPassword(PW),
      role, branch_id: branch1.id, is_active: 1,
      avatar_color: color, created_at: now(), last_login: null,
    });
    // Claimed so later API creates cannot add a second account on this email.
    await unique.claim('user_email', email, user.id);
    await store.add('activity_logs', {
      user_id: user.id, action: 'seed', details: `Demo account created (${role})`,
      ip: '', created_at: now(),
    });
    return user.id;
  }
  const adminId = await mkUser('System Administrator', 'admin@aromacafe.com', 'super_admin', '#1f2937');
  const ownerId = await mkUser('Cafe Owner', 'owner@aromacafe.com', 'owner', '#7c4a21');
  const managerId = await mkUser('Store Manager', 'manager@aromacafe.com', 'manager', '#0e7490');
  const waiter1Id = await mkUser('Ravi Kumar', 'waiter@aromacafe.com', 'waiter', '#b45309');
  const waiter2Id = await mkUser('Sita Devi', 'waiter2@aromacafe.com', 'waiter', '#be185d');
  const kitchenId = await mkUser('Chef Mohan', 'kitchen@aromacafe.com', 'kitchen', '#15803d');
  const cashierId = await mkUser('Anita Sen', 'cashier@aromacafe.com', 'cashier', '#6d28d9');
  void adminId; void ownerId; void kitchenId; void cashierId;

  /* ------------------------------ Categories ------------------------------ */
  const CATS = ['Starters', 'Main Course', 'Fast Food', 'Pizza & Burger', 'Beverages', 'Desserts', 'Special Items'];
  const catIds = {};
  for (let i = 0; i < CATS.length; i++) {
    const name = CATS[i];
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const cat = await store.add('categories', {
      name, slug, image: null, sort_order: i + 1, is_active: 1, created_at: now(),
    });
    await unique.claim('category_slug', slug, cat.id);
    catIds[name] = cat.id;
  }

  /* -------------------------------- Dishes -------------------------------- */
  const CHEESE = [{ name: 'Extra Cheese', price: 40 }, { name: 'Jalapeños', price: 30 }, { name: 'Butter Dip', price: 20 }];
  const NAAN = [{ name: 'Extra Butter Naan', price: 30 }, { name: 'Extra Gravy', price: 40 }];
  const CREAM = [{ name: 'Whipped Cream', price: 25 }, { name: 'Chocolate Sauce', price: 20 }, { name: 'Ice Cream Scoop', price: 40 }];
  const PIZZA_SIZES = [{ name: 'Small 7"', price_delta: 0 }, { name: 'Medium 10"', price_delta: 80 }, { name: 'Large 13"', price_delta: 160 }];
  const BEV_SIZES = [{ name: 'Regular', price_delta: 0 }, { name: 'Large', price_delta: 40 }];

  const DISHES = [
    ['Crispy Vegetable Samosa', 'Golden fried samosas stuffed with spiced potatoes & peas, served with mint chutney.', 'Starters', 'veg', 49, null, 8, 'starter-1.png', 1, 'available', [], [], 0, 0, 0],
    ['Paneer Tikka Platter', 'Smoky charcoal-grilled cottage cheese chunks with peppers and onion.', 'Starters', 'veg', 149, 129, 15, 'starter-2.jpg', 1, 'available', [{ name: 'Extra Paneer', price: 60 }], [], 1, 1, 210],
    ['Chicken Spring Rolls', 'Crispy rolls filled with shredded chicken, cabbage and Asian sauces.', 'Starters', 'non-veg', 119, null, 12, 'starter-3.jpg', 0, 'available', [{ name: 'Schezwan Dip', price: 15 }], [], 0, 1, 0],
    ['Chilli Paneer Dry', 'Wok-tossed paneer cubes with bell peppers, garlic and chilli sauce.', 'Starters', 'veg', 159, null, 15, 'starter-2.jpg', 0, 'available', [], [], 0, 2, 0],
    ['Tandoori Chicken Wings', 'Char-grilled wings marinated overnight in yogurt & secret spices.', 'Starters', 'non-veg', 189, null, 20, 'starter-3.jpg', 0, 'temporarily_unavailable', [{ name: 'Extra Dip', price: 20 }], [], 0, 2, 0],
    ['Butter Chicken', 'Our signature — tandoori chicken simmered in a velvety tomato-butter cream gravy. Served with naan.', 'Main Course', 'non-veg', 299, 269, 25, 'main-1.jpg', 1, 'available', NAAN, [{ name: 'Half', price_delta: 0 }, { name: 'Full', price_delta: 150 }], 1, 1, 320],
    ['Home-style Chicken Curry', 'Homestyle chicken curry with onions, tomatoes and whole spices — tastes like Sunday lunch.', 'Main Course', 'non-veg', 249, null, 25, 'main-3.jpg', 0, 'available', NAAN, [], 0, 1, 0],
    ['Chicken Handi & Butter Naan', 'Slow-cooked creamy chicken handi topped with kasuri methi, with two butter naans.', 'Main Course', 'non-veg', 329, null, 30, 'main-4.jpg', 0, 'available', NAAN, [], 0, 1, 0],
    ['Paneer Lababdar', 'Cottage cheese in a rich onion-tomato masala with cream and cashew paste.', 'Main Course', 'veg', 259, null, 20, 'starter-2.jpg', 0, 'available', NAAN, [], 0, 1, 0],
    ['Royal Makhani Rice Bowl', 'Butter chicken gravy over aromatic basmati rice with a garlic naan on the side.', 'Main Course', 'non-veg', 289, null, 22, 'main-2.jpg', 0, 'available', [], [], 0, 0, 0],
    ['Veg Hakka Noodles', 'Street-style stir-fried noodles with crunchy vegetables and soy-vinegar sauce.', 'Fast Food', 'veg', 149, null, 12, 'fastfood-1.jpg', 1, 'available', [{ name: 'Extra Noodles', price: 40 }, { name: 'Fried Egg', price: 25 }], [], 1, 1, 0],
    ['Chilli Garlic Noodles', 'Garlic-forward noodles tossed with chilli oil, spring onion and crunchy greens.', 'Fast Food', 'veg', 159, 139, 12, 'fastfood-2.jpg', 0, 'available', [{ name: 'Extra Veggies', price: 30 }], [], 0, 2, 0],
    ['Chicken Fried Rice', 'Wok-fried long-grain rice with shredded chicken, egg and scallions.', 'Fast Food', 'non-veg', 179, null, 15, 'fastfood-3.jpg', 0, 'available', [{ name: 'Fried Egg', price: 25 }], [], 0, 0, 0],
    ['Veg Manchurian Combo', 'Veg manchurian dry with fried rice — the classic Indo-Chinese duo.', 'Fast Food', 'veg', 169, null, 18, 'fastfood-4.jpg', 0, 'sold_out', [], [], 0, 2, 0],
    ['Margherita Pizza', 'Classic wood-fired pizza with San Marzano tomato, mozzarella and fresh basil.', 'Pizza & Burger', 'veg', 219, 189, 20, 'pizza-1.jpg', 1, 'available', CHEESE, PIZZA_SIZES, 1, 0, 260],
    ['Farmhouse Pizza', 'Loaded with onion, capsicum, mushroom, corn and extra mozzarella.', 'Pizza & Burger', 'veg', 299, null, 22, 'pizza-2.jpg', 0, 'available', CHEESE, PIZZA_SIZES, 0, 0, 0],
    ['Chicken Pepperoni Pizza', 'Double pepperoni, oregano and mozzarella on our signature crust.', 'Pizza & Burger', 'non-veg', 349, 319, 22, 'pizza-3.jpg', 1, 'available', CHEESE, PIZZA_SIZES, 1, 0, 0],
    ['Classic Cheese Burger', 'Toasted bun, melted cheese, lettuce, tomato and our secret sauce.', 'Pizza & Burger', 'veg', 149, null, 10, 'burger-1.jpg', 1, 'available', [{ name: 'Extra Patty', price: 50 }, { name: 'Cheese Slice', price: 30 }], [], 1, 0, 0],
    ['Crispy Chicken Burger', 'Golden fried chicken fillet with mayo and pickles in a brioche bun.', 'Pizza & Burger', 'non-veg', 189, 159, 12, 'burger-2.jpg', 1, 'available', [{ name: 'Extra Patty', price: 60 }, { name: 'Cheese Slice', price: 30 }], [], 1, 1, 0],
    ['Peri Peri Paneer Burger', 'Grilled paneer steak with fiery peri peri sauce and crunchy onions.', 'Pizza & Burger', 'veg', 169, null, 12, 'burger-3.jpg', 0, 'available', [{ name: 'Extra Paneer', price: 50 }], [], 0, 2, 0],
    ['Grilled Chicken Burger', 'Smoky grilled chicken patty, caramelised onion and cheddar.', 'Pizza & Burger', 'non-veg', 209, null, 14, 'burger-4.jpg', 0, 'available', [{ name: 'Extra Patty', price: 60 }], [], 0, 1, 0],
    ['Cappuccino', 'Double espresso with steamed milk foam — dusted with cocoa.', 'Beverages', 'veg', 139, null, 5, 'coffee-1.jpg', 1, 'available', [{ name: 'Extra Shot', price: 40 }, { name: 'Oat Milk', price: 30 }], BEV_SIZES, 1, 0, 0],
    ['Classic Latte', 'Smooth, milky and mellow — our house blend with velvety microfoam.', 'Beverages', 'veg', 149, null, 5, 'coffee-2.jpg', 0, 'available', [{ name: 'Extra Shot', price: 40 }, { name: 'Oat Milk', price: 30 }], BEV_SIZES, 0, 0, 0],
    ['Cold Coffee Frappe', 'Blended iced coffee with ice cream and a swirl of chocolate.', 'Beverages', 'veg', 179, 159, 6, 'coffee-3.jpg', 1, 'available', CREAM, BEV_SIZES, 1, 0, 0],
    ['Fresh Strawberry Juice', 'Cold-pressed strawberries — no sugar, no water, all fruit.', 'Beverages', 'veg', 129, null, 5, 'juice-1.jpg', 0, 'available', [{ name: 'Honey', price: 15 }], [], 0, 0, 0],
    ['Green Detox Smoothie', 'Spinach, apple, cucumber and mint blended with yogurt.', 'Beverages', 'veg', 159, null, 6, 'juice-3.jpg', 0, 'available', [], [], 0, 0, 0],
    ['Berry Blast Smoothie', 'Mixed berries, banana and almond milk — thick and refreshing.', 'Beverages', 'veg', 169, null, 6, 'juice-4.jpg', 0, 'available', [{ name: 'Chia Seeds', price: 25 }], [], 0, 0, 0],
    ['Dark Chocolate Cake Slice', '70% dark chocolate sponge layered with ganache and a raspberry hint.', 'Desserts', 'veg', 179, 149, 8, 'dessert-1.jpg', 1, 'available', CREAM, [], 1, 0, 240],
    ['Molten Chocolate Cake', 'Warm fondant cake with a gooey chocolate centre — served with vanilla scoop.', 'Desserts', 'veg', 199, null, 12, 'dessert-2.jpg', 0, 'available', CREAM, [], 1, 0, 0],
    ['Chocolate Chip Pastry', 'Buttery pastry packed with dark chocolate chips.', 'Desserts', 'veg', 99, null, 5, 'dessert-3.jpg', 0, 'sold_out', [], [], 0, 0, 0],
    ['Belgian Chocolate Brownie', 'Fudgy brownie topped with Belgian chocolate drizzle and nuts.', 'Desserts', 'veg', 169, null, 8, 'dessert-4.jpg', 0, 'available', [{ name: 'Ice Cream Scoop', price: 40 }], [], 0, 0, 0],
    ["Chef's Special Chicken Platter", 'A royal platter of butter chicken, handi curry, 2 naans, rice and dessert.', 'Special Items', 'non-veg', 499, 449, 30, 'main-2.jpg', 1, 'available', [], [{ name: 'For 1', price_delta: 0 }, { name: 'For 2', price_delta: 350 }], 1, 1, 0],
    ['G.D. Signature Combo', 'Grilled chicken burger + fries + cold coffee — the café bestseller combo.', 'Special Items', 'non-veg', 349, 299, 18, 'burger-4.jpg', 1, 'available', [], [], 1, 0, 0],
    ['Birthday Brownie Sundae', 'Brownie, two scoops, whipped cream, sprinkles and a candle on request.', 'Special Items', 'veg', 249, null, 10, 'dessert-4.jpg', 0, 'available', CREAM, [], 0, 0, 0],
    ['Happy Hour Coffee Combo', 'Any cold coffee + 2 samosas at happy-hour pricing (4–6 PM).', 'Special Items', 'veg', 199, 149, 8, 'coffee-4.jpg', 0, 'available', [], [], 0, 0, 0],
    ['Secret Off-Menu Burger', 'Ask your waiter — the kitchen experiments only.', 'Special Items', 'veg', 259, null, 15, 'burger-3.jpg', 0, 'hidden', [], [], 0, 0, 0],
  ];

  const dishIds = [];
  for (const [name, desc, cat, foodType, price, disc, prep, image, best, avail, addons, sizes, spicy, lvl, cals] of DISHES) {
    const dish = await store.add('dishes', {
      dish_name: name,
      description: desc,
      category_id: catIds[cat],
      food_type: foodType,
      price, discount_price: disc,
      preparation_time: prep,
      availability_status: avail,
      dish_image: img(image),
      addons, sizes,
      is_bestseller: best,
      spicy_level: lvl,
      calories: cals || null,
      rating: Number((3.9 + Math.random() * 1.1).toFixed(1)),
      available_from: null, available_until: null,
      created_at: now(), updated_at: now(), deleted_at: null,
    });
    void spicy;
    dishIds.push({ id: dish.id, name, cat, foodType, price, disc: disc ?? price, discount_price: disc, prep, image: img(image), food_type: foodType });
  }
  const dishByName = Object.fromEntries(dishIds.map((d) => [d.name, d]));

  /* -------------------------------- Tables -------------------------------- */
  const tableIds = [];
  const tableDocs = [];
  const AREA = ['Indoor', 'Indoor', 'Indoor', 'Terrace', 'Terrace', 'Outdoor'];
  for (let i = 1; i <= 12; i++) {
    const token = `tbl${String(i).padStart(2, '0')}_${crypto.randomBytes(8).toString('hex')}`;
    const seats = i % 4 === 0 ? 6 : (i % 3 === 0 ? 2 : 4);
    const table = await store.add('tables', {
      table_number: `T${i}`, seats, area: AREA[i % AREA.length],
      branch_id: branch1.id, is_active: 1, status: 'available',
      token, created_at: now(),
    });
    await unique.claim('table_number', table.table_number, table.id);
    await unique.claim('table_token', token, table.id);
    tableIds.push(table.id);
    tableDocs.push(table);
  }

  /* --------------------------- Suppliers & Stock --------------------------- */
  const sup1 = await store.add('suppliers', { name: 'FreshFarm Produce', phone: '+91 98000 11111', email: 'orders@freshfarm.in', address: 'Howrah Mandi, Kolkata', created_at: now() });
  const sup2 = await store.add('suppliers', { name: 'Dairy Day Foods', phone: '+91 98000 22222', email: 'sales@dairyday.in', address: 'Behala, Kolkata', created_at: now() });
  const sup3 = await store.add('suppliers', { name: 'Sunrise Beverages', phone: '+91 98000 33333', email: 'hello@sunrise.co.in', address: 'Salt Lake Sector V', created_at: now() });

  const INGREDIENTS = [
    ['Paneer', 'kg', 14, 5, 340, sup2.id], ['Chicken (Whole)', 'kg', 22, 8, 260, sup1.id],
    ['Butter', 'kg', 9, 3, 520, sup2.id], ['Fresh Cream', 'l', 7, 4, 90, sup2.id],
    ['Tomatoes', 'kg', 16, 6, 40, sup1.id], ['Onions', 'kg', 18, 6, 35, sup1.id],
    ['Maida (Flour)', 'kg', 25, 8, 45, sup1.id], ['Mozzarella Cheese', 'kg', 6, 3, 620, sup2.id],
    ['Basmati Rice', 'kg', 30, 10, 95, sup1.id], ['Noodles', 'kg', 12, 5, 80, sup1.id],
    ['Coffee Beans', 'kg', 3.5, 2, 1200, sup3.id], ['Milk', 'l', 24, 10, 56, sup2.id],
    ['Sugar', 'kg', 20, 5, 48, sup1.id], ['Cooking Oil', 'l', 15, 5, 130, sup1.id],
    ['Masala Mix', 'kg', 4, 2, 450, sup1.id], ['Dark Chocolate', 'kg', 1.6, 2, 780, sup2.id],
    ['Pizza Base', 'pcs', 40, 15, 32, sup1.id], ['Burger Buns', 'pcs', 48, 20, 14, sup1.id],
    ['Potatoes', 'kg', 12, 5, 28, sup1.id], ['Mint & Coriander', 'kg', 2.4, 1, 120, sup1.id],
  ];
  const ingIds = {};
  for (const [name, unit, qty, min, cost, sup] of INGREDIENTS) {
    const ing = await store.add('ingredients', {
      name, unit, quantity: qty, min_quantity: min, cost_per_unit: cost, supplier_id: sup, updated_at: now(),
    });
    ingIds[name] = ing.id;
    await store.add('stock_movements', {
      ingredient_id: ing.id, change: qty, type: 'initial',
      reference: null, note: 'Opening stock', user_id: null, created_at: now(),
    });
  }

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
      if (ingIds[ing]) await store.add('recipes', { dish_id: d.id, ingredient_id: ingIds[ing], quantity: qty });
    }
  }

  /* -------------------------------- Coupons -------------------------------- */
  for (const [code, type, value, minOrder, maxUses, expires] of [
    ['WELCOME10', 'percent', 10, 199, 500, '2027-12-31'],
    ['FLAT50', 'flat', 50, 499, 200, '2027-12-31'],
    ['HUNGRY20', 'percent', 20, 799, 50, '2027-06-30'],
  ]) {
    const coupon = await store.add('coupons', {
      code, type, value, min_order: minOrder, max_uses: maxUses, used_count: 0,
      expires_at: expires, is_active: 1, created_at: now(),
    });
    await unique.claim('coupon_code', code, coupon.id);
  }

  /* ----------------------- Demo customers, orders & bills ---------------------- */
  const { generateDemoData } = require('./demoData');
  const demoSummary = await generateDemoData({
    dishes: dishIds,
    tables: tableIds.map((id, i) => ({ id, table_number: `T${i + 1}` })),
    waiters: [waiter1Id, waiter2Id, managerId],
  });
  console.log('Demo data generated:', JSON.stringify(demoSummary));

  /* -------------------------------- Attendance -------------------------------- */
  const nowDate = new Date();
  for (const uid of [ownerId, managerId, waiter1Id, waiter2Id, kitchenId, cashierId]) {
    const h = rand(8, 10);
    const checkIn = new Date(nowDate.getTime() - Math.max(0, nowDate.getHours() - h) * 3600 * 1000);
    await store.add('attendance', {
      user_id: uid, check_in: checkIn.toISOString(), check_out: null,
      status: 'present', day: store.todayISO(), created_at: now(),
    });
  }

  /* -------------------------------- Summary -------------------------------- */
  const summary = {
    users: (await store.list('users')).length,
    categories: (await store.list('categories')).length,
    dishes: (await store.list('dishes')).filter((d) => !d.deleted_at).length,
    tables: (await store.list('tables')).length,
    orders: (await store.list('orders')).length,
    bills: (await store.list('bills')).length,
    payments: (await store.list('payments')).length,
    customers: (await store.list('customers')).length,
    ingredients: (await store.list('ingredients')).length,
  };
  console.log('\n✅ Seed complete:', JSON.stringify(summary, null, 2));
  console.log(`\n🔐 Admin login: admin@aromacafe.com / ${PW}`);
  console.log('   Roles: owner@aromacafe.com · manager@ · waiter@ · kitchen@ · cashier@ (same password)\n');
  console.log('Table QR menu URLs:');
  for (const t of tableDocs.slice(0, 4)) {
    console.log(`   Table ${t.table_number}: /#/t/${t.token}`);
  }
  console.log('');
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error('Seed failed:', e); process.exit(1); });
