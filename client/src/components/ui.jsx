import React, { useEffect } from 'react';
import { X, Search, Inbox, Loader2 } from 'lucide-react';

export const cx = (...a) => a.filter(Boolean).join(' ');

/* --------------------------------- Button ---------------------------------- */
export function Button({ children, variant = 'primary', size = 'md', loading, icon: Icon, className, ...p }) {
  const variants = {
    primary: 'bg-cafe-800 text-white hover:bg-cafe-900 shadow-sm',
    gold: 'bg-gold text-cafe-950 hover:bg-gold/90 shadow-sm',
    secondary: 'bg-cafe-100 text-cafe-900 hover:bg-cafe-200 dark:bg-cafe-900 dark:text-cafe-100 dark:hover:bg-cafe-800',
    outline: 'border border-cafe-300 text-cafe-800 hover:bg-cafe-50 dark:border-cafe-700 dark:text-cafe-200 dark:hover:bg-cafe-900',
    ghost: 'text-cafe-700 hover:bg-cafe-100 dark:text-cafe-300 dark:hover:bg-cafe-900',
    danger: 'bg-red-600 text-white hover:bg-red-700',
    success: 'bg-emerald-600 text-white hover:bg-emerald-700',
    dark: 'bg-cafe-950 text-white hover:bg-black dark:bg-white dark:text-cafe-950',
  };
  const sizes = { sm: 'px-2.5 py-1.5 text-xs', md: 'px-4 py-2.5 text-sm', lg: 'px-5 py-3 text-base', icon: 'p-2' };
  return (
    <button {...p} disabled={loading || p.disabled}
      className={cx('inline-flex items-center justify-center gap-1.5 rounded-xl font-medium transition-all active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none', variants[variant], sizes[size], className)}>
      {loading ? <Loader2 size={16} className="animate-spin" /> : Icon ? <Icon size={16} /> : null}
      {children}
    </button>
  );
}

/* --------------------------------- Inputs ---------------------------------- */
const inputBase = 'w-full rounded-xl border border-cafe-200 dark:border-cafe-800 bg-white dark:bg-cafe-900 px-3.5 py-2.5 text-sm text-cafe-950 dark:text-cafe-100 placeholder:text-cafe-400 focus:outline-none focus:ring-2 focus:ring-gold/60 focus:border-transparent transition';
/** Drop the default w-full when the caller supplies its own width class (Tailwind conflicts). */
const withWidth = (base, className = '') => (/(^|\s)!?w-/.test(className) ? base.replace('w-full ', '') : base);
export const Input = ({ className, ...p }) => <input {...p} className={cx(withWidth(inputBase, className), className)} />;
export const Textarea = ({ className, ...p }) => <textarea {...p} className={cx(withWidth(inputBase, className), 'min-h-[80px] resize-y', className)} />;
export const Select = ({ className, children, ...p }) => (
  <select {...p} className={cx(withWidth(inputBase, className), 'appearance-none bg-[url("data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\' width=\'12\' height=\'12\' fill=\'%23999\'><path d=\'M2 4l4 4 4-4z\'/></svg>")] bg-[right_0.75rem_center] bg-no-repeat pr-8', className)}>
    {children}
  </select>
);
export function Field({ label, hint, error, children, required }) {
  return (
    <label className="block">
      <span className="text-xs font-semibold text-cafe-800 dark:text-cafe-300 uppercase tracking-wide">
        {label}{required && <span className="text-red-500 ml-0.5">*</span>}
      </span>
      <div className="mt-1.5">{children}</div>
      {hint && !error && <p className="text-xs text-cafe-500 dark:text-cafe-400 mt-1">{hint}</p>}
      {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
    </label>
  );
}
export function SearchInput({ value, onChange, placeholder = 'Search…', className }) {
  return (
    <div className={cx('relative', className)}>
      <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-cafe-400" />
      <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
        className={cx(inputBase, 'pl-9')} />
      {value && <button onClick={() => onChange('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-cafe-400 hover:text-cafe-700"><X size={14} /></button>}
    </div>
  );
}

/* --------------------------------- Toggle ---------------------------------- */
export function Toggle({ checked, onChange, label, disabled }) {
  return (
    <button type="button" disabled={disabled} onClick={() => onChange(!checked)}
      className="flex items-center gap-2.5 group">
      <span className={cx('relative inline-flex h-6 w-11 flex-shrink-0 rounded-full transition-colors', checked ? 'bg-emerald-500' : 'bg-cafe-300 dark:bg-cafe-700', disabled && 'opacity-50')}>
        <span className={cx('inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform mt-0.5', checked ? 'translate-x-[22px]' : 'translate-x-[2px]')} />
      </span>
      {label && <span className="text-sm text-cafe-800 dark:text-cafe-200">{label}</span>}
    </button>
  );
}

/* ---------------------------------- Badge ---------------------------------- */
export function Badge({ children, color = 'cafe', className, ...p }) {
  const colors = {
    cafe: 'bg-cafe-100 text-cafe-800 dark:bg-cafe-900 dark:text-cafe-200',
    green: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
    red: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
    amber: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
    blue: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300',
    purple: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-300',
    gray: 'bg-cafe-200/70 text-cafe-700 dark:bg-cafe-800 dark:text-cafe-300',
    gold: 'bg-gold-soft text-cafe-900 dark:bg-gold/25 dark:text-gold',
  };
  return <span {...p} className={cx('inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wide', colors[color], className)}>{children}</span>;
}

export const ORDER_STATUS = {
  new: { label: 'New Order', color: 'blue' },
  accepted: { label: 'Accepted', color: 'purple' },
  preparing: { label: 'Preparing', color: 'amber' },
  ready: { label: 'Ready', color: 'green' },
  served: { label: 'Served', color: 'cafe' },
  completed: { label: 'Completed', color: 'gray' },
  cancelled: { label: 'Cancelled', color: 'red' },
};
export function StatusBadge({ status }) {
  const s = ORDER_STATUS[status] || { label: status, color: 'gray' };
  const dots = { new: 'bg-sky-500', accepted: 'bg-violet-500', preparing: 'bg-amber-500 animate-pulse', ready: 'bg-emerald-500', served: 'bg-cafe-500', completed: 'bg-gray-400', cancelled: 'bg-red-500' };
  return <Badge color={s.color}><span className={cx('h-1.5 w-1.5 rounded-full', dots[status])} />{s.label}</Badge>;
}

export const AVAILABILITY = {
  available: { label: 'Available', color: 'green' },
  sold_out: { label: 'Sold Out', color: 'red' },
  temporarily_unavailable: { label: 'Temp. Unavailable', color: 'amber' },
  hidden: { label: 'Hidden', color: 'gray' },
};

/** Veg / Non-veg mark (FSSAI-style square with dot). */
export function VegMark({ type, size = 14 }) {
  const color = type === 'veg' ? '#16a34a' : '#dc2626';
  return (
    <span className="inline-flex items-center justify-center border-2 rounded-[3px] shrink-0" style={{ borderColor: color, width: size, height: size }} title={type === 'veg' ? 'Vegetarian' : 'Non-vegetarian'}>
      <span className="rounded-full" style={{ background: color, width: size * 0.45, height: size * 0.45 }} />
    </span>
  );
}

/* ---------------------------------- Card ----------------------------------- */
export function Card({ children, className, hover, ...p }) {
  return <div {...p} className={cx('bg-white dark:bg-cafe-950 border border-cafe-100 dark:border-cafe-900 rounded-2xl shadow-card', hover && 'hover:shadow-pop hover:-translate-y-0.5 transition-all cursor-pointer', className)}>{children}</div>;
}

/* --------------------------------- Modal ----------------------------------- */
export function Modal({ open, onClose, title, children, size = 'md', footer, wide }) {
  useEffect(() => {
    if (!open) return;
    const h = (e) => e.key === 'Escape' && onClose?.();
    window.addEventListener('keydown', h);
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', h); document.body.style.overflow = ''; };
  }, [open, onClose]);
  if (!open) return null;
  const sizes = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl', '2xl': 'max-w-6xl' };
  return (
    <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/55 p-0 sm:p-4 animate-fade-in" onMouseDown={e => e.target === e.currentTarget && onClose?.()}>
      <div className={cx('bg-white dark:bg-cafe-950 w-full sm:rounded-2xl rounded-t-3xl shadow-pop max-h-[94vh] flex flex-col animate-slide-up', sizes[size], wide && 'max-w-5xl')}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-cafe-100 dark:border-cafe-900 shrink-0">
          <h3 className="font-display text-lg font-bold text-cafe-950 dark:text-cafe-100">{title}</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-500 transition"><X size={18} /></button>
        </div>
        <div className="overflow-y-auto px-5 py-4 flex-1">{children}</div>
        {footer && <div className="px-5 py-3.5 border-t border-cafe-100 dark:border-cafe-900 flex justify-end gap-2 shrink-0">{footer}</div>}
      </div>
    </div>
  );
}

/* --------------------------------- Drawer ---------------------------------- */
export function Drawer({ open, onClose, title, children, footer, width = 'max-w-lg' }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[80] bg-black/55 animate-fade-in" onMouseDown={e => e.target === e.currentTarget && onClose?.()}>
      <div className={cx('absolute right-0 top-0 h-full w-full bg-white dark:bg-cafe-950 shadow-pop flex flex-col animate-slide-in-right', width)}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-cafe-100 dark:border-cafe-900 shrink-0">
          <h3 className="font-display text-lg font-bold text-cafe-950 dark:text-cafe-100">{title}</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-500"><X size={18} /></button>
        </div>
        <div className="overflow-y-auto flex-1 px-5 py-4">{children}</div>
        {footer && <div className="px-5 py-3.5 border-t border-cafe-100 dark:border-cafe-900 flex justify-end gap-2 shrink-0">{footer}</div>}
      </div>
    </div>
  );
}

/* ------------------------------ Empty / Loading ----------------------------- */
export function EmptyState({ icon: Icon = Inbox, title, message, action }) {
  return (
    <div className="flex flex-col items-center justify-center py-14 text-center animate-fade-in">
      <div className="p-4 rounded-2xl bg-cafe-100 dark:bg-cafe-900 text-cafe-400 mb-3"><Icon size={32} /></div>
      <p className="font-display font-bold text-cafe-900 dark:text-cafe-100">{title}</p>
      {message && <p className="text-sm text-cafe-500 dark:text-cafe-400 mt-1 max-w-xs">{message}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
export function Spinner({ full, label }) {
  const c = <div className="flex items-center gap-2 text-cafe-500 text-sm"><Loader2 size={18} className="animate-spin" />{label || 'Loading…'}</div>;
  return full ? <div className="flex items-center justify-center py-24">{c}</div> : c;
}
export function Skeleton({ className }) {
  return <div className={cx('relative overflow-hidden bg-cafe-100 dark:bg-cafe-900 rounded-lg', className)}>
    <div className="absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-white/50 dark:via-white/10 to-transparent animate-shimmer" style={{ animationDuration: '1.6s' }} />
  </div>;
}

/* ---------------------------------- Tabs ----------------------------------- */
export function Tabs({ tabs, active, onChange, className }) {
  return (
    <div className={cx('flex gap-1 overflow-x-auto border-b border-cafe-100 dark:border-cafe-900 -mb-px', className)}>
      {tabs.map(t => (
        <button key={t.id} onClick={() => onChange(t.id)}
          className={cx('px-4 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition flex items-center gap-1.5',
            active === t.id
              ? 'border-gold text-cafe-900 dark:text-gold'
              : 'border-transparent text-cafe-500 hover:text-cafe-800 dark:hover:text-cafe-300')}>
          {t.icon && <t.icon size={15} />}{t.label}
          {t.count != null && <span className="text-[10px] bg-cafe-100 dark:bg-cafe-900 px-1.5 py-0.5 rounded-full">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/* --------------------------- Misc small helpers ---------------------------- */
export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
      <div>
        <h1 className="font-display text-2xl font-bold text-cafe-950 dark:text-cafe-50">{title}</h1>
        {subtitle && <p className="text-sm text-cafe-500 dark:text-cafe-400 mt-0.5">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
export function Stat({ label, value, sub, icon: Icon, tone = 'cafe' }) {
  const tones = {
    cafe: 'bg-cafe-100 text-cafe-800 dark:bg-cafe-900 dark:text-cafe-200',
    green: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
    gold: 'bg-gold-soft text-cafe-900 dark:bg-gold/20 dark:text-gold',
    blue: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300',
    red: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
    purple: 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300',
  };
  return (
    <Card className="p-4 flex items-start gap-3 animate-fade-in">
      {Icon && <div className={cx('p-2.5 rounded-xl', tones[tone])}><Icon size={18} /></div>}
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-wide text-cafe-500 dark:text-cafe-400">{label}</p>
        <p className="text-xl font-bold text-cafe-950 dark:text-cafe-50 truncate">{value}</p>
        {sub && <p className="text-xs text-cafe-500 dark:text-cafe-400 truncate">{sub}</p>}
      </div>
    </Card>
  );
}
