import React, { useState, useEffect } from 'react';
import { Outlet, NavLink, useLocation } from 'react-router-dom';
import {
  LayoutDashboard, UtensilsCrossed, LayoutList, QrCode, ChefHat, Receipt, Users,
  Package, UserRound, BarChart3, Bell, Settings as SettingsIcon, LogOut, Menu as MenuIcon,
  X, Sun, Moon, Volume2, VolumeX, KeyRound,
} from 'lucide-react';
import { useAuth, useTheme, useRealtime, useToast } from '../store';
import { api } from '../api';
import { Modal, Field, Input, Button, Badge } from './ui';
import { OriginMenu, Magnetic } from './motion';

const NAV = [
  { group: 'Overview', items: [
    { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/orders', label: 'Orders / KDS', icon: ChefHat },
  ]},
  { group: 'Menu', items: [
    { to: '/dishes', label: 'Dish Management', icon: UtensilsCrossed },
    { to: '/categories', label: 'Categories', icon: LayoutList },
  ]},
  { group: 'Service', items: [
    { to: '/tables', label: 'Tables & QR', icon: QrCode },
    { to: '/billing', label: 'Billing & Payments', icon: Receipt },
  ]},
  { group: 'Operations', items: [
    { to: '/staff', label: 'Staff', icon: Users },
    { to: '/inventory', label: 'Inventory', icon: Package },
    { to: '/customers', label: 'Customers', icon: UserRound },
    { to: '/reports', label: 'Reports', icon: BarChart3 },
  ]},
  { group: 'System', items: [
    { to: '/notifications', label: 'Notifications', icon: Bell, badge: true },
    { to: '/settings', label: 'Settings', icon: SettingsIcon },
  ]},
];

const ROLE_LABEL = { super_admin: 'Super Admin', owner: 'Cafe Owner', manager: 'Manager', waiter: 'Waiter', kitchen: 'Kitchen Staff', cashier: 'Cashier' };
const ROLE_TONE = { super_admin: 'purple', owner: 'gold', manager: 'blue', waiter: 'amber', kitchen: 'green', cashier: 'purple' };

export default function AdminLayout() {
  const { user, logout } = useAuth();
  const { theme, toggle } = useTheme();
  const { unread, sound, setSound } = useRealtime();
  const loc = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);

  useEffect(() => { setMobileOpen(false); }, [loc.pathname]);

  const sidebar = (
    <div className="flex flex-col h-full">
      <div className="px-6 py-4 flex items-center gap-2 border-b border-white/10">
        <img src="/logo.png" alt="G.D. & Co. Cafe logo" className="h-12 w-12 rounded-full object-cover bg-[#f8f2e7] shadow shrink-0" />
        <div className="min-w-0">
          <p className="font-display font-bold text-title text-white leading-tight truncate">G.D. & Co. Cafe</p>
          <p className="text-caption uppercase tracking-widest text-gold/90">QR Ordering Suite</p>
        </div>
      </div>
      <nav className="flex-1 overflow-y-auto py-4 px-2 space-y-4 btn-scroll">
        {NAV.map(g => (
          <div key={g.group}>
            <p className="px-2 mb-2 text-caption font-bold uppercase tracking-widest text-white/35">{g.group}</p>
            <div className="space-y-2">
              {g.items.map(it => (
                <NavLink key={it.to} to={it.to}
                  className={({ isActive }) => `flex items-center gap-2 px-2 py-2 rounded-xl text-body transition-all ${
                    isActive ? 'bg-gold text-cafe-950 font-semibold shadow' : 'text-white/75 hover:bg-white/10 hover:text-white'}`}>
                  <it.icon size={16} />
                  <span className="flex-1">{it.label}</span>
                  {it.badge && unread > 0 && (
                    <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-caption font-bold flex items-center justify-center">{unread > 99 ? '99+' : unread}</span>
                  )}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>
      <div className="px-4 py-4 border-t border-white/10">
        <button onClick={() => setProfileOpen(true)} className="w-full flex items-center gap-2 px-2 py-2 rounded-xl hover:bg-white/10 transition text-left">
          <span className="h-8 w-8 rounded-full bg-gradient-to-br from-gold to-cafe-600 text-cafe-950 font-bold text-caption flex items-center justify-center shrink-0">
            {(user?.name || '?').split(' ').map(w => w[0]).slice(0, 2).join('')}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-body text-white font-medium truncate">{user?.name}</span>
            <span className="block text-caption uppercase tracking-wide text-gold/90">{ROLE_LABEL[user?.role]}</span>
          </span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex">
      {/* Desktop sidebar — layered glass over deep café brown */}
      <aside className="hidden lg:block w-60 shrink-0 glass-dark sticky top-0 h-screen">{sidebar}</aside>

      {/* Mobile sidebar */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" onClick={() => setMobileOpen(false)}>
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
          <aside className="glass-dark absolute left-0 top-0 h-full w-64 animate-slide-in-right" style={{ animationName: 'none' }} onClick={e => e.stopPropagation()}>
            <button className="absolute top-4 right-4 text-white/70 p-2" onClick={() => setMobileOpen(false)}><X size={20} /></button>
            {sidebar}
          </aside>
        </div>
      )}

      {/* Main */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Header — layered glass (glass-2) with ambient underline glow */}
        <header className="sticky top-0 z-40 glass-2 border-x-0 border-t-0">
          <div className="flex items-center gap-2 px-4 h-16">
            <button className="lg:hidden p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-white/10" onClick={() => setMobileOpen(true)}><MenuIcon size={20} /></button>
            <div className="flex-1 min-w-0">
              <p className="h-title truncate">
                {NAV.flatMap(g => g.items).find(i => loc.pathname.startsWith(i.to))?.label || 'Dashboard'}
              </p>
            </div>
            <Magnetic strength={0.25}>
              <button onClick={() => setSound(!sound)} title={sound ? 'Mute notifications sound' : 'Enable notification sound'}
                className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-white/10 text-cafe-600 dark:text-cafe-300">
                {sound ? <Volume2 size={17} /> : <VolumeX size={17} className="opacity-50" />}
              </button>
            </Magnetic>
            <Magnetic strength={0.25}>
              <button onClick={toggle} className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-white/10 text-cafe-600 dark:text-cafe-300">
                {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
              </button>
            </Magnetic>
            <Magnetic strength={0.25}>
              <NavLink to="/notifications" className="relative p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-white/10 text-cafe-600 dark:text-cafe-300">
                <Bell size={17} />
                {unread > 0 && <span className="absolute top-2 right-2 h-2.5 w-2.5 bg-red-500 rounded-full ring-2 ring-white dark:ring-[#16110c]" />}
              </NavLink>
            </Magnetic>
            {/* Origin-Aware Menu — scales from the avatar click point */}
            <OriginMenu
              trigger={
                <button
                  type="button"
                  className="h-8 w-8 rounded-full bg-gradient-to-br from-gold to-cafe-600 text-cafe-950 font-bold text-caption flex items-center justify-center ml-2 hover:scale-105 transition-transform"
                  aria-haspopup="menu">
                  {(user?.name || '?').split(' ').map(w => w[0]).slice(0, 2).join('')}
                </button>
              }
            >
              {(close) => (
                <div className="py-2">
                  <div className="px-4 py-2 border-b border-cafe-900/10 dark:border-white/10 mb-2">
                    <p className="text-body font-bold text-cafe-950 dark:text-cafe-100 truncate">{user?.name}</p>
                    <p className="text-caption text-secondary truncate">{user?.email}</p>
                    <div className="mt-2"><Badge color={ROLE_TONE[user?.role] || 'cafe'}>{ROLE_LABEL[user?.role]}</Badge></div>
                  </div>
                  <button onClick={() => { close(); setProfileOpen(true); }} className="w-full text-left px-4 py-2 rounded-xl text-body hover:bg-cafe-50 dark:hover:bg-white/10 transition">My Account</button>
                  <button onClick={() => { close(); setPwOpen(true); }} className="w-full text-left px-4 py-2 rounded-xl text-body hover:bg-cafe-50 dark:hover:bg-white/10 transition flex items-center gap-2"><KeyRound size={14} /> Change Password</button>
                  <button onClick={() => { close(); logout(); }} className="w-full text-left px-4 py-2 rounded-xl text-body text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 transition flex items-center gap-2"><LogOut size={14} /> Logout</button>
                </div>
              )}
            </OriginMenu>
          </div>
          {/* ambient light underline */}
          <div aria-hidden className="h-px bg-gradient-to-r from-transparent via-gold/40 to-transparent" />
        </header>
        <main className="flex-1 p-6 max-w-[1500px] w-full mx-auto">
          <Outlet />
        </main>
      </div>

      {/* Profile modal */}
      <Modal open={profileOpen} onClose={() => setProfileOpen(false)} title="My Account"
        footer={<>
          <Button variant="outline" icon={KeyRound} onClick={() => { setProfileOpen(false); setPwOpen(true); }}>Change Password</Button>
          <Button variant="danger" icon={LogOut} onClick={() => logout()}>Logout</Button>
        </>}>
        <div className="flex items-center gap-4">
          <span className="h-16 w-16 rounded-2xl bg-gradient-to-br from-gold to-cafe-600 text-cafe-950 font-bold flex items-center justify-center text-title">
            {(user?.name || '?').split(' ').map(w => w[0]).slice(0, 2).join('')}
          </span>
          <div>
            <p className="text-body font-bold text-cafe-950 dark:text-cafe-100">{user?.name}</p>
            <p className="text-body text-secondary">{user?.email}</p>
            <div className="mt-2"><Badge color={ROLE_TONE[user?.role] || 'cafe'}>{ROLE_LABEL[user?.role]}</Badge></div>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4 mt-6 text-body">
          <div className="p-4 rounded-xl glass-1"><p className="h-label">Phone</p><p className="font-medium mt-2">{user?.phone || '—'}</p></div>
          <div className="p-4 rounded-xl glass-1"><p className="h-label">Status</p><p className="font-medium mt-2">{user?.is_active ? 'Active' : 'Inactive'}</p></div>
        </div>
      </Modal>

      <ChangePassword open={pwOpen} onClose={() => setPwOpen(false)} />
    </div>
  );
}

function ChangePassword({ open, onClose }) {
  const toast = useToast();
  const [form, setForm] = useState({ current_password: '', new_password: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (form.new_password.length < 6) return toast.error('New password must be at least 6 characters');
    if (form.new_password !== form.confirm) return toast.error('Passwords do not match');
    setBusy(true);
    try {
      await api.post('/auth/change-password', { current_password: form.current_password, new_password: form.new_password });
      toast.success('Password updated successfully');
      setForm({ current_password: '', new_password: '', confirm: '' });
      onClose();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Change Password" size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={submit}>Update Password</Button></>}>
      <div className="space-y-4">
        <Field label="Current password" required><Input type="password" value={form.current_password} onChange={e => setForm(f => ({ ...f, current_password: e.target.value }))} /></Field>
        <Field label="New password" required hint="Minimum 6 characters"><Input type="password" value={form.new_password} onChange={e => setForm(f => ({ ...f, new_password: e.target.value }))} /></Field>
        <Field label="Confirm new password" required><Input type="password" value={form.confirm} onChange={e => setForm(f => ({ ...f, confirm: e.target.value }))} /></Field>
      </div>
    </Modal>
  );
}
