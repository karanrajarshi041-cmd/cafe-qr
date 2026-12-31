import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  ShoppingBag, Plus, Minus, X, Clock, Star, BellRing, Receipt,
  ChefHat, CheckCircle2, ArrowLeft, Trash2, Phone, MessageCircle, Languages,
  PackageOpen, MapPin, Info, CircleDot, Send,
} from 'lucide-react';
import { api, inr } from '../../api';
import { getSocket } from '../../socket';
import { useToast } from '../../store';
import { cx, Badge, VegMark, EmptyState, Modal } from '../../components/ui';
import { ExpandableSearch, DishSkeletonGrid, ProgressButton, Tilt, LiquidHeart } from '../../components/motion';

/* ------------------------------- i18n ------------------------------- */
const I18N = {
  en: {
    menu: 'Menu', search: 'Search dishes…', vegOnly: 'Veg only', addToCart: 'Add to Cart',
    add: 'Add', customise: 'Customise', cart: 'Your Cart', emptyCart: 'Your cart is empty',
    subtotal: 'Subtotal', discount: 'Discount', gst: 'GST', service: 'Service Charge',
    total: 'Total', placeOrder: 'Place Order', ordering: 'Ordering…', orderNow: 'Order now',
    myOrders: 'My Orders', noOrders: 'No orders yet in this session', requestWaiter: 'Call Waiter',
    requestBill: 'Request Bill', qty: 'Qty', cookingNote: 'Special cooking instructions…',
    soldOut: 'Sold Out', unavailable: 'Unavailable', soldOutMsg: 'This dish is sold out right now',
    orderPlaced: 'Order placed!', table: 'Table', happyHour: 'HAPPY HOUR', off: 'OFF',
    viewCart: 'View Cart', items: 'items', remove: 'Remove', name: 'Your name (optional)',
    phone: 'Phone (optional)', orderType: 'Order type', dineIn: 'Dine-in', takeaway: 'Takeaway',
    delivery: 'Delivery', leaveNote: 'Note for kitchen (optional)', placedAt: 'Placed',
    rateOrder: 'Rate this order', thanks: 'Thank you for your feedback!', send: 'Submit',
    sessionOrders: 'Orders this session', scanAgain: 'Scan again', loading: 'Setting your table…',
    invalidQr: 'Invalid QR code', invalidMsg: 'This table QR is not valid. Please ask your waiter for a fresh code.',
    menuUnavailable: 'Menu temporarily unavailable', unavailableMsg: 'Please ask the staff — this is on our side, not your phone.', retry: 'Try again',
    backToMenu: 'Back to menu', order: 'Order', est: 'Prep', min: 'min', reviews: 'reviews',
    emptyCat: 'No dishes match your search', clear: 'Clear', all: 'All', note: 'Note',
    waiterOnWay: 'A waiter is on the way!', billOnWay: 'Bill request sent to the cashier!',
  },
  hi: {
    menu: 'मेनू', search: 'व्यंजन खोजें…', vegOnly: 'शाकाहारी', addToCart: 'कार्ट में डालें',
    add: 'डालें', customise: 'बदलें', cart: 'आपका कार्ट', emptyCart: 'कार्ट खाली है',
    subtotal: 'उप-योग', discount: 'छूट', gst: 'जीएसटी', service: 'सेवा शुल्क',
    total: 'कुल', placeOrder: 'ऑर्डर करें', ordering: 'ऑर्डर हो रहा है…', orderNow: 'अभी ऑर्डर करें',
    myOrders: 'मेरे ऑर्डर', noOrders: 'इस सत्र में अभी कोई ऑर्डर नहीं', requestWaiter: 'वेटर बुलाएँ',
    requestBill: 'बिल माँगें', qty: 'मात्रा', cookingNote: 'विशेष खाना बनाने के निर्देश…',
    soldOut: 'समाप्त', unavailable: 'अनुपलब्ध', soldOutMsg: 'यह व्यंजन अभी समाप्त है',
    orderPlaced: 'ऑर्डर हो गया!', table: 'टेबल', happyHour: 'हैप्पी आवर', off: 'छूट',
    viewCart: 'कार्ट देखें', items: 'वस्तुएँ', remove: 'हटाएँ', name: 'आपका नाम (वैकल्पिक)',
    phone: 'फ़ोन (वैकल्पिक)', orderType: 'ऑर्डर प्रकार', dineIn: 'रेस्टोरेंट', takeaway: 'पार्सल',
    delivery: 'डिलीवरी', leaveNote: 'रसोई के लिए नोट (वैकल्पिक)', placedAt: 'दिया गया',
    rateOrder: 'इस ऑर्डर को रेट करें', thanks: 'आपकी प्रतिक्रिया के लिए धन्यवाद!', send: 'भेजें',
    sessionOrders: 'इस सत्र के ऑर्डर', scanAgain: 'फिर से स्कैन', loading: 'आपकी टेबल तैयार हो रही है…',
    invalidQr: 'अमान्य QR कोड', invalidMsg: 'यह टेबल QR मान्य नहीं है। कृपया वेटर से नया कोड लें।',
    menuUnavailable: 'मेनू अभी उपलब्ध नहीं है', unavailableMsg: 'कृपया स्टाफ से पूछें — समस्या हमारी तरफ़ है।', retry: 'फिर कोशिश करें',
    backToMenu: 'मेनू पर लौटें', order: 'ऑर्डर', est: 'तैयार', min: 'मिनट', reviews: 'समीक्षाएँ',
    emptyCat: 'कोई व्यंजन नहीं मिला', clear: 'हटाएँ', all: 'सभी', note: 'नोट',
    waiterOnWay: 'वेटर आ रहा है!', billOnWay: 'बिल अनुरोध भेजा गया!',
  },
};

const STATUS_FLOW = ['new', 'accepted', 'preparing', 'ready', 'served', 'completed'];
const STATUS_LABEL = {
  new: { en: 'Order received', hi: 'ऑर्डर मिला' },
  accepted: { en: 'Accepted', hi: 'स्वीकृत' },
  preparing: { en: 'Preparing', hi: 'बन रहा है' },
  ready: { en: 'Ready', hi: 'तैयार' },
  served: { en: 'Served', hi: 'परोसा गया' },
  completed: { en: 'Completed', hi: 'पूर्ण' },
  cancelled: { en: 'Cancelled', hi: 'रद्द' },
};

export default function CustomerMenu() {
  const { token } = useParams();
  const toast = useToast();
  const [lang, setLang] = useState(() => localStorage.getItem('cafe_lang') || 'en');
  const t = (k) => I18N[lang][k] ?? I18N.en[k] ?? k;
  useEffect(() => { localStorage.setItem('cafe_lang', lang); }, [lang]);

  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('all');
  const [vegOnly, setVegOnly] = useState(false);
  const [cart, setCart] = useState(() => { try { return JSON.parse(sessionStorage.getItem(`cart_${token}`)) || []; } catch { return []; } });
  const [sheet, setSheet] = useState(null); // 'cart' | 'orders'
  const [detailDish, setDetailDish] = useState(null);
  const [placing, setPlacing] = useState(false);
  const [feedbackFor, setFeedbackFor] = useState(null);
  const [orderType, setOrderType] = useState('dine_in');
  const [guest, setGuest] = useState({ name: '', phone: '', notes: '' });

  useEffect(() => { sessionStorage.setItem(`cart_${token}`, JSON.stringify(cart)); }, [cart, token]);

  const load = useCallback(() => {
    api.get(`/public/menu/${token}`)
      .then(d => setData(d))
      .catch(e => setError(e))
      .finally(() => setLoading(false));
  }, [token]);
  useEffect(() => { load(); }, [load]);

  // live order tracking
  const [liveOrders, setLiveOrders] = useState([]);
  useEffect(() => { if (data) setLiveOrders(data.orders || []); }, [data]);
  useEffect(() => {
    const s = getSocket();
    s.emit('subscribe:table', { token });
    const onOrder = (o) => {
      setLiveOrders(prev => {
        const exists = prev.some(x => x.id === o.id);
        const next = exists ? prev.map(x => (x.id === o.id ? o : x)) : [o, ...prev];
        return next;
      });
      // refresh menu availability too
      api.get(`/public/menu/${token}`).then(d => { setData(d); }).catch(e => console.warn('[background refresh failed]', e && e.message));
      if (o.status === 'ready') toast.success(lang === 'hi' ? 'आपका ऑर्डर तैयार है! 🎉' : 'Your order is ready! 🎉');
      if (o.status === 'accepted') toast.info(lang === 'hi' ? 'ऑर्डर स्वीकृत हुआ' : 'Your order has been accepted');
      if (o.status === 'cancelled') toast.error(lang === 'hi' ? 'ऑर्डर रद्द हो गया' : 'Your order was cancelled');
    };
    s.on('order:update', onOrder);
    return () => { s.emit('unsubscribe:table', { token }); s.off('order:update', onOrder); };
  }, [token, lang, toast]);

  /* ------------------------------ cart math ------------------------------ */
  const cartLines = useMemo(() => cart.map(l => {
    const dish = data?.dishes?.find(d => d.id === l.dish_id);
    if (!dish) return null;
    let unit = dish.final_price;
    let sizeName = null;
    if (l.size) {
      const s = dish.sizes.find(x => x.name === l.size);
      if (s) { unit += Number(s.price_delta) || 0; sizeName = l.size; }
    }
    const addonTotal = (l.addons || []).reduce((s, a) => s + Number(a.price || 0), 0);
    const lineTotal = (unit + addonTotal) * l.qty;
    return { ...l, dish, unit, addonTotal, lineTotal, sizeName };
  }).filter(Boolean), [cart, data]);

  const subtotal = cartLines.reduce((s, l) => s + l.lineTotal, 0);
  const hhDiscount = data?.happy_hour?.active ? Math.round(subtotal * data.happy_hour.percent) / 100 : 0;
  const taxable = Math.max(0, subtotal - hhDiscount);
  const gst = data?.cafe?.gst_enabled ? Math.round(taxable * data.cafe.gst_percent) / 100 : 0;
  const service = data?.cafe?.service_charge_enabled ? Math.round(taxable * data.cafe.service_charge_percent) / 100 : 0;
  const grand = Math.round((taxable + gst + service) * 100) / 100;
  const cartCount = cart.reduce((s, l) => s + l.qty, 0);

  const addToCart = (dish, opts) => {
    const key = JSON.stringify({ id: dish.id, size: opts.size || null, addons: (opts.addons || []).map(a => a.name).sort(), notes: opts.notes || '' });
    setCart(prev => {
      const idx = prev.findIndex(l => JSON.stringify({ id: l.dish_id, size: l.size || null, addons: (l.addons || []).map(a => a.name).sort(), notes: l.notes || '' }) === key);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: next[idx].qty + opts.qty };
        return next;
      }
      return [...prev, { dish_id: dish.id, qty: opts.qty, size: opts.size || null, addons: opts.addons || [], notes: opts.notes || '' }];
    });
    toast.success(`${dish.dish_name} → ${t('addToCart')}`);
    setDetailDish(null);
  };
  const changeQty = (i, delta) => setCart(prev => prev.map((l, j) => j === i ? { ...l, qty: l.qty + delta } : l).filter(l => l.qty > 0));
  const clearCart = () => setCart([]);

  const placeOrder = async () => {
    if (!cartLines.length) return;
    setPlacing(true);
    try {
      const res = await api.post('/public/orders', {
        token,
        type: orderType,
        notes: guest.notes || undefined,
        customer: { name: guest.name, phone: guest.phone },
        items: cart.map(l => ({ dish_id: l.dish_id, qty: l.qty, size: l.size, addons: l.addons, notes: l.notes })),
      });
      clearCart();
      setSheet('orders');
      setGuest({ name: '', phone: '', notes: '' });
      toast.success(`${t('orderPlaced')} ${res.order.order_number}`);
      load();
    } catch (e) { toast.error(e.message); }
    finally { setPlacing(false); }
  };

  const request = async (type) => {
    try {
      await api.post('/public/requests', { token, type });
      toast.success(type === 'waiter' ? t('waiterOnWay') : t('billOnWay'));
    } catch (e) { toast.error(e.message); }
  };

  /* ------------------------------ filtering ------------------------------ */
  const dishes = useMemo(() => {
    let list = data?.dishes || [];
    if (cat !== 'all') list = list.filter(d => String(d.category_id) === cat);
    if (vegOnly) list = list.filter(d => d.food_type === 'veg');
    if (q.trim()) {
      const s = q.toLowerCase();
      list = list.filter(d => d.dish_name.toLowerCase().includes(s) || (d.description || '').toLowerCase().includes(s));
    }
    return list;
  }, [data, cat, vegOnly, q]);

  const activeCount = liveOrders.filter(o => !['completed', 'cancelled'].includes(o.status)).length;

  if (loading) return (
    <div className="min-h-screen bg-cafe-50 pb-28">
      <div className="max-w-3xl mx-auto px-4 pt-6">
        <div className="skeleton-shimmer h-12 w-56 rounded-2xl mb-5" />
        <p className="text-cafe-600 text-sm font-medium mb-4">{t('loading')}</p>
        <DishSkeletonGrid count={4} />
      </div>
    </div>
  );
  if (error) {
    // Only a 404 means "this QR is wrong". Anything else (server/database
    // outage, quota, offline) is OUR problem, so don't tell the guest their
    // table code is invalid — say the menu is temporarily unavailable.
    const badQr = error.status === 404;
    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-cafe-50">
        <div className="text-center max-w-sm animate-fade-in">
          <div className="mx-auto h-16 w-16 rounded-2xl bg-red-100 text-red-500 flex items-center justify-center mb-4"><X size={30} /></div>
          <h1 className="font-display text-xl font-bold text-cafe-950">{badQr ? t('invalidQr') : t('menuUnavailable')}</h1>
          <p className="text-sm text-cafe-500 mt-2">{error.message}</p>
          <p className="text-xs text-cafe-400 mt-4">{badQr ? t('invalidMsg') : t('unavailableMsg')}</p>
          {!badQr && (
            <button onClick={() => { setError(null); setLoading(true); load(); }}
              className="mt-5 px-4 py-2 rounded-xl bg-cafe-800 text-white text-sm font-medium">
              {t('retry')}
            </button>
          )}
        </div>
      </div>
    );
  }

  const cafe = data.cafe;
  const table = data.table;

  return (
    <div className="min-h-screen bg-cafe-50 pb-28">
      {/* ---------- Header ---------- */}
      <header className="sticky top-0 z-40 bg-cafe-950 text-white shadow-lg">
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-gold text-cafe-950 flex items-center justify-center font-display font-bold overflow-hidden shrink-0">
            <img src={cafe.logo || '/logo.png'} alt="G.D. & Co. Cafe logo" className="h-full w-full object-cover" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-display font-bold leading-tight truncate">{cafe.name}</p>
            <p className="text-[11px] text-gold/90 truncate flex items-center gap-1">
              <MapPin size={10} /> {cafe.address || cafe.tagline || ''}
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-lg bg-white/15 text-[11px] font-bold shrink-0">
            {t('table')} {table.table_number}
          </span>
          {cafe.whatsapp_enabled && cafe.whatsapp_number && (
            <a href={`https://wa.me/${String(cafe.whatsapp_number).replace(/\D/g, '')}?text=${encodeURIComponent(`Hi ${cafe.name}! I'm at table ${table.table_number}.`)}`}
              target="_blank" rel="noreferrer" title="WhatsApp the cafe"
              className="p-2 rounded-lg hover:bg-white/10 text-emerald-400 shrink-0"><MessageCircle size={16} /></a>
          )}
          <button onClick={() => setLang(lang === 'en' ? 'hi' : 'en')} title="Language"
            className="p-2 rounded-lg hover:bg-white/10 text-white/80 shrink-0"><Languages size={16} /></button>
        </div>
        {data.happy_hour.active && (
          <div className="bg-gradient-to-r from-gold to-amber-500 text-cafe-950 text-center text-xs font-bold py-1.5 px-4">
            🕐 {t('happyHour')} · {data.happy_hour.percent}% {t('off')} · {data.happy_hour.start}–{data.happy_hour.end}
          </div>
        )}
      </header>

      {/* ---------- Search + chips ---------- */}
      <div className="max-w-3xl mx-auto px-4 pt-4">
        <div className="flex gap-2">
          <ExpandableSearch
            value={q}
            onChange={setQ}
            placeholder={t('search')}
            className="flex-1"
          />
          <button onClick={() => setVegOnly(v => !v)}
            className={cx('px-3.5 rounded-2xl border-2 text-xs font-bold flex items-center gap-1.5 transition shadow-sm',
              vegOnly ? 'border-emerald-500 bg-emerald-50 text-emerald-700' : 'border-cafe-200 bg-white text-cafe-500')}>
            <VegMark type="veg" size={13} /> {t('vegOnly')}
          </button>
        </div>

        <div className="flex gap-2 mt-3 overflow-x-auto btn-scroll pb-1">
          <Chip active={cat === 'all'} onClick={() => setCat('all')}>{t('all')}</Chip>
          {data.categories.map(c => (
            <Chip key={c.id} active={cat === String(c.id)} onClick={() => setCat(String(c.id))}>{c.name}</Chip>
          ))}
        </div>
      </div>

      {/* ---------- Dish grid ---------- */}
      <main className="max-w-3xl mx-auto px-4 mt-3">
        <div className="flex items-baseline justify-between mb-2">
          <h2 className="font-display font-bold text-cafe-950">
            {cat === 'all' ? t('menu') : data.categories.find(c => String(c.id) === cat)?.name}
          </h2>
          <span className="text-xs text-cafe-500">{dishes.length} {t('items')}</span>
        </div>

        {!dishes.length ? (
          <EmptyState icon={PackageOpen} title={t('emptyCat')} message={q ? `"${q}"` : ''} />
        ) : (
          <div className="grid sm:grid-cols-2 gap-3.5 pb-6">
            {dishes.map(d => (
              <Tilt key={d.id} max={4} className="h-full">
                <DishCard d={d} t={t} onOpen={() => setDetailDish(d)}
                  inCart={cart.filter(l => l.dish_id === d.id).reduce((s, l) => s + l.qty, 0)} />
              </Tilt>
            ))}
          </div>
        )}
      </main>

      {/* ---------- Floating action bar ---------- */}
      <div className="fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur border-t border-cafe-200 shadow-[0_-8px_30px_rgba(59,35,20,0.12)]">
        <div className="max-w-3xl mx-auto px-4 py-2.5 flex items-center gap-2">
          <button onClick={() => request('waiter')}
            className="flex flex-col items-center px-3 py-1.5 rounded-xl text-cafe-700 hover:bg-cafe-100 transition shrink-0">
            <BellRing size={17} /><span className="text-[10px] font-bold mt-0.5">{t('requestWaiter')}</span>
          </button>
          <button onClick={() => request('bill')}
            className="flex flex-col items-center px-3 py-1.5 rounded-xl text-cafe-700 hover:bg-cafe-100 transition shrink-0">
            <Receipt size={17} /><span className="text-[10px] font-bold mt-0.5">{t('requestBill')}</span>
          </button>
          <div className="flex-1" />
          <button onClick={() => setSheet('orders')}
            className="relative flex flex-col items-center px-3 py-1.5 rounded-xl text-cafe-700 hover:bg-cafe-100 transition shrink-0">
            <ChefHat size={17} /><span className="text-[10px] font-bold mt-0.5">{t('myOrders')}</span>
            {activeCount > 0 && <span className="absolute -top-0.5 right-1 h-4 min-w-4 px-1 rounded-full bg-sky-500 text-white text-[9px] font-bold flex items-center justify-center">{activeCount}</span>}
          </button>
          <button onClick={() => setSheet('cart')} disabled={!cartCount}
            className="flex items-center gap-2 pl-3 pr-4 py-2.5 rounded-2xl bg-cafe-800 text-white font-bold text-sm shadow-lg disabled:opacity-40 active:scale-95 transition whitespace-nowrap shrink-0">
            <span className="relative"><ShoppingBag size={18} />
              {cartCount > 0 && <span className="absolute -top-2 -right-2.5 h-4.5 min-w-[18px] px-1 rounded-full bg-gold text-cafe-950 text-[10px] font-bold flex items-center justify-center">{cartCount}</span>}
            </span>
            {cartCount ? inr(grand) : t('viewCart')}
          </button>
        </div>
      </div>

      {/* ---------- Item detail modal ---------- */}
      {detailDish && <DishModal dish={detailDish} t={t} onClose={() => setDetailDish(null)} onAdd={addToCart} happyHour={data.happy_hour} />}

      {/* ---------- Cart sheet ---------- */}
      {sheet === 'cart' && (
        <Sheet onClose={() => setSheet(null)} title={t('cart')}>
          {!cartLines.length ? (
            <EmptyState icon={ShoppingBag} title={t('emptyCart')} message="Tap + on any dish to get started" />
          ) : (
            <div className="space-y-4">
              <div className="space-y-2.5">
                {cartLines.map((l, i) => (
                  <div key={i} className="flex gap-3 bg-cafe-50 dark:bg-cafe-900/60 rounded-2xl p-3">
                    <div className="h-14 w-14 rounded-xl overflow-hidden bg-cafe-100 shrink-0">
                      {l.dish.dish_image && <img src={l.dish.dish_image} alt="" className="h-full w-full object-cover" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold flex items-center gap-1.5"><VegMark type={l.dish.food_type} size={11} />{l.dish.dish_name}</p>
                      {l.sizeName && <p className="text-[11px] text-cafe-500">{l.sizeName}</p>}
                      {!!l.addons?.length && <p className="text-[11px] text-cafe-500">+ {l.addons.map(a => a.name).join(', ')}</p>}
                      {l.notes && <p className="text-[11px] text-amber-600">📝 {l.notes}</p>}
                      <div className="flex items-center justify-between mt-1.5">
                        <div className="flex items-center gap-2 bg-white dark:bg-cafe-950 rounded-xl border border-cafe-200 dark:border-cafe-800">
                          <button onClick={() => changeQty(i, -1)} className="p-1.5 text-cafe-600 hover:text-red-500">{l.qty > 1 ? <Minus size={14} /> : <Trash2 size={14} className="text-red-500" />}</button>
                          <span className="text-sm font-bold w-5 text-center">{l.qty}</span>
                          <button onClick={() => changeQty(i, 1)} className="p-1.5 text-cafe-600 hover:text-emerald-600"><Plus size={14} /></button>
                        </div>
                        <span className="font-bold text-sm">{inr(l.lineTotal)}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* guest info */}
              <div className="grid grid-cols-2 gap-2.5">
                <input value={guest.name} onChange={e => setGuest(g => ({ ...g, name: e.target.value }))} placeholder={t('name')}
                  className="px-3.5 py-2.5 rounded-xl border border-cafe-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-gold/50" />
                <input value={guest.phone} onChange={e => setGuest(g => ({ ...g, phone: e.target.value }))} placeholder={t('phone')} inputMode="tel"
                  className="px-3.5 py-2.5 rounded-xl border border-cafe-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-gold/50" />
              </div>
              <div className="flex gap-2">
                {['dine_in', 'takeaway', 'delivery'].map(ty => (
                  <button key={ty} onClick={() => setOrderType(ty)}
                    className={cx('flex-1 py-2.5 rounded-xl border-2 text-xs font-bold transition',
                      orderType === ty ? 'border-gold bg-gold-soft/50 text-cafe-900' : 'border-cafe-200 bg-white text-cafe-500')}>
                    {t(ty === 'dine_in' ? 'dineIn' : ty === 'takeaway' ? 'takeaway' : 'delivery')}
                  </button>
                ))}
              </div>
              <input value={guest.notes} onChange={e => setGuest(g => ({ ...g, notes: e.target.value }))} placeholder={t('leaveNote')}
                className="w-full px-3.5 py-2.5 rounded-xl border border-cafe-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-gold/50" />

              {/* totals */}
              <div className="rounded-2xl bg-cafe-50 dark:bg-cafe-900/60 p-4 text-sm space-y-1.5">
                <Row l={t('subtotal')} v={inr(subtotal)} />
                {hhDiscount > 0 && <Row l={`${t('discount')} (happy hour ${data.happy_hour.percent}%)`} v={`-${inr(hhDiscount)}`} green />}
                {gst > 0 && <Row l={`GST @ ${cafe.gst_percent}%`} v={inr(gst)} />}
                {service > 0 && <Row l={t('service')} v={inr(service)} />}
                <div className="flex justify-between font-bold text-base pt-1.5 border-t border-cafe-200 dark:border-cafe-700">
                  <span>{t('total')}</span><span className="text-cafe-900 dark:text-gold">{inr(grand)}</span>
                </div>
              </div>

              <ProgressButton
                loading={placing}
                onClick={placeOrder}
                icon={Send}
                className="w-full py-4 rounded-2xl bg-cafe-800 text-white font-bold shadow-lg"
              >
                {placing ? t('ordering') : `${t('placeOrder')} · ${inr(grand)}`}
              </ProgressButton>
            </div>
          )}
        </Sheet>
      )}

      {/* ---------- Orders sheet ---------- */}
      {sheet === 'orders' && (
        <Sheet onClose={() => setSheet(null)} title={t('myOrders')}>
          {!liveOrders.length ? (
            <EmptyState icon={ChefHat} title={t('noOrders')} message="Your orders will appear here with live status" />
          ) : (
            <div className="space-y-3">
              {liveOrders.map(o => (
                <OrderCard key={o.id} o={o} t={t} lang={lang} onRate={() => setFeedbackFor(o)} />
              ))}
            </div>
          )}
        </Sheet>
      )}

      {/* ---------- Feedback ---------- */}
      {feedbackFor && <FeedbackModal order={feedbackFor} token={token} t={t} onClose={() => setFeedbackFor(null)} />}
    </div>
  );
}

/* ============================== Components ============================== */

const Chip = ({ active, onClick, children }) => (
  <button onClick={onClick}
    className={cx('px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition shadow-sm border',
      active ? 'bg-cafe-900 text-gold border-cafe-900' : 'bg-white text-cafe-600 border-cafe-200 hover:border-gold')}>
    {children}
  </button>
);

function DishCard({ d, t, onOpen, inCart }) {
  const [liked, setLiked] = useState(false);
  const soldOut = d.availability_status === 'sold_out';
  const tempOff = d.availability_status === 'temporarily_unavailable';
  const blocked = soldOut || tempOff;
  return (
    <div onClick={onOpen}
      className={cx('bg-white rounded-2xl overflow-hidden shadow-card border border-cafe-100 flex flex-col h-full cursor-pointer hover:shadow-pop hover:-translate-y-0.5 transition-all group', blocked && 'opacity-70')}>
      <div className="relative h-36 bg-cafe-100 overflow-hidden">
        {d.dish_image ? <img src={d.dish_image} alt={d.dish_name} loading="lazy" className="h-full w-full object-cover group-hover:scale-105 transition duration-500" />
          : <div className="h-full flex items-center justify-center text-4xl">🍽</div>}
        {d.offer_price && !blocked && (
          <span className="absolute top-2 left-2 px-2 py-1 rounded-lg bg-red-600 text-white text-[10px] font-bold shadow">
            {d.discount_price ? `${Math.round((1 - d.discount_price / d.price) * 100)}% OFF` : 'OFFER'}
          </span>
        )}
        {d.is_bestseller && !blocked && (
          <span className="absolute top-2 right-2 px-2 py-1 rounded-lg bg-gold text-cafe-950 text-[10px] font-bold shadow flex items-center gap-0.5">
            <Star size={9} className="fill-cafe-950" /> BESTSELLER
          </span>
        )}
        {blocked && (
          <div className="absolute inset-0 bg-white/70 dark:bg-black/60 flex flex-col items-center justify-center backdrop-blur-[1px]">
            <span className="px-3 py-1.5 rounded-full bg-red-600 text-white text-xs font-bold">{soldOut ? t('soldOut') : t('unavailable')}</span>
          </div>
        )}
      </div>
      <div className="p-3.5 flex flex-col flex-1">
        <div className="flex items-start justify-between gap-2">
          <p className="font-bold text-sm leading-snug flex items-center gap-1.5">
            <VegMark type={d.food_type} size={12} />{d.dish_name}
          </p>
          <div className="flex items-center gap-1 shrink-0">
            {d.rating && <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded flex items-center gap-0.5"><Star size={9} className="fill-emerald-700" />{d.rating}</span>}
            <LiquidHeart active={liked} onToggle={() => setLiked(v => !v)} size={18} />
          </div>
        </div>
        <p className="text-xs text-cafe-500 mt-1 line-clamp-2 leading-relaxed">{d.description}</p>
        <div className="flex items-center justify-between mt-2.5 pt-2 border-t border-cafe-50">
          <div className="flex items-baseline gap-1.5">
            <span className="font-display font-bold">{inr(d.final_price)}</span>
            {d.final_price < d.price && <span className="text-xs text-cafe-400 line-through">{inr(d.price)}</span>}
            <span className="text-[10px] text-cafe-400 flex items-center gap-0.5 ml-1"><Clock size={9} />{d.preparation_time}{t('min')}</span>
          </div>
          {blocked ? (
            <span className="text-[11px] font-bold text-red-500 px-2 py-1.5">{t('soldOut')}</span>
          ) : (
            <button onClick={e => { e.stopPropagation(); onOpen(); }}
              className="px-3.5 py-1.5 rounded-xl bg-cafe-800 text-white text-xs font-bold shadow active:scale-95 transition flex items-center gap-1">
              <Plus size={13} />{inCart ? inCart : t('add')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function DishModal({ dish, t, onClose, onAdd, happyHour }) {
  const [qty, setQty] = useState(1);
  const [size, setSize] = useState(dish.sizes?.[0]?.name || null);
  const [addons, setAddons] = useState([]);
  const [notes, setNotes] = useState('');
  const toggleAddon = (a) => setAddons(prev => prev.some(x => x.name === a.name) ? prev.filter(x => x.name !== a.name) : [...prev, a]);
  const sizeDelta = size ? Number(dish.sizes.find(s => s.name === size)?.price_delta) || 0 : 0;
  const addonTotal = addons.reduce((s, a) => s + Number(a.price), 0);
  const lineTotal = (dish.final_price + sizeDelta + addonTotal) * qty;

  return (
    <Modal open onClose={onClose} title="" size="md">
      <div className="-mx-5 -mt-4">
        <div className="relative h-52 bg-cafe-100">
          {dish.dish_image ? <img src={dish.dish_image} alt="" className="h-full w-full object-cover" /> : <div className="h-full flex items-center justify-center text-5xl">🍽</div>}
          <button onClick={onClose} className="absolute top-3 right-3 p-2 rounded-full bg-white/90 shadow text-cafe-700"><X size={17} /></button>
          {dish.offer_price && <span className="absolute bottom-3 left-3 px-2.5 py-1 rounded-lg bg-red-600 text-white text-xs font-bold">{happyHour?.active && !dish.discount_price ? `${happyHour.percent}% HAPPY HOUR OFF` : `${Math.round((1 - dish.discount_price / dish.price) * 100)}% OFF`}</span>}
        </div>
        <div className="px-5 py-4">
          <div className="flex items-start justify-between gap-3">
            <h3 className="font-display text-lg font-bold flex items-center gap-2"><VegMark type={dish.food_type} size={14} />{dish.dish_name}</h3>
            <div className="text-right shrink-0">
              <p className="font-display text-lg font-bold">{inr(dish.final_price)}</p>
              {dish.final_price < dish.price && <p className="text-xs text-cafe-400 line-through">{inr(dish.price)}</p>}
            </div>
          </div>
          <p className="text-sm text-cafe-500 mt-1.5 leading-relaxed">{dish.description}</p>
          <div className="flex gap-3 text-xs text-cafe-500 mt-2">
            <span className="flex items-center gap-1"><Clock size={11} />{dish.preparation_time} {t('min')}</span>
            {dish.calories && <span>{dish.calories} kcal</span>}
            {dish.spicy_level > 0 && <span>{'🌶'.repeat(dish.spicy_level)}</span>}
          </div>

          {!!dish.sizes?.length && (
            <div className="mt-4">
              <p className="text-xs font-bold uppercase tracking-wide text-cafe-500 mb-1.5">Portion size</p>
              <div className="flex gap-2 flex-wrap">
                {dish.sizes.map(s => (
                  <button key={s.name} onClick={() => setSize(s.name)}
                    className={cx('px-3.5 py-2 rounded-xl border-2 text-xs font-bold transition',
                      size === s.name ? 'border-gold bg-gold-soft/50 text-cafe-900' : 'border-cafe-200 text-cafe-600')}>
                    {s.name} {Number(s.price_delta) > 0 && <span className="text-emerald-600">+{inr(s.price_delta)}</span>}
                  </button>
                ))}
              </div>
            </div>
          )}

          {!!dish.addons?.length && (
            <div className="mt-4">
              <p className="text-xs font-bold uppercase tracking-wide text-cafe-500 mb-1.5">Add-ons</p>
              <div className="space-y-1.5">
                {dish.addons.map(a => (
                  <label key={a.name} className="flex items-center gap-2.5 p-2.5 rounded-xl border border-cafe-100 dark:border-cafe-900 cursor-pointer hover:bg-cafe-50">
                    <input type="checkbox" checked={addons.some(x => x.name === a.name)} onChange={() => toggleAddon(a)} className="rounded accent-cafe-800 w-4 h-4" />
                    <span className="text-sm flex-1">{a.name}</span>
                    <span className="text-sm font-bold text-emerald-700">+{inr(a.price)}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="mt-4">
            <p className="text-xs font-bold uppercase tracking-wide text-cafe-500 mb-1.5">{t('qty')}</p>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-3 bg-cafe-50 dark:bg-cafe-900 rounded-2xl border border-cafe-200 dark:border-cafe-800 px-3 py-1.5">
                <button onClick={() => setQty(q => Math.max(1, q - 1))} className="p-1 text-cafe-600 hover:text-red-500"><Minus size={16} /></button>
                <span className="font-bold w-6 text-center">{qty}</span>
                <button onClick={() => setQty(q => Math.min(30, q + 1))} className="p-1 text-cafe-600 hover:text-emerald-600"><Plus size={16} /></button>
              </div>
              <input value={notes} onChange={e => setNotes(e.target.value)} placeholder={t('cookingNote')}
                className="flex-1 px-3.5 py-2.5 rounded-2xl border border-cafe-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-gold/50" />
            </div>
          </div>

          <button onClick={() => onAdd(dish, { qty, size, addons, notes })}
            className="w-full mt-5 py-3.5 rounded-2xl bg-cafe-800 text-white font-bold shadow-lg active:scale-[0.98] transition flex items-center justify-center gap-2">
            <ShoppingBag size={17} /> {t('addToCart')} · {inr(lineTotal)}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function Sheet({ onClose, title, children }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/50 animate-fade-in" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="absolute bottom-0 inset-x-0 max-h-[88vh] bg-white dark:bg-cafe-950 rounded-t-3xl shadow-pop flex flex-col animate-slide-up">
        <div className="flex items-center justify-between px-5 py-4 border-b border-cafe-100 dark:border-cafe-900 shrink-0">
          <h3 className="font-display text-lg font-bold">{title}</h3>
          <button onClick={onClose} className="p-2 rounded-full hover:bg-cafe-100 dark:hover:bg-cafe-900"><X size={18} /></button>
        </div>
        <div className="overflow-y-auto px-5 py-4 flex-1">{children}</div>
      </div>
    </div>
  );
}

function OrderCard({ o, t, lang, onRate }) {
  const flowIdx = STATUS_FLOW.indexOf(o.status);
  const cancelled = o.status === 'cancelled';
  return (
    <div className="rounded-2xl border border-cafe-100 dark:border-cafe-900 overflow-hidden bg-white dark:bg-cafe-900/40">
      <div className="flex items-center justify-between px-4 py-3 bg-cafe-50 dark:bg-cafe-900/60">
        <div>
          <p className="font-bold text-sm">{o.order_number}</p>
          <p className="text-[11px] text-cafe-500">{t('placedAt')} {new Date(o.created_at.replace(' ', 'T') + 'Z').toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</p>
        </div>
        <span className={cx('px-2.5 py-1 rounded-full text-[11px] font-bold',
          cancelled ? 'bg-red-100 text-red-700' :
          o.status === 'ready' ? 'bg-emerald-100 text-emerald-700 animate-pulse' :
          o.status === 'completed' ? 'bg-cafe-200 text-cafe-700' : 'bg-sky-100 text-sky-700')}>
          {STATUS_LABEL[o.status]?.[lang] || o.status}
        </span>
      </div>

      {/* status timeline */}
      {!cancelled && (
        <div className="px-4 pt-3">
          <div className="flex items-center">
            {STATUS_FLOW.map((s, i) => (
              <React.Fragment key={s}>
                <div className="flex flex-col items-center relative" style={{ flex: 1 }}>
                  <span className={cx('h-5 w-5 rounded-full flex items-center justify-center text-[9px] border-2 bg-white',
                    i < flowIdx ? 'border-emerald-500 bg-emerald-500 text-white' :
                    i === flowIdx ? 'border-gold bg-gold text-cafe-950 animate-pulse' : 'border-cafe-200')}>
                    {i < flowIdx ? '✓' : i === flowIdx ? '●' : ''}
                  </span>
                  {i < STATUS_FLOW.length - 1 && <span className={cx('absolute top-2.5 left-1/2 h-0.5 w-full', i < flowIdx ? 'bg-emerald-500' : 'bg-cafe-200')} />}
                </div>
              </React.Fragment>
            ))}
          </div>
          <div className="flex justify-between mt-1">
            {['new', 'preparing', 'ready', 'served', 'completed'].map(s => (
              <span key={s} className="text-[9px] text-cafe-500 flex-1 text-center">{STATUS_LABEL[s][lang]}</span>
            ))}
          </div>
        </div>
      )}
      {cancelled && o.cancelled_reason && <p className="px-4 py-2 text-xs text-red-600 bg-red-50 dark:bg-red-900/20">✕ {o.cancelled_reason}</p>}

      <div className="px-4 py-3 space-y-1">
        {o.items.map(it => (
          <div key={it.id} className="flex items-center gap-2 text-sm">
            <span className="font-bold text-cafe-500 text-xs w-6">{it.qty}×</span>
            <VegMark type={it.food_type} size={10} />
            <span className="flex-1 truncate">{it.dish_name}</span>
            <span className="text-xs font-medium">{inr(it.total)}</span>
          </div>
        ))}
        <div className="flex justify-between pt-2 mt-1 border-t border-cafe-100 dark:border-cafe-800 text-sm font-bold">
          <span>{t('total')}</span><span>{inr(o.total)}</span>
        </div>
        {o.status === 'completed' && (
          <button onClick={onRate} className="w-full mt-2 py-2 rounded-xl border-2 border-gold text-xs font-bold text-cafe-900 hover:bg-gold-soft transition flex items-center justify-center gap-1.5">
            <Star size={13} className="text-gold fill-gold" /> {t('rateOrder')}
          </button>
        )}
      </div>
    </div>
  );
}

function FeedbackModal({ order, token, t, onClose }) {
  const toast = useToast();
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api.post('/public/feedback', { token, order_id: order.id, rating, comment });
      toast.success(t('thanks')); onClose();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={t('rateOrder')} size="sm"
      footer={<><ButtonGhost onClick={onClose} /><button onClick={submit} disabled={busy} className="px-4 py-2.5 rounded-xl bg-cafe-800 text-white text-sm font-bold">{t('send')}</button></>}>
      <div className="text-center py-2">
        <p className="text-sm text-cafe-500 mb-4">{order.order_number}</p>
        <div className="flex justify-center gap-2 mb-4">
          {[1, 2, 3, 4, 5].map(n => (
            <button key={n} onClick={() => setRating(n)} className="transition transform hover:scale-110">
              <Star size={36} className={n <= rating ? 'text-gold fill-gold' : 'text-cafe-300'} />
            </button>
          ))}
        </div>
        <textarea value={comment} onChange={e => setComment(e.target.value)} rows={3} placeholder="What did you love (or not)?"
          className="w-full px-3.5 py-2.5 rounded-xl border border-cafe-200 text-sm focus:outline-none focus:ring-2 focus:ring-gold/50" />
      </div>
    </Modal>
  );
}
const ButtonGhost = ({ onClick }) => <button onClick={onClick} className="px-4 py-2.5 rounded-xl border border-cafe-200 text-sm font-medium">Skip</button>;
const Row = ({ l, v, green }) => <div className="flex justify-between"><span className="text-cafe-500">{l}</span><span className={cx('font-medium', green && 'text-emerald-600')}>{v}</span></div>;
