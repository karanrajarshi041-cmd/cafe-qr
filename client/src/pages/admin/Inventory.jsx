import React, { useEffect, useState, useCallback } from 'react';
import {
  Package, Plus, Pencil, Trash2, AlertTriangle, Truck, ShoppingCart, ArrowUpDown,
  History, Search, Boxes, Warehouse, PackagePlus,
} from 'lucide-react';
import { api, inr, timeAgo } from '../../api';
import { useToast, useConfirm, useRealtime } from '../../store';
import {
  Button, Card, Input, Select, Field, Modal, Badge, EmptyState, Spinner, PageHeader,
  Tabs, SearchInput, cx, Textarea, Toggle,
} from '../../components/ui';

export default function Inventory() {
  const toast = useToast();
  const confirm = useConfirm();
  const { events } = useRealtime();
  const [tab, setTab] = useState('stock');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [editing, setEditing] = useState(null);
  const [adjusting, setAdjusting] = useState(null);

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (lowOnly) params.set('low', '1');
    api.get(`/inventory?${params}`).then(setRows).catch(e => toast.error(e.message)).finally(() => setLoading(false));
  }, [q, lowOnly, toast]);
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load, q, events]);

  const lowCount = rows.filter(r => r.is_low).length;

  const remove = async (ing) => {
    const ok = await confirm({ title: `Delete ${ing.name}?`, message: 'Stock history and recipes using it will be affected.', confirmText: 'Delete', danger: true });
    if (!ok) return;
    try { await api.del(`/inventory/${ing.id}`); toast.success('Ingredient removed'); load(); }
    catch (e) { toast.error(e.message); }
  };

  return (
    <div className="animate-fade-in">
      <PageHeader title="Inventory Management"
        subtitle={`${rows.length} ingredients · ${lowCount} low-stock alert${lowCount === 1 ? '' : 's'}`}
        actions={<>
          <Button variant="outline" icon={Truck} onClick={() => setTab('suppliers')}>Suppliers</Button>
          <Button icon={Plus} onClick={() => setEditing({})}>Add Ingredient</Button>
        </>} />

      <Tabs className="mb-4" active={tab} onChange={setTab} tabs={[
        { id: 'stock', label: 'Stock', icon: Boxes, count: rows.length },
        { id: 'purchases', label: 'Purchases', icon: ShoppingCart },
        { id: 'movements', label: 'Movement Log', icon: History },
        { id: 'suppliers', label: 'Suppliers', icon: Truck },
      ]} />

      {tab === 'stock' && (
        <>
          <Card className="p-4 mb-4 flex flex-wrap gap-2 items-center">
            <SearchInput value={q} onChange={setQ} placeholder="Search ingredients…" className="w-full sm:w-64" />
            <Toggle checked={lowOnly} onChange={setLowOnly} label="Low stock only" />
            {lowCount > 0 && <Badge color="red"><AlertTriangle size={10} />{lowCount} below minimum</Badge>}
          </Card>
          {loading ? <Spinner full /> : !rows.length ? (
            <EmptyState icon={Package} title="No ingredients" message="Track ingredients to auto-deduct stock when orders complete."
              action={<Button icon={Plus} onClick={() => setEditing({})}>Add Ingredient</Button>} />
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-body">
                  <thead className="bg-cafe-50 dark:bg-cafe-900/60 text-caption uppercase text-cafe-500 text-left">
                    <tr><th className="p-4">Ingredient</th><th>Stock</th><th>Min</th><th>Value</th><th className="hidden md:table-cell">Supplier</th><th className="text-right pr-4">Actions</th></tr>
                  </thead>
                  <tbody>
                    {rows.map(i => (
                      <tr key={i.id} className={cx('border-t border-cafe-100 dark:border-cafe-900', i.is_low && 'bg-red-50/70 dark:bg-red-900/10')}>
                        <td className="p-4">
                          <p className="font-medium flex items-center gap-2">
                            {i.is_low && <AlertTriangle size={13} className="text-red-500" />}{i.name}
                          </p>
                          <p className="text-caption text-cafe-500">@ {inr(i.cost_per_unit)}/{i.unit}</p>
                        </td>
                        <td className={cx('font-bold', i.is_low ? 'text-red-600' : 'text-emerald-700 dark:text-emerald-400')}>
                          {i.quantity} {i.unit}
                          <div className="h-1.5 w-20 rounded-full bg-cafe-100 dark:bg-cafe-900 mt-2 overflow-hidden">
                            <div className={cx('h-full rounded-full', i.is_low ? 'bg-red-500' : 'bg-emerald-500')} style={{ width: `${Math.min(100, (i.quantity / Math.max(i.min_quantity * 3, 1)) * 100)}%` }} />
                          </div>
                        </td>
                        <td className="text-caption text-cafe-500">{i.min_quantity} {i.unit}</td>
                        <td className="text-caption font-medium">{inr(i.quantity * i.cost_per_unit)}</td>
                        <td className="text-caption text-cafe-500 hidden md:table-cell">{i.supplier_name || '—'}</td>
                        <td className="text-right pr-4 whitespace-nowrap">
                          <Button size="sm" variant="outline" onClick={() => setAdjusting(i)} className="!py-2 !px-2 !text-caption">Adjust</Button>
                          <button onClick={() => setEditing(i)} className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-600 ml-2"><Pencil size={14} /></button>
                          <button onClick={() => remove(i)} className="p-2 rounded-lg hover:bg-red-50 text-cafe-500 hover:text-red-600"><Trash2 size={14} /></button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}

      {tab === 'purchases' && <PurchasesPanel />}
      {tab === 'movements' && <MovementsPanel />}
      {tab === 'suppliers' && <SuppliersPanel />}

      {editing && <IngredientModal item={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      {adjusting && <AdjustModal item={adjusting} onClose={() => setAdjusting(null)} onSaved={() => { setAdjusting(null); load(); }} />}
    </div>
  );
}

/* ----------------------------- Ingredient modal ---------------------------- */
function IngredientModal({ item, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !item.id;
  const [suppliers, setSuppliers] = useState([]);
  const [form, setForm] = useState({
    name: item.name || '', unit: item.unit || 'kg', quantity: item.quantity ?? 0,
    min_quantity: item.min_quantity ?? 5, cost_per_unit: item.cost_per_unit ?? 0,
    supplier_id: item.supplier_id || '',
  });
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get('/inventory/suppliers').then(setSuppliers).catch(e => toast.error(e.message)); }, [toast]);
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const save = async () => {
    if (!form.name.trim()) return toast.error('Name is required');
    setBusy(true);
    try {
      const body = { ...form, supplier_id: form.supplier_id ? Number(form.supplier_id) : null };
      isNew ? await api.post('/inventory', body) : await api.put(`/inventory/${item.id}`, body);
      toast.success(isNew ? 'Ingredient added' : 'Ingredient updated');
      onSaved();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={isNew ? 'Add Ingredient' : `Edit: ${item.name}`} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save</Button></>}>
      <div className="space-y-4">
        <Field label="Name" required><Input value={form.name} onChange={e => set('name', e.target.value)} placeholder="e.g. Paneer" autoFocus /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Unit">
            <Select value={form.unit} onChange={e => set('unit', e.target.value)}>
              {['kg', 'g', 'l', 'ml', 'pcs', 'pack'].map(u => <option key={u}>{u}</option>)}
            </Select>
          </Field>
          <Field label={isNew ? 'Opening stock' : 'Current stock'}>
            <Input type="number" step="0.001" min="0" value={form.quantity} onChange={e => set('quantity', e.target.value)} disabled={!isNew} />
          </Field>
          <Field label="Minimum stock" hint="Alert when below"><Input type="number" step="0.001" min="0" value={form.min_quantity} onChange={e => set('min_quantity', e.target.value)} /></Field>
          <Field label="Cost per unit (₹)"><Input type="number" step="0.01" min="0" value={form.cost_per_unit} onChange={e => set('cost_per_unit', e.target.value)} /></Field>
        </div>
        <Field label="Supplier">
          <Select value={form.supplier_id} onChange={e => set('supplier_id', e.target.value)}>
            <option value="">None</option>
            {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        {!isNew && <p className="text-caption text-cafe-500">To change quantity, use <b>Adjust</b> (logged with a reason) or record a purchase.</p>}
      </div>
    </Modal>
  );
}

/* -------------------------------- Adjust ---------------------------------- */
function AdjustModal({ item, onClose, onSaved }) {
  const toast = useToast();
  const [change, setChange] = useState('');
  const [reason, setReason] = useState('');
  const [type, setType] = useState('adjustment');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!reason.trim()) return toast.error('Reason is required');
    setBusy(true);
    try {
      await api.post(`/inventory/${item.id}/adjust`, { change: Number(change), reason, type });
      toast.success(`Stock updated: ${item.name}`);
      onSaved();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };
  const after = Math.max(0, (Number(item.quantity) || 0) + (Number(change) || 0));
  return (
    <Modal open onClose={onClose} title={`Adjust · ${item.name}`} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!change || !reason.trim()} onClick={save}>Apply Adjustment</Button></>}>
      <p className="text-body text-cafe-500 mb-4">Current: <b>{item.quantity} {item.unit}</b> → after: <b className={after <= item.min_quantity ? 'text-red-600' : 'text-emerald-600'}>{after} {item.unit}</b></p>
      <div className="space-y-4">
        <Field label="Change" required hint="Use negative for stock out / waste">
          <Input type="number" step="0.001" value={change} onChange={e => setChange(e.target.value)} placeholder="e.g. -2.5 or +10" />
        </Field>
        <Field label="Type">
          <Select value={type} onChange={e => setType(e.target.value)}>
            <option value="adjustment">Manual adjustment</option>
            <option value="waste">Waste / spoilage</option>
          </Select>
        </Field>
        <Field label="Reason" required><Textarea value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Counted physical stock, damaged packet…" /></Field>
      </div>
    </Modal>
  );
}

/* -------------------------------- Purchases -------------------------------- */
function PurchasesPanel() {
  const toast = useToast();
  const [rows, setRows] = useState(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => api.get('/inventory/purchases').then(setRows).catch(e => toast.error(e.message)), [toast]);
  useEffect(() => { load(); }, [load]);
  if (!rows) return <Spinner full />;
  return (
    <div>
      <div className="flex justify-end mb-4"><Button icon={PackagePlus} onClick={() => setOpen(true)}>Record Purchase</Button></div>
      {!rows.length ? <EmptyState icon={ShoppingCart} title="No purchases recorded" /> : (
        <Card className="overflow-hidden">
          <table className="w-full text-body">
            <thead className="bg-cafe-50 dark:bg-cafe-900/60 text-caption uppercase text-cafe-500 text-left">
              <tr><th className="p-4">Date</th><th>Ingredient</th><th>Qty</th><th>Unit cost</th><th>Total</th><th className="hidden md:table-cell">Supplier</th></tr>
            </thead>
            <tbody>
              {rows.map(p => (
                <tr key={p.id} className="border-t border-cafe-100 dark:border-cafe-900">
                  <td className="p-4 text-caption text-cafe-500">{timeAgo(p.purchased_at)}</td>
                  <td className="font-medium">{p.ingredient_name}</td>
                  <td>{p.quantity} {p.unit}</td>
                  <td>{inr(p.unit_cost)}</td>
                  <td className="font-bold">{inr(p.total)}</td>
                  <td className="text-caption text-cafe-500 hidden md:table-cell">{p.supplier_name || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {open && <PurchaseModal onClose={() => setOpen(false)} onSaved={() => { setOpen(false); load(); }} />}
    </div>
  );
}

function PurchaseModal({ onClose, onSaved }) {
  const toast = useToast();
  const [ings, setIngs] = useState([]);
  const [sups, setSups] = useState([]);
  const [form, setForm] = useState({ ingredient_id: '', supplier_id: '', quantity: '', unit_cost: '', notes: '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get('/inventory').then(setIngs).catch(e => toast.error(e.message)); api.get('/inventory/suppliers').then(setSups).catch(e => toast.error(e.message)); }, [toast]);
  const chosen = ings.find(i => i.id === Number(form.ingredient_id));
  const total = (Number(form.quantity) || 0) * (Number(form.unit_cost) || 0);
  const save = async () => {
    if (!form.ingredient_id || !Number(form.quantity) || form.unit_cost === '') return toast.error('Ingredient, quantity and unit cost are required');
    setBusy(true);
    try { await api.post('/inventory/purchases', { ...form, supplier_id: form.supplier_id ? Number(form.supplier_id) : null }); toast.success('Purchase recorded — stock increased'); onSaved(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Record Purchase" size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save Purchase</Button></>}>
      <div className="space-y-4">
        <Field label="Ingredient" required>
          <Select value={form.ingredient_id} onChange={e => setForm(f => ({ ...f, ingredient_id: e.target.value, supplier_id: e.target.value ? (ings.find(i => i.id === Number(e.target.value))?.supplier_id || '') : '' }))}>
            <option value="">Select…</option>
            {ings.map(i => <option key={i.id} value={i.id}>{i.name} ({i.unit}) — has {i.quantity}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label={`Quantity ${chosen ? `(${chosen.unit})` : ''}`} required><Input type="number" step="0.001" min="0" value={form.quantity} onChange={e => setForm(f => ({ ...f, quantity: e.target.value }))} /></Field>
          <Field label="Unit cost (₹)" required><Input type="number" step="0.01" min="0" value={form.unit_cost} onChange={e => setForm(f => ({ ...f, unit_cost: e.target.value }))} /></Field>
        </div>
        <Field label="Supplier">
          <Select value={form.supplier_id} onChange={e => setForm(f => ({ ...f, supplier_id: e.target.value }))}>
            <option value="">None</option>
            {sups.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Notes"><Input value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} placeholder="Invoice #, quality notes…" /></Field>
        <p className="text-body bg-cafe-50 dark:bg-cafe-900/60 p-4 rounded-xl flex justify-between"><span className="text-cafe-500">Total cost</span><b>{inr(total)}</b></p>
      </div>
    </Modal>
  );
}

/* ------------------------------- Movements --------------------------------- */
function MovementsPanel() {
  const toast = useToast();
  const [rows, setRows] = useState(null);
  const [type, setType] = useState('');
  useEffect(() => {
    api.get(`/inventory/movements${type ? `?type=${type}` : ''}`).then(setRows).catch(e => toast.error(e.message));
  }, [type, toast]);
  const tone = { purchase: 'green', usage: 'amber', adjustment: 'blue', waste: 'red', initial: 'gray' };
  return (
    <div>
      <Select value={type} onChange={e => setType(e.target.value)} className="w-auto mb-4">
        <option value="">All movements</option>
        {['purchase', 'usage', 'adjustment', 'waste', 'initial'].map(t => <option key={t} value={t}>{t}</option>)}
      </Select>
      {!rows ? <Spinner full /> : !rows.length ? <EmptyState icon={History} title="No movements" /> : (
        <Card className="divide-y divide-cafe-100 dark:divide-cafe-900 max-h-[65vh] overflow-y-auto">
          {rows.map(m => (
            <div key={m.id} className="p-4 flex items-center gap-4 text-body">
              <Badge color={tone[m.type] || 'gray'}>{m.type}</Badge>
              <div className="flex-1 min-w-0">
                <p className="font-medium truncate">{m.ingredient_name} <span className={cx('font-bold', m.change >= 0 ? 'text-emerald-600' : 'text-red-500')}>{m.change >= 0 ? '+' : ''}{m.change}</span></p>
                <p className="text-caption text-cafe-500 truncate">{m.note}{m.reference ? ` · ${m.reference}` : ''}</p>
              </div>
              <span className="text-caption text-cafe-400 shrink-0">{timeAgo(m.created_at)}</span>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

/* -------------------------------- Suppliers -------------------------------- */
function SuppliersPanel() {
  const toast = useToast();
  const confirm = useConfirm();
  const [rows, setRows] = useState(null);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const load = useCallback(() => api.get('/inventory/suppliers').then(setRows).catch(e => toast.error(e.message)), [toast]);
  useEffect(() => { load(); }, [load]);
  const remove = async (s) => {
    const ok = await confirm({ title: `Remove ${s.name}?`, message: 'Ingredients linked to it remain, supplier becomes unlinked.', confirmText: 'Remove', danger: true });
    if (!ok) return;
    try { await api.del(`/inventory/suppliers/${s.id}`); toast.success('Supplier removed'); load(); } catch (e) { toast.error(e.message); }
  };
  if (!rows) return <Spinner full />;
  return (
    <div>
      <div className="flex justify-end mb-4"><Button icon={Plus} onClick={() => setOpen(true)}>Add Supplier</Button></div>
      {!rows.length ? <EmptyState icon={Truck} title="No suppliers" /> : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {rows.map(s => (
            <Card key={s.id} className="p-4">
              <div className="flex justify-between items-start">
                <div>
                  <p className="font-bold flex items-center gap-2"><Warehouse size={15} className="text-gold" />{s.name}</p>
                  <p className="text-caption text-secondary mt-2">{s.phone || '—'}</p>
                  <p className="text-caption text-cafe-500">{s.email || ''}</p>
                </div>
                <div className="flex">
                  <button onClick={() => setEditing(s)} className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-600"><Pencil size={14} /></button>
                  <button onClick={() => remove(s)} className="p-2 rounded-lg hover:bg-red-50 text-cafe-500 hover:text-red-600"><Trash2 size={14} /></button>
                </div>
              </div>
              <p className="text-caption mt-2 pt-2 border-t border-cafe-100 dark:border-cafe-900 text-cafe-500">{s.ingredient_count} ingredient(s) linked</p>
            </Card>
          ))}
        </div>
      )}
      {(open || editing) && <SupplierModal supplier={editing || {}} onClose={() => { setOpen(false); setEditing(null); }} onSaved={() => { setOpen(false); setEditing(null); load(); }} />}
    </div>
  );
}

function SupplierModal({ supplier, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !supplier.id;
  const [form, setForm] = useState({ name: supplier.name || '', phone: supplier.phone || '', email: supplier.email || '', address: supplier.address || '' });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!form.name.trim()) return toast.error('Name required');
    setBusy(true);
    try { isNew ? await api.post('/inventory/suppliers', form) : await api.put(`/inventory/suppliers/${supplier.id}`, form); toast.success('Saved'); onSaved(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={isNew ? 'Add Supplier' : `Edit ${supplier.name}`} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save</Button></>}>
      <div className="space-y-4">
        <Field label="Name" required><Input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} autoFocus /></Field>
        <Field label="Phone"><Input value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} /></Field>
        <Field label="Email"><Input value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} /></Field>
        <Field label="Address"><Textarea value={form.address} onChange={e => setForm(f => ({ ...f, address: e.target.value }))} /></Field>
      </div>
    </Modal>
  );
}
