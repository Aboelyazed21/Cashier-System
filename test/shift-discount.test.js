'use strict';
/* The opening float and the discount ceiling: a shift is reconciled against a number someone actually
   counted, and no screen shows a total the cashier cannot collect. Run with `npm test`. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const dbModule = require('../src/db');
const svc = require('../src/services');
const F = require('../src/finance');

function freshDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-shift-'));
  const db = dbModule.open(path.join(dir, 'pos.db'));
  db.prepare('UPDATE users SET password_hash=? WHERE lower(email)=?').run(bcrypt.hashSync('Shift-test-pass', 10), 'manager@hamada.app');
  // the seeded database arrives with the demo shift open; each test starts with no open shift
  db.prepare("UPDATE shifts SET status='closed', closed_at=opened_at WHERE status='open'").run();
  t.after(() => { try { db.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}
const admin = { id: 1, name: 'مدير', role: 'admin' };
const cashier = { id: 2, name: 'كاشير', role: 'cashier' };

test('a shift opens on the float it was given, and the drawer expects it', (t) => {
  const db = freshDb(t);
  const r = F.openShift(db, { opening_cash_cents: 50000 }, cashier);
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.shift.opening_cash_cents, 50000);
  assert.strictEqual(r.shift.expected_cash_cents, 50000, 'an empty shift expects exactly the float');
});

test('a manager can correct an opening balance left at 0.00, and it is audited', (t) => {
  const db = freshDb(t);
  F.openShift(db, { opening_cash_cents: 0 }, cashier);
  const id = db.prepare("SELECT id FROM shifts WHERE status='open'").get().id;
  const before = F.currentShift(db, cashier).shift;
  assert.strictEqual(before.expected_cash_cents, 0);
  const fix = F.setShiftOpening(db, { id, opening_cash_cents: 50000, reason: 'الوردية اتفتحت على صفر بالغلط' }, admin);
  assert.strictEqual(fix.ok, true, fix.error);
  const after = F.currentShift(db, cashier).shift;
  assert.strictEqual(after.opening_cash_cents, 50000);
  assert.strictEqual(after.expected_cash_cents, 50000, 'the expected drawer follows the correction');
  const audit = db.prepare("SELECT * FROM audit_log WHERE action='shift.opening_fix' ORDER BY id DESC LIMIT 1").get();
  assert.ok(audit, 'the correction is in the audit log');
  const details = JSON.parse(audit.details);
  assert.strictEqual(details.from, 0);
  assert.strictEqual(details.to, 50000);
  const move = db.prepare("SELECT amount_cents FROM cashbox_movements WHERE ref_type='shift' AND ref_id=? AND kind='opening'").get(id);
  assert.strictEqual(move.amount_cents, 50000, 'the cashbox opening movement matches, no money invented');
});

test('a cashier cannot correct an opening balance, and a closed shift cannot be changed', (t) => {
  const db = freshDb(t);
  F.openShift(db, { opening_cash_cents: 0 }, cashier);
  const id = db.prepare("SELECT id FROM shifts WHERE status='open'").get().id;
  const denied = F.setShiftOpening(db, { id, opening_cash_cents: 10000 }, cashier);
  assert.strictEqual(denied.ok, false);
  assert.match(denied.error, /مدير/);
  assert.strictEqual(F.setShiftOpening(db, { id, opening_cash_cents: 10000, reason: 'x' }, admin).ok, true);
  db.prepare("UPDATE shifts SET status='closed' WHERE id=?").run(id);
  const closed = F.setShiftOpening(db, { id, opening_cash_cents: 20000, reason: 'x' }, admin);
  assert.strictEqual(closed.ok, false);
  assert.match(closed.error, /اتقفلت/);
});

test('a discount over the shop limit is refused without the manager, and accepted with his password', (t) => {
  const db = freshDb(t);
  F.openShift(db, { opening_cash_cents: 0 }, cashier);
  const product = db.prepare('SELECT id, retail_price_cents FROM products ORDER BY retail_price_cents ASC LIMIT 1').get();
  const items = [{ product_id: product.id, qty_milli: 1000 }];
  // 10 pounds off a 35 pound invoice is 28%, well over the shop's 5% / 100 pound rule
  const base = { client_token: 'tk-disc-1', items, payment: { method: 'cash', cash: product.retail_price_cents - 1000 } };
  const refused = svc.commitInvoice(db, { ...base, discount_cents: 1000 }, cashier);
  assert.strictEqual(refused.ok, false, 'ten pounds off a small invoice is over the limit');
  assert.match(String(refused.error), /خصم|مدير/);
  const ok = svc.commitInvoice(db, { ...base, client_token: 'tk-disc-2', discount_cents: 1000, approver_password: 'Shift-test-pass' }, cashier);
  assert.strictEqual(ok.ok, true, ok.error);
  assert.strictEqual(ok.invoice.discount_cents, 1000, 'the manager approval applies the full discount');
});
