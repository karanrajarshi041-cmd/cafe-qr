import React, { useEffect, useState } from 'react';
import { useNavigate, Navigate } from 'react-router-dom';
import { Lock, Mail, ArrowRight, Eye, EyeOff, Check, UserRound } from 'lucide-react';
import { useAuth, useToast } from '../../store';
import { api } from '../../api';
import { Button, Field, Input } from '../../components/ui';

export default function Login() {
  const { user, login } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const [needsSetup, setNeedsSetup] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get('/auth/setup').then(d => setNeedsSetup(!!d.needsSetup)).catch(() => { /* fall back to sign-in */ });
  }, []);

  if (user) return <Navigate to="/dashboard" replace />;

  const submit = async (e) => {
    e?.preventDefault();
    if (needsSetup) {
      if (!name || !email || !password) return toast.error('Enter your name, email and password');
      if (password.length < 6) return toast.error('Password must be at least 6 characters');
    } else if (!email || !password) {
      return toast.error('Enter your email and password');
    }
    setBusy(true);
    try {
      if (needsSetup) await api.post('/auth/register', { name, email, password });
      const u = await login(email, password);
      toast.success(needsSetup ? `Welcome, ${u.name}! Your admin account is ready.` : `Welcome back, ${u.name}!`);
      nav('/dashboard', { replace: true });
    } catch (err) {
      // The API explains database problems with a short "what to check" hint.
      const hint = err?.data?.hint;
      toast.error(hint ? `${err.message} ${hint}` : err.message);
      if (needsSetup && err?.status === 403) setNeedsSetup(false);
    } finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen w-full grid md:grid-cols-2">
        {/* Brand side — charcoal/espresso with warm brass light */}
        <section className="login-brand hidden md:flex min-h-screen flex-col justify-between p-12 text-white relative overflow-hidden">
          <div className="relative z-10 border-b border-white/10 pb-8">
            <div className="flex items-center gap-4">
              <img src="/logo.png" alt="G.D. & Co. Cafe logo" className="h-12 w-12 rounded-full object-cover bg-[#f8f6f1] shadow" />
              <span className="font-display text-title font-bold">G.D. & Co. Cafe</span>
            </div>
          </div>

          <div className="relative z-10 py-12">
            <h1 className="font-display text-display font-bold leading-tight">
              Scan. Order.<br /><span className="text-gold-light">Sip. Smile.</span>
            </h1>
            <p className="text-white/70 text-body mt-4 max-w-sm">
              The complete table QR menu & ordering management system — real-time orders,
              kitchen display, billing, inventory and analytics in one dashboard.
            </p>
            <div className="flex flex-wrap gap-2 mt-8">
              {['Real-time KDS', 'GST invoicing', 'QR per table'].map((label) => (
                <span key={label} className="inline-flex items-center gap-2 rounded-full border border-gold/20 bg-white/5 px-3 py-1 text-caption text-white/70">
                  <Check size={12} className="text-gold-light" /> {label}
                </span>
              ))}
            </div>
          </div>

          <p className="relative z-10 text-caption text-white/40">Smart Cafe Table QR Menu & Ordering Management System v1.0</p>
        </section>

        {/* Form side — ivory veil over the site banner background, clean white card */}
        <section className="flex min-h-screen items-center justify-center bg-[#f8f6f1]/80 dark:bg-cafe-950/75 p-6 sm:p-12">
          <div className="w-full max-w-sm">
            <div className="md:hidden flex items-center gap-2 mb-8 justify-center">
              <img src="/logo.png" alt="G.D. & Co. Cafe logo" className="h-12 w-12 rounded-full object-cover bg-[#f8f6f1] shadow" />
              <span className="font-display text-title font-bold text-cafe-950 dark:text-cafe-50">G.D. & Co. Cafe</span>
            </div>

            <form onSubmit={submit} className="rounded-2xl bg-white dark:bg-cafe-900 p-6 shadow-glass-3 animate-fade-in">
              <h2 className="font-sans text-title font-bold text-cafe-950 dark:text-cafe-50">
                {needsSetup ? 'Set up your cafe' : 'Staff Login'}
              </h2>
              <p className="text-body text-secondary mt-2 mb-6">
                {needsSetup
                  ? 'Create your first Super Admin account to get started.'
                  : 'Sign in to manage orders, menu & billing.'}
              </p>

              <div className="space-y-4">
                {needsSetup && <Field label="Your name" required>
                  <div className="relative">
                    <UserRound size={15} className="absolute left-4 top-1/2 -translate-y-1/2 text-cafe-400" />
                    <Input value={name} onChange={e => setName(e.target.value)} placeholder="Your full name" className="pl-10" autoComplete="name" autoFocus />
                  </div>
                </Field>}
                <Field label="Email" required>
                  <div className="relative">
                    <Mail size={15} className="absolute left-4 top-1/2 -translate-y-1/2 text-cafe-400" />
                    <Input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@cafe.com" className="pl-10" autoComplete="email" autoFocus={!needsSetup} />
                  </div>
                </Field>
                <Field label="Password" required hint={needsSetup ? 'At least 6 characters' : undefined}>
                  <div className="relative">
                    <Lock size={15} className="absolute left-4 top-1/2 -translate-y-1/2 text-cafe-400" />
                    <Input type={showPassword ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} placeholder="••••••••" className="pl-10 pr-10" autoComplete={needsSetup ? 'new-password' : 'current-password'} />
                    <button type="button" onClick={() => setShowPassword(v => !v)} aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-cafe-500 hover:text-cafe-900 dark:hover:text-cafe-100 transition">
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </Field>
              </div>

              <Button type="submit" loading={busy} variant="gold" className="w-full mt-6" size="md" icon={ArrowRight}>
                {needsSetup ? 'Create Account & Sign In' : 'Sign In'}
              </Button>
            </form>
          </div>
        </section>
    </div>
  );
}
