import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Plus, Pencil, Trash2, Search, Star, ChefHat, Clock, Image as ImageIcon,
  Layers, Package, MoreVertical, Grid3x3, List, AlertTriangle, Copy,
} from 'lucide-react';
import { api, inr } from '../../api';
import { useToast, useConfirm, useRealtime } from '../../store';
import {
  Button, Card, Input, Select, Field, Modal, Badge, Toggle, VegMark, AVAILABILITY,
  EmptyState, Spinner, SearchInput, PageHeader, Drawer, cx, Textarea, StatusBadge,
} from '../../components/ui';

const emptyDish = {
  dish_name: '', description: '', category_id: '', price: '', discount_price: '',
  food_type: 'veg', preparation_time: 15, availability_status: 'available',
  addons: [], sizes: [], is_bestseller: false, spicy_level: 0, calories: '',
  available_from: '', available_until: '', dish_image: '',
};

export default function Dishes() {
  const toast = useToast();
  const confirm = useConfirm();
  const { events } = useRealtime();
  const [searchParams] = useSearchParams();
  const [dishes, setDishes] = useState([]);
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState('table');
  const [q, setQ] = useState('');
  const [filters, setFilters] = useState({ category: '', food_type: '', availability: '', min_price: '', max_price: '', sort: 'new' });
  const [selected, setSelected] = useState(new Set());
  const [editing, setEditing] = useState(null); // dish object or 'new'
  const [recipeFor, setRecipeFor] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    Object.entries(filters).forEach(([k, v]) => v && params.set(k, v));
    api.get(`/menu/dishes?${params}`)
      .then(setDishes)
      .catch(e => toast.error(e.message))
      .finally(() => setLoading(false));
  }, [q, filters, toast]);

  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load, q]);
  useEffect(() => { api.get('/menu/categories').then(setCategories).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load, events]);

  // deep-link from dashboard low-stock etc: ?new=1 opens create form
  useEffect(() => { if (searchParams.get('new') === '1') setEditing(emptyDish); }, [searchParams]);

  const toggleSelect = (id) => setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allSelected = dishes.length > 0 && selected.size === dishes.length;

  const setAvailability = async (dish, status) => {
    try {
      await api.patch(`/menu/dishes/${dish.id}/availability`, { status });
      toast.success(`"${dish.dish_name}" → ${AVAILABILITY[status].label}`);
      load();
    } catch (e) { toast.error(e.message); }
  };

  const deleteDish = async (dish) => {
    const ok = await confirm({
      title: `Delete "${dish.dish_name}"?`,
      message: 'This removes the dish from the live customer QR menu immediately.\nHistorical orders and bills keep their records.',
      confirmText: 'Delete Dish', danger: true,
    });
    if (!ok) return;
    try { await api.del(`/menu/dishes/${dish.id}`); toast.success('Dish deleted'); setSelected(new Set()); load(); }
    catch (e) { toast.error(e.message); }
  };

  const bulkAction = async (action, value) => {
    if (!selected.size) return;
    if (action === 'delete') {
      const ok = await confirm({
        title: `Delete ${selected.size} dish(s)?`,
        message: 'They will disappear from the customer QR menu. Order history is preserved.',
        confirmText: `Delete ${selected.size}`, danger: true,
      });
      if (!ok) return;
    }
    try {
      const d = await api.post('/menu/dishes/bulk', { ids: [...selected], action, value });
      toast.success(d.message);
      setSelected(new Set());
      load();
    } catch (e) { toast.error(e.message); }
  };

  const catName = (id) => categories.find(c => c.id === id)?.name || '—';
  const filteredCount = dishes.length;

  return (
    <div className="animate-fade-in">
      <PageHeader title="Dish Management" subtitle={`${dishes.length} dishes on the menu · changes sync live to customer QR menus`}
        actions={<>
          <Button variant="outline" icon={Layers} onClick={() => setView(view === 'table' ? 'grid' : 'table')}>
            {view === 'table' ? 'Grid view' : 'Table view'}
          </Button>
          <Button icon={Plus} onClick={() => setEditing({ ...emptyDish, category_id: searchParams.get('category') || '' })}>Add Dish</Button>
        </>} />

      {/* Filters */}
      <Card className="p-3.5 mb-4">
        <div className="flex flex-wrap gap-2.5 items-center">
          <SearchInput value={q} onChange={setQ} placeholder="Search dishes by name or description…" className="w-full sm:w-72" />
          <Select value={filters.category} onChange={e => setFilters(f => ({ ...f, category: e.target.value }))} className="w-auto min-w-[140px]">
            <option value="">All categories</option>
            {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <Select value={filters.food_type} onChange={e => setFilters(f => ({ ...f, food_type: e.target.value }))} className="w-auto">
            <option value="">Veg + Non-veg</option><option value="veg">Veg only</option><option value="non-veg">Non-veg only</option>
          </Select>
          <Select value={filters.availability} onChange={e => setFilters(f => ({ ...f, availability: e.target.value }))} className="w-auto">
            <option value="">Any availability</option>
            {Object.entries(AVAILABILITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </Select>
          <div className="flex items-center gap-1.5">
            <Input type="number" placeholder="Min ₹" value={filters.min_price} onChange={e => setFilters(f => ({ ...f, min_price: e.target.value }))} className="w-24 !py-2" />
            <span className="text-cafe-400">–</span>
            <Input type="number" placeholder="Max ₹" value={filters.max_price} onChange={e => setFilters(f => ({ ...f, max_price: e.target.value }))} className="w-24 !py-2" />
          </div>
          <Select value={filters.sort} onChange={e => setFilters(f => ({ ...f, sort: e.target.value }))} className="w-auto">
            <option value="new">Newest first</option><option value="name">Name A–Z</option>
            <option value="price_asc">Price: low → high</option><option value="price_desc">Price: high → low</option>
            <option value="prep">Fastest prep</option>
          </Select>
        </div>

        {/* Bulk bar */}
        {selected.size > 0 && (
          <div className="mt-3 pt-3 border-t border-cafe-100 dark:border-cafe-900 flex flex-wrap items-center gap-2 animate-fade-in">
            <Badge color="gold" className="!text-xs">{selected.size} selected</Badge>
            <Select value="" onChange={e => { if (e.target.value) bulkAction('availability', e.target.value); e.target.value = ''; }} className="w-auto !py-2">
              <option value="">Set availability…</option>
              {Object.entries(AVAILABILITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </Select>
            <Select value="" onChange={e => { if (e.target.value) bulkAction('category', e.target.value); e.target.value = ''; }} className="w-auto !py-2">
              <option value="">Move to category…</option>
              {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            <Button variant="danger" size="sm" icon={Trash2} onClick={() => bulkAction('delete')}>Delete</Button>
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>Clear</Button>
          </div>
        )}
      </Card>

      {loading ? <Spinner full /> : !dishes.length ? (
        <EmptyState icon={ChefHat} title="No dishes found" message="Try different filters, or add your first dish to the menu."
          action={<Button icon={Plus} onClick={() => setEditing({ ...emptyDish })}>Add Dish</Button>} />
      ) : view === 'table' ? (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-cafe-50 dark:bg-cafe-900/60 text-left text-xs uppercase tracking-wide text-cafe-500">
                  <th className="p-3 w-10">
                    <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(dishes.map(d => d.id)))} className="rounded accent-cafe-800" />
                  </th>
                  <th className="py-3 pr-3">Dish</th>
                  <th className="py-3 pr-3 hidden md:table-cell">Category</th>
                  <th className="py-3 pr-3">Price</th>
                  <th className="py-3 pr-3 hidden lg:table-cell">Prep</th>
                  <th className="py-3 pr-3">Availability</th>
                  <th className="py-3 pr-3 w-24 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {dishes.map(d => {
                  const av = AVAILABILITY[d.availability_status];
                  return (
                    <tr key={d.id} className={cx('border-t border-cafe-100 dark:border-cafe-900 hover:bg-cafe-50/70 dark:hover:bg-cafe-900/40 transition', selected.has(d.id) && 'bg-gold-soft/40')}>
                      <td className="p-3"><input type="checkbox" checked={selected.has(d.id)} onChange={() => toggleSelect(d.id)} className="rounded accent-cafe-800" /></td>
                      <td className="py-2.5 pr-3">
                        <div className="flex items-center gap-3 min-w-[200px]">
                          <div className="h-11 w-11 rounded-xl bg-cafe-100 dark:bg-cafe-900 overflow-hidden shrink-0 flex items-center justify-center">
                            {d.dish_image ? <img src={d.dish_image} alt="" className="h-full w-full object-cover" loading="lazy" /> : <ImageIcon size={16} className="text-cafe-400" />}
                          </div>
                          <div className="min-w-0">
                            <p className="font-medium flex items-center gap-1.5 truncate">
                              <VegMark type={d.food_type} size={11} />
                              <span className="truncate">{d.dish_name}</span>
                              {d.is_bestseller ? <Star size={12} className="text-gold fill-gold shrink-0" /> : null}
                              {d.deleted_at && <Badge color="red">deleted</Badge>}
                            </p>
                            <p className="text-xs text-cafe-500 truncate max-w-[260px]">{d.description || '—'}</p>
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 hidden md:table-cell text-xs text-cafe-600 dark:text-cafe-300">{catName(d.category_id)}</td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">
                        {d.discount_price != null ? (
                          <><span className="font-bold text-emerald-700 dark:text-emerald-400">{inr(d.discount_price)}</span>
                            <span className="text-xs text-cafe-400 line-through ml-1">{inr(d.price)}</span></>
                        ) : <span className="font-bold">{inr(d.price)}</span>}
                      </td>
                      <td className="py-2.5 pr-3 hidden lg:table-cell text-xs text-cafe-500 whitespace-nowrap"><Clock size={11} className="inline mr-1" />{d.preparation_time}m</td>
                      <td className="py-2.5 pr-3">
                        <select value={d.availability_status} onChange={e => setAvailability(d, e.target.value)}
                          className={cx('text-[11px] font-bold px-2 py-1.5 rounded-lg border-0 cursor-pointer focus:ring-2',
                            d.availability_status === 'available' && 'bg-emerald-100 text-emerald-800',
                            d.availability_status === 'sold_out' && 'bg-red-100 text-red-700',
                            d.availability_status === 'temporarily_unavailable' && 'bg-amber-100 text-amber-800',
                            d.availability_status === 'hidden' && 'bg-cafe-200 text-cafe-600')}>
                          {Object.entries(AVAILABILITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                        </select>
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex justify-end gap-1">
                          <button title="Edit recipe" onClick={() => setRecipeFor(d)} className="p-1.5 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-500"><Package size={15} /></button>
                          <button title="Edit" onClick={() => setEditing(d)} className="p-1.5 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-600"><Pencil size={15} /></button>
                          <button title="Delete" onClick={() => deleteDish(d)} className="p-1.5 rounded-lg hover:bg-red-50 text-cafe-500 hover:text-red-600"><Trash2 size={15} /></button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {dishes.map(d => (
            <Card key={d.id} hover className="overflow-hidden group" onClick={() => setEditing(d)}>
              <div className="h-36 bg-cafe-100 dark:bg-cafe-900 relative overflow-hidden">
                {d.dish_image ? <img src={d.dish_image} alt="" className="h-full w-full object-cover group-hover:scale-105 transition duration-300" loading="lazy" />
                  : <div className="h-full flex items-center justify-center"><ImageIcon className="text-cafe-300" size={28} /></div>}
                <div className="absolute top-2 left-2 flex gap-1.5">
                  <span className="bg-white/95 dark:bg-black/80 rounded-lg px-2 py-1 flex items-center gap-1"><VegMark type={d.food_type} size={11} /></span>
                  {d.is_bestseller && <span className="bg-gold rounded-lg px-2 py-1 text-[10px] font-bold flex items-center gap-0.5 text-cafe-950"><Star size={10} className="fill-cafe-950" />HOT</span>}
                </div>
                <select value={d.availability_status} onClick={e => e.stopPropagation()} onChange={e => { e.stopPropagation(); setAvailability(d, e.target.value); }}
                  className="absolute top-2 right-2 text-[10px] font-bold px-1.5 py-1 rounded-lg border-0 cursor-pointer">
                  {Object.entries(AVAILABILITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                </select>
              </div>
              <div className="p-3.5">
                <p className="font-bold text-sm truncate">{d.dish_name}</p>
                <p className="text-xs text-cafe-500 line-clamp-2 h-8 overflow-hidden mt-0.5">{d.description || 'No description'}</p>
                <div className="flex items-center justify-between mt-2.5">
                  <div>
                    {d.discount_price != null ? (
                      <><span className="font-bold text-emerald-700 dark:text-emerald-400">{inr(d.discount_price)}</span>
                        <span className="text-xs text-cafe-400 line-through ml-1">{inr(d.price)}</span></>
                    ) : <span className="font-bold">{inr(d.price)}</span>}
                    <p className="text-[10px] text-cafe-500">{catName(d.category_id)} · {d.preparation_time}m</p>
                  </div>
                  <div className="flex gap-1" onClick={e => e.stopPropagation()}>
                    <button onClick={() => setRecipeFor(d)} className="p-1.5 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-500" title="Recipe"><Package size={14} /></button>
                    <button onClick={() => deleteDish(d)} className="p-1.5 rounded-lg hover:bg-red-50 text-cafe-500 hover:text-red-600" title="Delete"><Trash2 size={14} /></button>
                  </div>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {editing && <DishModal dish={editing} categories={categories} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      {recipeFor && <RecipeModal dish={recipeFor} onClose={() => setRecipeFor(null)} />}
    </div>
  );
}

/* ----------------------------- Add / Edit modal ----------------------------- */
function DishModal({ dish, categories, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !dish.id;
  const [form, setForm] = useState({
    ...dish,
    addons: Array.isArray(dish.addons) ? dish.addons : [],
    sizes: Array.isArray(dish.sizes) ? dish.sizes : [],
    discount_price: dish.discount_price ?? '',
    category_id: dish.category_id ?? '',
    calories: dish.calories ?? '',
    available_from: dish.available_from || '',
    available_until: dish.available_until || '',
  });
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(dish.dish_image || '');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState({});

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const pickFile = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) return toast.error('Image must be under 5MB');
    setFile(f);
    const reader = new FileReader();
    reader.onload = () => setPreview(reader.result);
    reader.readAsDataURL(f);
  };

  const validate = () => {
    const errs = {};
    if (!form.dish_name?.trim()) errs.dish_name = 'Dish name is required';
    if (form.price === '' || Number(form.price) < 0) errs.price = 'Enter a valid price';
    if (form.discount_price !== '' && form.discount_price != null && Number(form.discount_price) >= Number(form.price)) errs.discount_price = 'Must be lower than the regular price';
    if (!form.category_id) errs.category_id = 'Pick a category';
    setErrors(errs);
    return !Object.keys(errs).length;
  };

  const save = async () => {
    if (!validate()) return;
    setBusy(true);
    try {
      let res;
      if (file) {
        const fd = new FormData();
        Object.entries(form).forEach(([k, v]) => {
          if (['addons', 'sizes'].includes(k)) fd.append(k, JSON.stringify(v || []));
          else if (v !== undefined && v !== null) fd.append(k, v);
        });
        fd.append('image', file);
        res = isNew ? await api.upload('/menu/dishes', fd) : await (async () => {
          const r = await fetch(`/api/menu/dishes/${form.id}`, { method: 'PUT', headers: { Authorization: `Bearer ${localStorage.getItem('cafe_token')}` }, body: fd });
          if (!r.ok) throw new Error((await r.json()).error);
          return r.json();
        })();
      } else {
        const body = { ...form, addons: form.addons, sizes: form.sizes };
        res = isNew ? await api.post('/menu/dishes', body) : await api.put(`/menu/dishes/${form.id}`, body);
      }
      toast.success(isNew ? `"${res.dish_name}" added to the menu` : 'Dish updated — live menu synced');
      onSaved();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };

  const arrRow = (key, item, idx, fields, placeholder) => (
    <div key={idx} className="flex gap-2 items-center">
      <Input placeholder={placeholder} value={item.name} className="!py-2"
        onChange={e => setForm(f => ({ ...f, [key]: f[key].map((x, i) => i === idx ? { ...x, name: e.target.value } : x) }))} />
      <Input type="number" step="1" min="0" placeholder="₹" value={item.price ?? item.price_delta ?? ''} className="w-24 !py-2"
        onChange={e => setForm(f => ({ ...f, [key]: f[key].map((x, i) => i === idx ? { ...x, [fields]: e.target.value === '' ? '' : Number(e.target.value) } : x) }))} />
      <button type="button" onClick={() => setForm(f => ({ ...f, [key]: f[key].filter((_, i) => i !== idx) }))}
        className="p-2 text-red-500 hover:bg-red-50 rounded-lg"><Trash2 size={14} /></button>
    </div>
  );

  return (
    <Modal open onClose={onClose} size="xl" title={isNew ? 'Add New Dish' : `Edit: ${dish.dish_name}`}
      footer={<>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button loading={busy} onClick={save}>{isNew ? 'Add to Menu' : 'Save Changes'}</Button>
      </>}>
      <div className="grid md:grid-cols-2 gap-5">
        {/* Left column */}
        <div className="space-y-4">
          <div className="flex gap-4 items-start">
            <div className="h-24 w-24 rounded-2xl bg-cafe-100 dark:bg-cafe-900 overflow-hidden shrink-0 border border-cafe-200 dark:border-cafe-800 flex items-center justify-center relative group">
              {preview ? <img src={preview} alt="" className="h-full w-full object-cover" />
                : <ImageIcon size={26} className="text-cafe-300" />}
              <label className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center cursor-pointer transition text-white text-xs font-bold">
                Change
                <input type="file" accept="image/*" className="hidden" onChange={pickFile} />
              </label>
            </div>
            <div className="flex-1 space-y-3">
              <Field label="Dish name" required error={errors.dish_name}>
                <Input value={form.dish_name} onChange={e => set('dish_name', e.target.value)} placeholder="e.g. Butter Chicken" maxLength={120} />
              </Field>
              <Field label="Food type" required>
                <div className="flex gap-2">
                  {[['veg', 'Vegetarian'], ['non-veg', 'Non-Veg']].map(([v, l]) => (
                    <button key={v} type="button" onClick={() => set('food_type', v)}
                      className={cx('flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl border-2 text-sm font-medium transition',
                        form.food_type === v ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-900/20 text-emerald-800 dark:text-emerald-300' : 'border-cafe-200 dark:border-cafe-800 text-cafe-500')}>
                      <VegMark type={v} size={13} />{l}
                    </button>
                  ))}
                </div>
              </Field>
            </div>
          </div>

          <Field label="Description">
            <Textarea value={form.description} onChange={e => set('description', e.target.value)} placeholder="What makes this dish special…" maxLength={1000} />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Category" required error={errors.category_id}>
              <Select value={form.category_id} onChange={e => set('category_id', e.target.value ? Number(e.target.value) : '')}>
                <option value="">Select…</option>
                {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label="Prep time (min)">
              <Input type="number" min="0" max="600" value={form.preparation_time} onChange={e => set('preparation_time', e.target.value)} />
            </Field>
            <Field label="Price (₹)" required error={errors.price}>
              <Input type="number" min="0" step="0.5" value={form.price} onChange={e => set('price', e.target.value)} placeholder="0" />
            </Field>
            <Field label="Discount price (₹)" hint="Leave empty for no offer" error={errors.discount_price}>
              <Input type="number" min="0" step="0.5" value={form.discount_price} onChange={e => set('discount_price', e.target.value)} placeholder="Optional" />
            </Field>
            <Field label="Calories (kcal)">
              <Input type="number" min="0" value={form.calories} onChange={e => set('calories', e.target.value)} placeholder="Optional" />
            </Field>
            <Field label="Spicy level">
              <Select value={form.spicy_level} onChange={e => set('spicy_level', Number(e.target.value))}>
                <option value={0}>Not spicy</option><option value={1}>Mild 🌶</option>
                <option value={2}>Medium 🌶🌶</option><option value={3}>Hot 🌶🌶🌶</option>
              </Select>
            </Field>
          </div>

          <Field label="Availability">
            <Select value={form.availability_status} onChange={e => set('availability_status', e.target.value)}>
              {Object.entries(AVAILABILITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </Select>
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Available from" hint="Scheduled menu window">
              <Input type="time" value={form.available_from} onChange={e => set('available_from', e.target.value)} />
            </Field>
            <Field label="Available until">
              <Input type="time" value={form.available_until} onChange={e => set('available_until', e.target.value)} />
            </Field>
          </div>
          <Toggle checked={!!form.is_bestseller} onChange={v => set('is_bestseller', v)} label="Mark as bestseller (shown first on menu)" />
        </div>

        {/* Right column — customisation */}
        <div className="space-y-4">
          <div className="p-4 rounded-2xl bg-cafe-50 dark:bg-cafe-900/50 border border-cafe-100 dark:border-cafe-900">
            <div className="flex items-center justify-between mb-2.5">
              <p className="text-sm font-bold flex items-center gap-1.5"><Layers size={14} className="text-gold" /> Add-ons & Customisation</p>
              <Button size="sm" variant="outline" icon={Plus} onClick={() => set('addons', [...(form.addons || []), { name: '', price: 0 }])}>Add-on</Button>
            </div>
            <div className="space-y-2">
              {(form.addons || []).map((a, i) => arrRow('addons', a, i, 'price', 'Add-on name (e.g. Extra Cheese)'))}
              {!form.addons?.length && <p className="text-xs text-cafe-500 py-1">No add-ons yet — e.g. “Extra Cheese ₹40”.</p>}
            </div>
          </div>

          <div className="p-4 rounded-2xl bg-cafe-50 dark:bg-cafe-900/50 border border-cafe-100 dark:border-cafe-900">
            <div className="flex items-center justify-between mb-2.5">
              <p className="text-sm font-bold flex items-center gap-1.5"><Copy size={14} className="text-gold" /> Portion Sizes</p>
              <Button size="sm" variant="outline" icon={Plus} onClick={() => set('sizes', [...(form.sizes || []), { name: '', price_delta: 0 }])}>Size</Button>
            </div>
            <div className="space-y-2">
              {(form.sizes || []).map((s, i) => arrRow('sizes', s, i, 'price_delta', 'Size name (e.g. Large)'))}
              {!form.sizes?.length && <p className="text-xs text-cafe-500 py-1">No sizes yet — price delta is added to the base price.</p>}
            </div>
          </div>

          <div className="p-4 rounded-2xl border border-dashed border-cafe-300 dark:border-cafe-700 text-xs text-cafe-500">
            <p className="font-semibold text-cafe-700 dark:text-cafe-300 mb-1">Live sync</p>
            Saving instantly updates every customer QR menu — no QR regeneration needed. Availability changes reflect immediately.
          </div>
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------ Recipe modal ------------------------------ */
function RecipeModal({ dish, onClose }) {
  const toast = useToast();
  const [ingredients, setIngredients] = useState([]);
  const [items, setItems] = useState([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get('/inventory').then(setIngredients).catch(() => {});
    api.get(`/menu/dishes/${dish.id}/recipe`).then(r => setItems(r.map(x => ({ ingredient_id: x.ingredient_id, name: x.name, unit: x.unit, quantity: x.quantity })))).catch(() => {});
  }, [dish.id]);

  const save = async () => {
    setSaving(true);
    try {
      await api.put(`/menu/dishes/${dish.id}/recipe`, { items: items.filter(i => i.ingredient_id && Number(i.quantity) > 0) });
      toast.success('Recipe saved — stock will auto-deduct on order completion');
      onClose();
    } catch (e) { toast.error(e.message); }
    finally { setSaving(false); }
  };

  return (
    <Modal open onClose={onClose} title={`Recipe · ${dish.dish_name}`} size="md"
      footer={<><Button variant="ghost" onClick={onClose}>Close</Button><Button loading={saving} onClick={save}>Save Recipe</Button></>}>
      <p className="text-sm text-cafe-500 mb-3">Ingredient usage per serving. When an order with this dish is completed, stock reduces automatically.</p>
      <div className="space-y-2">
        {items.map((it, i) => (
          <div key={i} className="flex gap-2 items-center">
            <Select value={it.ingredient_id} onChange={e => setItems(arr => arr.map((x, j) => j === i ? { ...x, ingredient_id: Number(e.target.value), name: ingredients.find(g => g.id === Number(e.target.value))?.name, unit: ingredients.find(g => g.id === Number(e.target.value))?.unit } : x))} className="flex-1 !py-2">
              <option value="">Select ingredient…</option>
              {ingredients.map(g => <option key={g.id} value={g.id}>{g.name} ({g.unit})</option>)}
            </Select>
            <Input type="number" min="0" step="0.001" value={it.quantity} placeholder="Qty"
              onChange={e => setItems(arr => arr.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x))} className="w-28 !py-2" />
            <span className="text-xs text-cafe-500 w-10">{it.unit || ''}</span>
            <button onClick={() => setItems(arr => arr.filter((_, j) => j !== i))} className="p-2 text-red-500 hover:bg-red-50 rounded-lg"><Trash2 size={14} /></button>
          </div>
        ))}
        {!items.length && <EmptyState icon={Package} title="No ingredients linked" message="Add ingredients used per serving of this dish" />}
      </div>
      <Button variant="outline" size="sm" icon={Plus} className="mt-3" onClick={() => setItems(a => [...a, { ingredient_id: '', quantity: '' }])}>Add ingredient</Button>
      <p className="text-xs text-cafe-500 mt-3">Tip: manage ingredients in the <b>Inventory</b> module first.</p>
    </Modal>
  );
}
