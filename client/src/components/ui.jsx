import React, { useEffect, useRef, useState, useCallback } from 'react';
import { X, Search, Inbox, Loader2 } from 'lucide-react';

/**
 * Shared UI kit — built on the Café QR design system:
 *  1 · Visual hierarchy  → display / title / body / caption (+ secondary/tertiary color steps)
 *  2 · 8-point grid      → layout spacing only in 8 / 16 / 24 / 32 / 48 / 64
 *  3 · 4 font sizes      → text-caption (12) · text-body (14) · text-title (20) · text-display (32)
 *  4 · Layered glass     → glass-1 cards · glass-2 headers · glass-3 modals
 *  5 · Ambient light     → warm gold glow on hover (card-ambient)
 */

export const cx = (...a) => a.filter(Boolean).join(' ');

/* --------------------------------- Button ---------------------------------- */
/**
 * Button with built-in motion:
 *  · magnetic (prop `magnetic`) — pulls toward cursor on fine pointers
 *  · button-to-progress (prop `progress`) — fills while `loading`
 * Both are opt-in so existing call sites keep working unchanged.
 */
export function Button({ children, variant = 'primary', size = 'md', loading, progress, magnetic, icon: Icon, className, style, onMouseMove, onMouseLeave, ...p }) {
  const variants = {
    primary: 'bg-cafe-800 text-white hover:bg-cafe-900 shadow-sm',
    gold: 'bg-gold-dark text-white hover:bg-[#855526] shadow-sm',
    secondary: 'bg-cafe-100 text-cafe-900 hover:bg-cafe-200 dark:bg-cafe-900 dark:text-cafe-100 dark:hover:bg-cafe-800',
    outline: 'border border-cafe-300 text-cafe-800 hover:bg-cafe-50 dark:border-cafe-700 dark:text-cafe-200 dark:hover:bg-cafe-900',
    ghost: 'text-cafe-700 hover:bg-cafe-100 dark:text-cafe-300 dark:hover:bg-cafe-900',
    danger: 'bg-red-600 text-white hover:bg-red-700',
    success: 'bg-emerald-600 text-white hover:bg-emerald-700',
    dark: 'bg-cafe-950 text-white hover:bg-black dark:bg-white dark:text-cafe-950',
  };
  /* 8pt padding · 4 font sizes */
  const sizes = { sm: 'px-4 py-2 text-caption', md: 'px-6 py-2 text-body', lg: 'px-6 py-4 text-body', icon: 'p-2' };

  const ref = useRef(null);
  const [mag, setMag] = useState({ x: 0, y: 0, on: false });
  const fine = typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const onMove = (e) => {
    if (!magnetic || !fine || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setMag({ x: (e.clientX - (r.left + r.width / 2)) * 0.3, y: (e.clientY - (r.top + r.height / 2)) * 0.3, on: true });
  };

  const btn = (
    <button {...p} ref={ref} disabled={loading || p.disabled}
      onMouseMove={(e) => { onMouseMove?.(e); onMove(e); }}
      onMouseLeave={(e) => { onMouseLeave?.(e); setMag({ x: 0, y: 0, on: false }); }}
      style={magnetic ? { ...style, transform: `translate(${mag.x}px, ${mag.y}px)`, transition: mag.on ? 'transform .12s ease-out' : 'transform .45s cubic-bezier(.34,1.56,.64,1)' } : style}
      className={cx('relative overflow-hidden inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-all active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none', variants[variant], sizes[size], className)}>
      {loading && (
        <>
          <span aria-hidden className="absolute inset-y-0 left-0 bg-white/25 transition-[width] duration-300"
            style={{ width: progress != null ? `${Math.min(100, Math.max(0, progress))}%` : '100%' }} />
          {progress == null && <span aria-hidden className="absolute inset-0 animate-progress-slide bg-white/20" />}
        </>
      )}
      <span className="relative z-10 inline-flex items-center gap-2">
        {loading ? <Loader2 size={16} className="animate-spin" /> : Icon ? <Icon size={16} /> : null}
        {children}
      </span>
    </button>
  );

  return btn;
}

/* --------------------------------- Inputs ---------------------------------- */
/* 8pt padding (16/8) · body size */
const inputBase = 'w-full rounded-xl border border-cafe-200 dark:border-cafe-800 bg-white/80 dark:bg-cafe-900/80 backdrop-blur px-4 py-2 text-body text-cafe-950 dark:text-cafe-100 placeholder:text-cafe-400 focus:outline-none focus:ring-2 focus:ring-gold/60 focus:border-transparent transition';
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
      <span className="h-label">
        {label}{required && <span className="text-red-500 ml-0.5">*</span>}
      </span>
      <div className="mt-2">{children}</div>
      {hint && !error && <p className="text-caption text-secondary mt-2">{hint}</p>}
      {error && <p className="text-caption text-red-600 mt-2">{error}</p>}
    </label>
  );
}
/**
 * SearchInput — supports `expandable` (Search Expand pattern):
 * collapsed round icon → springs open into a full input.
 * Default (no prop) keeps the classic always-visible input.
 */
export function SearchInput({ value, onChange, placeholder = 'Search…', className, expandable }) {
  const [open, setOpen] = useState(false);
  const inputRef = useRef(null);
  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);
  useEffect(() => { if (value) setOpen(true); }, [value]);

  if (expandable) {
    return (
      <div className={cx('relative inline-flex items-center', className)}>
        <div
          className={cx(
            'flex items-center overflow-hidden rounded-xl border bg-white/80 dark:bg-cafe-900/80 backdrop-blur transition-all duration-300 ease-[cubic-bezier(.34,1.4,.64,1)]',
            open ? 'w-full sm:w-72 border-gold/70 shadow-[0_0_0_3px_rgba(183,124,58,.18)]' : 'w-10 h-10 justify-center border-cafe-200 dark:border-cafe-800 cursor-pointer hover:border-gold'
          )}
          style={{ height: open ? undefined : 40 }}
          onClick={() => !open && setOpen(true)}
          role={open ? undefined : 'button'}
          aria-label={open ? undefined : 'Open search'}
          tabIndex={open ? undefined : 0}
          onKeyDown={(e) => { if (!open && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setOpen(true); } }}
        >
          <Search size={16} className={cx('shrink-0 text-cafe-400', open && 'ml-4')} />
          {open && (
            <>
              <input ref={inputRef} value={value} onChange={e => onChange(e.target.value)}
                onBlur={() => { if (!value) setOpen(false); }}
                onKeyDown={(e) => { if (e.key === 'Escape') { onChange(''); setOpen(false); inputRef.current?.blur(); } }}
                placeholder={placeholder}
                className="flex-1 min-w-0 px-2 py-2 text-body bg-transparent outline-none placeholder:text-cafe-400 animate-fade-in" />
              <button type="button" onClick={() => value ? onChange('') : setOpen(false)}
                className="p-2 text-cafe-400 hover:text-cafe-700 shrink-0" aria-label="Clear or close search">
                <X size={15} />
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={cx('relative', className)}>
      <Search size={15} className="absolute left-4 top-1/2 -translate-y-1/2 text-cafe-400" />
      <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
        className={cx(inputBase, 'pl-10')} />
      {value && <button onClick={() => onChange('')} className="absolute right-4 top-1/2 -translate-y-1/2 text-cafe-400 hover:text-cafe-700"><X size={14} /></button>}
    </div>
  );
}

/* --------------------------------- Toggle ---------------------------------- */
/** Toggle Squash — knob stretches toward travel, squashes on landing. */
export function Toggle({ checked, onChange, label, disabled }) {
  const [squash, setSquash] = useState(false);
  const squashTimer = useRef(null);
  useEffect(() => () => clearTimeout(squashTimer.current), []);
  const toggle = () => {
    if (disabled) return;
    if (squashTimer.current) clearTimeout(squashTimer.current);
    setSquash(true);
    onChange(!checked);
    squashTimer.current = setTimeout(() => setSquash(false), 280);
  };
  return (
    <button type="button" disabled={disabled} onClick={toggle} aria-pressed={checked}
      className="flex items-center gap-2 group">
      <span className={cx('relative inline-flex h-6 w-11 flex-shrink-0 rounded-full transition-colors duration-300', checked ? 'bg-emerald-500' : 'bg-cafe-300 dark:bg-cafe-700', disabled && 'opacity-50')}>
        <span className={cx('inline-block h-5 w-5 transform transition-transform duration-300 ease-[cubic-bezier(.34,1.56,.64,1)] mt-0.5', checked ? 'translate-x-[22px]' : 'translate-x-[2px]')}>
          <span className={cx('block h-full w-full rounded-full bg-white shadow', squash && 'animate-toggle-squash')} />
        </span>
      </span>
      {label && <span className="text-body text-cafe-800 dark:text-cafe-200">{label}</span>}
    </button>
  );
}

/* ---------------------------------- Badge ---------------------------------- */
/* caption size · 4px vertical padding is the documented micro-exception to the 8pt grid */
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
  return <span {...p} className={cx('inline-flex items-center gap-1 px-2 py-1 rounded-full text-caption font-bold uppercase tracking-wide', colors[color], className)}>{children}</span>;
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
/* 4 · Layered glass (glass-1) + 5 · ambient glow on hover */
export function Card({ children, className, hover, ...p }) {
  return <div {...p} className={cx('glass-1 rounded-2xl', hover && 'card-ambient hover:-translate-y-0.5 cursor-pointer', className)}>{children}</div>;
}

/* --------------------------------- Modal ----------------------------------- */
/* 4 · Layered glass (glass-3) — floating layer above a dimmed backdrop */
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
    <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-0 sm:p-4 animate-fade-in" onMouseDown={e => e.target === e.currentTarget && onClose?.()}>
      <div className={cx('glass-3 w-full sm:rounded-2xl rounded-t-3xl max-h-[94vh] flex flex-col animate-slide-up', sizes[size], wide && 'max-w-5xl')}>
        <div className="flex items-center justify-between px-6 py-4 border-b border-cafe-900/10 dark:border-white/10 shrink-0">
          <h3 className="h-title">{title}</h3>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-white/10 text-cafe-500 transition"><X size={18} /></button>
        </div>
        <div className="overflow-y-auto px-6 py-4 flex-1">{children}</div>
        {footer && <div className="px-6 py-4 border-t border-cafe-900/10 dark:border-white/10 flex justify-end gap-2 shrink-0">{footer}</div>}
      </div>
    </div>
  );
}

/* --------------------------------- Drawer ---------------------------------- */
export function Drawer({ open, onClose, title, children, footer, width = 'max-w-lg' }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[80] bg-black/55 backdrop-blur-sm animate-fade-in" onMouseDown={e => e.target === e.currentTarget && onClose?.()}>
      <div className={cx('glass-3 absolute right-0 top-0 h-full w-full shadow-pop flex flex-col animate-slide-in-right', width)}>
        <div className="flex items-center justify-between px-6 py-4 border-b border-cafe-900/10 dark:border-white/10 shrink-0">
          <h3 className="h-title">{title}</h3>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-cafe-100 dark:hover:bg-white/10 text-cafe-500"><X size={18} /></button>
        </div>
        <div className="overflow-y-auto flex-1 px-6 py-4">{children}</div>
        {footer && <div className="px-6 py-4 border-t border-cafe-900/10 dark:border-white/10 flex justify-end gap-2 shrink-0">{footer}</div>}
      </div>
    </div>
  );
}

/* ------------------------------ Empty / Loading ----------------------------- */
export function EmptyState({ icon: Icon = Inbox, title, message, action }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center animate-fade-in">
      <div className="p-4 rounded-2xl glass-1 text-cafe-400 mb-4"><Icon size={32} /></div>
      <p className="h-title">{title}</p>
      {message && <p className="text-body text-secondary mt-2 max-w-xs">{message}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
export function Spinner({ full, label }) {
  const c = <div className="flex items-center gap-2 text-cafe-500 text-body"><Loader2 size={18} className="animate-spin" />{label || 'Loading…'}</div>;
  return full ? <div className="flex items-center justify-center py-24">{c}</div> : c;
}
export function Skeleton({ className }) {
  return <div className={cx('skeleton-shimmer rounded-lg', className)} />;
}

/* ---------------------------------- Tabs ----------------------------------- */
/** Tab Pill Glide — pill slides/stretches between tabs. Same API as before. */
export function Tabs({ tabs, active, onChange, className }) {
  const refs = useRef({});
  const containerRef = useRef(null);
  const [pill, setPill] = useState({ left: 0, width: 0, visible: false });

  const measure = useCallback(() => {
    const el = refs.current[active];
    if (!el || !containerRef.current) return;
    const cRect = containerRef.current.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    setPill({ left: r.left - cRect.left + containerRef.current.scrollLeft, width: r.width, visible: true });
  }, [active]);

  useEffect(() => {
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (containerRef.current) ro?.observe(containerRef.current);
    window.addEventListener('resize', measure);
    return () => { ro?.disconnect(); window.removeEventListener('resize', measure); };
  }, [measure, tabs]);

  return (
    <div ref={containerRef} className={cx('relative flex gap-2 overflow-x-auto btn-scroll p-2 rounded-2xl glass-1', className)}>
      <span aria-hidden
        className={cx('absolute top-2 bottom-2 rounded-xl bg-cafe-950 dark:bg-gold shadow transition-all duration-300 ease-[cubic-bezier(.34,1.4,.64,1)]', !pill.visible && 'opacity-0')}
        style={{ left: pill.left, width: pill.width }} />
      {tabs.map(t => {
        const isActive = active === t.id;
        return (
          <button type="button" key={t.id} ref={(el) => { if (el) refs.current[t.id] = el; }} onClick={() => onChange(t.id)}
            className={cx('relative z-10 px-4 py-2 text-body font-semibold whitespace-nowrap transition-colors duration-200 flex items-center gap-2 shrink-0 rounded-xl',
              isActive ? 'text-white dark:text-cafe-950' : 'text-cafe-600 dark:text-cafe-300 hover:text-cafe-900 dark:hover:text-white')}>
            {t.icon && <t.icon size={15} />}{t.label}
            {t.count != null && <span className={cx('text-caption px-2 py-1 rounded-full font-bold', isActive ? 'bg-white/20 dark:bg-cafe-950/15' : 'bg-cafe-200/70 dark:bg-cafe-800')}>{t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* --------------------------- Misc small helpers ---------------------------- */
/**
 * 1 · Visual hierarchy — PageHeader is the clearest example:
 *     Display title (32) → Body subtitle (14, secondary) → actions, with 24px breathing room.
 */
export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
      <div>
        <h1 className="h-display">{title}</h1>
        {subtitle && <p className="text-body text-secondary mt-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
/** Velocity Tilt hook (fine pointers only) — shared by Stat / Card. */
function useVelocityTilt(max = 6) {
  const ref = useRef(null);
  const s = useRef({ rx: 0, ry: 0, tx: 0, ty: 0, raf: null, last: null });
  const fine = typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const loop = () => {
    const st = s.current;
    st.rx += (st.tx - st.rx) * 0.18;
    st.ry += (st.ty - st.ry) * 0.18;
    if (ref.current) ref.current.style.transform = `perspective(800px) rotateX(${st.rx.toFixed(2)}deg) rotateY(${st.ry.toFixed(2)}deg)`;
    if (Math.abs(st.tx - st.rx) > 0.05 || Math.abs(st.ty - st.ry) > 0.05) st.raf = requestAnimationFrame(loop);
    else st.raf = null;
  };
  const kick = () => { if (!s.current.raf) s.current.raf = requestAnimationFrame(loop); };
  const onMove = (e) => {
    if (!fine || !ref.current) return;
    const st = s.current;
    const now = performance.now();
    const r = ref.current.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    let vx = 0, vy = 0;
    if (st.last) { const dt = Math.max(1, now - st.last.t); vx = (e.clientX - st.last.x) / dt; vy = (e.clientY - st.last.y) / dt; }
    st.last = { x: e.clientX, y: e.clientY, t: now };
    const boost = Math.min(1.6, 1 + Math.hypot(vx, vy) * 1.2);
    st.ty = px * 2 * max * boost;
    st.tx = -py * 2 * max * boost;
    kick();
  };
  const onLeave = () => { s.current.tx = 0; s.current.ty = 0; s.current.last = null; kick(); };
  useEffect(() => () => { if (s.current.raf) cancelAnimationFrame(s.current.raf); }, []);
  return { ref, onMove, onLeave };
}

export function Stat({ label, value, sub, icon: Icon, tone = 'cafe', tilt = true }) {
  const tones = {
    cafe: 'bg-cafe-100 text-cafe-800 dark:bg-cafe-900 dark:text-cafe-200',
    green: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
    gold: 'bg-gold-soft text-cafe-900 dark:bg-gold/20 dark:text-gold',
    blue: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300',
    red: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
    purple: 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300',
  };
  const t = useVelocityTilt(5);
  return (
    <div ref={tilt ? t.ref : undefined} onMouseMove={tilt ? t.onMove : undefined} onMouseLeave={tilt ? t.onLeave : undefined} className="will-change-transform">
      <Card className="p-4 flex items-start gap-4 animate-fade-in h-full">
        {Icon && <div className={cx('p-2 rounded-xl', tones[tone])}><Icon size={18} /></div>}
        <div className="min-w-0">
          <p className="h-label">{label}</p>
          <p className="text-title font-bold text-cafe-950 dark:text-cafe-50 truncate">{value}</p>
          {sub && <p className="text-caption text-tertiary truncate">{sub}</p>}
        </div>
      </Card>
    </div>
  );
}
