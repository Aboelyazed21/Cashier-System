'use strict';
/*
 * FR-006 — importing a purchase invoice from a spreadsheet: the template, the per-row rules,
 * the rejected list, and the fact that the import writes through the same purchase path as the
 * manual form (stock, weighted average, supplier balance, no duplicate on a confirm-twice).
 * Run with `npm test`.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const dbModule = require('../src/db');
const svc = require('../src/services');
const excel = require('../src/excel');

const USER = { id: 1, name: 'test manager', role: 'admin' };

function freshDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-xlsx-'));
  const db = dbModule.open(path.join(dir, 'pos.db'));
  t.after(() => { try { db.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  return { db, dir };
}

function book(rows) {
  const ws = XLSX.utils.json_to_sheet(rows, { header: excel.PURCHASE_COLUMNS });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'بنود الفاتورة');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function supplier(db) {
  const r = svc.saveSupplier(db, { name: 'نوبال للعدد', phone: '01012345678', address: 'القاهرة' }, USER);
  assert.strictEqual(r.ok, true, r.error);
  return r.id;
}

test('the template is written to disk and reads back as a valid one-row file', (t) => {
  const { db, dir } = freshDb(t);
  const made = excel.writeTemplate(path.join(dir, 'templates'));
  assert.strictEqual(made.ok, true);
  assert.ok(fs.existsSync(made.path), 'the template file exists at the reported path');
  assert.strictEqual(made.name, excel.TEMPLATE_NAME);
  assert.deepStrictEqual(made.columns, excel.PURCHASE_COLUMNS);

  const parsed = excel.parsePurchaseFile(db, fs.readFileSync(made.path).toString('base64'));
  assert.strictEqual(parsed.ok, true, parsed.error);
  assert.strictEqual(parsed.valid_count, 1, 'the example row in the template is valid');
  assert.strictEqual(parsed.rejected_count, 0);
  assert.strictEqual(parsed.valid[0].sku, 'SKU-1001');
  assert.strictEqual(parsed.valid[0].qty, 10);
  assert.strictEqual(parsed.valid[0].unit_cost_cents, 21050);
  assert.strictEqual(parsed.valid[0].line_total_cents, 210500);
  assert.strictEqual(parsed.total_cents, 210500);
});

test('a file with one valid row imports through the normal purchase path', (t) => {
  const { db } = freshDb(t);
  const sup = supplier(db);
  const p = svc.getProduct(db, 1);
  const stockBefore = p.stock_milli;
  const costBefore = p.cost_cents;

  const parsed = excel.parsePurchaseFile(db, book([{ 'كود الصنف': p.sku, 'الباركود': '', 'الكمية': 4, 'سعر الشراء': 12.5 }]).toString('base64'));
  assert.strictEqual(parsed.ok, true, parsed.error);
  assert.strictEqual(parsed.valid_count, 1);

  const saved = svc.commitPurchase(db, {
    supplier_id: sup,
    items: parsed.valid.map((v) => ({ product_id: v.product_id, qty_milli: v.qty_milli, unit_cost_cents: v.unit_cost_cents })),
    pay_method: 'credit',
  }, USER);
  assert.strictEqual(saved.ok, true, saved.error);
  assert.strictEqual(saved.purchase.subtotal_cents, 5000);
  assert.strictEqual(svc.getProduct(db, 1).stock_milli, stockBefore + 4000);
  const expectedCost = Math.round((Math.max(0, stockBefore) * costBefore + 4000 * 1250) / (Math.max(0, stockBefore) + 4000));
  assert.strictEqual(svc.getProduct(db, 1).cost_cents, expectedCost, 'weighted average cost after the import');
  assert.strictEqual(db.prepare('SELECT balance_cents FROM suppliers WHERE id=?').get(sup).balance_cents, 5000);
  const list = svc.listPurchases(db);
  assert.strictEqual(list[0].id, saved.purchase.id, 'the imported invoice is in the purchases list');
  assert.strictEqual(list[0].lines ? list[0].lines.length : 1, 1);
});

test('a mixed file reports every bad row with its row number and reason', (t) => {
  const { db } = freshDb(t);
  const p = svc.getProduct(db, 1);
  const buffer = book([
    { 'كود الصنف': p.sku, 'الباركود': '', 'الكمية': 2, 'سعر الشراء': 10 },        // row 2 valid
    { 'كود الصنف': 'NOPE-999', 'الباركود': '', 'الكمية': 1, 'سعر الشراء': 10 },     // row 3 unknown sku
    { 'كود الصنف': p.sku, 'الباركود': '', 'الكمية': 0, 'سعر الشراء': 10 },          // row 4 zero qty
    { 'كود الصنف': p.sku, 'الباركود': '', 'الكمية': 1, 'سعر الشراء': -5 },          // row 5 negative price
    { 'كود الصنف': p.sku, 'الباركود': '', 'الكمية': 'كلمة', 'سعر الشراء': 10 },      // row 6 text qty
  ]);
  const parsed = excel.parsePurchaseFile(db, buffer.toString('base64'));
  assert.strictEqual(parsed.ok, true, parsed.error);
  assert.strictEqual(parsed.valid_count, 1);
  assert.strictEqual(parsed.rejected_count, 4);
  assert.deepStrictEqual(parsed.rejected.map((r) => r.row), [3, 4, 5, 6]);
  assert.match(parsed.rejected[0].reason, /مفيش صنف/);
  assert.match(parsed.rejected[1].reason, /الكمية/);
  assert.match(parsed.rejected[2].reason, /سعر الشراء/);
  assert.match(parsed.rejected[3].reason, /الكمية/);
  assert.strictEqual(parsed.total_cents, 2000, 'the total only counts the valid rows');
});

test('the barcode is used when the SKU column is empty, and a product is never created', (t) => {
  const { db } = freshDb(t);
  const p = svc.getProduct(db, 1);
  const before = db.prepare('SELECT COUNT(*) n FROM products').get().n;
  const parsed = excel.parsePurchaseFile(db, book([
    { 'كود الصنف': '', 'الباركود': p.barcode, 'الكمية': 1, 'سعر الشراء': 9 },
    { 'كود الصنف': '', 'الباركود': '0000000000000', 'الكمية': 1, 'سعر الشراء': 9 },
  ]).toString('base64'));
  assert.strictEqual(parsed.valid_count, 1);
  assert.strictEqual(parsed.valid[0].product_id, p.id);
  assert.strictEqual(parsed.rejected_count, 1);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM products').get().n, before, 'no product was invented');
});

test('a file where every row is invalid saves nothing', (t) => {
  const { db } = freshDb(t);
  const purchasesBefore = db.prepare('SELECT COUNT(*) n FROM purchases').get().n;
  const parsed = excel.parsePurchaseFile(db, book([
    { 'كود الصنف': 'X-1', 'الباركود': '', 'الكمية': 1, 'سعر الشراء': 5 },
    { 'كود الصنف': 'X-2', 'الباركود': '', 'الكمية': -1, 'سعر الشراء': 5 },
  ]).toString('base64'));
  assert.strictEqual(parsed.valid_count, 0);
  assert.strictEqual(parsed.rejected_count, 2);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM purchases').get().n, purchasesBefore);
});

test('confirming the same import twice creates one invoice', (t) => {
  const { db } = freshDb(t);
  const sup = supplier(db);
  const p = svc.getProduct(db, 1);
  const parsed = excel.parsePurchaseFile(db, book([{ 'كود الصنف': p.sku, 'الباركود': '', 'الكمية': 3, 'سعر الشراء': 7 }]).toString('base64'));
  const payload = {
    supplier_id: sup,
    items: parsed.valid.map((v) => ({ product_id: v.product_id, qty_milli: v.qty_milli, unit_cost_cents: v.unit_cost_cents })),
    pay_method: 'credit',
    client_token: 'pur-imp-test-1',
  };
  const first = svc.commitPurchase(db, payload, USER);
  const second = svc.commitPurchase(db, payload, USER);
  assert.strictEqual(first.ok, true, first.error);
  assert.strictEqual(second.duplicate, true);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM purchases').get().n, 1);
});

test('a broken file is refused with a clear message instead of throwing', (t) => {
  const { db } = freshDb(t);
  const notExcel = excel.parsePurchaseFile(db, Buffer.from('hello').toString('base64'));
  assert.strictEqual(notExcel.ok, false);
  assert.ok(notExcel.error.length > 0);
  const empty = excel.parsePurchaseFile(db, '');
  assert.strictEqual(empty.ok, false);
  assert.match(empty.error, /اختار ملف/);
});
