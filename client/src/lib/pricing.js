/**
 * Shared customer cart pricing.
 *
 * This mirrors `POST /api/public/orders` (server/src/routes/public.js) step for
 * step so the cart sheet and the customise preview always quote exactly what
 * the server will charge — the server is the source of truth.
 *
 * Historical bug: the cart built its line units from `dish.final_price`, which
 * the menu endpoint already discounts during happy hour, and then subtracted
 * the happy-hour percent again — charging the discount twice. The unit is
 * therefore ALWAYS built from the pre-happy-hour `dish.price` /
 * `dish.discount_price`, and the happy-hour percent is applied exactly once,
 * at the cart level.
 */

/** Round money to 2 decimals — identical to `money()` in server/src/util.js. */
export const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * Pre-happy-hour base price of a dish: the discount price when it is a real
 * discount (positive and below the list price), otherwise the list price.
 */
export const basePrice = (dish) => (
  dish
  && dish.discount_price != null
  && Number(dish.discount_price) > 0
  && Number(dish.discount_price) < Number(dish.price)
) ? Number(dish.discount_price) : Number(dish?.price);

/**
 * Price one cart line exactly like the server resolves it:
 *   unit = money(base + size delta)          (size/add-on names matched
 *   lineTotal = money((unit + addons) * qty)  against the menu, never trusted
 *                                             from the cart)
 * Add-ons the menu no longer sells and sizes that no longer exist are dropped,
 * and add-on prices always come from the menu, so a stale cart still totals
 * the same as the order the server creates.
 */
export function lineTotals(dish, line = {}) {
  const qty = Math.max(1, Math.min(50, Number(line.qty) || 1));
  const menuAddons = Array.isArray(dish?.addons) ? dish.addons.filter((x) => x && x.name) : [];

  let addonTotal = 0;
  const addons = [];
  for (const a of Array.isArray(line.addons) ? line.addons : []) {
    const name = typeof a === 'string' ? a : a && a.name;
    if (!name) continue;
    const known = menuAddons.find((x) => String(x.name) === String(name));
    if (!known) continue;
    const price = Math.max(0, money(Number(known.price) || 0));
    addons.push({ name: known.name, price });
    addonTotal = money(addonTotal + price);
  }

  let size = line.size ? String(line.size) : null;
  let sizeDelta = 0;
  if (size) {
    const known = (Array.isArray(dish?.sizes) ? dish.sizes : []).find((s) => s && s.name === size);
    if (known) sizeDelta = Number(known.price_delta) || 0;
    else size = null;
  }

  const unit = money(basePrice(dish) + sizeDelta);
  const lineTotal = money((unit + money(addonTotal)) * qty);
  return { qty, unit, addonTotal, addons, size, lineTotal };
}

/**
 * Total a cart the way POST /api/public/orders does:
 *   discount  = happy-hour percent applied ONCE to the whole subtotal
 *   gst       = percent of the discounted subtotal, when enabled
 *   service   = percent of the discounted subtotal, when enabled
 *   total     = taxable + gst + service
 *
 * `data` is the GET /api/public/menu/:token payload: `happy_hour` and `cafe`.
 */
export function cartTotals(lines, data = {}) {
  const resolved = (lines || [])
    .filter((l) => l && l.dish)
    .map((l) => lineTotals(l.dish, l));

  const subtotal = resolved.reduce((s, l) => money(s + l.lineTotal), 0);
  const hhPercent = data.happy_hour?.active ? Number(data.happy_hour.percent) || 0 : 0;
  const discount = hhPercent > 0 ? money(subtotal * hhPercent / 100) : 0;
  const taxable = money(subtotal - discount);
  const gst = data.cafe?.gst_enabled ? money(taxable * Number(data.cafe.gst_percent) / 100) : 0;
  const service = data.cafe?.service_charge_enabled ? money(taxable * Number(data.cafe.service_charge_percent) / 100) : 0;
  const total = money(taxable + gst + service);

  return { lines: resolved, subtotal, hhPercent, discount, taxable, gst, service, total };
}
