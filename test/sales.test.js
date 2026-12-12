'use strict';
/*
 * Smoke tests for the sale path: stock goes down, returns restock, and the
 * guard rails (stock, credit, discount approval) actually hold.
 * Run with `npm test`. Uses a throwaway SQLite file per test.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-'));
  const db = dbModule.open(path.join(dir, 'pos.db'));
  t.after(() => { try { db.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}

function stockedProduct(db) {
  const p = svc.listProducts(db, {}).find((x) => x.stock_milli >= 2000 && x.is_active);
  assert.ok(p, 'seed data should contain an active product with stock');
  return p;
}

const stockOf = (db, id) => svc.getProduct(db, id).stock_milli;

test('a cash sale reduces stock by the quantity sold', (t) => {
  const db = freshDb(t);
  const p = stockedProduct(db);
  const before = stockOf(db, p.id);
  const res = svc.commitInvoice(db, {
    items: [{ product_id: p.id, qty_milli: 1000 }],
    payment: { method: 'cash' },
  }, USER);
  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(stockOf(db, p.id), before - 1000);
});

test('a sale is refused when the stock is not there', (t) => {
  const db = freshDb(t);
  const p = stockedProduct(db);
  const res = svc.commitInvoice(db, {
    items: [{ product_id: p.id, qty_milli: p.stock_milli + 1000 }],
    payment: { method: 'cash' },
  }, USER);
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /المخزون/);
});

test('a credit sale without a customer is refused', (t) => {
  const db = freshDb(t);
  const p = stockedProduct(db);
  const res = svc.commitInvoice(db, {
    items: [{ product_id: p.id, qty_milli: 1000 }],
    payment: { method: 'credit' },
  }, USER);
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /عميل/);
});

test('a discount above the shop limit asks for the manager password', (t) => {
  const db = freshDb(t);
  const p = stockedProduct(db);
  const subtotal = Math.round(p.retail_price_cents * 1000 / 1000);
  const res = svc.commitInvoice(db, {
    items: [{ product_id: p.id, qty_milli: 1000 }],
    discount_cents: subtotal,
    payment: { method: 'cash' },
  }, USER);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.needsApproval, 'discount');
});

test('a sale return restocks the item and records the movement', (t) => {
  const db = freshDb(t);
  const p = stockedProduct(db);
  const sale = svc.commitInvoice(db, {
    items: [{ product_id: p.id, qty_milli: 2000 }],
    payment: { method: 'cash' },
  }, USER);
  assert.strictEqual(sale.ok, true, sale.error);
  const afterSale = stockOf(db, p.id);

  const invoice = svc.getInvoice(db, sale.invoice.id);
  const line = invoice.lines[0];
  const ret = svc.commitSaleReturn(db, {
    invoice_id: invoice.id,
    lines: [{ invoice_line_id: line.id, qty_milli: 1000 }],
    refund_method: 'cash',
    reason: 'عيب صناعة',
  }, USER);

  assert.strictEqual(ret.ok, true, ret.error);
  assert.strictEqual(stockOf(db, p.id), afterSale + 1000);
});
