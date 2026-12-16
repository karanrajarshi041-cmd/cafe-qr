/**
 * Menu Management: categories + dishes (full CRUD, bulk ops, recipes, live sync).
 */
const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const db = require('../db');
const { requireAuth, requireRole, audit } = require('../auth');
const { notify, getSettings, happyHourActive } = require('../util');

const router = express.Router();

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', '..', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = (path.extname(file.originalname) || '.jpg').toLowerCase();
    cb(null, `dish-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^image\/(png|jpe?g|webp|gif|svg\+xml|avif)$/.test(file.mimetype) || file.mimetype === 'image/svg+xml') cb(null, true);
    else cb(new Error('Only image files are allowed (jpg, png, webp, gif, svg)'));
  }
});

const ADMIN_ROLES = ['owner', 'manager'];
const isJson = (v, fallback) => { try { return JSON.parse(v ?? 'null') ?? fallback; } catch { return fallback; } };

function serializeDish(d) {
  if (!d) return d;
  return {
    ...d,
    addons: isJson(d.addons, []),
    sizes: isJson(d.sizes, []),
    category_name: d.category_name || null,
    price: Number(d.price),
    discount_price: d.discount_price == null ? null : Number(d.discount_price),
  };
}

function dishRow(id) {
  const d = db.prepare(`
    SELECT d.*, c.name AS category_name FROM dishes d
    LEFT JOIN categories c ON c.id = d.category_id WHERE d.id = ?`).get(id);
  return d ? serializeDish(d) : null;
}

/** Validate & normalize dish payload shared by create/update. */
function validateDish(body, { partial = false } = {}) {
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
    if (!db.prepare('SELECT id FROM categories WHERE id = ?').get(cid)) errors.push('Selected category does not exist');
    else out.category_id = cid;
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
      const clean = addons.filter(a => a && typeof a.name === 'string' && a.name.trim())
        .map(a => ({ name: String(a.name).trim().slice(0, 60), price: Math.max(0, Number(a.price) || 0) }));
      out.addons = JSON.stringify(clean);
    }
  }
  if (body.sizes !== undefined) {
    const sizes = body.sizes;
    if (!Array.isArray(sizes)) errors.push('Portion sizes must be an array');
    else {
      const clean = sizes.filter(s => s && typeof s.name === 'string' && s.name.trim())
        .map(s => ({ name: String(s.name).trim().slice(0, 60), price_delta: Number(s.price_delta) || 0 }));
      out.sizes = JSON.stringify(clean);
    }
  }
  if (body.is_bestseller !== undefined) {
    const truthy = [true, 1, '1', 'true'].includes(body.is_bestseller);
    out.is_bestseller = truthy ? 1 : 0;
  }
  if (body.spicy_level !== undefined) out.spicy_level = Math.min(3, Math.max(0, Number(body.spicy_level) || 0));
  if (body.calories !== undefined && body.calories !== null && body.calories !== '') out.calories = Number(body.calories) || null;
  if (body.available_from !== undefined) out.available_from = body.available_from || null;
  if (body.available_until !== undefined) out.available_until = body.available_until || null;
  return { errors, values: out };
}

/* ----------------------------- Categories ----------------------------- */

/** GET /api/menu/categories — full list for admin (auth optional so admin UI can preload). */
router.get('/categories', (req, res) => {
  const rows = db.prepare(`
    SELECT c.*, (SELECT COUNT(*) FROM dishes d WHERE d.category_id = c.id AND d.deleted_at IS NULL) AS dish_count
    FROM categories c ORDER BY c.sort_order, c.id`).all();
  res.json(rows);
});

/** POST /api/menu/categories */
router.post('/categories', requireAuth, requireRole(...ADMIN_ROLES), (req, res) => {
  const { name, image, sort_order, is_active } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Category name is required' });
  const slug = String(name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  try {
    const info = db.prepare('INSERT INTO categories (name, slug, image, sort_order, is_active) VALUES (?, ?, ?, ?, ?)')
      .run(String(name).trim(), slug, image || null, Number(sort_order) || 0, is_active === false ? 0 : 1);
    audit(req, 'category_create', name);
    res.status(201).json(db.prepare('SELECT * FROM categories WHERE id = ?').get(info.lastInsertRowid));
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'A category with this name already exists' });
    throw e;
  }
});

/** PUT /api/menu/categories/:id */
router.put('/categories/:id', requireAuth, requireRole(...ADMIN_ROLES), (req, res) => {
  const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(req.params.id);
  if (!cat) return res.status(404).json({ error: 'Category not found' });
  const { name, image, sort_order, is_active } = req.body || {};
  const slug = name ? String(name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') : cat.slug;
  try {
    db.prepare('UPDATE categories SET name = ?, slug = ?, image = ?, sort_order = ?, is_active = ? WHERE id = ?')
      .run(name ? String(name).trim() : cat.name, slug, image !== undefined ? image : cat.image,
        sort_order !== undefined ? Number(sort_order) || 0 : cat.sort_order,
        is_active !== undefined ? (is_active ? 1 : 0) : cat.is_active, cat.id);
    audit(req, 'category_update', String(name || cat.name));
    res.json(db.prepare('SELECT * FROM categories WHERE id = ?').get(cat.id));
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'A category with this name already exists' });
    throw e;
  }
});

/** DELETE /api/menu/categories/:id — dishes keep their history (category set to NULL). */
router.delete('/categories/:id', requireAuth, requireRole(...ADMIN_ROLES), (req, res) => {
  const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(req.params.id);
  if (!cat) return res.status(404).json({ error: 'Category not found' });
  const used = db.prepare('SELECT COUNT(*) c FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN dishes d ON d.id = oi.dish_id WHERE d.category_id = ?').get(cat.id).c;
  if (used > 0) {
    db.prepare('UPDATE dishes SET category_id = NULL WHERE category_id = ?').run(cat.id);
    db.prepare('DELETE FROM categories WHERE id = ?').run(cat.id);
  } else {
    db.prepare('DELETE FROM categories WHERE id = ?').run(cat.id);
  }
  audit(req, 'category_delete', cat.name);
  res.json({ message: 'Category deleted' });
});

/* ------------------------------- Dishes ------------------------------- */

/** GET /api/menu/dishes — admin list with search/filter/sort. */
router.get('/dishes', requireAuth, (req, res) => {
  const { q, category, food_type, availability, min_price, max_price, sort, include_deleted } = req.query;
  const where = [];
  const params = [];
  if (include_deleted !== '1') where.push('d.deleted_at IS NULL');
  if (q) { where.push('(d.dish_name LIKE ? OR d.description LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  if (category) { where.push('d.category_id = ?'); params.push(Number(category)); }
  if (food_type) { where.push('d.food_type = ?'); params.push(food_type); }
  if (availability) { where.push('d.availability_status = ?'); params.push(availability); }
  if (min_price) { where.push('d.price >= ?'); params.push(Number(min_price)); }
  if (max_price) { where.push('d.price <= ?'); params.push(Number(max_price)); }
  const order = { price_asc: 'd.price ASC', price_desc: 'd.price DESC', name: 'd.dish_name ASC', new: 'd.id DESC', prep: 'd.preparation_time ASC' }[sort] || 'd.id DESC';
  const rows = db.prepare(`
    SELECT d.*, c.name AS category_name FROM dishes d
    LEFT JOIN categories c ON c.id = d.category_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY ${order}`).all(...params);
  res.json(rows.map(serializeDish));
});

/** POST /api/menu/dishes — supports multipart image upload or image URL. */
router.post('/dishes', requireAuth, requireRole(...ADMIN_ROLES), upload.single('image'), (req, res) => {
  const body = { ...req.body };
  if (req.file) body.dish_image = `/uploads/${req.file.filename}`;
  if (typeof body.addons === 'string') { try { body.addons = JSON.parse(body.addons); } catch { body.addons = []; } }
  if (typeof body.sizes === 'string') { try { body.sizes = JSON.parse(body.sizes); } catch { body.sizes = []; } }
  const { errors, values } = validateDish(body);
  if (errors.length) {
    if (req.file) fs.unlink(path.join(UPLOAD_DIR, req.file.filename), () => {});
    return res.status(400).json({ error: errors.join('. ') });
  }
  const cols = ['dish_name', 'description', 'category_id', 'price', 'discount_price', 'food_type', 'preparation_time',
    'availability_status', 'addons', 'sizes', 'dish_image', 'is_bestseller', 'spicy_level', 'calories', 'available_from', 'available_until'];
  const present = cols.filter(c => values[c] !== undefined || (c === 'dish_image' && body.dish_image));
  if (body.dish_image && values.dish_image === undefined) values.dish_image = body.dish_image;
  if (!values.availability_status) values.availability_status = 'available';
  if (values.addons === undefined) values.addons = '[]';
  if (values.sizes === undefined) values.sizes = '[]';
  const finalCols = Object.keys(values);
  const info = db.prepare(`INSERT INTO dishes (${finalCols.join(',')}) VALUES (${finalCols.map(() => '?').join(',')})`)
    .run(...finalCols.map(c => values[c]));
  audit(req, 'dish_create', values.dish_name);
  res.status(201).json(dishRow(info.lastInsertRowid));
});

/** PUT /api/menu/dishes/:id — edit dish (image optional replace). */
router.put('/dishes/:id', requireAuth, requireRole(...ADMIN_ROLES), upload.single('image'), (req, res) => {
  const existing = db.prepare('SELECT * FROM dishes WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Dish not found' });
  const body = { ...req.body };
  if (req.file) body.dish_image = `/uploads/${req.file.filename}`;
  if (typeof body.addons === 'string') { try { body.addons = JSON.parse(body.addons); } catch { body.addons = []; } }
  if (typeof body.sizes === 'string') { try { body.sizes = JSON.parse(body.sizes); } catch { body.sizes = []; } }
  const { errors, values } = validateDish(body, { partial: true });
  if (errors.length) {
    if (req.file) fs.unlink(path.join(UPLOAD_DIR, req.file.filename), () => {});
    return res.status(400).json({ error: errors.join('. ') });
  }
  if (values.discount_price !== undefined && values.discount_price !== null) {
    const price = values.price !== undefined ? values.price : existing.price;
    if (values.discount_price >= price) {
      if (req.file) fs.unlink(path.join(UPLOAD_DIR, req.file.filename), () => {});
      return res.status(400).json({ error: 'Discount price must be lower than the regular price' });
    }
  }
  const keys = Object.keys(values);
  if (keys.length) {
    db.prepare(`UPDATE dishes SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
      .run(...keys.map(k => values[k]), existing.id);
  }
  audit(req, 'dish_update', existing.dish_name);
  res.json(dishRow(existing.id));
});

/** PATCH /api/menu/dishes/:id/availability — one-click availability toggle (syncs live). */
router.patch('/dishes/:id/availability', requireAuth, requireRole(...ADMIN_ROLES), (req, res) => {
  const { status } = req.body || {};
  const allowed = ['available', 'sold_out', 'temporarily_unavailable', 'hidden'];
  if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid availability status' });
  const dish = db.prepare('SELECT * FROM dishes WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
  if (!dish) return res.status(404).json({ error: 'Dish not found' });
  db.prepare('UPDATE dishes SET availability_status = ?, updated_at = datetime(\'now\') WHERE id = ?').run(status, dish.id);
  audit(req, 'dish_availability', `${dish.dish_name} → ${status}`);
  res.json(dishRow(dish.id));
});

/** POST /api/menu/dishes/bulk — bulk delete / availability / category change. */
router.post('/dishes/bulk', requireAuth, requireRole(...ADMIN_ROLES), (req, res) => {
  const { ids, action, value } = req.body || {};
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'Select at least one dish' });
  const idList = ids.map(Number).filter(Boolean);
  const placeholders = idList.map(() => '?').join(',');
  let message = '';
  if (action === 'delete') {
    const n = db.prepare(`UPDATE dishes SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE id IN (${placeholders}) AND deleted_at IS NULL`).run(...idList).changes;
    message = `${n} dish(s) deleted`;
  } else if (action === 'availability') {
    if (!['available', 'sold_out', 'temporarily_unavailable', 'hidden'].includes(value)) return res.status(400).json({ error: 'Invalid availability status' });
    const n = db.prepare(`UPDATE dishes SET availability_status = ?, updated_at = datetime('now') WHERE id IN (${placeholders}) AND deleted_at IS NULL`).run(value, ...idList).changes;
    message = `${n} dish(s) updated`;
  } else if (action === 'category') {
    if (!db.prepare('SELECT id FROM categories WHERE id = ?').get(Number(value))) return res.status(400).json({ error: 'Category not found' });
    const n = db.prepare(`UPDATE dishes SET category_id = ?, updated_at = datetime('now') WHERE id IN (${placeholders}) AND deleted_at IS NULL`).run(Number(value), ...idList).changes;
    message = `${n} dish(s) moved`;
  } else {
    return res.status(400).json({ error: 'Unknown bulk action' });
  }
  audit(req, 'dish_bulk', `${action} × ${idList.length}`);
  res.json({ message });
});

/** DELETE /api/menu/dishes/:id — soft delete (preserves order & billing history). */
router.delete('/dishes/:id', requireAuth, requireRole(...ADMIN_ROLES), (req, res) => {
  const dish = db.prepare('SELECT * FROM dishes WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
  if (!dish) return res.status(404).json({ error: 'Dish not found' });
  db.prepare('UPDATE dishes SET deleted_at = datetime(\'now\'), updated_at = datetime(\'now\') WHERE id = ?').run(dish.id);
  audit(req, 'dish_delete', dish.dish_name);
  res.json({ message: `"${dish.dish_name}" deleted from menu` });
});

/** PUT /api/menu/dishes/:id/recipe — ingredient usage per dish serving. */
router.put('/dishes/:id/recipe', requireAuth, requireRole(...ADMIN_ROLES, 'kitchen'), (req, res) => {
  const dish = db.prepare('SELECT * FROM dishes WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
  if (!dish) return res.status(404).json({ error: 'Dish not found' });
  const { items } = req.body || {};
  if (!Array.isArray(items)) return res.status(400).json({ error: 'items must be an array' });
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM recipes WHERE dish_id = ?').run(dish.id);
    const ins = db.prepare('INSERT OR REPLACE INTO recipes (dish_id, ingredient_id, quantity) VALUES (?, ?, ?)');
    for (const it of items) {
      const ing = db.prepare('SELECT id FROM ingredients WHERE id = ?').get(Number(it.ingredient_id));
      if (ing && Number(it.quantity) > 0) ins.run(dish.id, ing.id, Number(it.quantity));
    }
  });
  tx();
  audit(req, 'dish_recipe', dish.dish_name);
  res.json({ message: 'Recipe saved' });
});

/** GET /api/menu/dishes/:id/recipe */
router.get('/dishes/:id/recipe', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT r.*, i.name, i.unit FROM recipes r JOIN ingredients i ON i.id = r.ingredient_id
    WHERE r.dish_id = ?`).all(req.params.id);
  res.json(rows);
});

/** GET /api/menu/dishes/:id — single dish detail. */
router.get('/dishes/:id', requireAuth, (req, res) => {
  const dish = dishRow(req.params.id);
  if (!dish || dish.deleted_at) return res.status(404).json({ error: 'Dish not found' });
  res.json(dish);
});

module.exports = router;
