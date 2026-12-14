'use strict';
/*
 * Purchase invoices: the three payment modes, the supplier account, stock and the weighted
 * average cost, one transaction for the whole invoice, and no duplicate on a repeated Save.
 * Run with `npm test`.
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

function supplier(db, name) {
  const r = svc.saveSupplier(db, { name: name || 'مورد اختبار', phone: '01012345678', address: 'أسيوط' }, USER);
  assert.strictEqual(r.ok, true, r.error);
  return r.id;
}

const supplierBalance = (db, id) => db.prepare('SELECT balance_cents FROM suppliers WHERE id=?').get(id).balance_cents;
const purchaseCount = (db) => db.prepare('SELECT COUNT(*) n FROM purchases').get().n;
const cashIn = (db) => db.prepare("SELECT COALESCE(SUM(amount_cents),0) s FROM cashbox_movements WHERE kind='purchase_payment'").get().s;

test('a cash purchase pays itself, moves the stock and updates the weighted average cost', (t) => {
  const db = freshDb(t);
  const sup = supplier(db);
  const p = svc.listProducts(db, {}).find((x) => x.is_active);
  const stockBefore = svc.getProduct(db, p.id).stock_milli;
  const costBefore = svc.getProduct(db, p.id).cost_cents;

  const res = svc.commitPurchase(db, {
    supplier_id: sup,
    items: [{ product_id: p.id, qty_milli: 2000, unit_cost_cents: 1100 }],
    pay_method: 'cash',
  }, USER);

  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(res.purchase.subtotal_cents, 2200);
  assert.strictEqual(res.purchase.paid_cents, 2200, 'cash means the whole invoice is paid');
  assert.strictEqual(res.purchase.credit_cents, 0);
  assert.strictEqual(supplierBalance(db, sup), 0, 'a cash purchase leaves no debt on the supplier');
  assert.strictEqual(svc.getProduct(db, p.id).stock_milli, stockBefore + 2000);
  assert.strictEqual(cashIn(db), -2200, 'the money leaves the cash box');

  const expectedCost = Math.round((Math.max(0, stockBefore) * costBefore + 2000 * 1100) / (Math.max(0, stockBefore) + 2000));
  assert.strictEqual(svc.getProduct(db, p.id).cost_cents, expectedCost, 'moving weighted average');
});

test('a fully credit purchase (paid 0) puts the whole invoice on the supplier account', (t) => {
  const db = freshDb(t);
  const sup = supplier(db);
  const p = svc.listProducts(db, {}).find((x) => x.is_active);

  const res = svc.commitPurchase(db, {
    supplier_id: sup,
    items: [{ product_id: p.id, qty_milli: 1000, unit_cost_cents: 1100 }],
    pay_method: 'credit',
    paid_cents: 0,
  }, USER);

  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(res.purchase.paid_cents, 0);
  assert.strictEqual(res.purchase.credit_cents, 1100);
  assert.strictEqual(res.purchase.pay_method, 'credit');
  assert.strictEqual(supplierBalance(db, sup), 1100, 'the supplier is owed the invoice');
  assert.strictEqual(cashIn(db), 0, 'nothing left the cash box');
});

test('a partially paid purchase splits into paid and credit', (t) => {
  const db = freshDb(t);
  const sup = supplier(db);
  const p = svc.listProducts(db, {}).find((x) => x.is_active);

  const res = svc.commitPurchase(db, {
    supplier_id: sup,
    items: [{ product_id: p.id, qty_milli: 2000, unit_cost_cents: 1300 }],
    pay_method: 'partial',
    paid_cents: 1000,
  }, USER);

  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(res.purchase.subtotal_cents, 2600);
  assert.strictEqual(res.purchase.paid_cents, 1000);
  assert.strictEqual(res.purchase.credit_cents, 1600);
  assert.strictEqual(supplierBalance(db, sup), 1600);
  assert.strictEqual(cashIn(db), -1000);
});

test('a purchase with several lines totals every line', (t) => {
  const db = freshDb(t);
  const sup = supplier(db);
  const products = svc.listProducts(db, {}).filter((x) => x.is_active).slice(0, 2);

  const res = svc.commitPurchase(db, {
    supplier_id: sup,
    items: [
      { product_id: products[0].id, qty_milli: 1500, unit_cost_cents: 1000 },
      { product_id: products[1].id, qty_milli: 500, unit_cost_cents: 4000 },
    ],
    pay_method: 'credit',
  }, USER);

  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(res.purchase.subtotal_cents, 1500 + 2000);
  assert.strictEqual(res.purchase.lines.length, 2);
});

test('an empty purchase, a missing supplier and an over-payment are refused', (t) => {
  const db = freshDb(t);
  const sup = supplier(db);
  const p = svc.listProducts(db, {}).find((x) => x.is_active);

  const empty = svc.commitPurchase(db, { supplier_id: sup, items: [], pay_method: 'cash' }, USER);
  assert.strictEqual(empty.ok, false);
  assert.match(empty.error, /فاضية/);

  const noSupplier = svc.commitPurchase(db, { supplier_id: 999999, items: [{ product_id: p.id, qty_milli: 1000, unit_cost_cents: 100 }], pay_method: 'cash' }, USER);
  assert.strictEqual(noSupplier.ok, false);
  assert.match(noSupplier.error, /المورد/);

  const overPaid = svc.commitPurchase(db, {
    supplier_id: sup,
    items: [{ product_id: p.id, qty_milli: 1000, unit_cost_cents: 100 }],
    pay_method: 'partial',
    paid_cents: 5000,
  }, USER);
  assert.strictEqual(overPaid.ok, false);
  assert.match(overPaid.error, /المدفوع/);

  assert.strictEqual(purchaseCount(db), 0, 'nothing was written');
});

test('the invoice, its lines, the stock and the supplier account are one transaction', (t) => {
  const db = freshDb(t);
  const sup = supplier(db);
  const p = svc.listProducts(db, {}).find((x) => x.is_active);
  const stockBefore = svc.getProduct(db, p.id).stock_milli;
  const costBefore = svc.getProduct(db, p.id).cost_cents;

  /* make the last write of the transaction fail */
  db.exec("CREATE TRIGGER fail_line BEFORE INSERT ON purchase_lines BEGIN SELECT RAISE(ABORT, 'boom'); END;");
  let threw = false;
  try {
    svc.commitPurchase(db, {
      supplier_id: sup,
      items: [{ product_id: p.id, qty_milli: 1000, unit_cost_cents: 1100 }],
      pay_method: 'credit',
    }, USER);
  } catch (e) {
    threw = true;
    assert.match(String(e.message), /boom/);
  }
  db.exec('DROP TRIGGER fail_line');

  assert.strictEqual(threw, true, 'the failure must surface, not be swallowed');
  assert.strictEqual(purchaseCount(db), 0, 'no invoice left behind');
  assert.strictEqual(supplierBalance(db, sup), 0, 'no debt left behind');
  assert.strictEqual(svc.getProduct(db, p.id).stock_milli, stockBefore, 'no stock left behind');
  assert.strictEqual(svc.getProduct(db, p.id).cost_cents, costBefore, 'no cost change left behind');
  assert.strictEqual(cashIn(db), 0);
});

test('a repeated Save with the same client token does not create a second invoice', (t) => {
  const db = freshDb(t);
  const sup = supplier(db);
  const p = svc.listProducts(db, {}).find((x) => x.is_active);
  const payload = {
    supplier_id: sup,
    items: [{ product_id: p.id, qty_milli: 1000, unit_cost_cents: 1100 }],
    pay_method: 'credit',
    client_token: 'pur-abc-123',
  };

  const first = svc.commitPurchase(db, payload, USER);
  const second = svc.commitPurchase(db, payload, USER);
  const third = svc.commitPurchase(db, payload, USER);

  assert.strictEqual(first.ok, true, first.error);
  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.duplicate, true);
  assert.strictEqual(third.duplicate, true);
  assert.strictEqual(second.purchase.id, first.purchase.id);
  assert.strictEqual(purchaseCount(db), 1);
  assert.strictEqual(supplierBalance(db, sup), 1100, 'the supplier is charged once');

  const other = svc.commitPurchase(db, { ...payload, client_token: 'pur-abc-124' }, USER);
  assert.strictEqual(other.ok, true);
  assert.strictEqual(purchaseCount(db), 2, 'a different token is a different invoice');
});

test('paying a supplier lowers the outstanding balance and refuses an over-payment', (t) => {
  const db = freshDb(t);
  const sup = supplier(db);
  const p = svc.listProducts(db, {}).find((x) => x.is_active);
  svc.commitPurchase(db, { supplier_id: sup, items: [{ product_id: p.id, qty_milli: 2000, unit_cost_cents: 1000 }], pay_method: 'credit' }, USER);
  assert.strictEqual(supplierBalance(db, sup), 2000);

  const paid = svc.paySupplier(db, { supplier_id: sup, amount_cents: 1200, method: 'cash' }, USER);
  assert.strictEqual(paid.ok, true, paid.error);
  assert.strictEqual(supplierBalance(db, sup), 800);

  const tooMuch = svc.paySupplier(db, { supplier_id: sup, amount_cents: 5000, method: 'cash' }, USER);
  assert.strictEqual(tooMuch.ok, false);
  assert.strictEqual(supplierBalance(db, sup), 800);
});
