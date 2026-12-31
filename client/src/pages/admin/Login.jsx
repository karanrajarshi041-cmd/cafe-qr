import React, { useState } from 'react';
import { useNavigate, Navigate } from 'react-router-dom';
import { Lock, Mail, ArrowRight } from 'lucide-react';
import { useAuth, useToast } from '../../store';
import { Button, Field, Input } from '../../components/ui';

const QUICK = [
  ['admin@aromacafe.com', 'Super Admin'],
  ['owner@aromacafe.com', 'Cafe Owner'],
  ['manager@aromacafe.com', 'Manager'],
  ['waiter@aromacafe.com', 'Waiter'],
  ['kitchen@aromacafe.com', 'Kitchen'],
  ['cashier@aromacafe.com', 'Cashier'],
];

// Demo accounts and their shared password are only offered when the build
// explicitly opts in (VITE_SHOW_DEMO_LOGINS=true). Production builds omit them.
const SHOW_DEMO = import.meta.env.VITE_SHOW_DEMO_LOGINS === 'true';

export default function Login() {
  const { user, login } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const [email, setEmail] = useState(SHOW_DEMO ? 'admin@aromacafe.com' : '');
  const [password, setPassword] = useState(SHOW_DEMO ? 'admin123' : '');
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to="/dashboard" replace />;

  const submit = async (e) => {
    e?.preventDefault();
    if (!email || !password) return toast.error('Enter your email and password');
    setBusy(true);
    try {
      const u = await login(email, password);
      toast.success(`Welcome back, ${u.name}!`);
      nav('/dashboard', { replace: true });
    } catch (err) {
      // The API explains database problems (quota, credentials, missing
      // database) with a short "what to check" hint — worth showing at login.
      const hint = err?.data?.hint;
      toast.error(hint ? `${err.message} ${hint}` : err.message);
    }
    finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen grid lg:grid-cols-2">
      {/* Brand side — deep glass + ambient glow orbs */}
      <div className="hidden lg:flex flex-col justify-between p-12 glass-dark text-white relative overflow-hidden">
        <div className="absolute -right-20 -top-20 h-80 w-80 rounded-full bg-gold/10 blur-2xl animate-ambient-pulse" />
        <div className="absolute -left-16 bottom-10 h-72 w-72 rounded-full bg-cafe-600/20 blur-2xl animate-ambient-drift" />
        <div className="relative">
          <div className="flex items-center gap-4">
            <img src="/logo.png" alt="G.D. & Co. Cafe logo" className="h-14 w-14 rounded-full object-cover bg-[#f8f2e7] shadow" />
            <span className="font-display text-title font-bold">G.D. & Co. Cafe</span>
          </div>
        </div>
        <div className="relative">
          {/* Display level (32) — the hero */}
          <h1 className="font-display text-display font-bold leading-tight">
            Scan. Order.<br /><span className="text-gold">Sip. Smile.</span>
          </h1>
          <p className="text-white/70 text-body mt-4 max-w-md">
            The complete table QR menu & ordering management system — real-time orders,
            kitchen display, billing, inventory and analytics in one dashboard.
          </p>
          <div className="flex gap-6 mt-8 text-body text-white/60">
            <span>✓ Real-time KDS</span><span>✓ GST invoicing</span><span>✓ QR per table</span>
          </div>
        </div>
        <p className="relative text-caption text-white/40">Smart Cafe Table QR Menu & Ordering Management System v1.0</p>
      </div>

      {/* Form side */}
      <div className="flex items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-sm animate-fade-in">
          <div className="lg:hidden flex items-center gap-2 mb-8 justify-center">
            <img src="/logo.png" alt="G.D. & Co. Cafe logo" className="h-12 w-12 rounded-full object-cover bg-[#f8f2e7] shadow" />
            <span className="font-display text-title font-bold dark:text-cafe-50">G.D. & Co. Cafe</span>
          </div>
          {/* Hierarchy: Display title → Body subtitle (secondary) */}
          <h2 className="font-display text-display font-bold text-cafe-950 dark:text-cafe-50">Staff Login</h2>
          <p className="text-body text-secondary mt-2 mb-6">Sign in to manage orders, menu & billing.</p>

          <div className="space-y-4">
            <Field label="Email" required>
              <div className="relative">
                <Mail size={15} className="absolute left-4 top-2/2 -translate-y-1/2 text-cafe-400" />
                <Input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@cafe.com" className="pl-10" autoFocus />
              </div>
            </Field>
            <Field label="Password" required>
              <div className="relative">
                <Lock size={15} className="absolute left-4 top-2/2 -translate-y-1/2 text-cafe-400" />
                <Input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="••••••••" className="pl-10" />
              </div>
            </Field>
          </div>

          <Button type="submit" loading={busy} magnetic className="w-full mt-6" size="lg" icon={ArrowRight}>
            Sign In
          </Button>

          {SHOW_DEMO && <div className="mt-6">
            <p className="h-label mb-2">Demo accounts (password: admin123)</p>
            <div className="flex flex-wrap gap-2">
              {QUICK.map(([em, role]) => (
                <button key={em} type="button" onClick={() => { setEmail(em); setPassword('admin123'); }}
                  className="text-caption px-2 py-2 rounded-lg glass-1 hover:border-gold hover:text-cafe-900 dark:hover:text-gold transition text-cafe-600 dark:text-cafe-300">
                  {role}
                </button>
              ))}
            </div>
          </div>
          }
        </form>
      </div>
    </div>
  );
}
