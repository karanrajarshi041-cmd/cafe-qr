import React, { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  IndianRupee, ShoppingCart, ChefHat, CircleCheckBig, Table2, UtensilsCrossed,
  TrendingUp, Star, AlertTriangle, BellRing, ArrowRight, Wallet, Users, Clock,
} from 'lucide-react';
import { api, inr, inr0, fmtTime } from '../../api';
import { useRealtime } from '../../store';
import { Card, Stat, EmptyState, Badge, StatusBadge, VegMark, PageHeader, Skeleton } from '../../components/ui';
import { SkeletonHandoff } from '../../components/motion';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';

const toneMap = { cafe: 'cafe', green: 'green', gold: 'gold', blue: 'blue', red: 'red', purple: 'purple' };

export default function Dashboard() {
  const { events } = useRealtime();
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);

  const load = useCallback(() => {
    api.get('/dashboard').then(setData).catch(e => setErr(e.message));
  }, []);
  useEffect(() => { load(); }, [load, events]);

  if (err) return <EmptyState icon={AlertTriangle} title="Failed to load dashboard" message={err} action={<button onClick={load} className="text-gold underline">Retry</button>} />;

  return (
    <SkeletonHandoff
      loading={!data}
      skeleton={
        <div className="space-y-4">
          <Skeleton className="h-8 w-64" />
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-24" />)}
          </div>
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      {data ? <DashboardContent data={data} /> : null}
    </SkeletonHandoff>
  );
}

function DashboardContent({ data: d }) {
  return (
    <div className="animate-fade-in">
      <PageHeader title={`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}`} subtitle={`Live overview · ${new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}`}
        actions={<Link to="/orders"><Badge color="gold" className="px-3 py-1.5 cursor-pointer">{d.pending_requests} pending requests →</Badge></Link>} />

      {/* KPI grid */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 mb-5">
        <Stat icon={IndianRupee} tone="green" label="Today's Revenue" value={inr0(d.revenue_today)} sub={`${d.orders_today} orders today`} />
        <Stat icon={ShoppingCart} tone="blue" label="Total Orders" value={d.orders_today} sub={`${d.completed_today} completed`} />
        <Stat icon={ChefHat} tone="gold" label="Active Orders" value={d.active_orders + d.new_orders} sub={`${d.new_orders} new waiting`} />
        <Stat icon={Table2} tone="purple" label="Tables" value={`${d.available}/${d.total}`} sub={`${d.occupied} occupied · ${d.reserved} reserved`} />
        <Stat icon={UtensilsCrossed} tone="cafe" label="Menu Items" value={d.total_items} sub={`${d.available_items} available · ${d.sold_out} sold out`} />
        <Stat icon={Wallet} tone="red" label="Open Bills" value={d.open_bills} sub={`${inr(d.avg_order)} avg order`} />
      </div>

      <div className="grid lg:grid-cols-3 gap-4 mb-5">
        {/* Chart */}
        <Card className="lg:col-span-2 p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="font-display font-bold text-cafe-950 dark:text-cafe-50 flex items-center gap-2"><TrendingUp size={17} className="text-emerald-600" /> Revenue — last 14 days</h2>
              <p className="text-xs text-cafe-500 mt-0.5">Total {inr0(d.chart.reduce((s, c) => s + c.revenue, 0))} across {d.chart.reduce((s, c) => s + c.orders, 0)} orders</p>
            </div>
            <Link to="/reports" className="text-xs font-semibold text-gold hover:underline flex items-center gap-1">Reports <ArrowRight size={12} /></Link>
          </div>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={d.chart} margin={{ top: 5, right: 5, left: -18, bottom: 0 }}>
                <defs>
                  <linearGradient id="rev" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#d99b2f" stopOpacity={0.55} />
                    <stop offset="100%" stopColor="#d99b2f" stopOpacity={0.03} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(124,74,33,.12)" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#a39486' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: '#a39486' }} axisLine={false} tickLine={false} tickFormatter={v => `₹${v >= 1000 ? (v / 1000) + 'k' : v}`} />
                <Tooltip formatter={(v) => [inr(v), 'Revenue']} contentStyle={{ borderRadius: 12, border: '1px solid #e7d5b5', fontSize: 12 }} />
                <Area type="monotone" dataKey="revenue" stroke="#b47133" strokeWidth={2.5} fill="url(#rev)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>

        {/* Bestsellers */}
        <Card className="p-5">
          <h2 className="font-display font-bold text-cafe-950 dark:text-cafe-50 flex items-center gap-2 mb-4"><Star size={17} className="text-gold" /> Bestsellers (30 days)</h2>
          <div className="space-y-2.5">
            {d.bestsellers.map((b, i) => (
              <div key={b.dish_name} className="flex items-center gap-3">
                <span className={`h-7 w-7 rounded-lg text-xs font-bold flex items-center justify-center shrink-0 ${i === 0 ? 'bg-gold text-cafe-950' : 'bg-cafe-100 dark:bg-cafe-900 text-cafe-600 dark:text-cafe-300'}`}>{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium truncate flex items-center gap-1.5"><VegMark type={b.food_type} size={11} />{b.dish_name}</p>
                  <div className="h-1.5 rounded-full bg-cafe-100 dark:bg-cafe-900 mt-1 overflow-hidden">
                    <div className="h-full rounded-full bg-gradient-to-r from-gold to-cafe-600" style={{ width: `${(b.qty / (d.bestsellers[0]?.qty || 1)) * 100}%` }} />
                  </div>
                </div>
                <span className="text-xs font-bold text-cafe-800 dark:text-cafe-200 shrink-0">{b.qty}×</span>
              </div>
            ))}
            {!d.bestsellers.length && <EmptyState icon={Star} title="No sales yet" message="Bestsellers appear after orders come in" />}
          </div>
        </Card>
      </div>

      <div className="grid lg:grid-cols-3 gap-4">
        {/* Recent orders */}
        <Card className="p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-display font-bold text-cafe-950 dark:text-cafe-50 flex items-center gap-2"><Clock size={16} /> Recent Orders</h2>
            <Link to="/orders" className="text-xs text-gold hover:underline">View all</Link>
          </div>
          <div className="space-y-2">
            {d.recent_orders.map(o => (
              <div key={o.id} className="flex items-center gap-3 text-sm py-1.5 border-b border-cafe-50 dark:border-cafe-900 last:border-0">
                <div className="min-w-0 flex-1">
                  <p className="font-medium truncate">{o.order_number} <span className="text-cafe-400">· {o.table_number || o.type}</span></p>
                  <p className="text-xs text-cafe-500">{o.items} items · {fmtTime(o.created_at)}</p>
                </div>
                <StatusBadge status={o.status} />
              </div>
            ))}
          </div>
        </Card>

        {/* Recent transactions */}
        <Card className="p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-display font-bold text-cafe-950 dark:text-cafe-50 flex items-center gap-2"><Wallet size={16} /> Recent Transactions</h2>
            <Link to="/billing" className="text-xs text-gold hover:underline">Billing</Link>
          </div>
          <div className="space-y-2">
            {d.recent_transactions.map(t => (
              <div key={t.id} className="flex items-center gap-3 text-sm py-1.5 border-b border-cafe-50 dark:border-cafe-900 last:border-0">
                <span className="px-2 py-1 rounded-lg bg-cafe-100 dark:bg-cafe-900 text-[10px] font-bold uppercase">{t.method}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium truncate">{t.bill_number} {t.table_number && <span className="text-cafe-400">· {t.table_number}</span>}</p>
                  <p className="text-xs text-cafe-500">{fmtTime(t.created_at)}</p>
                </div>
                <span className="font-bold text-emerald-700 dark:text-emerald-400">{inr(t.amount)}</span>
              </div>
            ))}
            {!d.recent_transactions.length && <EmptyState icon={Wallet} title="No transactions yet" />}
          </div>
        </Card>

        {/* Alerts */}
        <Card className="p-5">
          <h2 className="font-display font-bold text-cafe-950 dark:text-cafe-50 flex items-center gap-2 mb-3"><BellRing size={16} className="text-amber-500" /> Needs Attention</h2>
          <div className="space-y-2.5">
            <AlertRow to="/orders" tone="blue" icon={ChefHat} value={d.new_orders} label="new orders waiting to be accepted" />
            <AlertRow to="/orders" tone="amber" icon={BellRing} value={d.pending_requests} label="waiter / bill requests from tables" />
            <AlertRow to="/inventory" tone="red" icon={AlertTriangle} value={d.low_stock} label="ingredients below minimum stock" />
            <AlertRow to="/staff" tone="green" icon={Users} value={d.staff_on_duty} label="staff checked in right now" />
            <div className="flex items-center gap-3 p-3 rounded-xl bg-cafe-50 dark:bg-cafe-900/60">
              <Star size={16} className="text-gold shrink-0" />
              <p className="text-sm"><span className="font-bold">{d.rating.avg_rating || '—'}★</span> <span className="text-cafe-500">average from {d.rating.count} reviews</span></p>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}

function AlertRow({ to, tone, icon: Icon, value, label }) {
  const tones = { blue: 'bg-sky-50 text-sky-700 dark:bg-sky-900/30', amber: 'bg-amber-50 text-amber-700 dark:bg-amber-900/30', red: 'bg-red-50 text-red-700 dark:bg-red-900/30', green: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30' };
  return (
    <Link to={to} className={`flex items-center gap-3 p-3 rounded-xl transition hover:scale-[1.01] ${tones[tone]}`}>
      <Icon size={16} className="shrink-0" />
      <p className="text-sm"><span className="font-bold">{value}</span> {label}</p>
      <ArrowRight size={13} className="ml-auto opacity-50" />
    </Link>
  );
}
