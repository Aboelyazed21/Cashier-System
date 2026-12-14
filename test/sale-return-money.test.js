'use strict';
/*
 * Money paths of the sales return, reviewed after the web branch's returns flow landed:
 * a return must never record money that nobody pays, and a refund on the account must never push the
 * customer's balance below zero.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbModule = require('../src/db');
const svc = require('../src/services');

const USER = { id: 1, name: 'test manager', role: 'admin' };

function freshDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-return-'));
  const db = dbModule.open(path.join(dir, 'pos.db'));
  t.after(() => { try { db.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}
function stockedProduct(db) {
  const p = svc.listProducts(db, {}).find((x) => x.stock_milli >= 2000 && x.is_active);
  assert.ok(p, 'seed data should contain an active product with stock');
  return p;
}
function cashSale(db, qty) {
  const p = stockedProduct(db);
  const r = svc.commitInvoice(db, { items: [{ product_id: p.id, qty_milli: qty }], payment: { method: 'cash' } }, USER);
  assert.strictEqual(r.ok, true, r.error);
  const inv = svc.getInvoice(db, r.invoice.id);
  return { inv, line: inv.lines[0] };
}
function makeCustomer(db, limit) {
  const res = svc.saveCustomer(db, { name: 'عميل مرتجع', phone: '01001234567', address: 'أسيوط', customer_type: 'retail', credit_limit_cents: limit }, USER);
  assert.strictEqual(res.ok, true, res.error);
  return res.id;
}

test('a "pending" refund is refused instead of recorded with no money behind it', (t) => {
  const db = freshDb(t);
  const { inv, line } = cashSale(db, 1000);
  const before = db.prepare('SELECT COUNT(*) n FROM sale_returns').get().n;
  const res = svc.commitSaleReturn(db, { invoice_id: inv.id, lines: [{ invoice_line_id: line.id, qty_milli: 1000 }], refund_method: 'pending', reason: 'تجربة' }, USER);
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /التسوية المعلقة/);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM sale_returns').get().n, before, 'nothing was written');
});

test('a cash refund still moves the cashbox and restocks', (t) => {
  const db = freshDb(t);
  const { inv, line } = cashSale(db, 1000);
  const stockBefore = svc.getProduct(db, line.product_id).stock_milli;
  const res = svc.commitSaleReturn(db, { invoice_id: inv.id, lines: [{ invoice_line_id: line.id, qty_milli: 1000 }], refund_method: 'cash', reason: 'عيب صناعة' }, USER);
  assert.strictEqual(res.ok, true, res.error);
  const move = db.prepare("SELECT * FROM cashbox_movements WHERE ref_type='sale_return' ORDER BY id DESC LIMIT 1").get();
  assert.ok(move, 'the refund is in the cashbox');
  assert.strictEqual(move.amount_cents, -res.total_cents, 'cash leaves the drawer for exactly the refund');
  assert.strictEqual(svc.getProduct(db, line.product_id).stock_milli, stockBefore + 1000, 'sellable goods go back on the shelf');
});

test('a refund on the account cannot exceed the debt the customer actually has', (t) => {
  const db = freshDb(t);
  const customerId = makeCustomer(db, 500000);
  const p = stockedProduct(db);
  /* a credit sale creates the debt, then a part return is refunded onto the account */
  const sale = svc.commitInvoice(db, { items: [{ product_id: p.id, qty_milli: 1000 }], payment: { method: 'credit' }, customer_id: customerId }, USER);
  assert.strictEqual(sale.ok, true, sale.error);
  const inv = svc.getInvoice(db, sale.invoice.id);
  const line = inv.lines[0];
  const balance = db.prepare('SELECT balance_cents b FROM customers WHERE id=?').get(customerId).b;
  assert.ok(balance > 0);

  /* paying the debt down first, then asking for a bigger credit refund, must be refused */
  db.prepare('UPDATE customers SET balance_cents=? WHERE id=?').run(100, customerId);
  for (const method of ['credit', 'apply_new']) {
    const res = svc.commitSaleReturn(db, { invoice_id: inv.id, lines: [{ invoice_line_id: line.id, qty_milli: 1000 }], refund_method: method, reason: 'مرتجع' }, USER);
    assert.strictEqual(res.ok, false, method + ' should be refused when the debt is smaller than the refund');
    assert.match(res.error, /مديونية العميل/);
  }
  assert.strictEqual(db.prepare('SELECT balance_cents b FROM customers WHERE id=?').get(customerId).b, 100, 'the balance did not move');
});

test('a refund onto the account is allowed when the debt covers it, and reduces it by exactly that', (t) => {
  const db = freshDb(t);
  const customerId = makeCustomer(db, 500000);
  const p = stockedProduct(db);
  const sale = svc.commitInvoice(db, { items: [{ product_id: p.id, qty_milli: 1000 }], payment: { method: 'credit' }, customer_id: customerId }, USER);
  const inv = svc.getInvoice(db, sale.invoice.id);
  const line = inv.lines[0];
  const before = db.prepare('SELECT balance_cents b FROM customers WHERE id=?').get(customerId).b;
  const res = svc.commitSaleReturn(db, { invoice_id: inv.id, lines: [{ invoice_line_id: line.id, qty_milli: 500 }], refund_method: 'credit', reason: 'مرتجع جزئي' }, USER);
  assert.strictEqual(res.ok, true, res.error);
  const after = db.prepare('SELECT balance_cents b FROM customers WHERE id=?').get(customerId).b;
  assert.strictEqual(before - after, res.total_cents, 'the debt drops by exactly the refund');
});
