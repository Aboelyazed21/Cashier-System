'use strict';
/* The barcode on the receipt: Code 128B of the invoice number, drawn into the same bitmap the printer
   gets. These tests pin the symbol table and the encoding, so a typo in either cannot ship a barcode
   that looks right and does not scan. Run with `npm test`. */
const test = require('node:test');
const assert = require('node:assert');
const RI = require('../renderer/receipt-image.js');

test('the Code 128 table has 107 unique patterns with the right module counts', () => {
  assert.strictEqual(RI.C128.length, 107);
  assert.strictEqual(new Set(RI.C128).size, 107, 'no two symbols share a pattern');
  RI.C128.forEach((pat, i) => {
    const sum = [...pat].reduce((a, d) => a + Number(d), 0);
    assert.strictEqual(sum, i === 106 ? 13 : 11, 'symbol ' + i + ' adds up to ' + (i === 106 ? 13 : 11) + ' modules');
    assert.strictEqual(pat.length, i === 106 ? 7 : 6, 'symbol ' + i + ' has the right number of elements');
  });
});

test('an invoice number encodes as start B, its characters, the checksum and stop', () => {
  const e = RI.code128b('INV-00171');
  assert.deepStrictEqual(e.values, [104, 41, 46, 54, 13, 16, 16, 17, 23, 17, 53, 106]);
  // 9 characters: start + 9 + checksum = 11 symbols of 11 modules, plus the 13-module stop
  assert.strictEqual(e.modules, 11 * 11 + 13);
  assert.strictEqual(e.bits.length, e.modules);
  assert.ok(e.bits.startsWith('1') && e.bits.endsWith('1'), 'it starts and ends with a bar');
});

test('the checksum is the modulo 103 the standard asks for', () => {
  for (const value of ['INV-00001', 'INV-00171', 'PAY-0001', 'INV-99999']) {
    const e = RI.code128b(value);
    const body = e.values.slice(0, -2);
    const checksum = e.values[e.values.length - 2];
    const sum = body.reduce((acc, v, i) => acc + v * (i === 0 ? 1 : i), 0);
    assert.strictEqual(checksum, sum % 103, value + ' checksum');
  }
});

test('a character Code 128B cannot carry is refused instead of drawn wrong', () => {
  assert.throws(() => RI.code128b('فاتورة'), /cannot encode/);
  assert.throws(() => RI.code128b('INV\u0000'), /cannot encode/);
});

test('both receipt models carry the number for the barcode', () => {
  const sale = RI.buildReceiptModel({ number: 'INV-00171', lines: [], created_at: '2026-12-15T09:44:00Z' }, {}, null);
  assert.strictEqual(sale.barcode.value, 'INV-00171');
  const collect = RI.buildCollectModel({ number: 'PAY-0001', amount_cents: 5000, created_at: '2026-12-15T09:44:00Z' }, 0, {}, null);
  assert.strictEqual(collect.barcode.value, 'PAY-0001');
});
