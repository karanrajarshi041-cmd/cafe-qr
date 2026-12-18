import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  Plus, QrCode, Pencil, Trash2, Download, Printer, RefreshCw, Users, MapPin,
  ArrowLeftRight, CalendarCheck, RotateCcw, FileText, Image as ImageIcon, Receipt,
  History, CheckCircle2, XCircle, CalendarPlus,
} from 'lucide-react';
import { api, inr, fmtTime, timeAgo, download, getToken } from '../../api';
import { useToast, useConfirm, useRealtime, useAuth } from '../../store';
import {
  Button, Card, Input, Select, Field, Modal, Badge, Toggle, EmptyState, Spinner,
  PageHeader, Tabs, Drawer, cx, Textarea, StatusBadge, VegMark,
} from '../../components/ui';

const STATUS_META = {
  available: { label: 'Available', cls: 'from-emerald-400 to-emerald-600', dot: 'bg-emerald-400' },
  occupied: { label: 'Occupied', cls: 'from-cafe-500 to-cafe-800', dot: 'bg-amber-400 animate-pulse' },
  reserved: { label: 'Reserved', cls: 'from-sky-400 to-sky-600', dot: 'bg-sky-300' },
};

export default function TablesPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const { events } = useRealtime();
  const { user } = useAuth();
  const [tab, setTab] = useState('tables');
  const [tables, setTables] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);
  const [qrFor, setQrFor] = useState(null);
  const [ordersFor, setOrdersFor] = useState(null);
  const [transferFor, setTransferFor] = useState(null);

  const load = useCallback(() => {
    api.get('/tables').then(setTables).catch(e => toast.error(e.message)).finally(() => setLoading(false));
  }, [toast]);
  useEffect(() => { load(); }, [load, events]);

  const remove = async (t) => {
    const ok = await confirm({
      title: `Delete Table ${t.table_number}?`,
      message: t.open_orders?.length
        ? 'This table has an active session. Settle the bill first.'
        : 'Its QR code will stop working immediately.',
      confirmText: 'Delete', danger: true,
    });
    if (!ok) return;
    try { const r = await api.del(`/tables/${t.id}`); toast.success(r.message); load(); }
    catch (e) { toast.error(e.message); }
  };

  const reset = async (t) => {
    const activeOrders = (t.open_orders || []).filter(o => !['completed', 'cancelled'].includes(o.status));
    const needsDiscard = !!t.open_bill || activeOrders.length > 0;
    if (needsDiscard && !['super_admin', 'owner', 'manager'].includes(user?.role)) {
      toast.error('Ask a manager or owner to discard an unpaid session, or settle the bill first.');
      return;
    }
    const ok = await confirm({
      title: needsDiscard ? `Discard unpaid session for Table ${t.table_number}?` : `Reset Table ${t.table_number}?`,
      message: needsDiscard
        ? `Only use this for an erroneous session. This will void ${t.open_bill ? `bill ${t.open_bill.bill_number} (due ${inr(t.open_bill.due)})` : 'any unpaid bill'} and cancel ${activeOrders.length} active order(s), then free the table. Bills with payment history cannot be discarded.`
        : 'Closes the current session and frees the table for new guests.',
      confirmText: needsDiscard ? 'Discard & Reset' : 'Reset Table', danger: needsDiscard,
    });
    if (!ok) return;
    try {
      const body = needsDiscard ? { discard_unpaid: true, session_id: t.session?.id, bill_ids: t.open_bill ? [t.open_bill.id] : [], order_ids: activeOrders.map(o => o.id) } : {};
      const r = await api.post(`/tables/${t.id}/reset`, body); toast.success(r.message); load();
    } catch (e) { toast.error(e.message); load(); }
  };

  const regenerate = async (t) => {
    const ok = await confirm({
      title: `New QR code for ${t.table_number}?`,
      message: 'The CURRENT QR code sticker will stop working instantly. A fresh secret link is generated.',
      confirmText: 'Regenerate', danger: true,
    });
    if (!ok) return;
    try { await api.post(`/tables/${t.id}/regenerate`); toast.success('New QR generated — old QR is now invalid'); load(); setQrFor(null); }
    catch (e) { toast.error(e.message); }
  };

  const counts = {
    total: tables.length,
    available: tables.filter(t => t.status === 'available').length,
    occupied: tables.filter(t => t.status === 'occupied').length,
    reserved: tables.filter(t => t.status === 'reserved').length,
  };

  return (
    <div className="animate-fade-in">
      <PageHeader title="Tables & QR Codes"
        subtitle={`${counts.available} available · ${counts.occupied} occupied · ${counts.reserved} reserved`}
        actions={<>
          <Button variant="outline" icon={Printer} onClick={() => download('/tables/qr-sheet.pdf', 'cafe-qr-sheet.pdf').catch(e => toast.error(e.message))}>
            Print All QR Sheet
          </Button>
          <Button icon={Plus} onClick={() => setEditing({})}>Add Table</Button>
        </>} />

      <Tabs className="mb-4" active={tab} onChange={setTab} tabs={[
        { id: 'tables', label: 'Floor & Tables', icon: Users, count: tables.length },
        { id: 'reservations', label: 'Reservations', icon: CalendarCheck },
      ]} />

      {tab === 'tables' ? (
        loading ? <Spinner full /> : !tables.length ? (
          <EmptyState icon={QrCode} title="No tables yet" message="Add your first table to generate its QR code."
            action={<Button icon={Plus} onClick={() => setEditing({})}>Add Table</Button>} />
        ) : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {tables.map(t => {
              const meta = STATUS_META[t.status] || STATUS_META.available;
              return (
                <Card key={t.id} className="overflow-hidden">
                  <div className={cx('h-1.5 bg-gradient-to-r', meta.cls)} />
                  <div className="p-4">
                    <div className="flex items-start justify-between">
                      <div>
                        <p className="font-display text-xl font-bold">Table {t.table_number}</p>
                        <p className="text-xs text-cafe-500 flex items-center gap-1 mt-0.5">
                          <Users size={11} />{t.seats} seats · <MapPin size={11} />{t.area}
                          {!t.is_active && <Badge color="red" className="ml-1">inactive</Badge>}
                        </p>
                      </div>
                      <Badge color={t.status === 'available' ? 'green' : t.status === 'occupied' ? 'amber' : 'blue'}>
                        <span className={cx('h-1.5 w-1.5 rounded-full', meta.dot)} />{meta.label}
                      </Badge>
                    </div>

                    {t.open_orders?.length > 0 && (
                      <div className="mt-3 p-2.5 rounded-xl bg-cafe-50 dark:bg-cafe-900/60 space-y-1">
                        {t.open_orders.map(o => (
                          <p key={o.id} className="text-xs flex justify-between gap-2">
                            <span className="truncate">{o.order_number} · {o.items} items</span>
                            <span className="font-bold">{inr(o.total)}</span>
                          </p>
                        ))}
                        {t.open_bill && <p className="text-xs font-bold text-amber-700 dark:text-amber-400 pt-1 border-t border-cafe-200 dark:border-cafe-800 flex justify-between">
                          <span>Bill {t.open_bill.bill_number}</span><span>due {inr(t.open_bill.due)}</span></p>}
                      </div>
                    )}

                    <div className="flex items-center gap-1.5 mt-3.5 flex-wrap">
                      <Button size="sm" variant="gold" icon={QrCode} onClick={() => setQrFor(t)}>QR Code</Button>
                      <Button size="sm" variant="outline" icon={Receipt} onClick={() => setOrdersFor(t)}>Orders</Button>
                      <button onClick={() => setEditing(t)} className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-500" title="Edit"><Pencil size={15} /></button>
                      {t.status === 'occupied' && <button onClick={() => reset(t)} className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-600" title="Reset session"><RotateCcw size={15} /></button>}
                      {t.status === 'occupied' && <button onClick={() => setTransferFor(t)} className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-600" title="Transfer table"><ArrowLeftRight size={15} /></button>}
                      <button onClick={() => remove(t)} className="p-2 rounded-lg hover:bg-red-50 text-cafe-500 hover:text-red-600" title="Delete"><Trash2 size={15} /></button>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )
      ) : (
        <ReservationsPanel tables={tables} />
      )}

      {editing && <TableModal table={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      {qrFor && <QRModal table={qrFor} onClose={() => setQrFor(null)} onRegenerate={() => regenerate(qrFor)} />}
      {ordersFor && <TableOrders table={ordersFor} onClose={() => setOrdersFor(null)} onChanged={load} />}
      {transferFor && <TransferModal table={transferFor} tables={tables} onClose={() => setTransferFor(null)} onDone={() => { setTransferFor(null); load(); }} />}
    </div>
  );
}

/* ------------------------------- Table modal ------------------------------- */
function TableModal({ table, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !table.id;
  const [branches, setBranches] = useState([]);
  const [form, setForm] = useState({
    table_number: table.table_number || '', seats: table.seats ?? 4,
    area: table.area || 'Indoor', is_active: table.is_active !== 0,
    branch_id: table.branch_id || '',
  });
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  useEffect(() => { api.get('/branches').then(setBranches).catch(() => {}); }, []);

  const save = async () => {
    if (!form.table_number.trim()) return toast.error('Table number is required');
    setBusy(true);
    try {
      const body = { ...form, branch_id: form.branch_id ? Number(form.branch_id) : null };
      isNew ? await api.post('/tables', body) : await api.put(`/tables/${table.id}`, body);
      toast.success(isNew ? `Table ${form.table_number} created — QR ready` : 'Table updated');
      onSaved();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={isNew ? 'Add Table' : `Edit Table ${table.table_number}`} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>{isNew ? 'Create Table' : 'Save'}</Button></>}>
      <div className="space-y-4">
        <Field label="Table number" required hint="Shown on the QR poster, e.g. T1, 12, Patio-3">
          <Input value={form.table_number} onChange={e => set('table_number', e.target.value)} placeholder="T1" maxLength={20} autoFocus />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Seats"><Input type="number" min="1" max="30" value={form.seats} onChange={e => set('seats', e.target.value)} /></Field>
          <Field label="Area">
            <Select value={form.area} onChange={e => set('area', e.target.value)}>
              {['Indoor', 'Terrace', 'Outdoor', 'Bar', 'Private'].map(a => <option key={a}>{a}</option>)}
            </Select>
          </Field>
        </div>
        {branches.length > 0 && (
          <Field label="Branch">
            <Select value={form.branch_id} onChange={e => set('branch_id', e.target.value)}>
              <option value="">Main branch</option>
              {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        )}
        <Toggle checked={form.is_active} onChange={v => set('is_active', v)} label="Active (QR code works)" />
        {isNew && <p className="text-xs text-cafe-500 bg-cafe-50 dark:bg-cafe-900/60 p-3 rounded-xl">
          A unique secret QR token is generated automatically — it identifies the table securely and cannot be guessed.
        </p>}
      </div>
    </Modal>
  );
}

/* -------------------------------- QR modal -------------------------------- */
function QRModal({ table, onClose, onRegenerate }) {
  const [imgUrl, setImgUrl] = useState('');
  useEffect(() => {
    let revoked = '';
    let alive = true;
    fetch(`/api/tables/${table.id}/qr.png?size=600`, { headers: { Authorization: `Bearer ${getToken()}` } })
      .then(r => r.blob())
      .then(b => { if (!alive) return; revoked = URL.createObjectURL(b); setImgUrl(revoked); })
      .catch(() => {});
    return () => { alive = false; if (revoked) URL.revokeObjectURL(revoked); };
  }, [table.id]);
  const url = `${location.origin}/#/t/${table.token}`;
  const downloadPng = async () => {
    try {
      const res = await fetch(`/api/tables/${table.id}/qr.png?size=1024`, { headers: { Authorization: `Bearer ${getToken()}` } });
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `table-${table.table_number}-qr.png`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch { /* ignore */ }
  };
  return (
    <Modal open onClose={onClose} title={`QR Code · Table ${table.table_number}`} size="sm"
      footer={<>
        <Button variant="outline" icon={RefreshCw} onClick={onRegenerate}>Regenerate</Button>
        <Button variant="secondary" icon={Printer} onClick={() => download(`/tables/${table.id}/qr.pdf`, `table-${table.table_number}-qr.pdf`).catch(e => alert(e.message))}>PDF Poster</Button>
        <Button variant="gold" icon={Download} onClick={downloadPng}>PNG</Button>
      </>}>
      <div className="text-center">
        <div className="inline-block p-4 bg-white rounded-2xl shadow-card border border-cafe-100">
          <img src={imgUrl} alt={`QR for table ${table.table_number}`} className="w-56 h-56 mx-auto" />
        </div>
        <p className="font-display text-lg font-bold mt-3">TABLE {table.table_number}</p>
        <p className="text-xs text-cafe-500 mt-1">{table.seats} seats · {table.area}</p>
        <div className="mt-3 bg-cafe-50 dark:bg-cafe-900/60 rounded-xl p-2.5 text-[11px] font-mono break-all text-cafe-600 dark:text-cafe-300 select-all">
          {url}
        </div>
        <p className="text-[11px] text-cafe-500 mt-3">Guests scan → menu opens with this table pre-selected.<br />Regenerating invalidates the old printed QR.</p>
      </div>
    </Modal>
  );
}

/* ------------------------------ Table orders ------------------------------ */
function TableOrders({ table, onClose, onChanged }) {
  const [data, setData] = useState(null);
  const toast = useToast();
  const load = () => api.get(`/tables/${table.id}/orders`).then(setData).catch(e => toast.error(e.message));
  useEffect(() => { load(); }, []);
  if (!data) return <Drawer open onClose={onClose} title={`Table ${table.table_number} — Orders`}><Spinner /></Drawer>;
  return (
    <Drawer open onClose={onClose} title={`Table ${table.table_number} — Orders`}>
      <div className="space-y-5">
        <section>
          <p className="text-xs font-bold uppercase tracking-wide text-cafe-500 mb-2">Current session</p>
          {data.current.length ? data.current.map(o => (
            <Card key={o.id} className="p-3 mb-2">
              <div className="flex justify-between items-center">
                <span className="font-medium text-sm">{o.order_number}</span><StatusBadge status={o.status} />
              </div>
              <div className="mt-2 space-y-1">
                {o.items.map(it => (
                  <p key={it.id} className="text-xs flex gap-2"><VegMark type={it.food_type} size={10} />{it.dish_name} ×{it.qty} <span className="text-cafe-400 ml-auto">{inr(it.total)}</span></p>
                ))}
              </div>
              <p className="text-xs font-bold mt-2 flex justify-between border-t border-cafe-100 dark:border-cafe-900 pt-1.5">
                <span>{fmtTime(o.created_at)}</span><span>{inr(o.total)}</span>
              </p>
            </Card>
          )) : <p className="text-sm text-cafe-400">No open orders.</p>}
        </section>
        <section>
          <p className="text-xs font-bold uppercase tracking-wide text-cafe-500 mb-2">Past orders</p>
          {data.history.length ? data.history.map(o => (
            <div key={o.id} className="flex items-center justify-between py-2 border-b border-cafe-50 dark:border-cafe-900 text-sm">
              <div><p>{o.order_number} {o.bill_number && <span className="text-xs text-cafe-400">· {o.bill_number}</span>}</p>
                <p className="text-xs text-cafe-500">{timeAgo(o.created_at)}</p></div>
              <div className="text-right"><p className="font-medium">{inr(o.total)}</p><StatusBadge status={o.status} /></div>
            </div>
          )) : <p className="text-sm text-cafe-400">No history yet.</p>}
        </section>
      </div>
    </Drawer>
  );
}

/* ------------------------------ Transfer modal ----------------------------- */
function TransferModal({ table, tables, onClose, onDone }) {
  const toast = useToast();
  const targets = tables.filter(t => t.id !== table.id && t.is_active && t.status === 'available');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/tables/${table.id}/transfer`, { to_table_id: Number(to) });
      toast.success(r.message); onDone();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Transfer Table ${table.table_number}`} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!to} onClick={go}>Transfer</Button></>}>
      <p className="text-sm text-cafe-500 mb-3">Moves the open session — orders, bill and all — to another free table.</p>
      <Field label="Move to table" required>
        <Select value={to} onChange={e => setTo(e.target.value)}>
          <option value="">Select target table…</option>
          {targets.map(t => <option key={t.id} value={t.id}>Table {t.table_number} ({t.seats} seats · {t.area})</option>)}
        </Select>
      </Field>
      {!targets.length && <p className="text-xs text-amber-600 mt-2">No free tables available.</p>}
    </Modal>
  );
}

/* ------------------------------ Reservations ------------------------------ */
function ReservationsPanel({ tables }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ customer_name: '', phone: '', party_size: 2, reserved_for: '', table_id: '', notes: '' });

  const load = useCallback(() => {
    api.get('/tables/reservations').then(setRows).catch(e => toast.error(e.message)).finally(() => setLoading(false));
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const create = async () => {
    if (!form.customer_name.trim() || !form.reserved_for) return toast.error('Name and date/time are required');
    try {
      await api.post('/tables/reservations', { ...form, table_id: form.table_id ? Number(form.table_id) : null, party_size: Number(form.party_size) });
      toast.success('Reservation created'); setOpen(false);
      setForm({ customer_name: '', phone: '', party_size: 2, reserved_for: '', table_id: '', notes: '' });
      load();
    } catch (e) { toast.error(e.message); }
  };

  const setStatus = async (r, status) => {
    try { await api.put(`/tables/reservations/${r.id}`, { status }); toast.success(`Reservation ${status}`); load(); }
    catch (e) { toast.error(e.message); }
  };
  const remove = async (r) => {
    const ok = await confirm({ title: 'Delete reservation?', message: `${r.customer_name} · ${new Date(r.reserved_for).toLocaleString('en-IN')}`, confirmText: 'Delete', danger: true });
    if (!ok) return;
    try { await api.del(`/tables/reservations/${r.id}`); toast.success('Deleted'); load(); } catch (e) { toast.error(e.message); }
  };

  const tone = { confirmed: 'blue', seated: 'green', cancelled: 'red', completed: 'gray' };

  return (
    <div>
      <div className="flex justify-end mb-3">
        <Button icon={CalendarPlus} onClick={() => setOpen(true)}>New Reservation</Button>
      </div>
      {loading ? <Spinner full /> : !rows.length ? (
        <EmptyState icon={CalendarCheck} title="No reservations" message="Bookings made by staff will appear here." />
      ) : (
        <Card className="overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-cafe-50 dark:bg-cafe-900/60 text-xs uppercase text-cafe-500 text-left">
              <tr><th className="p-3">Guest</th><th>When</th><th>Party</th><th>Table</th><th>Status</th><th className="text-right pr-3">Actions</th></tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id} className="border-t border-cafe-100 dark:border-cafe-900">
                  <td className="p-3"><p className="font-medium">{r.customer_name}</p><p className="text-xs text-cafe-500">{r.phone || '—'}</p></td>
                  <td className="text-xs">{new Date(r.reserved_for).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                  <td>{r.party_size} pax</td>
                  <td>{r.table_number ? `T${r.table_number}` : 'Any'}</td>
                  <td><Badge color={tone[r.status] || 'gray'}>{r.status}</Badge></td>
                  <td className="text-right pr-3 whitespace-nowrap">
                    {r.status === 'confirmed' && <Button size="sm" variant="success" onClick={() => setStatus(r, 'seated')} className="!py-1 !px-2 !text-[11px]">Seat</Button>}
                    {r.status === 'seated' && <Button size="sm" variant="outline" onClick={() => setStatus(r, 'completed')} className="!py-1 !px-2 !text-[11px]">Complete</Button>}
                    {['confirmed', 'seated'].includes(r.status) && <Button size="sm" variant="ghost" onClick={() => setStatus(r, 'cancelled')} className="!py-1 !px-2 !text-[11px]">Cancel</Button>}
                    <button onClick={() => remove(r)} className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg ml-1"><Trash2 size={14} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title="New Reservation" size="sm"
        footer={<><Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button onClick={create}>Create</Button></>}>
        <div className="space-y-3">
          <Field label="Guest name" required><Input value={form.customer_name} onChange={e => setForm(f => ({ ...f, customer_name: e.target.value }))} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Phone"><Input value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} /></Field>
            <Field label="Party size"><Input type="number" min="1" value={form.party_size} onChange={e => setForm(f => ({ ...f, party_size: e.target.value }))} /></Field>
          </div>
          <Field label="Date & time" required><Input type="datetime-local" value={form.reserved_for} onChange={e => setForm(f => ({ ...f, reserved_for: e.target.value }))} /></Field>
          <Field label="Preferred table">
            <Select value={form.table_id} onChange={e => setForm(f => ({ ...f, table_id: e.target.value }))}>
              <option value="">Any table</option>
              {tables.filter(t => t.is_active).map(t => <option key={t.id} value={t.id}>T{t.table_number} ({t.seats} seats)</option>)}
            </Select>
          </Field>
          <Field label="Notes"><Textarea value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} /></Field>
        </div>
      </Modal>
    </div>
  );
}
