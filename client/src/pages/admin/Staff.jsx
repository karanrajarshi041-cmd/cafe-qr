import React, { useEffect, useState, useCallback } from 'react';
import {
  Plus, Pencil, Trash2, Users, UserCheck, UserX, Clock, Activity, TrendingUp,
  ShieldCheck, LogIn, LogOut, Search,
} from 'lucide-react';
import { api, inr, fmtTime, timeAgo } from '../../api';
import { useToast, useConfirm, useAuth, useRealtime } from '../../store';
import {
  Button, Card, Input, Select, Field, Modal, Badge, EmptyState, Spinner, PageHeader,
  Tabs, SearchInput, Toggle, cx, Drawer, Textarea,
} from '../../components/ui';

const ROLES = [
  ['super_admin', 'Super Admin', 'Full system control incl. restore & super admins', 'purple'],
  ['owner', 'Cafe Owner', 'Everything: settings, staff, reports, billing', 'gold'],
  ['manager', 'Manager', 'Daily operations: menu, orders, staff, refunds', 'blue'],
  ['waiter', 'Waiter', 'Take orders, serve, request handling', 'amber'],
  ['kitchen', 'Kitchen Staff', 'KDS: accept & prepare orders, stock', 'green'],
  ['cashier', 'Cashier', 'Billing, payments, coupons, customers', 'purple'],
];
const ROLE_TONE = Object.fromEntries(ROLES.map(r => [r[0], r[3]]));

export default function Staff() {
  const toast = useToast();
  const confirm = useConfirm();
  const { user: me } = useAuth();
  const { events } = useRealtime();
  const [tab, setTab] = useState('accounts');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);
  const [detail, setDetail] = useState(null);

  const load = useCallback(() => {
    api.get('/staff').then(setRows).catch(e => toast.error(e.message)).finally(() => setLoading(false));
  }, [toast]);
  useEffect(() => { load(); }, [load, events]);

  const remove = async (s) => {
    const ok = await confirm({
      title: `Remove ${s.name}?`,
      message: s.role === 'waiter' || s.role === 'cashier'
        ? 'If they have order history they will be deactivated instead (history preserved).'
        : 'This account will be deleted permanently.',
      confirmText: 'Remove', danger: true,
    });
    if (!ok) return;
    try { const r = await api.del(`/staff/${s.id}`); toast.success(r.message); load(); }
    catch (e) { toast.error(e.message); }
  };

  const toggleActive = async (s) => {
    try { await api.put(`/staff/${s.id}`, { is_active: !s.is_active }); toast.success(`${s.name} ${s.is_active ? 'deactivated' : 'activated'}`); load(); }
    catch (e) { toast.error(e.message); }
  };

  return (
    <div className="animate-fade-in">
      <PageHeader title="Staff Management" subtitle={`${rows.filter(r => r.is_active).length} active accounts · role-based access control`}
        actions={<Button icon={Plus} onClick={() => setEditing({})}>Add Staff</Button>} />

      <Tabs className="mb-4" active={tab} onChange={setTab} tabs={[
        { id: 'accounts', label: 'Accounts', icon: Users, count: rows.length },
        { id: 'attendance', label: 'Attendance', icon: Clock },
        { id: 'activity', label: 'Activity Logs', icon: Activity },
      ]} />

      {tab === 'accounts' && (loading ? <Spinner full /> : (
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {rows.map(s => (
            <Card key={s.id} className="p-4">
              <div className="flex items-start gap-4">
                <span className={cx('h-11 w-11 rounded-xl flex items-center justify-center font-bold text-body shrink-0 text-white',
                  s.is_active ? 'bg-gradient-to-br from-cafe-700 to-cafe-900' : 'bg-gray-400')}>
                  {s.name.split(' ').map(w => w[0]).slice(0, 2).join('')}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-bold truncate flex items-center gap-2">
                    {s.name}
                    {s.id === me.id && <Badge color="gold">you</Badge>}
                    {!s.is_active && <Badge color="red">inactive</Badge>}
                  </p>
                  <p className="text-caption text-cafe-500 truncate">{s.email}</p>
                  <div className="flex items-center gap-2 mt-2">
                    <Badge color={ROLE_TONE[s.role] || 'cafe'}>{ROLES.find(r => r[0] === s.role)?.[1] || s.role}</Badge>
                    {s.checked_in_today > 0 && <Badge color="green"><LogIn size={9} />in</Badge>}
                  </div>
                </div>
                <button onClick={() => setDetail(s)} className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-500" title="Performance"><TrendingUp size={15} /></button>
              </div>
              <div className="flex items-center justify-between mt-4 pt-4 border-t border-cafe-100 dark:border-cafe-900 text-caption text-cafe-500">
                <span>{s.orders_today} order(s) today</span>
                <div className="flex gap-2">
                  <button onClick={() => setEditing(s)} className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-600"><Pencil size={14} /></button>
                  <button onClick={() => toggleActive(s)} className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-600" title={s.is_active ? 'Deactivate' : 'Activate'}>
                    {s.is_active ? <UserX size={14} /> : <UserCheck size={14} />}
                  </button>
                  {s.id !== me.id && <button onClick={() => remove(s)} className="p-2 rounded-lg hover:bg-red-50 text-cafe-500 hover:text-red-600"><Trash2 size={14} /></button>}
                </div>
              </div>
            </Card>
          ))}
        </div>
      ))}

      {tab === 'attendance' && <AttendancePanel staff={rows} />}
      {tab === 'activity' && <ActivityPanel />}

      {editing && <StaffModal staff={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      {detail && <PerformanceDrawer staff={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}

/* ------------------------------- Staff modal ------------------------------- */
function StaffModal({ staff, onClose, onSaved }) {
  const toast = useToast();
  const { user: me } = useAuth();
  const isNew = !staff.id;
  const [form, setForm] = useState({
    name: staff.name || '', email: staff.email || '', phone: staff.phone || '',
    role: staff.role || 'waiter', password: '', avatar_color: staff.avatar_color || '#342e28',
  });
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const canGrant = (r) => me.role === 'super_admin' || (me.role === 'owner' && !['super_admin', 'owner'].includes(r));

  const save = async () => {
    if (!form.name.trim() || !form.email.trim()) return toast.error('Name and email are required');
    if (isNew && (!form.password || form.password.length < 6)) return toast.error('Password must be at least 6 characters');
    setBusy(true);
    try {
      const body = { ...form, phone: form.phone || null };
      if (!isNew && !form.password) delete body.password;
      isNew ? await api.post('/staff', body) : await api.put(`/staff/${staff.id}`, body);
      toast.success(isNew ? 'Staff account created' : 'Account updated');
      onSaved();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={isNew ? 'Add Staff Member' : `Edit: ${staff.name}`} size="md"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>{isNew ? 'Create Account' : 'Save'}</Button></>}>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Full name" required><Input value={form.name} onChange={e => set('name', e.target.value)} autoFocus /></Field>
        <Field label="Email" required><Input type="email" value={form.email} onChange={e => set('email', e.target.value)} /></Field>
        <Field label="Phone"><Input value={form.phone} onChange={e => set('phone', e.target.value)} placeholder="+91…" /></Field>
        <Field label={isNew ? 'Password' : 'Reset password'} required={isNew} hint={isNew ? 'Min 6 characters' : 'Leave blank to keep current'}>
          <Input type="password" value={form.password} onChange={e => set('password', e.target.value)} placeholder="••••••" />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Role" required hint={ROLES.find(r => r[0] === form.role)?.[2]}>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-2">
              {ROLES.map(([id, label]) => (
                <button key={id} type="button" disabled={!canGrant(id)} onClick={() => set('role', id)}
                  className={cx('px-4 py-2 rounded-xl border-2 text-body font-medium transition disabled:opacity-35 disabled:cursor-not-allowed',
                    form.role === id ? 'border-gold bg-gold-soft/50 text-cafe-900 dark:text-gold' : 'border-cafe-200 dark:border-cafe-800 text-cafe-600 dark:text-cafe-300')}>
                  {label}
                </button>
              ))}
            </div>
          </Field>
        </div>
      </div>
      <p className="text-caption text-cafe-500 mt-4 bg-cafe-50 dark:bg-cafe-900/60 p-4 rounded-xl">
        <ShieldCheck size={12} className="inline mr-2" />
        Role-based permissions are enforced on every API endpoint — e.g. kitchen staff cannot take payments, cashiers cannot edit the menu.
      </p>
    </Modal>
  );
}

/* ------------------------------- Attendance -------------------------------- */
function AttendancePanel({ staff }) {
  const toast = useToast();
  const [rows, setRows] = useState(null);
  const today = new Date().toISOString().slice(0, 10);
  const load = useCallback(() => api.get(`/staff/attendance?date=${today}`).then(setRows).catch(e => toast.error(e.message)), [today, toast]);
  useEffect(() => { load(); }, [load]);
  if (!rows) return <Spinner full />;
  const byUser = Object.fromEntries(rows.map(r => [r.user_id, r]));
  const mark = async (s, action) => {
    try { const r = await api.post(`/staff/${s.id}/attendance`, { action }); toast.success(r.message); load(); }
    catch (e) { toast.error(e.message); }
  };
  return (
    <Card className="overflow-hidden">
      <table className="w-full text-body">
        <thead className="bg-cafe-50 dark:bg-cafe-900/60 text-caption uppercase text-cafe-500 text-left">
          <tr><th className="p-4">Staff</th><th>Role</th><th>Check-in</th><th>Check-out</th><th className="text-right pr-4">Action</th></tr>
        </thead>
        <tbody>
          {staff.map(s => {
            const a = byUser[s.id];
            return (
              <tr key={s.id} className="border-t border-cafe-100 dark:border-cafe-900">
                <td className="p-4 font-medium">{s.name}</td>
                <td><Badge color={ROLE_TONE[s.role] || 'cafe'}>{s.role}</Badge></td>
                <td className="text-caption text-emerald-700 dark:text-emerald-400">{a?.check_in ? fmtTime(a.check_in) : '—'}</td>
                <td className="text-caption text-cafe-500">{a?.check_out ? fmtTime(a.check_out) : a?.check_in ? 'on duty' : '—'}</td>
                <td className="text-right pr-4 space-x-2">
                  {!a?.check_in && <Button size="sm" variant="success" onClick={() => mark(s, 'in')} className="!py-2 !px-2 !text-caption">Check in</Button>}
                  {a?.check_in && !a?.check_out && <Button size="sm" variant="outline" onClick={() => mark(s, 'out')} className="!py-2 !px-2 !text-caption">Check out</Button>}
                  {a?.check_out && <span className="text-caption text-cafe-400">done ✓</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="text-caption text-cafe-500 p-4 border-t border-cafe-100 dark:border-cafe-900">You can mark your own attendance, or anyone's as owner/manager.</p>
    </Card>
  );
}

/* ------------------------------ Activity logs ------------------------------ */
function ActivityPanel() {
  const toast = useToast();
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => api.get(`/staff/activity?q=${encodeURIComponent(q)}&limit=200`).then(setRows).catch(e => toast.error(e.message)), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q, toast]);
  if (!rows) return <Spinner full />;
  return (
    <div>
      <SearchInput value={q} onChange={setQ} placeholder="Search actions…" className="w-full sm:w-72 mb-4" />
      <Card className="divide-y divide-cafe-100 dark:divide-cafe-900 max-h-[65vh] overflow-y-auto">
        {rows.map(a => (
          <div key={a.id} className="p-4 flex items-start gap-4 text-body">
            <span className="p-2 rounded-lg bg-cafe-100 dark:bg-cafe-900 text-cafe-600 dark:text-cafe-300 shrink-0"><Activity size={13} /></span>
            <div className="min-w-0 flex-1">
              <p><b>{a.user_name || 'System'}</b> <span className="text-cafe-400">·</span> <span className="font-medium text-cafe-700 dark:text-cafe-200">{a.action}</span></p>
              <p className="text-caption text-cafe-500 truncate">{a.details}</p>
            </div>
            <span className="text-caption text-cafe-400 shrink-0">{timeAgo(a.created_at)}</span>
          </div>
        ))}
        {!rows.length && <EmptyState icon={Activity} title="No activity yet" />}
      </Card>
    </div>
  );
}

/* --------------------------- Performance drawer --------------------------- */
function PerformanceDrawer({ staff, onClose }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  useEffect(() => { api.get(`/staff/${staff.id}/performance`).then(setData).catch(e => toast.error(e.message)); }, [staff.id, toast]);
  return (
    <Drawer open onClose={onClose} title={`Performance · ${staff.name}`}>
      {!data ? <Spinner /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Box label="Orders handled" value={data.stats.orders_handled || 0} />
            <Box label="Revenue driven" value={inr(data.stats.revenue)} />
            <Box label="Completed" value={data.stats.completed || 0} />
            <Box label="Cancelled" value={data.stats.cancelled || 0} />
            <Box label="Avg rating" value={data.avg_rating ? `${data.avg_rating}★` : '—'} />
            <Box label="Reviews" value={data.reviews || 0} />
          </div>
          <div>
            <p className="text-caption font-bold uppercase tracking-wide text-cafe-500 mb-2">Last 30 days</p>
            <Card className="divide-y divide-cafe-100 dark:divide-cafe-900 max-h-72 overflow-y-auto">
              {data.by_day.map(d => (
                <div key={d.day} className="p-2 flex justify-between text-body">
                  <span className="text-cafe-500">{d.day}</span>
                  <span>{d.orders} orders · <b>{inr(d.revenue)}</b></span>
                </div>
              ))}
              {!data.by_day.length && <p className="p-4 text-body text-cafe-400">No orders in this period.</p>}
            </Card>
          </div>
        </div>
      )}
    </Drawer>
  );
}
const Box = ({ label, value }) => (
  <div className="p-4 rounded-xl bg-cafe-50 dark:bg-cafe-900/50">
    <p className="text-caption uppercase font-bold text-cafe-500">{label}</p>
    <p className="font-display text-title font-bold">{value}</p>
  </div>
);
