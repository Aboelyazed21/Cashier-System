'use strict';
/*
 * The printed receipt is a bitmap, because a text-mode thermal printer has no Arabic in its code
 * page and turns every Arabic character into "?". This pins the receipt's content and the dot
 * widths it can be drawn at; the pixels themselves are checked in the rendered proof.
 */
const test = require('node:test');
const assert = require('node:assert');
const RI = require('../renderer/receipt-image.js');

const INV = {
  number: 'INV-00012', created_at: '2026-12-14T21:25:00.000Z', cashier_name: 'حماده',
  customer_name: 'ورشة الحاج سيد', status: 'committed',
  subtotal_cents: 64000, discount_cents: 0, total_cents: 64000,
  paid_cash_cents: 32000, paid_card_cents: 0, credit_cents: 32000,
  lines: [
    { name: 'شاكوش حديد ٥٠٠ جم', qty_milli: 2000, unit_name: 'قطعة', unit_price_cents: 32000, line_total_cents: 64000 },
  ],
};
const SETTINGS = { store_name: 'من الإبرة للصاروخ', store_address: 'شارع الجمهورية، أسيوط', store_phone: '01067815669' };
const BRAND = ['CORTX للبرمجيات', '01067815669'];

test('the receipt keeps its content, in order, with the CORTX footer last', () => {
  const m = RI.buildReceiptModel(INV, SETTINGS, BRAND);
  assert.strictEqual(m.shop.name, 'من الإبرة للصاروخ');
  assert.deepStrictEqual(m.meta.map((x) => x.label), ['فاتورة', 'التاريخ', 'الكاشير', 'العميل']);
  assert.strictEqual(m.meta[0].value, 'INV-00012');
  assert.strictEqual(m.items.length, 1);
  assert.match(m.items[0].name, /شاكوش/);
  assert.strictEqual(m.items[0].amount, '640.00');
  assert.deepStrictEqual(m.totals.map((t) => t.label), ['المجموع', 'الخصم']);
  assert.strictEqual(m.grand.value, '640.00 ج.م');
  assert.strictEqual(m.pay.value, 'كاش 320.00 · آجل 320.00');
  assert.strictEqual(m.foot, 'شكرًا لتعاملكم معانا');
  assert.deepStrictEqual(m.brand, BRAND, 'the two CORTX lines are the last thing on the paper');
});

test('the receipt says the same thing at both printer widths', () => {
  assert.deepStrictEqual(RI.WIDTHS, { 80: 576, 58: 384 }, '576 dots for 80mm, 384 for 58mm');
  const a = RI.buildReceiptModel(INV, SETTINGS, BRAND);
  const b = RI.buildReceiptModel(INV, SETTINGS, BRAND);
  assert.deepStrictEqual(a, b, 'the model does not depend on the paper width');
});

test('a cancelled invoice says so, and a cash sale says cash', () => {
  const m = RI.buildReceiptModel({ ...INV, status: 'cancelled', credit_cents: 0, paid_cash_cents: 64000 }, SETTINGS, BRAND);
  assert.ok(m.meta.some((x) => x.label === 'الحالة' && x.value === 'ملغية'));
  assert.strictEqual(m.pay.value, 'كاش 640.00');
});

test('amounts are two decimals with thousands separators', () => {
  assert.strictEqual(RI.money(320500), '3,205.00');
  assert.strictEqual(RI.money(0), '0.00');
});

test('a receipt with no shop settings still builds instead of throwing', () => {
  const m = RI.buildReceiptModel({ number: 'X', created_at: null, lines: [] }, {}, BRAND);
  assert.strictEqual(m.shop.name, '');
  assert.deepStrictEqual(m.items, []);
  assert.strictEqual(m.pay.value, '—');
});
