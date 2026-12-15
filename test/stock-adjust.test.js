'use strict';
/* Correcting a stock count: the shelf is what it is. A manager states the real quantity with a reason
   and his password, the difference is written as its own movement kind, and the audit row keeps the
   old number, the new one, who did it and why. Run with `npm test`. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const dbModule = require('../src/db');
const svc = require('../src/services');

const PASS = 'Stock-adjust-pass';
function freshDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-stock-'));
  const db = dbModule.open(path.join(dir, 'pos.db'));
  db.prepare('UPDATE users SET password_hash=? WHERE lower(email)=?').run(bcrypt.hashSync(PASS, 10), 'manager@hamada.app');
  t.after(() => { try { db.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}
const admin = { id: 1, name: 'مدير', role: 'admin' };
const cashier = { id: 2, name: 'كاشير', role: 'cashier' };
const stockOf = (db, id) => db.prepare('SELECT qty_milli FROM stock WHERE product_id=? AND warehouse_id=1').get(id).qty_milli;

test('a manager sets the real quantity and the difference is a stock adjustment, not a sale', (t) => {
  const db = freshDb(t);
  const p = db.prepare('SELECT id FROM products ORDER BY id LIMIT 1').get();
  const before = stockOf(db, p.id);
  const r = svc.setStockCount(db, { product_id: p.id, counted_milli: before + 3000, reason: 'جرد لقيت ٣ زيادة', approver_password: PASS }, admin);
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(stockOf(db, p.id), before + 3000);
  const mv = db.prepare("SELECT * FROM stock_movements WHERE product_id=? ORDER BY id DESC LIMIT 1").get(p.id);
  assert.strictEqual(mv.kind, 'adjustment', 'the movement has its own kind');
  assert.strictEqual(mv.qty_milli, 3000, 'the movement carries the difference');
  assert.strictEqual(mv.note, 'جرد لقيت ٣ زيادة');
  const audit = db.prepare("SELECT * FROM audit_log WHERE action='stock.adjust' ORDER BY id DESC LIMIT 1").get();
  assert.ok(audit, 'the adjustment is in the audit log');
  const d = JSON.parse(audit.details);
  assert.strictEqual(d.from_milli, before);
  assert.strictEqual(d.to_milli, before + 3000);
  assert.strictEqual(d.reason, 'جرد لقيت ٣ زيادة');
  assert.strictEqual(d.approved_by, db.prepare("SELECT name FROM users WHERE lower(email)='manager@hamada.app'").get().name, 'the audit row names the approving manager');
  assert.strictEqual(audit.user_id, admin.id, 'the audit row names who did it');
});

test('a count can go down as well, and the movement is negative', (t) => {
  const db = freshDb(t);
  const p = db.prepare('SELECT id FROM products ORDER BY id LIMIT 1').get();
  const before = stockOf(db, p.id);
  const r = svc.setStockCount(db, { product_id: p.id, counted_milli: before - 2000, reason: 'تالف', approver_password: PASS }, admin);
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(stockOf(db, p.id), before - 2000);
  assert.strictEqual(db.prepare("SELECT qty_milli FROM stock_movements WHERE product_id=? ORDER BY id DESC LIMIT 1").get(p.id).qty_milli, -2000);
});

test('a negative quantity is refused and nothing changes', (t) => {
  const db = freshDb(t);
  const p = db.prepare('SELECT id FROM products ORDER BY id LIMIT 1').get();
  const before = stockOf(db, p.id);
  const r = svc.setStockCount(db, { product_id: p.id, counted_milli: -1000, reason: 'خطأ', approver_password: PASS }, admin);
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /بالسالب/);
  assert.strictEqual(stockOf(db, p.id), before);
});

test('an empty reason is refused', (t) => {
  const db = freshDb(t);
  const p = db.prepare('SELECT id FROM products ORDER BY id LIMIT 1').get();
  const before = stockOf(db, p.id);
  for (const reason of ['', '   ']) {
    const r = svc.setStockCount(db, { product_id: p.id, counted_milli: 5, reason, approver_password: PASS }, admin);
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /سبب/);
  }
  assert.strictEqual(stockOf(db, p.id), before);
});

test('a wrong or missing manager password is refused, and a cashier cannot do it at all', (t) => {
  const db = freshDb(t);
  const p = db.prepare('SELECT id FROM products ORDER BY id LIMIT 1').get();
  const before = stockOf(db, p.id);
  const noPass = svc.setStockCount(db, { product_id: p.id, counted_milli: 7, reason: 'جرد' }, admin);
  assert.strictEqual(noPass.ok, false);
  assert.match(noPass.error, /كلمة سر/);
  const badPass = svc.setStockCount(db, { product_id: p.id, counted_milli: 7, reason: 'جرد', approver_password: 'nope' }, admin);
  assert.strictEqual(badPass.ok, false);
  const asCashier = svc.setStockCount(db, { product_id: p.id, counted_milli: 7, reason: 'جرد', approver_password: PASS }, cashier);
  assert.strictEqual(asCashier.ok, false);
  assert.match(asCashier.error, /مدير/);
  assert.strictEqual(stockOf(db, p.id), before);
});
