import { describe, it, expect } from 'vitest';

import { money, basePrice, lineTotals, cartTotals } from '../lib/pricing';

// Fixtures shaped like the GET /api/public/menu/:token payload (serializeDish).
const latte = {
  id: 1,
  dish_name: 'Latte',
  price: 100,
  discount_price: null,
  // final_price is what the menu shows during happy hour — pricing must ignore it.
  final_price: 90,
  addons: [{ name: 'Extra Shot', price: 20 }, { name: 'Soy Milk', price: 30 }],
  sizes: [{ name: 'Regular', price_delta: 0 }, { name: 'Large', price_delta: 40 }],
};
const chai = { id: 2, dish_name: 'Chai', price: 45, discount_price: 35, final_price: 29.75, addons: [], sizes: [] };
const odd = { id: 3, dish_name: 'Odd Brew', price: 99.99, discount_price: null, final_price: 99.99, addons: [{ name: 'Cream', price: 4.55 }], sizes: [{ name: 'Jumbo', price_delta: 33.33 }] };

describe('pricing.money', () => {
  it('rounds to two decimals like the server', () => {
    expect(money(2)).toBe(2);
    expect(money(14.9985)).toBe(15);
    expect(money(2.12475)).toBe(2.12);
    expect(money(0.1 + 0.2)).toBe(0.3);
  });
});

describe('pricing.basePrice', () => {
  it('uses the pre-happy-hour list price when there is no dish discount', () => {
    expect(basePrice(latte)).toBe(100);
  });

  it('uses a genuine discount price as the base', () => {
    expect(basePrice(chai)).toBe(35);
  });

  it('ignores fake discounts (zero, negative, or not below the list price)', () => {
    expect(basePrice({ price: 100, discount_price: 0 })).toBe(100);
    expect(basePrice({ price: 100, discount_price: -5 })).toBe(100);
    expect(basePrice({ price: 100, discount_price: 100 })).toBe(100);
    expect(basePrice({ price: 100, discount_price: 120 })).toBe(100);
  });
});

describe('pricing.lineTotals', () => {
  it('prices size deltas and add-ons on the pre-happy-hour base', () => {
    const line = lineTotals(latte, { qty: 2, size: 'Large', addons: [{ name: 'Extra Shot', price: 20 }] });
    expect(line.unit).toBe(140); // 100 + 40, NOT the happy-hour final_price 90
    expect(line.addonTotal).toBe(20);
    expect(line.lineTotal).toBe(320);
    expect(line.size).toBe('Large');
  });

  it('takes add-on prices from the menu, never from the cart', () => {
    const line = lineTotals(latte, { qty: 1, addons: [{ name: 'Extra Shot', price: 1 }] });
    expect(line.addonTotal).toBe(20);
  });

  it('drops add-ons and sizes the menu no longer sells', () => {
    const line = lineTotals(latte, { qty: 1, size: 'Mega', addons: [{ name: 'Ghost Shot' }, { name: 'Extra Shot' }] });
    expect(line.size).toBeNull();
    expect(line.addonTotal).toBe(20);
    expect(line.lineTotal).toBe(120);
  });

  it('clamps the quantity like the server does', () => {
    expect(lineTotals(latte, { qty: 99 }).qty).toBe(50);
    expect(lineTotals(latte, { qty: 0 }).qty).toBe(1);
  });
});

describe('pricing.cartTotals', () => {
  const cafeNoTax = { gst_enabled: false, gst_percent: 5, service_charge_enabled: false, service_charge_percent: 5 };

  it('applies the happy-hour discount exactly once (the double-discount regression)', () => {
    // The buggy cart unit was dish.final_price (90, already discounted) and
    // then subtracted 10% again → 162. Correct math: 200 subtotal, one 10% cut.
    const data = { happy_hour: { active: true, percent: 10 }, cafe: cafeNoTax };
    const totals = cartTotals([{ dish: latte, qty: 2 }], data);
    expect(totals.subtotal).toBe(200);
    expect(totals.discount).toBe(20);
    expect(totals.total).toBe(180);
  });

  it('discounts the already-reduced dish-discount price once, not twice', () => {
    // Chai sells at 35 (dish discount). Happy hour 20% cuts that 35 → 28 ONCE.
    const data = { happy_hour: { active: true, percent: 20 }, cafe: cafeNoTax };
    const totals = cartTotals([{ dish: chai, qty: 2 }], data);
    expect(totals.subtotal).toBe(70);
    expect(totals.discount).toBe(14);
    expect(totals.total).toBe(56);
  });

  it('adds GST and service charge on the discounted subtotal, like the server', () => {
    const data = { happy_hour: { active: true, percent: 10 }, cafe: { gst_enabled: true, gst_percent: 5, service_charge_enabled: true, service_charge_percent: 5 } };
    const totals = cartTotals([{ dish: latte, qty: 2 }], data);
    expect(totals.subtotal).toBe(200);
    expect(totals.discount).toBe(20);
    expect(totals.taxable).toBe(180);
    expect(totals.gst).toBe(9);
    expect(totals.service).toBe(9);
    expect(totals.total).toBe(198);
  });

  it('rounds every intermediate like money()', () => {
    const data = { happy_hour: { active: true, percent: 15 }, cafe: { gst_enabled: true, gst_percent: 2.5, service_charge_enabled: true, service_charge_percent: 5 } };
    const totals = cartTotals([{ dish: odd, qty: 1 }], data);
    expect(totals.subtotal).toBe(99.99);
    expect(totals.discount).toBe(15);
    expect(totals.taxable).toBe(84.99);
    expect(totals.gst).toBe(2.12);
    expect(totals.service).toBe(4.25);
    expect(totals.total).toBe(91.36);
  });

  it('charges nothing extra when happy hour and taxes are off', () => {
    const totals = cartTotals([{ dish: latte, qty: 2, size: 'Large', addons: [{ name: 'Extra Shot' }] }], { cafe: cafeNoTax });
    expect(totals.discount).toBe(0);
    expect(totals.gst).toBe(0);
    expect(totals.service).toBe(0);
    expect(totals.total).toBe(320);
  });
});

describe('customise preview parity', () => {
  it('the DishModal preview equals what the cart and the server will charge', () => {
    const data = { happy_hour: { active: true, percent: 10 }, cafe: { gst_enabled: true, gst_percent: 5, service_charge_enabled: false, service_charge_percent: 5 } };

    // What DishModal shows for a Large Latte with an extra shot, qty 2…
    const preview = lineTotals(latte, { qty: 2, size: 'Large', addons: [{ name: 'Extra Shot', price: 20 }] });

    // …is what the same line totals in the cart…
    const inCart = lineTotals(latte, { qty: 2, size: 'Large', addons: [{ name: 'Extra Shot' }] });
    expect(preview.lineTotal).toBe(inCart.lineTotal);

    // …and what the cart grand total will be once it is added.
    const totals = cartTotals([{ dish: latte, qty: 2, size: 'Large', addons: [{ name: 'Extra Shot' }] }], data);
    expect(preview.lineTotal).toBe(totals.lines[0].lineTotal);
    expect(totals.subtotal).toBe(preview.lineTotal);
  });
});
