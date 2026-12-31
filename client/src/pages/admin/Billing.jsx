import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  Receipt, Plus, Printer, Download, CreditCard, Smartphone, Banknote, Globe,
  Split, Ticket, RotateCcw, XCircle, Wallet, FileText, BadgePercent, ChevronRight,
} from 'lucide-react';
import { api, inr, fmtTime, fmtDate, timeAgo, download } from '../../api';
import { useToast, useConfirm, useAuth, useRealtime } from '../../store';
import {
  Button, Card, Input, Select, Field, Modal, Badge, EmptyState, Spinner, PageHeader,
  Tabs, Drawer, cx, StatusBadge, VegMark, Textarea, Toggle,
} from '../../components/ui';

const METHOD_META = {
  cash: { label: 'Cash', icon: Banknote, color: 'green' },
  upi: { label: 'UPI', icon: Smartphone, color: 'blue' },
  card: { label: 'Card', icon: CreditCard, color: 'purple' },
  online: { label: 'Gateway', icon: Globe, color: 'amber' },
};
const BILL_TONE = { open: 'amber', partially_paid: 'blue', paid: 'green', void: 'gray' };

export default function Billing() {
  const toast = useToast();
  const { events } = useRealtime();
  const [tab, setTab] = useState('open');
  const [bills, setBills] = useState([]);
  const [tables, setTables] = useState([]);
  const [loading, setLoading] = useState(true);
  const [detailId, setDetailId] = useState(null);
  const [newBillFor, setNewBillFor] = useState(null);
  const [cashOpen, setCashOpen] = useState(false);

  const load = useCallback(() => {
    const status = tab === 'open' ? 'open,partially_paid' : tab === 'history' ? 'paid,void' : '';
    api.get(`/bills?status=${status}`).then(setBills).catch(e => toast.error(e.message)).finally(() => setLoading(false));
    api.get('/tables').then(setTables).catch(e => toast.error(e.message));
  }, [tab, toast]);
  useEffect(() => { load(); }, [load, events]);

  // tables that have open orders ready to bill
  const billable = tables.filter(t => t.open_orders?.length > 0 && !t.open_bill);

  return (
    <div className="animate-fade-in">
      <PageHeader title="Billing & Payments" subtitle="Invoices, GST, discounts, split payments and refunds"
        actions={<>
          <Button variant="outline" icon={Wallet} onClick={() => setCashOpen(true)}>Daily Cash Closing</Button>
          <Button icon={Plus} disabled={!billable.length} onClick={() => setNewBillFor('pick')}>Generate Bill</Button>
        </>} />

      <Tabs className="mb-4" active={tab} onChange={setTab} tabs={[
        { id: 'open', label: 'Open Bills', icon: Receipt, count: bills.length },
        { id: 'history', label: 'Paid / Void History', icon: FileText },
      ]} />

      {tab === 'open' && billable.length > 0 && (
        <Card className="p-4 mb-4 border-dashed border-2 border-gold/50">
          <p className="text-body font-bold mb-2 flex items-center gap-2"><BadgePercent size={15} className="text-gold" /> Tables with unbilled orders</p>
          <div className="flex flex-wrap gap-2">
            {billable.map(t => (
              <button key={t.id} onClick={() => setNewBillFor(t)}
                className="flex items-center gap-2 px-4 py-2 rounded-xl bg-cafe-50 dark:bg-cafe-900 hover:bg-gold-soft dark:hover:bg-gold/20 border border-cafe-100 dark:border-cafe-800 hover:border-gold transition text-body">
                <span className="font-bold">Table {t.table_number}</span>
                <Badge color="blue">{t.open_orders.length} order(s)</Badge>
                <span className="font-bold text-emerald-700 dark:text-emerald-400">{inr(t.open_orders.reduce((s, o) => s + o.total, 0))}</span>
                <ChevronRight size={14} className="text-cafe-400" />
              </button>
            ))}
          </div>
        </Card>
      )}

      {loading ? <Spinner full /> : !bills.length ? (
        <EmptyState icon={Receipt} title={tab === 'open' ? 'No open bills' : 'No bills yet'}
          message={tab === 'open' ? 'Generate a bill from a table with active orders.' : 'Paid invoices will appear here.'} />
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {bills.map(b => (
            <Card key={b.id} hover onClick={() => setDetailId(b.id)} className="p-4">
              <div className="flex items-start justify-between">
                <div>
                  <p className="font-bold">{b.bill_number}</p>
                  <p className="text-caption text-cafe-500">{b.table_number ? `Table ${b.table_number}` : '—'} · {b.order_count} order(s)</p>
                </div>
                <Badge color={BILL_TONE[b.status] || 'gray'}>{b.status.replace('_', ' ')}</Badge>
              </div>
              <div className="flex items-end justify-between mt-4">
                <div>
                  <p className="text-caption text-cafe-500">Total</p>
                  <p className="font-display text-title font-bold">{inr(b.total)}</p>
                </div>
                <div className="text-right">
                  {Number(b.due) > 0 && <p className="text-caption font-bold text-red-600">due {inr(b.due)}</p>}
                  <p className="text-caption text-cafe-400">{timeAgo(b.created_at)}</p>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {detailId && <BillDetail id={detailId} onClose={() => setDetailId(null)} onChanged={load} />}
      {newBillFor && <NewBillModal target={newBillFor} tables={tables} onClose={() => setNewBillFor(null)}
        onCreated={(b) => { setNewBillFor(null); setDetailId(b.id); load(); }} />}
      {cashOpen && <CashClosing onClose={() => setCashOpen(false)} />}
    </div>
  );
}

/* ------------------------------ New bill modal ------------------------------ */
function NewBillModal({ target, tables, onClose, onCreated }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const options = target === 'pick' ? tables.filter(t => t.open_orders?.length > 0 && !t.open_bill) : [target];
  const [tableId, setTableId] = useState(target === 'pick' ? (options[0]?.id || '') : target.id);

  const create = async () => {
    setBusy(true);
    try {
      const b = await api.post('/bills', { table_id: Number(tableId) });
      toast.success(`Bill ${b.bill_number} generated`);
      onCreated(b);
    } catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };

  const chosen = tables.find(t => t.id === Number(tableId));
  return (
    <Modal open onClose={onClose} title="Generate Bill" size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!tableId} onClick={create}>Generate Invoice</Button></>}>
      <p className="text-body text-cafe-500 mb-4">All unbilled orders of the selected table are merged into one invoice.</p>
      <Field label="Table" required>
        <Select value={tableId} onChange={e => setTableId(e.target.value)}>
          {options.map(t => <option key={t.id} value={t.id}>Table {t.table_number} — {t.open_orders.length} order(s)</option>)}
        </Select>
      </Field>
      {chosen?.open_orders?.length > 0 && (
        <div className="mt-4 space-y-2">
          {chosen.open_orders.map(o => (
            <div key={o.id} className="flex justify-between text-body bg-cafe-50 dark:bg-cafe-900/60 px-4 py-2 rounded-lg">
              <span>{o.order_number} <span className="text-caption text-cafe-400">· {o.status}</span></span>
              <span className="font-medium">{inr(o.total)}</span>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

/* -------------------------------- Bill detail ------------------------------ */
function BillDetail({ id, onClose, onChanged }) {
  const toast = useToast();
  const confirm = useConfirm();
  const { user } = useAuth();
  const [bill, setBill] = useState(null);
  const [busy, setBusy] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('upi');
  const [payRef, setPayRef] = useState('');
  const [couponCode, setCouponCode] = useState('');
  const [manualMode, setManualMode] = useState(false);
  const [manualValue, setManualValue] = useState('');
  const [splitParts, setSplitParts] = useState(2);
  const [refundFor, setRefundFor] = useState(null);
  const [refundAmt, setRefundAmt] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const printRef = useRef();

  const load = useCallback(() => api.get(`/bills/${id}`).then(setBill).catch(e => toast.error(e.message)), [id, toast]);
  useEffect(() => { load(); }, [load]);

  if (!bill) return <Drawer open onClose={onClose} title="Loading bill…"><Spinner /></Drawer>;

  const isOpen = ['open', 'partially_paid'].includes(bill.status);
  const isPaid = bill.status === 'paid';

  const act = async (fn, msg) => {
    setBusy(true);
    try { const r = await fn(); if (msg) toast.success(msg); if (r) setBill(r); else await load(); onChanged(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };

  const applyCoupon = () => act(() => api.post(`/bills/${bill.id}/discount`, { code: couponCode }), 'Coupon applied');
  const applyManual = () => {
    const v = Number(manualValue);
    if (!Number.isFinite(v) || v <= 0) return toast.error('Enter a valid discount');
    act(() => api.post(`/bills/${bill.id}/discount`, manualMode ? { percent: v } : { amount: v }), 'Discount applied');
  };
  const clearDiscount = () => act(() => api.post(`/bills/${bill.id}/discount`, { clear: true }), 'Discount removed');
  const doSplit = () => act(() => api.post(`/bills/${bill.id}/split`, { parts: splitParts }), 'Bill split');
  const pay = async () => {
    const amount = payAmount === '' ? undefined : Number(payAmount);
    if (amount !== undefined && (!Number.isFinite(amount) || amount <= 0)) return toast.error('Enter a valid amount');
    await act(() => api.post(`/bills/${bill.id}/pay`, { method: payMethod, amount, reference: payRef || undefined }),
      amount ? `Payment of ${inr(amount)} recorded` : 'Bill fully paid');
    setPayAmount(''); setPayRef('');
  };
  const doRefund = async () => {
    const amt = Number(refundAmt);
    if (!Number.isFinite(amt) || amt <= 0) return toast.error('Enter a valid refund amount');
    if (!refundReason.trim()) return toast.error('Refund reason is required');
    await act(() => api.post(`/bills/${bill.id}/refund`, { payment_id: refundFor.id, amount: amt, reason: refundReason }), 'Refund recorded');
    setRefundFor(null); setRefundAmt(''); setRefundReason('');
  };
  const voidBill = async () => {
    const ok = await confirm({ title: `Void ${bill.bill_number}?`, message: 'The bill is discarded and its orders return to the table. Only unpaid bills can be voided.', confirmText: 'Void Bill', danger: true });
    if (!ok) return;
    await act(() => api.post(`/bills/${bill.id}/void`), 'Bill voided');
    onClose();
  };

  const subtotal = bill.subtotal;
  return (
    <Drawer open onClose={onClose} title={`Invoice ${bill.bill_number}`} width="max-w-2xl"
      footer={<>
        {isOpen && user.role !== 'waiter' && <Button variant="danger" icon={XCircle} onClick={voidBill}>Void</Button>}
        <Button variant="outline" icon={Printer} onClick={() => window.print()}>Print</Button>
        <Button variant="gold" icon={Download} onClick={() => download(`/bills/${bill.id}/invoice.pdf`, `${bill.bill_number}.pdf`).catch(e => toast.error(e.message))}>PDF</Button>
        {isOpen && <Button icon={CreditCard} onClick={() => document.getElementById('pay-box')?.scrollIntoView({ behavior: 'smooth' })}>Take Payment</Button>}
      </>}>

      {/* Printable invoice (visible only in print) */}
      <div className="invoice-print" ref={printRef}>
        <img src="/logo.png" alt="G.D. & Co. Cafe logo" style={{ height: 72, width: 72, objectFit: 'cover', borderRadius: '50%', display: 'block', margin: '0 auto 8px' }} />
        <h2 style={{ textAlign: 'center', margin: 0 }}>G.D. & CO. CAFE — TAX INVOICE</h2>
        <p style={{ textAlign: 'center', margin: '4px 0' }}>{bill.bill_number} · {bill.table_number ? `Table ${bill.table_number}` : ''} · {fmtDate(bill.created_at)}</p>
        <table>
          <thead><tr><th>Item</th><th className="right">Qty</th><th className="right">Rate</th><th className="right">Amount</th></tr></thead>
          <tbody>
            {bill.orders.flatMap(o => o.items.map(it => (
              <tr key={it.id}><td>{it.dish_name}</td><td className="right">{it.qty}</td><td className="right">{inr(it.unit_price)}</td><td className="right">{inr(it.total)}</td></tr>
            )))}
            <tr><td colSpan={3} className="right"><b>Subtotal</b></td><td className="right">{inr(bill.subtotal)}</td></tr>
            {Number(bill.discount) > 0 && <tr><td colSpan={3} className="right">Discount {bill.discount_code ? `(${bill.discount_code})` : ''}</td><td className="right">-{inr(bill.discount)}</td></tr>}
            <tr><td colSpan={3} className="right">GST @ {bill.tax_percent}%</td><td className="right">{inr(bill.tax)}</td></tr>
            <tr><td colSpan={3} className="right">Service Charge</td><td className="right">{inr(bill.service_charge)}</td></tr>
            <tr><td colSpan={3} className="right"><b>TOTAL</b></td><td className="right"><b>{inr(bill.total)}</b></td></tr>
            <tr><td colSpan={3} className="right">Paid</td><td className="right">{inr(bill.paid)}</td></tr>
            {Number(bill.due) > 0 && <tr><td colSpan={3} className="right">DUE</td><td className="right">{inr(bill.due)}</td></tr>}
          </tbody>
        </table>
        <p style={{ textAlign: 'center', marginTop: 16 }}>Thank you for visiting G.D. & Co. Cafe!</p>
      </div>

      <div className="space-y-4">
        {/* Header */}
        <div className="flex flex-wrap items-center gap-2">
          <Badge color={BILL_TONE[bill.status]}>{bill.status.replace('_', ' ')}</Badge>
          <Badge color="cafe">{bill.table_number ? `Table ${bill.table_number}` : '—'}</Badge>
          <span className="text-caption text-cafe-500">{fmtDate(bill.created_at)} · {fmtTime(bill.created_at)}</span>
          <span className="text-caption text-cafe-400">{bill.orders.length} order(s) merged</span>
        </div>

        {/* Orders in this bill */}
        <div className="space-y-2">
          {bill.orders.map(o => (
            <div key={o.id} className="rounded-xl border border-cafe-100 dark:border-cafe-900 p-4">
              <div className="flex justify-between items-center mb-2">
                <span className="text-body font-bold">{o.order_number}</span>
                <StatusBadge status={o.status} />
              </div>
              {o.items.map(it => (
                <div key={it.id} className="flex items-center gap-2 text-body py-0.5">
                  <VegMark type={it.food_type} size={10} />
                  <span className="flex-1 truncate">{it.dish_name} × {it.qty}</span>
                  <span className="text-cafe-500">{inr(it.total)}</span>
                </div>
              ))}
            </div>
          ))}
        </div>

        {/* Totals */}
        <div className="rounded-2xl bg-cafe-50 dark:bg-cafe-900/50 p-4 text-body space-y-2">
          <Line label="Subtotal" value={inr(subtotal)} />
          {Number(bill.discount) > 0 && (
            <Line label={`Discount ${bill.discount_code ? `· ${bill.discount_code}` : ''}`} value={`-${inr(bill.discount)}`} green />
          )}
          <Line label={`GST @ ${bill.tax_percent}%`} value={inr(bill.tax)} />
          <Line label="Service charge" value={inr(bill.service_charge)} />
          {Number(bill.round_off) !== 0 && <Line label="Round off" value={inr(bill.round_off)} />}
          <div className="flex justify-between font-bold text-title pt-2 border-t border-cafe-200 dark:border-cafe-800">
            <span>TOTAL</span><span>{inr(bill.total)}</span>
          </div>
          <div className="flex justify-between text-emerald-700 dark:text-emerald-400 font-medium"><span>Paid</span><span>{inr(bill.paid)}</span></div>
          {Number(bill.due) > 0 && <div className="flex justify-between text-red-600 font-bold"><span>Due</span><span>{inr(bill.due)}</span></div>}
        </div>

        {/* Discount controls */}
        {isOpen && (
          <div className="rounded-2xl border border-cafe-100 dark:border-cafe-900 p-4 space-y-4">
            <p className="text-caption font-bold uppercase tracking-wide text-cafe-500 flex items-center gap-2"><Ticket size={13} /> Discounts & Coupons</p>
            <div className="flex gap-2">
              <Input placeholder="Coupon code (e.g. WELCOME10)" value={couponCode} onChange={e => setCouponCode(e.target.value.toUpperCase())} className="flex-1 !py-2" />
              <Button size="sm" variant="secondary" onClick={applyCoupon} loading={busy}>Apply</Button>
            </div>
            <div className="flex gap-2 items-center">
              <Toggle checked={manualMode} onChange={setManualMode} label={manualMode ? '%' : '₹'} />
              <Input type="number" min="1" placeholder={manualMode ? 'Percent off' : 'Amount off'} value={manualValue} onChange={e => setManualValue(e.target.value)} className="flex-1 !py-2" />
              <Button size="sm" variant="secondary" onClick={applyManual} disabled={user.role === 'cashier'} title={user.role === 'cashier' ? 'Managers only' : ''}>Apply</Button>
              {Number(bill.discount) > 0 && <Button size="sm" variant="ghost" onClick={clearDiscount}>Clear</Button>}
            </div>
            {user.role === 'cashier' && <p className="text-caption text-cafe-400">Cashiers can apply coupon codes; manual discounts require a manager.</p>}
          </div>
        )}

        {/* Split */}
        {isOpen && Number(bill.due) > 0 && (
          <div className="rounded-2xl border border-cafe-100 dark:border-cafe-900 p-4">
            <p className="text-caption font-bold uppercase tracking-wide text-cafe-500 flex items-center gap-2 mb-2"><Split size={13} /> Split Bill</p>
            <div className="flex gap-2 items-center">
              <Select value={splitParts} onChange={e => setSplitParts(Number(e.target.value))} className="w-28 !py-2">
                {[2, 3, 4, 5, 6, 8, 10].map(n => <option key={n} value={n}>{n} parts</option>)}
              </Select>
              <Button size="sm" variant="secondary" onClick={doSplit}>Split {inr(bill.due)} into {splitParts}</Button>
              {bill.split_parts > 1 && <Badge color="purple">split ×{bill.split_parts} · {inr(bill.due / bill.split_parts)}/part</Badge>}
            </div>
          </div>
        )}

        {/* Payments */}
        <div id="pay-box" className="rounded-2xl border border-cafe-100 dark:border-cafe-900 p-4 space-y-4">
          <p className="text-caption font-bold uppercase tracking-wide text-cafe-500 flex items-center gap-2"><CreditCard size={13} /> Payments</p>
          {bill.payments.map(p => (
            <div key={p.id} className="flex items-center gap-2 text-body py-2 border-b border-cafe-50 dark:border-cafe-900 last:border-0">
              <span className={cx('p-2 rounded-lg', p.status === 'refunded' ? 'bg-red-100 text-red-600' : 'bg-cafe-100 dark:bg-cafe-900 text-cafe-600 dark:text-cafe-300')}>
                {React.createElement(METHOD_META[p.method]?.icon || Banknote, { size: 14 })}
              </span>
              <span className="flex-1">
                <span className="font-medium">{METHOD_META[p.method]?.label}{p.reference ? ` · ${p.reference}` : ''}</span>
                <span className="block text-caption text-cafe-400">{p.label} · {fmtTime(p.created_at)}</span>
              </span>
              <span className={cx('font-bold', p.status === 'refunded' && 'line-through text-red-500')}>{inr(p.amount)}</span>
              {p.status !== 'refunded' && isOpen === false && (user.role === 'manager' || user.role === 'owner' || user.role === 'super_admin') && (
                <button onClick={() => { setRefundFor(p); setRefundAmt(String(p.amount)); }} className="text-caption text-red-500 hover:underline ml-2">Refund</button>
              )}
            </div>
          ))}
          {!bill.payments.length && <p className="text-body text-cafe-400">No payments yet.</p>}

          {isOpen && (
            <div className="pt-2 space-y-2">
              <div className="grid grid-cols-4 gap-2">
                {Object.entries(METHOD_META).map(([k, m]) => (
                  <button key={k} onClick={() => setPayMethod(k)}
                    className={cx('flex flex-col items-center gap-2 py-2 rounded-xl border-2 text-caption font-bold transition',
                      payMethod === k ? 'border-gold bg-gold-soft/50 text-cafe-900 dark:text-gold' : 'border-cafe-200 dark:border-cafe-800 text-cafe-500')}>
                    <m.icon size={16} />{m.label}
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <Input type="number" min="1" placeholder={`Amount (due ${inr(bill.due)})`} value={payAmount} onChange={e => setPayAmount(e.target.value)} className="flex-1 !py-2" />
                <Input placeholder="Txn ref (optional)" value={payRef} onChange={e => setPayRef(e.target.value)} className="flex-1 !py-2" />
              </div>
              <Button className="w-full" loading={busy} onClick={pay} icon={CreditCard}>
                {payAmount === '' ? `Collect full ${inr(bill.due)}` : `Collect ${inr(Number(payAmount) || 0)}`}
              </Button>
            </div>
          )}
        </div>

        {/* Refunds */}
        {isPaid && bill.refunds?.length > 0 && (
          <div className="rounded-2xl border border-red-200 dark:border-red-900 p-4">
            <p className="text-caption font-bold uppercase tracking-wide text-red-500 mb-2">Refunds issued</p>
            {bill.refunds.map(r => (
              <div key={r.id} className="flex justify-between text-body py-2">
                <span className="text-cafe-600 dark:text-cafe-300">{inr(r.amount)} · {r.reason}</span>
                <span className="text-caption text-cafe-400">{r.authorized_by_name} · {fmtTime(r.created_at)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Refund modal */}
      {refundFor && (
        <Modal open onClose={() => setRefundFor(null)} title={`Refund payment #${refundFor.id}`} size="sm"
          footer={<><Button variant="ghost" onClick={() => setRefundFor(null)}>Cancel</Button>
            <Button variant="danger" loading={busy} onClick={doRefund}>Issue Refund</Button></>}>
          <p className="text-body text-cafe-500 mb-4">Manager authorization required. Refunds are logged in activity & reports.</p>
          <div className="space-y-4">
            <Field label="Refund amount (₹)" required><Input type="number" value={refundAmt} onChange={e => setRefundAmt(e.target.value)} /></Field>
            <Field label="Reason" required><Textarea value={refundReason} onChange={e => setRefundReason(e.target.value)} placeholder="e.g. Wrong item served" /></Field>
          </div>
        </Modal>
      )}
    </Drawer>
  );
}

const Line = ({ label, value, green }) => (
  <div className="flex justify-between"><span className="text-cafe-500">{label}</span>
    <span className={cx('font-medium', green && 'text-emerald-600')}>{value}</span></div>
);

/* ------------------------------ Cash closing ------------------------------ */
function CashClosing({ onClose }) {
  const toast = useToast();
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [data, setData] = useState(null);
  useEffect(() => {
    api.get(`/bills/cash-closing?date=${date}`).then(setData).catch(e => toast.error(e.message));
  }, [date, toast]);
  return (
    <Modal open onClose={onClose} title="Daily Cash Closing" size="md"
      footer={<><Button variant="outline" icon={Download} onClick={() => download(`/reports/export?type=payments&format=xlsx&period=custom&from=${date}&to=${date}`, `payments-${date}.xlsx`).catch(e => toast.error(e.message))}>Export Day (Excel)</Button>
        <Button onClick={onClose}>Close</Button></>}>
      <Field label="Date"><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>
      {!data ? <Spinner /> : (
        <div className="mt-4 space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Box label="Bills closed" value={data.bills.count} />
            <Box label="Gross revenue" value={inr(data.bills.total)} />
            <Box label="GST collected" value={inr(data.bills.tax)} />
            <Box label="Discounts given" value={inr(data.bills.discount)} />
          </div>
          <div className="rounded-2xl overflow-hidden border border-cafe-100 dark:border-cafe-900">
            <table className="w-full text-body">
              <thead className="bg-cafe-50 dark:bg-cafe-900/60 text-caption uppercase text-cafe-500 text-left"><tr><th className="p-2">Method</th><th>Txns</th><th className="text-right pr-4">Amount</th></tr></thead>
              <tbody>
                {data.by_method.length ? data.by_method.map(m => (
                  <tr key={m.method} className="border-t border-cafe-100 dark:border-cafe-900">
                    <td className="p-2 font-medium uppercase">{m.method}</td><td>{m.count}</td>
                    <td className="text-right pr-4 font-bold">{inr(m.total)}</td>
                  </tr>
                )) : <tr><td colSpan={3} className="p-4 text-center text-cafe-400">No payments this day</td></tr>}
              </tbody>
            </table>
          </div>
          {data.refunds.length > 0 && (
            <div className="text-body bg-red-50 dark:bg-red-900/20 p-4 rounded-xl">
              <p className="font-bold text-red-600 mb-2">Refunds</p>
              {data.refunds.map(r => <p key={r.method} className="flex justify-between"><span className="uppercase">{r.method}</span><span>-{inr(r.total)}</span></p>)}
            </div>
          )}
          <div className="rounded-2xl bg-emerald-50 dark:bg-emerald-900/20 p-4 flex justify-between items-center">
            <div><p className="text-caption uppercase font-bold text-emerald-700 dark:text-emerald-400">Expected cash drawer</p>
              <p className="text-caption text-emerald-600/80">cash in − cash refunds</p></div>
            <p className="font-display text-display font-bold text-emerald-700 dark:text-emerald-400">{inr(data.expected_cash_drawer)}</p>
          </div>
          <p className="text-caption text-cafe-500">Open bills still pending: {data.opened_bills}</p>
        </div>
      )}
    </Modal>
  );
}
const Box = ({ label, value }) => (
  <div className="p-4 rounded-xl bg-cafe-50 dark:bg-cafe-900/50">
    <p className="text-caption uppercase font-bold text-cafe-500">{label}</p>
    <p className="font-display text-title font-bold">{value}</p>
  </div>
);
