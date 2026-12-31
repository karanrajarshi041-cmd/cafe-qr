import React, { useEffect, useState, useCallback } from 'react';
import {
  UserRound, Star, Gift, Plus, Pencil, Trash2, Ticket, Search, Crown, Phone, ShoppingBag,
} from 'lucide-react';
import { api, inr, fmtDate, timeAgo } from '../../api';
import { useToast, useConfirm, useRealtime } from '../../store';
import {
  Button, Card, Input, Select, Field, Modal, Badge, EmptyState, Spinner, PageHeader,
  Tabs, SearchInput, Drawer, cx, StatusBadge, VegMark, Textarea, Toggle,
} from '../../components/ui';

export default function Customers() {
  const toast = useToast();
  const confirm = useConfirm();
  const { events } = useRealtime();
  const [tab, setTab] = useState('customers');
  const [rows, setRows] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [detail, setDetail] = useState(null);
  const [editing, setEditing] = useState(null);

  const load = useCallback(() => {
    api.get(`/customers?q=${encodeURIComponent(q)}`).then(setRows).catch(e => toast.error(e.message)).finally(() => setLoading(false));
    api.get('/customers/stats').then(setStats).catch(e => toast.error(e.message));
  }, [q, toast]);
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load, events, q]);

  const remove = async (c) => {
    const ok = await confirm({
      title: `Remove ${c.name || c.phone}?`,
      message: c.total_orders > 0 ? 'Customer has order history — they will be anonymized instead (privacy-safe).' : 'This profile will be deleted.',
      confirmText: 'Remove', danger: true,
    });
    if (!ok) return;
    try { const r = await api.del(`/customers/${c.id}`); toast.success(r.message); load(); }
    catch (e) { toast.error(e.message); }
  };

  return (
    <div className="animate-fade-in">
      <PageHeader title="Customers" subtitle="Profiles, loyalty points, feedback & coupons"
        actions={<Button icon={Plus} onClick={() => setEditing({})}>Add Customer</Button>} />

      <Tabs className="mb-4" active={tab} onChange={setTab} tabs={[
        { id: 'customers', label: 'Customers', icon: UserRound, count: rows.length },
        { id: 'feedback', label: 'Reviews & Ratings', icon: Star },
        { id: 'coupons', label: 'Coupons', icon: Ticket },
      ]} />

      {tab === 'customers' && (
        <>
          {stats && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
              <Mini label="Total customers" value={stats.total_customers} />
              <Mini label="Repeat customers" value={stats.repeat_customers} sub="ordered more than once" />
              <Mini label="Active today" value={stats.active_today} />
              <Mini label="Lifetime value" value={inr(stats.lifetime_value)} sub={`${stats.total_points} loyalty pts`} />
            </div>
          )}
          <Card className="p-4 mb-4"><SearchInput value={q} onChange={setQ} placeholder="Search name or phone…" className="w-full sm:w-72" /></Card>
          {loading ? <Spinner full /> : !rows.length ? (
            <EmptyState icon={UserRound} title="No customers found" message="Customers are created automatically when guests leave a phone number with their order." />
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-body">
                  <thead className="bg-cafe-50 dark:bg-cafe-900/60 text-caption uppercase text-cafe-500 text-left">
                    <tr><th className="p-4">Customer</th><th>Orders</th><th>Spent</th><th>Points</th><th className="hidden md:table-cell">Last order</th><th className="text-right pr-4">Actions</th></tr>
                  </thead>
                  <tbody>
                    {rows.map(c => (
                      <tr key={c.id} className="border-t border-cafe-100 dark:border-cafe-900 hover:bg-cafe-50/60 dark:hover:bg-cafe-900/40 cursor-pointer" onClick={() => setDetail(c)}>
                        <td className="p-4">
                          <p className="font-medium flex items-center gap-2">
                            {c.loyalty_points >= 200 && <Crown size={13} className="text-gold" />}
                            {c.name || <span className="text-cafe-400 italic">Anonymized</span>}
                          </p>
                          <p className="text-caption text-cafe-500 flex items-center gap-2"><Phone size={10} />{c.phone || '—'}</p>
                        </td>
                        <td>{c.total_orders}</td>
                        <td className="font-medium">{inr(c.total_spent)}</td>
                        <td><Badge color="gold">{c.loyalty_points} pts</Badge></td>
                        <td className="text-caption text-cafe-500 hidden md:table-cell">{c.last_order_at ? timeAgo(c.last_order_at) : '—'}</td>
                        <td className="text-right pr-4" onClick={e => e.stopPropagation()}>
                          <button onClick={() => setEditing(c)} className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-600"><Pencil size={14} /></button>
                          <button onClick={() => remove(c)} className="p-2 rounded-lg hover:bg-red-50 text-cafe-500 hover:text-red-600"><Trash2 size={14} /></button>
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

      {tab === 'feedback' && <FeedbackPanel />}
      {tab === 'coupons' && <CouponsPanel />}

      {detail && <CustomerDrawer customer={detail} onClose={() => setDetail(null)} onChanged={load} />}
      {editing && <CustomerModal customer={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </div>
  );
}

const Mini = ({ label, value, sub }) => (
  <Card className="p-4"><p className="text-caption uppercase font-bold text-cafe-500">{label}</p>
    <p className="font-display text-title font-bold">{value}</p>{sub && <p className="text-caption text-cafe-400">{sub}</p>}</Card>
);

function CustomerModal({ customer, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !customer.id;
  const [form, setForm] = useState({ name: customer.name || '', phone: customer.phone || '', email: customer.email || '' });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!form.name.trim() && !form.phone.trim()) return toast.error('Name or phone required');
    setBusy(true);
    try { isNew ? await api.post('/customers', form) : await api.put(`/customers/${customer.id}`, form); toast.success('Saved'); onSaved(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={isNew ? 'Add Customer' : 'Edit Customer'} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save</Button></>}>
      <div className="space-y-4">
        <Field label="Name"><Input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} autoFocus /></Field>
        <Field label="Phone" hint="10-digit mobile — used to link QR orders"><Input value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} /></Field>
        <Field label="Email"><Input value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} /></Field>
      </div>
    </Modal>
  );
}

function CustomerDrawer({ customer, onClose, onChanged }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [ptsOpen, setPtsOpen] = useState(false);
  const [pts, setPts] = useState('');
  const load = useCallback(() => api.get(`/customers/${customer.id}`).then(setData).catch(e => toast.error(e.message)), [customer.id, toast]);
  useEffect(() => { load(); }, [load]);
  const adjustPts = async () => {
    const v = Number(pts);
    if (!Number.isInteger(v) || v === 0) return toast.error('Enter a non-zero whole number');
    try { await api.post(`/customers/${customer.id}/points`, { points: v }); toast.success('Points adjusted'); setPtsOpen(false); setPts(''); load(); onChanged(); }
    catch (e) { toast.error(e.message); }
  };
  return (
    <Drawer open onClose={onClose} title={customer.name || 'Customer'} width="max-w-xl"
      footer={<Button variant="gold" icon={Gift} onClick={() => setPtsOpen(true)}>Adjust Loyalty Points</Button>}>
      {!data ? <Spinner /> : (
        <div className="space-y-6">
          <div className="grid grid-cols-3 gap-4">
            <Mini label="Orders" value={data.customer.total_orders} />
            <Mini label="Spent" value={inr(data.customer.total_spent)} />
            <Mini label="Points" value={data.customer.loyalty_points} />
          </div>
          <p className="text-body text-cafe-500">{customer.phone} {customer.email && `· ${customer.email}`}</p>

          <section>
            <p className="text-caption font-bold uppercase tracking-wide text-cafe-500 mb-2">Order history</p>
            <div className="space-y-2 max-h-72 overflow-y-auto pr-2">
              {data.orders.map(o => (
                <div key={o.id} className="rounded-xl border border-cafe-100 dark:border-cafe-900 p-4">
                  <div className="flex justify-between items-center text-body">
                    <span className="font-medium">{o.order_number} {o.bill_number && <span className="text-caption text-cafe-400">· {o.bill_number}</span>}</span>
                    <StatusBadge status={o.status} />
                  </div>
                  <p className="text-caption text-cafe-500 mt-2">{o.items.map(i => `${i.dish_name} ×${i.qty}`).join(', ')}</p>
                  <div className="flex justify-between text-caption mt-2"><span className="text-cafe-400">{fmtDate(o.created_at)}</span><b>{inr(o.total)}</b></div>
                </div>
              ))}
              {!data.orders.length && <p className="text-body text-cafe-400">No orders yet.</p>}
            </div>
          </section>

          <section>
            <p className="text-caption font-bold uppercase tracking-wide text-cafe-500 mb-2">Reviews</p>
            {data.feedback.map(f => (
              <div key={f.id} className="p-4 rounded-xl bg-cafe-50 dark:bg-cafe-900/50 mb-2">
                <p className="text-gold text-body">{'★'.repeat(f.rating)}{'☆'.repeat(5 - f.rating)}</p>
                <p className="text-body mt-2">{f.comment || <span className="text-cafe-400 italic">No comment</span>}</p>
              </div>
            ))}
            {!data.feedback.length && <p className="text-body text-cafe-400">No reviews yet.</p>}
          </section>
        </div>
      )}

      <Modal open={ptsOpen} onClose={() => setPtsOpen(false)} title="Adjust Loyalty Points" size="sm"
        footer={<><Button variant="ghost" onClick={() => setPtsOpen(false)}>Cancel</Button><Button onClick={adjustPts}>Apply</Button></>}>
        <p className="text-body text-cafe-500 mb-4">Current balance: <b>{data?.customer?.loyalty_points} pts</b>. Positive awards points, negative deducts.</p>
        <Field label="Points delta" required><Input type="number" value={pts} onChange={e => setPts(e.target.value)} placeholder="e.g. 50 or -20" /></Field>
      </Modal>
    </Drawer>
  );
}

/* -------------------------------- Feedback --------------------------------- */
function FeedbackPanel() {
  const toast = useToast();
  const [data, setData] = useState(null);
  useEffect(() => { api.get('/customers/feedback').then(setData).catch(e => toast.error(e.message)); }, [toast]);
  if (!data) return <Spinner full />;
  const dist = [5, 4, 3, 2, 1].map(r => ({ r, n: data.reviews.filter(f => f.rating === r).length }));
  return (
    <div className="grid lg:grid-cols-3 gap-4">
      <Card className="p-6 text-center">
        <p className="font-display text-display font-bold text-gold">{data.average.avg_rating || '—'}</p>
        <p className="text-gold mt-2">{'★'.repeat(5)}</p>
        <p className="text-caption text-cafe-500 mt-2">{data.average.count} reviews</p>
        <div className="mt-4 space-y-2">
          {dist.map(d => (
            <div key={d.r} className="flex items-center gap-2 text-caption">
              <span className="w-3 text-cafe-500">{d.r}★</span>
              <div className="flex-1 h-2 rounded-full bg-cafe-100 dark:bg-cafe-900 overflow-hidden">
                <div className="h-full bg-gold rounded-full" style={{ width: `${data.reviews.length ? (d.n / data.reviews.length) * 100 : 0}%` }} />
              </div>
              <span className="w-5 text-right text-cafe-500">{d.n}</span>
            </div>
          ))}
        </div>
      </Card>
      <div className="lg:col-span-2 space-y-4">
        {data.reviews.map(f => (
          <Card key={f.id} className="p-4">
            <div className="flex justify-between items-start">
              <div>
                <p className="font-medium text-body">{f.customer_name || 'Guest'} {f.table_number && <span className="text-cafe-400">· {f.table_number}</span>}</p>
                <p className="text-gold text-body">{'★'.repeat(f.rating)}{'☆'.repeat(5 - f.rating)}</p>
              </div>
              <span className="text-caption text-cafe-400">{timeAgo(f.created_at)}</span>
            </div>
            {f.comment && <p className="text-body mt-2 text-cafe-700 dark:text-cafe-200">{f.comment}</p>}
          </Card>
        ))}
        {!data.reviews.length && <EmptyState icon={Star} title="No reviews yet" />}
      </div>
    </div>
  );
}

/* --------------------------------- Coupons --------------------------------- */
function CouponsPanel() {
  const toast = useToast();
  const confirm = useConfirm();
  const [rows, setRows] = useState(null);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const load = useCallback(() => api.get('/coupons').then(setRows).catch(e => toast.error(e.message)), [toast]);
  useEffect(() => { load(); }, [load]);
  const remove = async (c) => {
    const ok = await confirm({ title: `Delete ${c.code}?`, message: 'Coupons already used on bills stay in reports.', confirmText: 'Delete', danger: true });
    if (!ok) return;
    try { await api.del(`/coupons/${c.id}`); toast.success('Deleted'); load(); } catch (e) { toast.error(e.message); }
  };
  const toggle = async (c) => {
    try { await api.put(`/coupons/${c.id}`, { is_active: !c.is_active }); load(); } catch (e) { toast.error(e.message); }
  };
  if (!rows) return <Spinner full />;
  return (
    <div>
      <div className="flex justify-end mb-4"><Button icon={Plus} onClick={() => setOpen(true)}>New Coupon</Button></div>
      {!rows.length ? <EmptyState icon={Ticket} title="No coupons" message="Create discount codes customers can apply at billing." /> : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {rows.map(c => (
            <Card key={c.id} className={cx('p-4 relative overflow-hidden', (!c.is_active || c.expired || c.exhausted) && 'opacity-60')}>
              <div className="absolute top-0 right-0 w-16 h-16 bg-gold/10 rounded-full -mr-6 -mt-6" />
              <div className="flex justify-between items-start">
                <p className="font-display text-title font-bold tracking-wider text-cafe-900 dark:text-gold">{c.code}</p>
                <Toggle checked={!!c.is_active} onChange={() => toggle(c)} />
              </div>
              <p className="text-display font-bold mt-2">{c.type === 'percent' ? `${c.value}% OFF` : `₹${c.value} OFF`}</p>
              <p className="text-caption text-cafe-500 mt-2">Min order {inr(c.min_order)} · {c.used_count}/{c.max_uses} used</p>
              <p className="text-caption text-cafe-400">{c.expires_at ? `Expires ${fmtDate(c.expires_at)}` : 'No expiry'}</p>
              <div className="flex gap-2 mt-2 pt-2 border-t border-cafe-100 dark:border-cafe-900">
                {c.expired && <Badge color="red">expired</Badge>}
                {c.exhausted && <Badge color="amber">exhausted</Badge>}
                <div className="ml-auto">
                  <button onClick={() => { setEditing(c); setOpen(true); }} className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-600"><Pencil size={14} /></button>
                  <button onClick={() => remove(c)} className="p-2 rounded-lg hover:bg-red-50 text-cafe-500 hover:text-red-600"><Trash2 size={14} /></button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
      {(open) && <CouponModal coupon={editing || {}} onClose={() => { setOpen(false); setEditing(null); }} onSaved={() => { setOpen(false); setEditing(null); load(); }} />}
    </div>
  );
}

function CouponModal({ coupon, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !coupon.id;
  const [form, setForm] = useState({
    code: coupon.code || '', type: coupon.type || 'percent', value: coupon.value ?? '',
    min_order: coupon.min_order ?? 0, max_uses: coupon.max_uses ?? 100,
    expires_at: coupon.expires_at ? coupon.expires_at.slice(0, 10) : '',
  });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!form.code.trim()) return toast.error('Code is required');
    if (!Number(form.value) || Number(form.value) <= 0) return toast.error('Enter a valid value');
    setBusy(true);
    try {
      const body = { ...form, code: form.code.trim().toUpperCase(), value: Number(form.value), min_order: Number(form.min_order), max_uses: Number(form.max_uses), expires_at: form.expires_at || null };
      isNew ? await api.post('/coupons', body) : await api.put(`/coupons/${coupon.id}`, body);
      toast.success(isNew ? 'Coupon created' : 'Coupon updated'); onSaved();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={isNew ? 'New Coupon' : `Edit ${coupon.code}`} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save</Button></>}>
      <div className="space-y-4">
        <Field label="Code" required><Input value={form.code} onChange={e => setForm(f => ({ ...f, code: e.target.value.toUpperCase() }))} placeholder="WEEKEND20" autoFocus /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Type">
            <Select value={form.type} onChange={e => setForm(f => ({ ...f, type: e.target.value }))}>
              <option value="percent">% off</option><option value="flat">₹ flat off</option>
            </Select>
          </Field>
          <Field label="Value" required><Input type="number" min="1" value={form.value} onChange={e => setForm(f => ({ ...f, value: e.target.value }))} /></Field>
          <Field label="Min order (₹)"><Input type="number" min="0" value={form.min_order} onChange={e => setForm(f => ({ ...f, min_order: e.target.value }))} /></Field>
          <Field label="Max uses"><Input type="number" min="1" value={form.max_uses} onChange={e => setForm(f => ({ ...f, max_uses: e.target.value }))} /></Field>
        </div>
        <Field label="Expires on"><Input type="date" value={form.expires_at} onChange={e => setForm(f => ({ ...f, expires_at: e.target.value }))} /></Field>
      </div>
    </Modal>
  );
}
