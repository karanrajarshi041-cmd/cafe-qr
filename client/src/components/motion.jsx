import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Search, X, Loader2, Check } from 'lucide-react';
import { cx } from './ui';

/* ============================================================================
   Motion kit — the 10 micro-interactions from the reference list.
   Pure React + CSS. No extra dependencies. Touch-safe (pointer:fine only
   for magnetic / tilt), keyboard accessible, respects prefers-reduced-motion.
   ========================================================================== */

const isFinePointer = () =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(pointer: fine)').matches &&
  !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const SPRING = 'cubic-bezier(.34,1.56,.64,1)';

/* ---------------------------------------------------------------------------
   1 · SEARCH EXPAND
   Collapsed = round icon button. Click → input springs open, autofocus.
   Esc / clear / blur-on-empty collapses. Used in admin filters + customer menu.
   ------------------------------------------------------------------------- */
export function ExpandableSearch({ value = '', onChange, placeholder = 'Search…', className, expandWidth = 'sm:w-80' }) {
  const [open, setOpen] = useState(Boolean(value));
  const inputRef = useRef(null);

  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);
  useEffect(() => { if (value) setOpen(true); }, [value]);

  const collapse = (e) => {
    const next = e.relatedTarget;
    const within = next && e.currentTarget.parentElement?.contains(next);
    if (!value && !within) setOpen(false);
  };

  return (
    <div className={cx('relative inline-flex items-center', className)}>
      <div
        className={cx(
          'flex items-center overflow-hidden rounded-xl border bg-white dark:bg-cafe-900 transition-all duration-300 ease-[cubic-bezier(.34,1.4,.64,1)]',
          open
            ? cx('w-full border-gold/70 shadow-[0_0_0_3px_rgba(183,124,58,.18)]', expandWidth)
            : 'w-10 h-10 justify-center border-cafe-200 dark:border-cafe-800 cursor-pointer hover:border-gold'
        )}
        style={{ height: open ? 44 : 40 }}
        onClick={() => !open && setOpen(true)}
        role={open ? undefined : 'button'}
        aria-label={open ? undefined : 'Open search'}
        tabIndex={open ? undefined : 0}
        onKeyDown={(e) => { if (!open && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setOpen(true); } }}
      >
        <Search size={16} className={cx('shrink-0 text-cafe-400 transition-all', open ? 'ml-4' : 'ml-0')} />
        {open && (
          <>
            <input
              ref={inputRef}
              value={value}
              onChange={(e) => onChange?.(e.target.value)}
              onBlur={collapse}
              onKeyDown={(e) => { if (e.key === 'Escape') { onChange?.(''); setOpen(false); inputRef.current?.blur(); } }}
              placeholder={placeholder}
              aria-label={placeholder}
              className="flex-1 min-w-0 px-2 py-2 text-body bg-transparent outline-none placeholder:text-cafe-400 animate-fade-in"
            />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => value ? onChange?.('') : setOpen(false)}
              className="p-2 text-cafe-400 hover:text-cafe-700 shrink-0"
              aria-label={value ? 'Clear search' : 'Close search'}
            >
              <X size={15} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
   2 · SKELETON HANDOFF
   Skeleton cross-fades into real content (no hard cut). Keeps skeleton
   mounted for minMs so the handoff always feels intentional.
   ------------------------------------------------------------------------- */
export function SkeletonHandoff({ loading, skeleton, children, minMs = 450 }) {
  const [showSkeleton, setShowSkeleton] = useState(loading);
  const [showContent, setShowContent] = useState(!loading);
  const startedAt = useRef(Date.now());
  const timers = useRef([]);

  useEffect(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    if (loading) {
      startedAt.current = Date.now();
      setShowSkeleton(true);
      setShowContent(false);
      return;
    }
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const wait = reduced ? 0 : Math.max(0, minMs - (Date.now() - startedAt.current));
    const timer = setTimeout(() => {
      setShowContent(true);
      timers.current.push(setTimeout(() => setShowSkeleton(false), reduced ? 0 : 350));
    }, wait);
    timers.current.push(timer);
    return () => {
      timers.current.forEach(clearTimeout);
      timers.current = [];
    };
  }, [loading, minMs]);

  return (
    <div className="relative" aria-busy={loading}>
      {showSkeleton && (
        <div aria-hidden={showContent} className={cx('transition-opacity duration-300', showContent ? 'opacity-0 pointer-events-none absolute inset-0' : 'opacity-100')}>
          {skeleton}
        </div>
      )}
      {showContent && <div className="animate-handoff">{children}</div>}
    </div>
  );
}

export function SkeletonCard({ className }) {
  return (
    <div className={cx('rounded-2xl border border-cafe-100 dark:border-cafe-900 bg-white dark:bg-cafe-950 p-4 space-y-4 overflow-hidden', className)}>
      <div className="skeleton-shimmer h-4 w-2/3 rounded-md" />
      <div className="skeleton-shimmer h-24 w-full rounded-xl" />
      <div className="skeleton-shimmer h-3 w-1/2 rounded-md" />
    </div>
  );
}

export function DishSkeletonGrid({ count = 6 }) {
  return (
    <div className="grid sm:grid-cols-2 gap-4">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="rounded-2xl overflow-hidden border border-cafe-100 bg-white dark:bg-cafe-950">
          <div className="skeleton-shimmer h-36 w-full" />
          <div className="p-4 space-y-2">
            <div className="skeleton-shimmer h-4 w-3/4 rounded-md" />
            <div className="skeleton-shimmer h-3 w-full rounded-md" />
            <div className="skeleton-shimmer h-3 w-1/2 rounded-md" />
          </div>
        </div>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   3 · TAB PILL GLIDE
   A pill slides + stretches between tabs (FLIP-style measurement).
   ------------------------------------------------------------------------- */
export function PillTabs({ tabs, active, onChange, className }) {
  const refs = useRef({});
  const [pill, setPill] = useState({ left: 0, width: 0, visible: false });
  const containerRef = useRef(null);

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
    <div ref={containerRef} className={cx('relative flex gap-2 p-2 rounded-2xl bg-cafe-100/80 dark:bg-cafe-900/70 overflow-x-auto btn-scroll', className)}>
      <span
        aria-hidden
        className={cx('absolute top-2 bottom-2 rounded-xl bg-cafe-950 dark:bg-gold shadow transition-all duration-300 ease-[cubic-bezier(.34,1.4,.64,1)]', !pill.visible && 'opacity-0')}
        style={{ left: pill.left, width: pill.width }}
      />
      {tabs.map((t) => {
        const isActive = active === t.id;
        return (
          <button
            type="button"
            key={t.id}
            ref={(el) => { if (el) refs.current[t.id] = el; }}
            onClick={() => onChange(t.id)}
            className={cx(
              'relative z-10 px-4 py-2 rounded-xl text-body font-semibold whitespace-nowrap transition-colors duration-200 flex items-center gap-2 shrink-0',
              isActive ? 'text-white dark:text-cafe-950' : 'text-cafe-600 dark:text-cafe-300 hover:text-cafe-900 dark:hover:text-white'
            )}
          >
            {t.icon && <t.icon size={15} />}
            {t.label}
            {t.count != null && (
              <span className={cx('text-caption px-2 py-1 rounded-full font-bold', isActive ? 'bg-white/20 dark:bg-cafe-950/15' : 'bg-cafe-200/70 dark:bg-cafe-800')}>
                {t.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   4 · TOGGLE SQUASH  (also upgraded in ui.jsx Toggle)
   Knob stretches toward travel direction, squashes on landing.
   ------------------------------------------------------------------------- */
export function SquashToggle({ checked, onChange, label, disabled }) {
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
    <button type="button" disabled={disabled} onClick={toggle} className="flex items-center gap-2 group" aria-pressed={checked}>
      <span className={cx('relative inline-flex h-6 w-11 flex-shrink-0 rounded-full transition-colors duration-300', checked ? 'bg-emerald-500' : 'bg-cafe-300 dark:bg-cafe-700', disabled && 'opacity-50')}>
        <span className={cx('inline-block h-5 w-5 transform transition-transform duration-300 ease-[cubic-bezier(.34,1.56,.64,1)] mt-0.5', checked ? 'translate-x-[22px]' : 'translate-x-[2px]')}>
          <span className={cx('block h-full w-full rounded-full bg-white shadow', squash && 'animate-toggle-squash')} />
        </span>
      </span>
      {label && <span className="text-body text-cafe-800 dark:text-cafe-200">{label}</span>}
    </button>
  );
}

/* ---------------------------------------------------------------------------
   5 · ORIGIN-AWARE MENU
   Dropdown scales from the exact trigger point (transform-origin follows
   the click), not from a fixed corner.
   ------------------------------------------------------------------------- */
export function OriginMenu({ trigger, children, align = 'right', className }) {
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState('top right');
  const [pos, setPos] = useState(null);
  const wrapRef = useRef(null);
  const menuRef = useRef(null);

  const openMenu = (e) => {
    if (open) { setOpen(false); return; }
    const rect = e.currentTarget.getBoundingClientRect();
    const keyboard = e.detail === 0;
    const x = keyboard ? rect.width / 2 : e.clientX - rect.left;
    const y = keyboard ? rect.height / 2 : e.clientY - rect.top;
    const xPct = (x / Math.max(1, rect.width)) * 100;
    const yPct = (y / Math.max(1, rect.height)) * 100;
    setOrigin(`${Math.min(95, Math.max(5, xPct))}% ${Math.min(95, Math.max(5, yPct))}%`);
    setPos({
      top: rect.bottom + 8,
      left: align === 'right' ? undefined : rect.left,
      right: align === 'right' ? Math.max(8, window.innerWidth - rect.right) : undefined,
    });
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target) && !menuRef.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onScroll = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [open]);

  const triggerNode = React.isValidElement(trigger)
    ? React.cloneElement(trigger, {
        onClick: (e) => {
          trigger.props.onClick?.(e);
          if (!e.defaultPrevented) openMenu(e);
        },
        'aria-haspopup': 'menu',
        'aria-expanded': open,
      })
    : <button type="button" onClick={openMenu} aria-haspopup="menu" aria-expanded={open}>{trigger}</button>;

  return (
    <div ref={wrapRef} className="relative inline-block">
      {triggerNode}
      {open && pos && (
        <div
          ref={menuRef}
          className={cx('fixed z-[90] min-w-[200px] max-w-[calc(100vw-1rem)] rounded-2xl border border-cafe-100 dark:border-cafe-800 bg-white/85 dark:bg-cafe-950/80 backdrop-blur-2xl shadow-glass-3 p-2 animate-origin-menu origin-center', className)}
          style={{ ...pos, transformOrigin: origin }}
          role="menu"
        >
          {typeof children === 'function' ? children(() => setOpen(false)) : children}
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   6 · MAGNETIC BUTTON
   Wrapper that pulls its child toward the cursor (fine pointers only).
   ------------------------------------------------------------------------- */
export function Magnetic({ children, strength = 0.35, className }) {
  const ref = useRef(null);
  const [t, setT] = useState({ x: 0, y: 0, active: false });

  const onMove = (e) => {
    if (!isFinePointer() || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const x = (e.clientX - (r.left + r.width / 2)) * strength;
    const y = (e.clientY - (r.top + r.height / 2)) * strength;
    setT({ x, y, active: true });
  };
  const onLeave = () => setT({ x: 0, y: 0, active: false });

  return (
    <span
      ref={ref}
      onMouseMove={onMove}
      onMouseLeave={onLeave}
      className={cx('inline-flex', className)}
      style={{
        transform: `translate(${t.x}px, ${t.y}px)`,
        transition: t.active ? 'transform .12s ease-out' : `transform .45s ${SPRING}`,
        willChange: 'transform',
      }}
    >
      {children}
    </span>
  );
}

/* ---------------------------------------------------------------------------
   7 · BUTTON TO PROGRESS
   Button morphs into a progress bar while async work runs, then check.
   ------------------------------------------------------------------------- */
export function ProgressButton({ loading, progress, done, onClick, children, className, disabled, type = 'button', icon: Icon }) {
  const pct = progress != null ? Math.min(100, Math.max(0, progress)) : null;
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || loading}
      className={cx(
        'relative overflow-hidden inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition-all active:scale-[0.98] disabled:opacity-60 disabled:pointer-events-none',
        className
      )}
    >
      {/* progress fill */}
      <span
        aria-hidden
        className="absolute inset-y-0 left-0 bg-white/25 transition-[width] duration-300 ease-out"
        style={{ width: loading ? (pct != null ? `${pct}%` : '100%') : done ? '100%' : '0%' }}
      />
      {loading && pct == null && <span aria-hidden className="absolute inset-0 animate-progress-slide bg-white/20" />}
      <span className="relative z-10 inline-flex items-center gap-2">
        {done ? <Check size={16} /> : loading ? <Loader2 size={16} className="animate-spin" /> : Icon ? <Icon size={16} /> : null}
        {children}
      </span>
    </button>
  );
}

/* ---------------------------------------------------------------------------
   8 · VELOCITY TILT
   Card tilts with mouse velocity (fast flick = bigger tilt), lerped via rAF.
   ------------------------------------------------------------------------- */
export function Tilt({ children, max = 7, className, style }) {
  const ref = useRef(null);
  const state = useRef({ rx: 0, ry: 0, tx: 0, ty: 0, raf: null, last: null });

  const loop = () => {
    const s = state.current;
    s.rx += (s.tx - s.rx) * 0.18;
    s.ry += (s.ty - s.ry) * 0.18;
    if (ref.current) {
      ref.current.style.transform = `perspective(800px) rotateX(${s.rx.toFixed(2)}deg) rotateY(${s.ry.toFixed(2)}deg)`;
    }
    if (Math.abs(s.tx - s.rx) > 0.05 || Math.abs(s.ty - s.ry) > 0.05) {
      s.raf = requestAnimationFrame(loop);
    } else {
      s.raf = null;
    }
  };
  const kick = () => { if (!state.current.raf) state.current.raf = requestAnimationFrame(loop); };

  const onMove = (e) => {
    if (!isFinePointer() || !ref.current) return;
    const s = state.current;
    const now = performance.now();
    const r = ref.current.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    let vx = 0, vy = 0;
    if (s.last) {
      const dt = Math.max(1, now - s.last.t);
      vx = (e.clientX - s.last.x) / dt;
      vy = (e.clientY - s.last.y) / dt;
    }
    s.last = { x: e.clientX, y: e.clientY, t: now };
    const boost = Math.min(1.6, 1 + Math.hypot(vx, vy) * 1.2);
    s.ty = px * 2 * max * boost;
    s.tx = -py * 2 * max * boost;
    kick();
  };
  const onLeave = () => {
    const s = state.current;
    s.tx = 0; s.ty = 0; s.last = null;
    kick();
  };

  useEffect(() => () => { if (state.current.raf) cancelAnimationFrame(state.current.raf); }, []);

  return (
    <div ref={ref} onMouseMove={onMove} onMouseLeave={onLeave} className={cx('will-change-transform', className)} style={style}>
      {children}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   9 · HOLD TO CONFIRM
   Press-and-hold fills a ring/bar; release early = cancelled. Keyboard ok.
   ------------------------------------------------------------------------- */
export function HoldButton({ onConfirm, duration = 1100, children, className, variant = 'danger', disabled = false }) {
  const [pct, setPct] = useState(0);
  const [holding, setHolding] = useState(false);
  const raf = useRef(null);
  const resetTimer = useRef(null);
  const start = useRef(0);
  const done = useRef(false);

  const cancel = useCallback(() => {
    if (raf.current) cancelAnimationFrame(raf.current);
    raf.current = null;
    setPct(0);
    setHolding(false);
  }, []);

  const tick = () => {
    const p = Math.min(100, ((performance.now() - start.current) / duration) * 100);
    setPct(p);
    if (p >= 100) {
      if (raf.current) cancelAnimationFrame(raf.current);
      raf.current = null;
      setHolding(false);
      if (!done.current) {
        done.current = true;
        onConfirm?.();
        resetTimer.current = setTimeout(() => { done.current = false; setPct(0); }, 400);
      }
      return;
    }
    raf.current = requestAnimationFrame(tick);
  };

  const begin = (e) => {
    if (disabled || (e.type === 'pointerdown' && e.button !== 0)) return;
    if (e.type === 'keydown' && e.key !== ' ' && e.key !== 'Enter') return;
    if (e.type === 'keydown' && e.repeat) return;
    e.preventDefault();
    if (raf.current) cancelAnimationFrame(raf.current);
    if (resetTimer.current) clearTimeout(resetTimer.current);
    done.current = false;
    start.current = performance.now();
    setHolding(true);
    raf.current = requestAnimationFrame(tick);
  };

  useEffect(() => () => {
    if (raf.current) cancelAnimationFrame(raf.current);
    if (resetTimer.current) clearTimeout(resetTimer.current);
  }, []);

  const base = variant === 'danger'
    ? 'bg-red-600 text-white hover:bg-red-700'
    : 'bg-cafe-800 text-white hover:bg-cafe-900';

  return (
    <button
      type="button"
      disabled={disabled}
      onPointerDown={begin}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onPointerLeave={cancel}
      onBlur={cancel}
      onKeyDown={begin}
      onKeyUp={cancel}
      onContextMenu={(e) => e.preventDefault()}
      className={cx('relative overflow-hidden inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-body font-semibold select-none touch-none active:scale-[0.98] transition disabled:opacity-60 disabled:pointer-events-none', base, className)}
      aria-label="Press and hold to confirm"
      aria-pressed={holding}
    >
      <span aria-hidden className="absolute inset-y-0 left-0 bg-white/30" style={{ width: `${pct}%` }} />
      <span className="relative z-10 inline-flex items-center gap-2">
        {pct > 0 && pct < 100 ? `Hold… ${Math.round(pct)}%` : children}
      </span>
      {holding && <span aria-hidden className="absolute inset-0 ring-2 ring-inset ring-white/40 rounded-xl" />}
    </button>
  );
}

/* ---------------------------------------------------------------------------
   10 · LIQUID HEART
   Heart fills with rising liquid + bubbles + pop particles on like.
   ------------------------------------------------------------------------- */
export function LiquidHeart({ active, onToggle, size = 22, className }) {
  const [burst, setBurst] = useState(0);
  const toggle = (e) => {
    e.stopPropagation();
    if (!active) setBurst((b) => b + 1);
    onToggle?.();
  };
  const id = useRef(`lh-${Math.random().toString(36).slice(2, 8)}`).current;

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={active}
      aria-label={active ? 'Remove from favourites' : 'Add to favourites'}
      className={cx('relative inline-flex items-center justify-center rounded-full p-2 transition hover:bg-white/80 active:scale-90', className)}
    >
      {/* burst particles */}
      {burst > 0 && (
        <span key={burst} aria-hidden className="pointer-events-none absolute inset-0">
          {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
            <span
              key={a}
              className="absolute left-1/2 top-1/2 h-1.5 w-1.5 rounded-full bg-rose-500 animate-heart-particle"
              style={{ '--a': `${a}deg` }}
            />
          ))}
        </span>
      )}
      <svg width={size} height={size} viewBox="0 0 24 24" className={cx('transition-transform duration-300', active && 'animate-heart-pop')}>
        <defs>
          <clipPath id={id}>
            <path d="M12 21s-7.5-4.9-10-9.3C.4 8.6 2.3 5 5.7 5c2 0 3.4 1.1 4.3 2.4h4C15 6.1 16.4 5 18.3 5c3.4 0 5.3 3.6 3.7 6.7C19.5 16.1 12 21 12 21z" transform="translate(0,-1) scale(0.96) translate(0.5,0.5)" />
          </clipPath>
          <linearGradient id={`${id}-g`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#fb7185" />
            <stop offset="100%" stopColor="#e11d48" />
          </linearGradient>
        </defs>
        {/* outline */}
        <path d="M12 21s-7.5-4.9-10-9.3C.4 8.6 2.3 5 5.7 5c2 0 3.4 1.1 4.3 2.4h4C15 6.1 16.4 5 18.3 5c3.4 0 5.3 3.6 3.7 6.7C19.5 16.1 12 21 12 21z"
          fill={active ? 'none' : 'rgba(255,255,255,.9)'} stroke={active ? '#e11d48' : '#9ca3af'} strokeWidth="1.6" />
        {/* liquid fill */}
        <g clipPath={`url(#${id})`}>
          <rect x="0" y={active ? 6 : 26} width="24" height="20" fill={`url(#${id}-g)`} className="transition-all duration-500 ease-out" />
          {active && (
            <>
              <ellipse cx="8" cy="7" rx="5" ry="1.6" fill="#fda4af" opacity=".8" className="animate-liquid-wave" />
              <circle cx="9" cy="14" r="1.1" fill="#fecdd3" className="animate-liquid-bubble" />
              <circle cx="15" cy="17" r="0.9" fill="#fecdd3" className="animate-liquid-bubble" style={{ animationDelay: '.4s' }} />
              <circle cx="12" cy="11" r="0.7" fill="#fecdd3" className="animate-liquid-bubble" style={{ animationDelay: '.8s' }} />
            </>
          )}
        </g>
      </svg>
    </button>
  );
}
