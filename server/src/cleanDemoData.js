/**
 * One-time removal of the seeded demo dataset from Firestore.
 *
 * The original deployment shipped with a full fictional cafe (7 demo staff
 * accounts with the public `admin123` password, 7 categories, 36 dishes,
 * 12 tables, 30 days of orders/bills/payments/feedback/customers, coupons,
 * suppliers, inventory, branches and reservations). This module detects that
 * dataset and removes it so the site starts with no demo records and no demo
 * credentials. Once the super admin is created from the login screen, real
 * data can be added through the normal admin pages.
 *
 * Run automatically once on server startup (guarded by a marker document), or
 * manually with `npm run clean:demo` from server/.
 */
require('./timezone');
const store = require('./store');
const { invalidateUserCache } = require('./auth');
const { invalidateSettings } = require('./util');
const { invalidateMenuCache } = require('./routes/public');

const MARKER_ID = 'cleanup_demo_v1';
const DEMO_EMAIL_DOMAIN = '@aromacafe.com';
const DEMO_DISH_NAMES = new Set([
  'G.D. Signature Combo', 'Secret Off-Menu Burger', 'Happy Hour Coffee Combo',
  'Royal Makhani Rice Bowl', 'Birthday Brownie Sundae', "Chef's Special Chicken Platter",
]);
const DEMO_CUSTOMER_NAMES = new Set(['Rahul Sharma', 'Priya Verma', 'Sneha Roy', 'Kabir Malhotra']);
const DEMO_SUPPLIERS = new Set(['FreshFarm Produce', 'Dairy Day Foods', 'Sunrise Beverages']);

const markerRef = () => store.ref('counters', MARKER_ID);

/** Return the reasons the current database looks like the seeded demo dataset. */
async function detectDemoData() {
  const reasons = [];
  const [settings, users, dishes, customers, suppliers] = await Promise.all([
    store.getById('settings', 1),
    store.list('users'),
    store.list('dishes'),
    store.list('customers'),
    store.list('suppliers'),
  ]);

  if (settings && settings.cafe_name === 'G.D. & Co. Cafe' && settings.email === 'hello@aromacafe.com') {
    reasons.push('demo settings');
  }
  if (users.some((u) => String(u.email || '').toLowerCase().endsWith(DEMO_EMAIL_DOMAIN))) {
    reasons.push('demo staff accounts');
  }
  if (dishes.some((d) => DEMO_DISH_NAMES.has(d.dish_name))) {
    reasons.push('demo dishes');
  }
  if (customers.some((c) => DEMO_CUSTOMER_NAMES.has(c.name))) {
    reasons.push('demo customers');
  }
  if (suppliers.some((s) => DEMO_SUPPLIERS.has(s.name))) {
    reasons.push('demo suppliers');
  }
  return reasons;
}

/**
 * Remove every demo collection and reset counters/unique claims.
 * Only runs when demo data is detected unless `force` is set.
 */
async function cleanDemoData({ force = false } = {}) {
  const reasons = await detectDemoData();
  if (!reasons.length && !force) {
    return { cleaned: false, reasons: [] };
  }
  const removed = {};
  for (const name of store.COLLECTIONS) {
    removed[name] = await store.deleteAll(name);
  }
  // One-time marker so a later restart does not wipe a real cafe's data.
  await markerRef().set({
    name: MARKER_ID, value: 1, cleaned_at: store.nowISO(),
  });
  invalidateUserCache();
  invalidateSettings();
  invalidateMenuCache();
  return { cleaned: true, reasons, removed };
}

/** Called once on server startup; never throws and never touches a real cafe. */
async function maybeCleanDemoData() {
  if (process.env.NODE_ENV === 'test') return null;
  try {
    if ((await markerRef().get()).exists) return null;
    const reasons = await detectDemoData();
    if (!reasons.length) {
      await markerRef().set({ name: MARKER_ID, value: 1, cleaned_at: store.nowISO() });
      return null;
    }
    const result = await cleanDemoData({ force: true });
    console.log(`[setup] Removed seeded demo data (${reasons.join(', ')}).`);
    console.log('[setup] Open the app to create your own super admin account.');
    return result;
  } catch (e) {
    console.error('[setup] Demo data cleanup did not complete:', e && (e.message || e));
    return null;
  }
}

module.exports = { cleanDemoData, maybeCleanDemoData, detectDemoData, MARKER_ID };

if (require.main === module) {
  cleanDemoData({ force: process.argv.includes('--force') })
    .then((r) => {
      if (r.cleaned) console.log('Demo data removed:', JSON.stringify(r.removed));
      else console.log('No demo data detected — nothing removed.');
      process.exit(0);
    })
    .catch((e) => { console.error('Cleanup failed:', e); process.exit(1); });
}
