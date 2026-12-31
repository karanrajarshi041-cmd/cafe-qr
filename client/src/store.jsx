import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { api, getToken, setToken } from './api';
import { getSocket, refreshSocketAuth, beep } from './socket';
import { HoldButton } from './components/motion';

/* --------------------------------- Toasts --------------------------------- */
const ToastCtx = createContext(null);
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const idRef = useRef(0);
  const push = useCallback((type, message, ms = 3800) => {
    const id = ++idRef.current;
    setToasts(t => [...t, { id, type, message }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), ms);
  }, []);
  const apiRef = useRef({}).current;
  apiRef.success = (m) => push('success', m);
  apiRef.error = (m) => push('error', m, 5200);
  apiRef.info = (m) => push('info', m);
  apiRef.warn = (m) => push('warn', m);

  const icons = { success: '✓', error: '✕', info: 'ℹ', warn: '⚠' };
  const colors = {
    success: 'bg-emerald-600', error: 'bg-red-600', info: 'bg-cafe-800', warn: 'bg-amber-600',
  };
  return (
    <ToastCtx.Provider value={apiRef}>
      {children}
      <div className="fixed z-[100] bottom-4 left-1/2 -translate-x-1/2 flex flex-col gap-2 items-center w-[92vw] max-w-md pointer-events-none">
        {toasts.map(t => (
          <div key={t.id} className={`pointer-events-auto animate-slide-up text-white px-4 py-2 rounded-xl shadow-pop text-body font-medium flex items-center gap-2 ${colors[t.type]}`}>
            <span className="text-body leading-none">{icons[t.type]}</span>
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/* ---------------------------------- Auth ---------------------------------- */
const AuthCtx = createContext(null);
export const useAuth = () => useContext(AuthCtx);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(!!getToken());

  useEffect(() => {
    if (!getToken()) { setLoading(false); return; }
    api.get('/auth/me')
      .then(d => { setUser(d.user); refreshSocketAuth(); })
      .catch(() => setToken(''))
      .finally(() => setLoading(false));
  }, []);

  const login = async (email, password) => {
    const d = await api.post('/auth/login', { email, password });
    setToken(d.token); setUser(d.user); refreshSocketAuth();
    return d.user;
  };
  const logout = async () => {
    try { await api.post('/auth/logout'); } catch { /* sign out locally even if the server is unreachable */ }
    setToken(''); setUser(null); refreshSocketAuth();
    location.hash = '#/login';
  };
  const switchUser = (u) => setUser(u);

  return <AuthCtx.Provider value={{ user, loading, login, logout, switchUser }}>{children}</AuthCtx.Provider>;
}

/* --------------------------------- Theme ---------------------------------- */
const ThemeCtx = createContext(null);
export const useTheme = () => useContext(ThemeCtx);

export function ThemeProvider({ children }) {
  const [theme, setTheme] = useState(() => localStorage.getItem('cafe_theme') || 'light');
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('cafe_theme', theme);
  }, [theme]);
  return <ThemeCtx.Provider value={{ theme, toggle: () => setTheme(t => (t === 'dark' ? 'light' : 'dark')) }}>{children}</ThemeCtx.Provider>;
}

/* ------------------------------- Confirm dialog ---------------------------- */
const ConfirmCtx = createContext(null);
export const useConfirm = () => useContext(ConfirmCtx);

export function ConfirmProvider({ children }) {
  const [state, setState] = useState(null); // {title, message, confirmText, danger, onConfirm}
  const confirm = useCallback((opts) => new Promise(resolve => setState({ ...opts, resolve })), []);
  const close = (val) => { state?.resolve(val); setState(null); };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      {state && (
        <div className="fixed inset-0 z-[90] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in" onClick={() => close(false)}>
          <div className="bg-white/85 dark:bg-cafe-950/80 backdrop-blur-2xl border border-white/70 dark:border-white/10 rounded-2xl shadow-glass-3 max-w-sm w-full p-6 animate-pop-in" onClick={e => e.stopPropagation()}>
            <h3 className="font-display text-title font-bold text-cafe-950 dark:text-cafe-100">{state.title}</h3>
            <p className="text-body text-secondary mt-2 whitespace-pre-line">{state.message}</p>
            <div className="flex justify-end gap-2 mt-6">
              <button onClick={() => close(false)} className="px-4 py-2 text-body rounded-lg border border-cafe-200 dark:border-cafe-800 text-cafe-800 dark:text-cafe-200 hover:bg-cafe-50 dark:hover:bg-cafe-900 transition">Cancel</button>
              {state.danger ? (
                <HoldButton
                  onConfirm={() => close(true)}
                  duration={900}
                  className="px-4 py-2 text-body rounded-lg"
                >
                  {state.confirmText || 'Hold to confirm'}
                </HoldButton>
              ) : (
                <button onClick={() => close(true)} className="px-4 py-2 text-body rounded-lg text-white font-medium transition bg-cafe-800 hover:bg-cafe-900">
                  {state.confirmText || 'Confirm'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </ConfirmCtx.Provider>
  );
}

/* --------------------------- Realtime (staff side) ------------------------- */
const RTCtx = createContext(null);
export const useRealtime = () => useContext(RTCtx);

/** Connects the staff socket, surfaces live toasts + beeps, exposes a reload bus. */
export function RealtimeProvider({ children }) {
  const toast = useToast();
  const [events, setEvents] = useState(0);
  const [unread, setUnread] = useState(0);
  const soundOn = useRef(localStorage.getItem('cafe_sound') !== 'off');
  const [sound, setSoundState] = useState(soundOn.current);
  const setSound = (v) => { soundOn.current = v; localStorage.setItem('cafe_sound', v ? 'on' : 'off'); setSoundState(v); };
  // Coalesce bursts of realtime events into one page reload (a single
  // order action emits several events; without this each one re-fetched
  // full lists from Firestore via the server).
  const bumpTimer = useRef(null);
  const bump = useCallback(() => {
    if (bumpTimer.current) clearTimeout(bumpTimer.current);
    bumpTimer.current = setTimeout(() => setEvents(e => e + 1), 400);
  }, []);

  useEffect(() => {
    const s = getSocket();
    const onNotify = (n) => {
      bump();
      setUnread(u => u + 1);
      if (n.type === 'new_order' && soundOn.current) beep('new');
      if (n.type === 'order_ready' && soundOn.current) beep('ready');
      if (['waiter_request', 'bill_request'].includes(n.type) && soundOn.current) beep('alert');
      if (!location.hash.startsWith('#/orders')) toast.info(`${n.title}`);
    };
    const onCount = ({ count }) => setUnread(count);
    const onOrder = () => bump();
    const onTableReq = () => bump();
    const onReset = (summary) => {
      bump();
      setUnread(0);
      api.get('/notifications/count').then(d => setUnread(d.count)).catch(e => console.warn('[background refresh failed]', e && e.message));
      if (!location.hash.startsWith('#/settings')) {
        toast.info(`Demo data was reset — ${summary?.orders ?? 'fresh'} orders regenerated`);
      }
    };
    s.on('notification', onNotify);
    s.on('notification:count', onCount);
    s.on('order:update', onOrder);
    s.on('table:request', onTableReq);
    s.on('table:update', onOrder);
    s.on('orders:changed', onOrder);
    s.on('demo:reset', onReset);
    return () => {
      s.off('notification', onNotify); s.off('notification:count', onCount);
      s.off('order:update', onOrder); s.off('table:request', onTableReq);
      s.off('table:update', onOrder); s.off('orders:changed', onOrder);
      s.off('demo:reset', onReset);
    };
  }, [bump, toast]);

  useEffect(() => {
    if (!getToken()) return;
    api.get('/notifications/count').then(d => setUnread(d.count)).catch(e => console.warn('[background refresh failed]', e && e.message));
  }, []);

  return <RTCtx.Provider value={{ events, unread, setUnread, sound, setSound }}>{children}</RTCtx.Provider>;
}
