import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  ChefHat, Clock, X, Check, Bell, UserPlus, Filter, Search, RefreshCw,
  ArrowRight, Ban, History, Volume2, VolumeX, StickyNote,
} from 'lucide-react';
import { api, inr, fmtTime, timeAgo, ts } from '../../api';
import { useToast, useConfirm, useAuth, useRealtime } from '../../store';
import { getSocket, beep } from '../../socket';
import {
  Button, Card, Badge, StatusBadge, VegMark, EmptyState, Spinner, Modal,
  Field, Input, Textarea, Select, PageHeader, SearchInput, cx, Drawer, AVAILABILITY,
} from '../../components/ui';

const COLUMNS = [
  { status: 'new', title: 'New Orders', tone: 'bg-sky-500', accent: 'border-t-sky-500' },
  { status: 'accepted', title: 'Accepted', tone: 'bg-violet-500', accent: 'border-t-violet-500' },
  { status: 'preparing', title: 'Preparing', tone: 'bg-amber-500', accent: 'border-t-amber-500' },
  { status: 'ready', title: 'Ready', tone: 'bg-emerald-500', accent: 'border-t-emerald-500' },
  { status: 'served', title: 'Served', tone: 'bg-cafe-600', accent: 'border-t-cafe-600' },
];

const NEXT_ACTION = {
  new: { to: 'accepted', label: 'Accept Order', variant: 'success', icon: Check },
  accepted: { to: 'preparing', label: 'Start Preparing', variant: 'gold', icon: ChefHat },
  preparing: { to: 'ready', label: 'Mark Ready', variant: 'success', icon: Bell },
  ready: { to: 'served', label: 'Mark Served', variant: 'primary', icon: ArrowRight },
  served: { to: 'completed', label: 'Complete', variant: 'dark', icon: Check },
};

export default function Orders() {
  const toast = useToast();
  const confirm = useConfirm();
  const { user } = useAuth();
  const { events, sound, setSound } = useRealtime();
  const [orders, setOrders] = useState([]);
  const [history, setHistory] = useState(false);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [detail, setDetail] = useState(null);
  const [cancelFor, setCancelFor] = useState(null);
  const [assignFor, setAssignFor] = useState(null);
  const [waiters, setWaiters] = useState([]);
  const [now, setNow] = useState(Date.now());
  const soundRef = useRef(sound);
  soundRef.current = sound;

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (history) params.set('include_history', '1');
    params.set('status', history ? 'completed,cancelled' : 'new,accepted,preparing,ready,served');
    if (q) params.set('q', q);
    if (typeFilter) params.set('type', typeFilter);
    api.get(`/orders?${params}`).then(setOrders).catch(e => toast.error(e.message)).finally(() => setLoading(false));
  }, [history, q, typeFilter, toast]);

  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load]);
  useEffect(() => { load(); }, [load, events]);
  useEffect(() => { api.get('/staff/waiters/list').then(setWaiters).catch(() => {}); }, []);
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(i); }, []);

  const grouped = useMemo(() => {
    const g = { new: [], accepted: [], preparing: [], ready: [], served: [], completed: [], cancelled: [] };
    orders.forEach(o => (g[o.status] || []).push(o));
    return g;
  }, [orders]);

  const advance = async (o) => {
    const act = NEXT_ACTION[o.status];
    if (!act) return;
    try {
      await api.patch(`/orders/${o.id}/status`, { status: act.to });
      toast.success(`${o.order_number} → ${act.to}`);
      load();
    } catch (e) { toast.error(e.message); }
  };

  const cancel = async (reason) => {
    try {
      await api.patch(`/orders/${cancelFor.id}/status`, { status: 'cancelled', reason });
      toast.warn(`${cancelFor.order_number} cancelled`);
      setCancelFor(null); load();
    } catch (e) { toast.error(e.message); }
  };

  const assign = async (waiterId) => {
    try {
      await api.post(`/orders/${assignFor.id}/assign`, { waiter_id: waiterId });
      toast.success('Waiter assigned'); setAssignFor(null); load();
    } catch (e) { toast.error(e.message); }
  };

  return (
    <div className="animate-fade-in">
      <PageHeader title="Order Management · Kitchen Display"
        subtitle={history ? 'Completed & cancelled order history' : 'Live orders — updates arrive in real time'}
        actions={<>
          <button onClick={() => setSound(!sound)} title="Toggle sound" className="p-2.5 rounded-xl border border-cafe-200 dark:border-cafe-800 hover:bg-cafe-50 dark:hover:bg-cafe-900 text-cafe-600 dark:text-cafe-300">
            {sound ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>
          <Button variant={history ? 'primary' : 'outline'} icon={history ? RefreshCw : History} onClick={() => setHistory(h => !h)}>
            {history ? 'Back to live board' : 'History'}
          </Button>
        </>} />

      {!history && (
        <Card className="p-3 mb-4 flex flex-wrap gap-2.5 items-center">
          <SearchInput value={q} onChange={setQ} placeholder="Search order #, table, customer…" className="w-full sm:w-64" />
          <Select value={typeFilter} onChange={e => setTypeFilter(e.target.value)} className="w-auto">
            <option value="">All types</option><option value="dine_in">Dine-in</option>
            <option value="takeaway">Takeaway</option><option value="delivery">Delivery</option>
          </Select>
          <div className="flex-1" />
          <div className="flex gap-1.5 flex-wrap">
            {COLUMNS.map(c => (
              <Badge key={c.status} color={c.status === 'new' ? 'blue' : c.status === 'preparing' ? 'amber' : c.status === 'ready' ? 'green' : 'purple'}>
                {c.title}: {grouped[c.status].length}
              </Badge>
            ))}
          </div>
        </Card>
      )}

      {loading ? <Spinner full label="Loading orders…" /> : history ? (
        <Card className="overflow-hidden">
          {orders.length ? (
            <table className="w-full text-sm">
              <thead className="bg-cafe-50 dark:bg-cafe-900/60 text-xs uppercase text-cafe-500 text-left">
                <tr><th className="p-3">Order</th><th>Table</th><th>Items</th><th>Total</th><th>Status</th><th>When</th><th>Reason</th></tr>
              </thead>
              <tbody>
                {orders.map(o => (
                  <tr key={o.id} className="border-t border-cafe-100 dark:border-cafe-900 hover:bg-cafe-50/60 dark:hover:bg-cafe-900/40 cursor-pointer" onClick={() => setDetail(o)}>
                    <td className="p-3 font-medium">{o.order_number}</td>
                    <td>{o.table_number || o.type}</td>
                    <td className="text-cafe-500 max-w-[260px] truncate">{o.items_summary || `${o.item_count} items`}</td>
                    <td className="font-medium">{inr(o.total)}</td>
                    <td><StatusBadge status={o.status} /></td>
                    <td className="text-xs text-cafe-500">{timeAgo(o.created_at)}</td>
                    <td className="text-xs text-red-500 max-w-[160px] truncate">{o.cancelled_reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <EmptyState icon={History} title="No history yet" />}
        </Card>
      ) : (
        <div className="grid md:grid-cols-3 xl:grid-cols-5 gap-3 items-start">
          {COLUMNS.map(col => (
            <div key={col.status} className="min-w-0">
              <div className={cx('flex items-center justify-between px-1 mb-2')}>
                <p className="font-bold text-sm flex items-center gap-2">
                  <span className={cx('h-2 w-2 rounded-full', col.tone)} />{col.title}
                </p>
                <Badge color="gray">{grouped[col.status].length}</Badge>
              </div>
              <div className="space-y-3">
                {grouped[col.status].map(o => (
                  <OrderCard key={o.id} o={o} now={now} onAdvance={advance} onCancel={() => setCancelFor(o)}
                    onAssign={() => setAssignFor(o)} onDetail={() => setDetail(o)} />
                ))}
                {!grouped[col.status].length && (
                  <div className="border border-dashed border-cafe-200 dark:border-cafe-800 rounded-2xl py-8 text-center text-xs text-cafe-400">
                    {col.status === 'new' ? 'No new orders' : 'Empty'}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {detail && <OrderDetail order={detail} onClose={() => setDetail(null)} onChanged={() => { setDetail(null); load(); }} />}
      {cancelFor && <CancelModal order={cancelFor} onClose={() => setCancelFor(null)} onConfirm={cancel} />}
      {assignFor && (
        <Modal open onClose={() => setAssignFor(null)} title={`Assign waiter · ${assignFor.order_number}`} size="sm">
          <div className="space-y-2">
            {waiters.map(w => (
              <button key={w.id} onClick={() => assign(w.id)}
                className="w-full flex items-center gap-3 p-3 rounded-xl border border-cafe-200 dark:border-cafe-800 hover:border-gold hover:bg-gold-soft/30 transition text-left">
                <span className="h-9 w-9 rounded-full bg-cafe-800 text-gold flex items-center justify-center text-xs font-bold">{w.name.split(' ').map(x => x[0]).join('')}</span>
                <span><span className="block font-medium text-sm">{w.name}</span><span className="text-xs text-cafe-500 capitalize">{w.role}</span></span>
              </button>
            ))}
            {!waiters.length && <EmptyState icon={UserPlus} title="No waiters found" />}
          </div>
        </Modal>
      )}
    </div>
  );
}

function minsSince(created) {
  return Math.max(0, Math.floor((Date.now() - ts(created).getTime()) / 60000));
}

function OrderCard({ o, now, onAdvance, onCancel, onAssign, onDetail }) {
  const act = NEXT_ACTION[o.status];
  const mins = minsSince(o.created_at);
  const late = mins > (o.items_summary?.length > 3 ? 40 : 25);
  return (
    <Card className={cx('p-3.5 border-t-[3px] animate-fade-in', late ? 'border-t-red-500' : 'border-t-cafe-300 dark:border-t-cafe-700')}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-bold text-sm flex items-center gap-1.5">
            {o.order_number}
            {o.type !== 'dine_in' && <Badge color={o.type === 'delivery' ? 'purple' : 'amber'}>{o.type}</Badge>}
          </p>
          <p className="text-xs text-cafe-500 flex items-center gap-1 mt-0.5">
            <Clock size={11} className={late ? 'text-red-500' : ''} />
            <span className={late ? 'text-red-600 font-bold' : ''}>{mins}m ago</span>
            {o.item_count > 0 && <>· {o.total_qty} items</>}
          </p>
        </div>
        <span className="text-xs font-bold bg-cafe-100 dark:bg-cafe-900 px-2 py-1 rounded-lg">{o.table_number || '—'}</span>
      </div>

      <div className="mt-2.5 space-y-1.5">
        {(o.items_summary || '').split(', ').filter(Boolean).slice(0, 5).map((it, i) => (
          <p key={i} className="text-xs text-cafe-700 dark:text-cafe-200 flex gap-1.5">
            <span className="text-gold font-bold">•</span><span className="truncate">{it}</span>
          </p>
        ))}
        {o.item_count > 5 && <p className="text-[10px] text-cafe-400 pl-3">+{o.item_count - 5} more…</p>}
      </div>

      <div className="flex items-center justify-between mt-3 pt-2.5 border-t border-cafe-100 dark:border-cafe-900">
        <span className="font-bold text-sm">{inr(o.total)}</span>
        <div className="flex gap-1">
          <button onClick={onDetail} title="Details" className="p-1.5 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-500"><StickyNote size={14} /></button>
          {o.status === 'new' && <button onClick={onAssign} title="Assign waiter" className="p-1.5 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-500"><UserPlus size={14} /></button>}
          {!['served'].includes(o.status) && <button onClick={onCancel} title="Cancel order" className="p-1.5 rounded-lg hover:bg-red-50 text-cafe-500 hover:text-red-600"><Ban size={14} /></button>}
          {act && (
            <Button size="sm" variant={act.variant} onClick={() => onAdvance(o)} className="!py-1.5 !px-2.5 !text-[11px]">
              <act.icon size={12} />{act.label}
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

function CancelModal({ order, onClose, onConfirm }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!reason.trim()) return;
    setBusy(true);
    try { await onConfirm(reason.trim()); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Cancel ${order.order_number}`} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Keep Order</Button>
        <Button variant="danger" loading={busy} disabled={!reason.trim()} onClick={submit}>Cancel Order</Button></>}>
      <p className="text-sm text-cafe-500 mb-3">Cancelling requires a reason — it is logged and shown in reports.</p>
      <Field label="Reason" required>
        <Textarea value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Customer changed their mind" />
      </Field>
    </Modal>
  );
}

function OrderDetail({ order, onClose, onChanged }) {
  const toast = useToast();
  const [full, setFull] = useState(null);
  const [waiters, setWaiters] = useState([]);
  useEffect(() => {
    api.get(`/orders/${order.id}`).then(setFull).catch(e => toast.error(e.message));
    api.get('/staff/waiters/list').then(setWaiters).catch(() => {});
  }, [order.id]);
  const o = full || order;
  const act = NEXT_ACTION[o.status];
  const changeStatus = async (status, reason) => {
    try { await api.patch(`/orders/${o.id}/status`, { status, reason }); toast.success(`Status → ${status}`); onChanged(); }
    catch (e) { toast.error(e.message); }
  };
  const assign = async (id) => {
    try { await api.post(`/orders/${o.id}/assign`, { waiter_id: id }); toast.success('Assigned'); setFull(f => ({ ...f, waiter_id: id })); }
    catch (e) { toast.error(e.message); }
  };
  return (
    <Drawer open onClose={onClose} title={`Order ${o.order_number}`}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={o.status} />
          <Badge color="cafe">{o.table_number ? `Table ${o.table_number}` : o.type}</Badge>
          <span className="text-xs text-cafe-500">{fmtTime(o.created_at)} · {timeAgo(o.created_at)}</span>
        </div>
        {(o.customer_name || o.customer_phone) && (
          <p className="text-sm text-cafe-600 dark:text-cafe-300">👤 {o.customer_name || 'Guest'} {o.customer_phone && <span className="text-cafe-400">· {o.customer_phone}</span>}</p>
        )}

        <div className="rounded-2xl border border-cafe-100 dark:border-cafe-900 divide-y divide-cafe-100 dark:divide-cafe-900">
          {(full?.items || []).map(it => (
            <div key={it.id} className="p-3 flex gap-3">
              <span className="h-8 min-w-[32px] rounded-lg bg-cafe-100 dark:bg-cafe-900 text-xs font-bold flex items-center justify-center">×{it.qty}</span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium flex items-center gap-1.5"><VegMark type={it.food_type} size={11} />{it.dish_name}</p>
                {it.size && <p className="text-xs text-cafe-500">Size: {it.size}</p>}
                {it.addons && it.addons !== '[]' && (() => { try { const a = JSON.parse(it.addons); return a.length ? <p className="text-xs text-cafe-500">+ {a.map(x => x.name).join(', ')}</p> : null; } catch { return null; } })()}
                {it.notes && <p className="text-xs text-amber-700 dark:text-amber-400 mt-0.5 flex gap-1"><StickyNote size={11} className="mt-0.5 shrink-0" />{it.notes}</p>}
              </div>
              <span className="text-sm font-bold">{inr(it.total)}</span>
            </div>
          ))}
          {!full?.items?.length && <p className="p-4 text-sm text-cafe-400">Loading items…</p>}
        </div>

        {full?.notes && <p className="text-sm bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300 p-3 rounded-xl flex gap-2"><Bell size={14} className="mt-0.5 shrink-0" />{full.notes}</p>}

        <div className="text-sm space-y-1 bg-cafe-50 dark:bg-cafe-900/50 p-3.5 rounded-xl">
          <Row label="Subtotal" value={inr(o.subtotal)} />
          {Number(o.discount) > 0 && <Row label="Discount (happy hour)" value={`-${inr(o.discount)}`} green />}
          <Row label="GST" value={inr(o.tax)} />
          <Row label="Service charge" value={inr(o.service_charge)} />
          <Row label="Total" value={inr(o.total)} bold />
        </div>

        <Field label="Assigned waiter">
          <Select value={o.waiter_id || ''} onChange={e => e.target.value && assign(Number(e.target.value))}>
            <option value="">Unassigned — pick a waiter…</option>
            {waiters.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        </Field>

        <div className="flex flex-wrap gap-2 pt-2">
          {act && <Button variant={act.variant} onClick={() => changeStatus(act.to)}><act.icon size={15} />{act.label}</Button>}
          {['new', 'accepted', 'preparing', 'ready'].includes(o.status) && (
            <Button variant="outline" onClick={() => changeStatus('cancelled', 'Cancelled from order detail')}>Cancel</Button>
          )}
        </div>
        {full?.cancelled_reason && <p className="text-xs text-red-500">Cancelled: {full.cancelled_reason}</p>}
      </div>
    </Drawer>
  );
}

const Row = ({ label, value, bold, green }) => (
  <div className="flex justify-between"><span className={bold ? 'font-bold' : 'text-cafe-500'}>{label}</span>
    <span className={cx(bold && 'font-bold', green && 'text-emerald-600')}>{value}</span></div>
);
