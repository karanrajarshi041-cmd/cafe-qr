/**
 * Menu Management: categories + dishes (full CRUD, bulk ops, recipes, live sync).
 * Dish images go to Firebase Storage when available (disk fallback locally).
 */
const express = require('express');
const path = require('path');
const multer = require('multer');
const store = require('../store');
const unique = require('../unique');
const { requireAuth, requireRole, audit } = require('../auth');
const { invalidateMenuCache } = require('./public');
const { invalidateRecipeCache } = require('./orders');

const router = express.Router();
const ah = store.ah;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^image\/(png|jpe?g|webp|gif|svg\+xml|avif)$/.test(file.mimetype) || file.mimetype === 'image/svg+xml') cb(null, true);
    else cb(new Error('Only image files are allowed (jpg, png, webp, gif, svg)'));
  },
});

const ADMIN_ROLES = ['owner', 'manager'];

function serializeDish(d, categoryName) {
  if (!d) return d;
  return {
    ...d,
    addons: store.parseArray(d.addons),
    sizes: store.parseArray(d.sizes),
    category_name: d.category_name ?? categoryName ?? null,
    price: Number(d.price),
    discount_price: d.discount_price == null ? null : Number(d.discount_price),
  };
}

async function dishRow(id) {
  const d = await store.getById('dishes', id);
  if (!d) return null;
  let categoryName = d.category_name || null;
  if (categoryName === null && d.category_id != null) {
    const c = await store.getById('categories', d.category_id);
    categoryName = c ? c.name : null;
  }
  return serializeDish(d, categoryName);
}

function slugify(name) {
  return String(name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

/** Validate & normalize dish payload shared by create/update. */
async function validateDish(body, { partial = false } = {}) {
  const errors = [];
  const out = {};
  if (!partial || body.dish_name !== undefined) {
    const name = String(body.dish_name || '').trim();
    if (!name) errors.push('Dish name is required');
    else if (name.length > 120) errors.push('Dish name must be 120 characters or fewer');
    else out.dish_name = name;
  }
  if (body.description !== undefined) out.description = String(body.description || '').slice(0, 1000);
  if (!partial || body.price !== undefined) {
    const price = Number(body.price);
    if (!Number.isFinite(price) || price < 0) errors.push('A valid price is required');
    else out.price = price;
  }
  if (body.discount_price !== undefined && body.discount_price !== null && body.discount_price !== '') {
    const dp = Number(body.discount_price);
    if (!Number.isFinite(dp) || dp < 0) errors.push('Discount price must be a positive number');
    else if (out.price !== undefined && dp >= out.price) errors.push('Discount price must be lower than the regular price');
    else out.discount_price = dp;
  } else if (body.discount_price === null || body.discount_price === '') out.discount_price = null;
  if (body.category_id !== undefined && body.category_id !== null && body.category_id !== '') {
    const cid = Number(body.category_id);
    const cat = Number.isFinite(cid) ? await store.getById('categories', cid) : null;
    if (!cat) errors.push('Selected category does not exist');
    else out.category_id = cid;
  } else if (body.category_id === null || body.category_id === '') {
    out.category_id = null;
  }
  if (body.food_type !== undefined) {
    if (!['veg', 'non-veg'].includes(body.food_type)) errors.push('Food type must be veg or non-veg');
    else out.food_type = body.food_type;
  }
  if (body.preparation_time !== undefined) {
    const pt = Number(body.preparation_time);
    if (!Number.isFinite(pt) || pt < 0 || pt > 600) errors.push('Preparation time must be between 0 and 600 minutes');
    else out.preparation_time = Math.round(pt);
  }
  if (body.availability_status !== undefined) {
    const allowed = ['available', 'sold_out', 'temporarily_unavailable', 'hidden'];
    if (!allowed.includes(body.availability_status)) errors.push('Invalid availability status');
    else out.availability_status = body.availability_status;
  }
  if (body.addons !== undefined) {
    const addons = body.addons;
    if (!Array.isArray(addons)) errors.push('Add-ons must be an array');
    else {
      out.addons = addons.filter((a) => a && typeof a.name === 'string' && a.name.trim())
        .map((a) => ({ name: String(a.name).trim().slice(0, 60), price: Math.max(0, Number(a.price) || 0) }));
    }
  }
  if (body.sizes !== undefined) {
    const sizes = body.sizes;
    if (!Array.isArray(sizes)) errors.push('Portion sizes must be an array');
    else {
      out.sizes = sizes.filter((s) => s && typeof s.name === 'string' && s.name.trim())
        .map((s) => ({ name: String(s.name).trim().slice(0, 60), price_delta: Number(s.price_delta) || 0 }));
    }
  }
  if (body.is_bestseller !== undefined) {
    const truthy = [true, 1, '1', 'true'].includes(body.is_bestseller);
    out.is_bestseller = truthy ? 1 : 0;
  }
  if (body.spicy_level !== undefined) out.spicy_level = Math.min(3, Math.max(0, Number(body.spicy_level) || 0));
  if (body.calories !== undefined && body.calories !== null && body.calories !== '') out.calories = Number(body.calories) || null;
  else if (body.calories === null || body.calories === '') out.calories = null;
  if (body.available_from !== undefined) out.available_from = body.available_from || null;
  if (body.available_until !== undefined) out.available_until = body.available_until || null;
  return { errors, values: out };
}

async function uploadDishImage(file) {
  const ext = (path.extname(file.originalname) || '.jpg').toLowerCase();
  const filename = `dish-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
  return store.uploadBuffer(file.buffer, filename, file.mimetype);
}

function parseJsonFieldBody(body) {
  const out = { ...body };
  for (const key of ['addons', 'sizes']) {
    if (typeof out[key] === 'string') { try { out[key] = JSON.parse(out[key]); } catch { out[key] = []; } }
  }
  return out;
}

/* ----------------------------- Categories ----------------------------- */

/** GET /api/menu/categories — full list for admin (login required; every caller is an admin page). */
router.get('/categories', requireAuth, ah(async (_req, res) => {
  const [cats, dishes] = await Promise.all([store.list('categories'), store.list('dishes')]);
  const counts = new Map();
  for (const d of dishes) {
    if (d.deleted_at) continue;
    if (d.category_id != null) counts.set(Number(d.category_id), (counts.get(Number(d.category_id)) || 0) + 1);
  }
  const rows = cats
    .map((c) => ({ ...c, dish_count: counts.get(Number(c.id)) || 0 }))
    .sort((a, b) => (Number(a.sort_order) - Number(b.sort_order)) || (Number(a.id) - Number(b.id)));
  res.json(rows);
}));

/** POST /api/menu/categories */
router.post('/categories', requireAuth, requireRole(...ADMIN_ROLES), ah(async (req, res) => {
  const { name, image, sort_order, is_active } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Category name is required' });
  const slug = slugify(name);
  const existing = await store.findOneWhere('categories', 'slug', slug);
  if (existing) return res.status(409).json({ error: 'A category with this name already exists' });
  // Two managers adding "Coffee" at the same time used to create two
  // categories with the same slug — claim it atomically instead.
  const categoryId = await store.reserveIds('categories', 1);
  if (!await unique.claim('category_slug', slug, categoryId)) {
    return res.status(409).json({ error: 'A category with this name already exists' });
  }
  let cat;
  try {
    cat = await store.setWithId('categories', categoryId, {
      name: String(name).trim(), slug, image: image || null,
      sort_order: Number(sort_order) || 0,
      is_active: is_active === false ? 0 : 1,
      created_at: store.nowISO(),
    });
  } catch (e) {
    await unique.release('category_slug', slug, categoryId);
    throw e;
  }
  invalidateMenuCache();
  await audit(req, 'category_create', name);
  res.status(201).json(cat);
}));

/** PUT /api/menu/categories/:id */
router.put('/categories/:id', requireAuth, requireRole(...ADMIN_ROLES), ah(async (req, res) => {
  const cat = await store.getById('categories', req.params.id);
  if (!cat) return res.status(404).json({ error: 'Category not found' });
  const { name, image, sort_order, is_active } = req.body || {};
  const slug = name ? slugify(name) : cat.slug;
  const slugChanged = slug !== cat.slug;
  const clash = await store.findOneWhere('categories', 'slug', slug);
  if (clash && Number(clash.id) !== Number(cat.id)) return res.status(409).json({ error: 'A category with this name already exists' });
  if (slugChanged && !await unique.claim('category_slug', slug, cat.id)) {
    return res.status(409).json({ error: 'A category with this name already exists' });
  }
  let updated;
  try {
    updated = await store.update('categories', cat.id, {
      name: name ? String(name).trim() : cat.name,
      slug,
      image: image !== undefined ? image : cat.image,
      sort_order: sort_order !== undefined ? Number(sort_order) || 0 : cat.sort_order,
      is_active: is_active !== undefined ? (is_active ? 1 : 0) : cat.is_active,
    });
  } catch (e) {
    if (slugChanged) await unique.release('category_slug', slug, cat.id);
    throw e;
  }
  if (slugChanged) await unique.release('category_slug', cat.slug, cat.id);
  invalidateMenuCache();
  await audit(req, 'category_update', String(name || cat.name));
  res.json(updated);
}));

/** DELETE /api/menu/categories/:id — dishes keep their history (category set to NULL). */
router.delete('/categories/:id', requireAuth, requireRole(...ADMIN_ROLES), ah(async (req, res) => {
  const cat = await store.getById('categories', req.params.id);
  if (!cat) return res.status(404).json({ error: 'Category not found' });
  const dishes = await store.findWhere('dishes', 'category_id', Number(cat.id));
  await Promise.all(dishes.map((d) => store.update('dishes', d.id, { category_id: null, updated_at: store.nowISO() })));
  await store.remove('categories', cat.id);
  await unique.release('category_slug', cat.slug, cat.id);
  invalidateMenuCache();
  await audit(req, 'category_delete', cat.name);
  res.json({ message: 'Category deleted' });
}));

/* ------------------------------- Dishes ------------------------------- */

/** GET /api/menu/dishes — admin list with search/filter/sort. */
router.get('/dishes', requireAuth, ah(async (req, res) => {
  const { q, category, food_type, availability, min_price, max_price, sort, include_deleted } = req.query;
  let rows = await store.list('dishes');
  if (include_deleted !== '1') rows = rows.filter((d) => !d.deleted_at);
  if (q) {
    const needle = String(q).toLowerCase();
    rows = rows.filter((d) => [d.dish_name, d.description].some((v) => v && String(v).toLowerCase().includes(needle)));
  }
  if (category) rows = rows.filter((d) => Number(d.category_id) === Number(category));
  if (food_type) rows = rows.filter((d) => d.food_type === food_type);
  if (availability) rows = rows.filter((d) => d.availability_status === availability);
  if (min_price) rows = rows.filter((d) => Number(d.price) >= Number(min_price));
  if (max_price) rows = rows.filter((d) => Number(d.price) <= Number(max_price));
  const byIdDesc = (a, b) => Number(b.id) - Number(a.id);
  const sorters = {
    price_asc: (a, b) => Number(a.price) - Number(b.price),
    price_desc: (a, b) => Number(b.price) - Number(a.price),
    name: (a, b) => String(a.dish_name).localeCompare(String(b.dish_name)),
    new: byIdDesc,
    prep: (a, b) => Number(a.preparation_time) - Number(b.preparation_time),
  };
  rows.sort(sorters[sort] || byIdDesc);
  const cats = await store.list('categories');
  const catById = new Map(cats.map((c) => [Number(c.id), c]));
  res.json(rows.map((d) => serializeDish(d, d.category_id != null && catById.get(Number(d.category_id)) ? catById.get(Number(d.category_id)).name : null)));
}));

/** POST /api/menu/dishes — supports multipart image upload or image URL. */
router.post('/dishes', requireAuth, requireRole(...ADMIN_ROLES), upload.single('image'), ah(async (req, res) => {
  const body = parseJsonFieldBody(req.body || {});
  const { errors, values } = await validateDish(body);
  if (errors.length) return res.status(400).json({ error: errors.join('. ') });
  if (req.file) values.dish_image = await uploadDishImage(req.file);
  else if (body.dish_image) values.dish_image = body.dish_image;
  else values.dish_image = null;
  const doc = {
    description: '', category_id: null, discount_price: null,
    food_type: 'veg', preparation_time: 15, availability_status: 'available',
    addons: [], sizes: [], is_bestseller: 0, spicy_level: 0, calories: null,
    available_from: null, available_until: null, rating: null, deleted_at: null,
    ...values,
    created_at: store.nowISO(),
    updated_at: store.nowISO(),
  };
  const created = await store.add('dishes', doc);
  invalidateMenuCache();
  await audit(req, 'dish_create', doc.dish_name);
  res.status(201).json(await dishRow(created.id));
}));

/** PUT /api/menu/dishes/:id — edit dish (image optional replace). */
router.put('/dishes/:id', requireAuth, requireRole(...ADMIN_ROLES), upload.single('image'), ah(async (req, res) => {
  const existing = await store.getById('dishes', req.params.id);
  if (!existing || existing.deleted_at) return res.status(404).json({ error: 'Dish not found' });
  const body = parseJsonFieldBody(req.body || {});
  const { errors, values } = await validateDish(body, { partial: true });
  if (errors.length) return res.status(400).json({ error: errors.join('. ') });
  if (values.discount_price !== undefined && values.discount_price !== null) {
    const price = values.price !== undefined ? values.price : existing.price;
    if (values.discount_price >= price) return res.status(400).json({ error: 'Discount price must be lower than the regular price' });
  }
  if (req.file) values.dish_image = await uploadDishImage(req.file);
  else if (body.dish_image !== undefined) values.dish_image = body.dish_image;
  if (Object.keys(values).length) {
    values.updated_at = store.nowISO();
    await store.update('dishes', existing.id, values, { readBack: false });
    invalidateMenuCache();
  }
  await audit(req, 'dish_update', existing.dish_name);
  res.json(await dishRow(existing.id));
}));

/** PATCH /api/menu/dishes/:id/availability — one-click availability toggle (syncs live). */
router.patch('/dishes/:id/availability', requireAuth, requireRole(...ADMIN_ROLES), ah(async (req, res) => {
  const { status } = req.body || {};
  const allowed = ['available', 'sold_out', 'temporarily_unavailable', 'hidden'];
  if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid availability status' });
  const dish = await store.getById('dishes', req.params.id);
  if (!dish || dish.deleted_at) return res.status(404).json({ error: 'Dish not found' });
  await store.update('dishes', dish.id, { availability_status: status, updated_at: store.nowISO() }, { readBack: false });
  invalidateMenuCache();
  await audit(req, 'dish_availability', `${dish.dish_name} → ${status}`);
  res.json(await dishRow(dish.id));
}));

/** POST /api/menu/dishes/bulk — bulk delete / availability / category change. */
router.post('/dishes/bulk', requireAuth, requireRole(...ADMIN_ROLES), ah(async (req, res) => {
  const { ids, action, value } = req.body || {};
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'Select at least one dish' });
  const idList = [...new Set(ids.map(Number).filter(Boolean))];
  let patch;
  let verb;
  if (action === 'delete') {
    patch = { deleted_at: store.nowISO(), updated_at: store.nowISO() };
    verb = 'deleted';
  } else if (action === 'availability') {
    if (!['available', 'sold_out', 'temporarily_unavailable', 'hidden'].includes(value)) return res.status(400).json({ error: 'Invalid availability status' });
    patch = { availability_status: value, updated_at: store.nowISO() };
    verb = 'updated';
  } else if (action === 'category') {
    const cat = await store.getById('categories', Number(value));
    if (!cat) return res.status(400).json({ error: 'Category not found' });
    patch = { category_id: Number(value), updated_at: store.nowISO() };
    verb = 'moved';
  } else {
    return res.status(400).json({ error: 'Unknown bulk action' });
  }
  let n = 0;
  for (const id of idList) {
    const d = await store.getById('dishes', id);
    if (d && !d.deleted_at) { await store.update('dishes', id, patch, { readBack: false }); n++; }
  }
  if (n > 0) invalidateMenuCache();
  await audit(req, 'dish_bulk', `${action} × ${idList.length}`);
  res.json({ message: `${n} dish(s) ${verb}` });
}));

/** DELETE /api/menu/dishes/:id — soft delete (preserves order & billing history). */
router.delete('/dishes/:id', requireAuth, requireRole(...ADMIN_ROLES), ah(async (req, res) => {
  const dish = await store.getById('dishes', req.params.id);
  if (!dish || dish.deleted_at) return res.status(404).json({ error: 'Dish not found' });
  await store.update('dishes', dish.id, { deleted_at: store.nowISO(), updated_at: store.nowISO() }, { readBack: false });
  invalidateMenuCache();
  await audit(req, 'dish_delete', dish.dish_name);
  res.json({ message: `"${dish.dish_name}" deleted from menu` });
}));

/** PUT /api/menu/dishes/:id/recipe — ingredient usage per dish serving. */
router.put('/dishes/:id/recipe', requireAuth, requireRole(...ADMIN_ROLES, 'kitchen'), ah(async (req, res) => {
  const dish = await store.getById('dishes', req.params.id);
  if (!dish || dish.deleted_at) return res.status(404).json({ error: 'Dish not found' });
  const { items } = req.body || {};
  if (!Array.isArray(items)) return res.status(400).json({ error: 'items must be an array' });
  const old = await store.findWhere('recipes', 'dish_id', Number(dish.id));
  await Promise.all(old.map((r) => store.remove('recipes', r.id)));
  const seen = new Set();
  for (const it of items) {
    const ing = await store.getById('ingredients', Number(it.ingredient_id));
    if (!ing || !(Number(it.quantity) > 0) || seen.has(Number(ing.id))) continue;
    seen.add(Number(ing.id));
    await store.add('recipes', { dish_id: dish.id, ingredient_id: ing.id, quantity: Number(it.quantity) });
  }
  invalidateRecipeCache();
  await audit(req, 'dish_recipe', dish.dish_name);
  res.json({ message: 'Recipe saved' });
}));

/** GET /api/menu/dishes/:id/recipe */
router.get('/dishes/:id/recipe', requireAuth, ah(async (req, res) => {
  const rows = await store.findWhere('recipes', 'dish_id', Number(req.params.id));
  const out = [];
  for (const r of rows) {
    const ing = await store.getById('ingredients', r.ingredient_id);
    if (ing) out.push({ ...r, name: ing.name, unit: ing.unit });
  }
  res.json(out);
}));

/** GET /api/menu/dishes/:id — single dish detail. */
router.get('/dishes/:id', requireAuth, ah(async (req, res) => {
  const dish = await dishRow(req.params.id);
  if (!dish || dish.deleted_at) return res.status(404).json({ error: 'Dish not found' });
  res.json(dish);
}));

module.exports = router;
