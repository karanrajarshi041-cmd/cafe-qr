import React, { useEffect, useState, useCallback } from 'react';
import {
  BarChart3, Download, FileSpreadsheet, FileText, TrendingUp, PieChart,
  CreditCard, Receipt, Percent, XCircle, Package, Users, Star, Layers,
} from 'lucide-react';
import { api, inr, download } from '../../api';
import { useToast } from '../../store';
import { Button, Card, Spinner, EmptyState, PageHeader, Tabs, Select, cx, Badge, VegMark } from '../../components/ui';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, PieChart as PChart, Pie, Cell, Legend,
} from 'recharts';

const PERIODS = [
  ['daily', 'Today'], ['weekly', '7 days'], ['monthly', '30 days'], ['yearly', '12 months'], ['custom', 'Custom'],
];
const TABS = [
  { id: 'sales', label: 'Sales', icon: TrendingUp },
  { id: 'items', label: 'Items', icon: Layers },
  { id: 'categories', label: 'Categories', icon: PieChart },
  { id: 'payments', label: 'Payments', icon: CreditCard },
  { id: 'gst', label: 'GST', icon: Receipt },
  { id: 'discounts', label: 'Discounts', icon: Percent },
  { id: 'cancelled', label: 'Cancelled', icon: XCircle },
  { id: 'inventory', label: 'Inventory', icon: Package },
  { id: 'staff', label: 'Staff', icon: Users },
  { id: 'feedback', label: 'Feedback', icon: Star },
];
const COLORS = ['#7c4a21', '#d99b2f', '#b45309', '#0e7490', '#6d28d9', '#15803d', '#be185d', '#3b2314'];

export default function Reports() {
  const toast = useToast();
  const [tab, setTab] = useState('sales');
  const [period, setPeriod] = useState('weekly');
  const [custom, setCustom] = useState({ from: '', to: new Date().toISOString().slice(0, 10) });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const qs = `${period === 'custom' ? `from=${custom.from || custom.to}&to=${custom.to}` : `period=${period}`}`;
  const load = useCallback(() => {
    setLoading(true);
    api.get(`/reports/${tab}?${qs}`).then(setData).catch(e => toast.error(e.message)).finally(() => setLoading(false));
  }, [tab, qs, toast]);
  useEffect(() => { load(); }, [load]);

  const exportIt = (format) => {
    const type = ['daily', 'weekly', 'monthly', 'yearly'].includes(tab) ? tab : tab;
    download(`/reports/export?type=${type}&format=${format}&${qs}`, `${tab}-report.${format === 'xlsx' ? 'xlsx' : 'pdf'}`)
      .catch(e => toast.error(e.message));
  };

  return (
    <div className="animate-fade-in">
      <PageHeader title="Reports & Analytics"
        subtitle="Daily · weekly · monthly · yearly insights — export to Excel or PDF"
        actions={<>
          <Button variant="outline" icon={FileSpreadsheet} onClick={() => exportIt('xlsx')}>Excel</Button>
          <Button variant="outline" icon={FileText} onClick={() => exportIt('pdf')}>PDF</Button>
        </>} />

      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div className="flex bg-cafe-100 dark:bg-cafe-900 rounded-xl p-2">
          {PERIODS.map(([id, label]) => (
            <button key={id} onClick={() => setPeriod(id)}
              className={cx('px-4 py-2 rounded-lg text-caption font-bold transition',
                period === id ? 'bg-white dark:bg-cafe-800 shadow text-cafe-900 dark:text-gold' : 'text-cafe-500')}>
              {label}
            </button>
          ))}
        </div>
        {period === 'custom' && (
          <div className="flex items-center gap-2">
            <input type="date" value={custom.from} onChange={e => setCustom(c => ({ ...c, from: e.target.value }))}
              className="px-4 py-2 rounded-xl border border-cafe-200 dark:border-cafe-800 bg-white/80 dark:bg-cafe-900/80 backdrop-blur text-body" />
            <span className="text-cafe-400">→</span>
            <input type="date" value={custom.to} onChange={e => setCustom(c => ({ ...c, to: e.target.value }))}
              className="px-4 py-2 rounded-xl border border-cafe-200 dark:border-cafe-800 bg-white/80 dark:bg-cafe-900/80 backdrop-blur text-body" />
          </div>
        )}
        <div className="flex-1" />
        <Badge color="gold">{data?.range?.label || ''}</Badge>
      </div>

      <Tabs className="mb-4" active={tab} onChange={setTab} tabs={TABS} />

      {loading ? <Spinner full /> : !data ? <EmptyState icon={BarChart3} title="No data" /> : (
        <div className="animate-fade-in">
          {tab === 'sales' && <SalesView d={data} />}
          {tab === 'items' && <TableCard rows={data.rows} columns={['dish_name', 'quantity', 'revenue', 'orders']} headers={['Item', 'Qty Sold', 'Revenue', 'Orders']}
            cellRender={(r, c) => c === 'revenue' ? inr(r[c]) : c === 'dish_name' ? <span className="flex items-center gap-2"><VegMark type={r.food_type} size={10} />{r.dish_name}</span> : r[c]} />}
          {tab === 'categories' && <CategoryView d={data} />}
          {tab === 'payments' && <PaymentsView d={data} />}
          {tab === 'gst' && <GstView d={data} />}
          {tab === 'discounts' && <DiscountsView d={data} />}
          {tab === 'cancelled' && <CancelledView d={data} />}
          {tab === 'inventory' && <InventoryView d={data} />}
          {tab === 'staff' && <TableCard rows={data.rows} columns={['name', 'role', 'orders_handled', 'completed', 'cancelled', 'revenue']} headers={['Staff', 'Role', 'Orders', 'Completed', 'Cancelled', 'Revenue']}
            cellRender={(r, c) => c === 'revenue' ? inr(r[c]) : r[c]} />}
          {tab === 'feedback' && <FeedbackView d={data} />}
        </div>
      )}
    </div>
  );
}

/* --------------------------------- Views ---------------------------------- */
function SalesView({ d }) {
  const kpis = [
    ['Revenue', inr(d.totals.revenue)], ['Orders', d.totals.orders],
    ['Avg order', inr(d.totals.avg_order)], ['Tax collected', inr(d.totals.tax)],
    ['Discounts', inr(d.totals.discount)], ['Today', inr(d.today.revenue)],
  ];
  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4 mb-4">
        {kposSafe(kpis)}
      </div>
      <div className="grid lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2 p-6">
          <p className="font-display font-bold mb-4">Revenue trend</p>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={d.series}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(124,74,33,.12)" vertical={false} />
                <XAxis dataKey="bucket" tick={{ fontSize: 10, fill: '#a39486' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: '#a39486' }} axisLine={false} tickLine={false} tickFormatter={v => v >= 1000 ? `${(v / 1000).toFixed(0)}k` : v} />
                <Tooltip formatter={v => [inr(v), 'Revenue']} contentStyle={{ borderRadius: 12, fontSize: 12 }} />
                <Bar dataKey="revenue" fill="#d99b2f" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card className="p-6">
          <p className="font-display font-bold mb-4">Top items</p>
          <div className="space-y-2">
            {d.top_items.map((t, i) => (
              <div key={t.dish_name} className="flex items-center gap-2 text-body">
                <span className="w-5 text-caption font-bold text-cafe-400">{i + 1}</span>
                <span className="flex-1 truncate flex items-center gap-2"><VegMark type={t.food_type} size={10} />{t.dish_name}</span>
                <span className="font-bold">{t.qty}×</span>
              </div>
            ))}
            {!d.top_items.length && <p className="text-body text-cafe-400">No sales in this period.</p>}
          </div>
        </Card>
      </div>
    </>
  );
}
const kposSafe = (k) => k.map(([l, v]) => (
  <Card key={l} className="p-4"><p className="text-caption uppercase font-bold text-cafe-500">{l}</p>
    <p className="font-display text-title font-bold">{v}</p></Card>
));

function TableCard({ rows, columns, headers, cellRender }) {
  if (!rows?.length) return <EmptyState icon={BarChart3} title="No data for this period" message="Try a wider date range." />;
  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto max-h-[70vh] overflow-y-auto">
        <table className="w-full text-body">
          <thead className="bg-cafe-50 dark:bg-cafe-900/60 text-caption uppercase text-cafe-500 text-left sticky top-0">
            <tr>{headers.map((h, i) => <th key={h} className={cx('p-4', i > 0 && 'text-right')}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri} className="border-t border-cafe-100 dark:border-cafe-900">
                {columns.map((c, ci) => (
                  <td key={c} className={cx('p-4', ci > 0 && 'text-right', ci === 0 && 'font-medium')}>{cellRender ? cellRender(r, c) : r[c]}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function CategoryView({ d }) {
  if (!d.rows?.length) return <EmptyState icon={PieChart} title="No data" />;
  return (
    <div className="grid lg:grid-cols-2 gap-4">
      <Card className="p-6 h-80">
        <p className="font-display font-bold mb-2">Revenue share</p>
        <ResponsiveContainer width="100%" height="85%">
          <PChart>
            <Pie data={d.rows} dataKey="revenue" nameKey="category" innerRadius={55} outerRadius={95} paddingAngle={3}>
              {d.rows.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
            </Pie>
            <Tooltip formatter={v => inr(v)} contentStyle={{ borderRadius: 12, fontSize: 12 }} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
          </PChart>
        </ResponsiveContainer>
      </Card>
      <TableCard rows={d.rows} columns={['category', 'quantity', 'revenue']} headers={['Category', 'Qty', 'Revenue']}
        cellRender={(r, c) => c === 'revenue' ? inr(r[c]) : r[c]} />
    </div>
  );
}

function PaymentsView({ d }) {
  return (
    <>
      <div className="grid sm:grid-cols-4 gap-4 mb-4">
        {d.rows.map(r => (
          <Card key={r.method} className="p-4">
            <p className="text-caption uppercase font-bold text-cafe-500">{r.method}</p>
            <p className="font-display text-title font-bold">{inr(r.total)}</p>
            <p className="text-caption text-cafe-500">{r.transactions} transactions</p>
          </Card>
        ))}
        {!d.rows.length && <p className="text-body text-cafe-400">No payments in period.</p>}
      </div>
      {Number(d.refunds.total) > 0 && (
        <Card className="p-4 border-red-200 dark:border-red-900">
          <p className="text-body font-bold text-red-600">Refunds: {inr(d.refunds.total)} ({d.refunds.count})</p>
        </Card>
      )}
      <TableCard rows={d.rows} columns={['method', 'transactions', 'total']} headers={['Method', 'Transactions', 'Total']}
        cellRender={(r, c) => c === 'total' ? inr(r[c]) : c === 'method' ? String(r[c]).toUpperCase() : r[c]} />
    </>
  );
}

function GstView({ d }) {
  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
        <Kpi l="Taxable base" v={inr(d.totals.taxable_base)} />
        <Kpi l={`GST @ ${d.gst_percent}%`} v={inr(d.totals.tax_collected)} />
        <Kpi l="Service charge" v={inr(d.totals.service_collected)} />
        <Kpi l="Gross billed" v={inr(d.totals.gross)} />
      </div>
      <TableCard rows={d.rows} columns={['day', 'taxable_base', 'tax_collected', 'service_collected', 'gross']}
        headers={['Date', 'Taxable', 'GST', 'Service', 'Gross']}
        cellRender={(r, c) => c === 'day' ? r[c] : inr(r[c])} />
    </>
  );
}
const Kpi = ({ l, v }) => <Card className="p-4"><p className="text-caption uppercase font-bold text-cafe-500">{l}</p><p className="font-display text-title font-bold">{v}</p></Card>;

function DiscountsView({ d }) {
  return (
    <>
      <div className="grid sm:grid-cols-2 gap-4 mb-4">
        <Kpi l="Orders with discount" v={d.orders_with_discount || 0} />
        <Kpi l="Happy-hour savings" v={inr(d.happy_hour_discount)} />
      </div>
      <TableCard rows={d.coupons} columns={['discount_code', 'uses', 'total_discount']} headers={['Code', 'Uses', 'Discount given']}
        cellRender={(r, c) => c === 'total_discount' ? inr(r[c]) : r[c]} />
    </>
  );
}

function CancelledView({ d }) {
  return (
    <>
      <div className="grid sm:grid-cols-2 gap-4 mb-4">
        <Kpi l="Cancelled orders" v={d.count} />
        <Kpi l="Lost revenue" v={inr(d.lost_revenue)} />
      </div>
      <TableCard rows={d.rows} columns={['order_number', 'table_number', 'cancelled_reason', 'total', 'created_at']}
        headers={['Order', 'Table', 'Reason', 'Value', 'When']}
        cellRender={(r, c) => c === 'total' ? inr(r[c]) : c === 'created_at' ? String(r[c]).slice(0, 16) : (r[c] || '—')} />
    </>
  );
}

function InventoryView({ d }) {
  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
        <Kpi l="Stock value" v={inr(d.stock_value)} />
        <Kpi l="Ingredients" v={d.stock.length} />
        <Kpi l="Low stock" v={d.low_stock.length} />
        <Kpi l="Purchases (30d)" v={inr(d.purchases_30d)} />
      </div>
      <div className="grid lg:grid-cols-2 gap-4">
        <TableCard rows={d.stock} columns={['name', 'quantity', 'min_quantity', 'stock_value', 'supplier_name']}
          headers={['Ingredient', 'Stock', 'Min', 'Value', 'Supplier']}
          cellRender={(r, c) => c === 'stock_value' ? inr(r[c]) : c === 'name' ? (r.is_low ? `⚠ ${r.name}` : r.name) : (r[c] ?? '—')} />
        <TableCard rows={d.usage} columns={['name', 'used', 'unit']} headers={['Used most (30d)', 'Qty', 'Unit']}
          cellRender={(r, c) => c === 'name' ? r.name : `${r[c]}`} />
      </div>
    </>
  );
}

function FeedbackView({ d }) {
  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
        <Kpi l="Reviews" v={d.summary.count} />
        <Kpi l="Average" v={d.summary.avg_rating ? `${d.summary.avg_rating}★` : '—'} />
        <Kpi l="Positive (4-5★)" v={d.summary.positive} />
        <Kpi l="Negative (1-2★)" v={d.summary.negative} />
      </div>
      <Card className="p-6 max-w-md">
        <p className="font-display font-bold mb-4">Rating distribution</p>
        <div className="space-y-2">
          {[5, 4, 3, 2, 1].map(r => {
            const n = d.distribution.find(x => x.rating === r)?.count || 0;
            const total = d.summary.count || 1;
            return (
              <div key={r} className="flex items-center gap-2 text-body">
                <span className="w-6 text-cafe-500">{r}★</span>
                <div className="flex-1 h-3 rounded-full bg-cafe-100 dark:bg-cafe-900 overflow-hidden">
                  <div className="h-full bg-gold rounded-full transition-all" style={{ width: `${(n / total) * 100}%` }} />
                </div>
                <span className="w-6 text-right text-cafe-500">{n}</span>
              </div>
            );
          })}
        </div>
      </Card>
    </>
  );
}
