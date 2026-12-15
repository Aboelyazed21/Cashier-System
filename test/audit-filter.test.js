'use strict';
/* The audit log's filter bar: the server narrows by user and by action type, and hands the screen the
   lists it needs to offer. Run with `npm test`. */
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-audit-'));
  const db = dbModule.open(path.join(dir, 'pos.db'));
  db.prepare('UPDATE users SET password_hash=? WHERE lower(email)=?').run(bcrypt.hashSync('Audit-test-pass', 10), 'cashier@hamada.app');
  db.prepare("UPDATE shifts SET status='closed', closed_at=opened_at WHERE status='open'").run();
  t.after(() => { try { db.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}
const admin = { id: 1, name: 'مدير', role: 'admin' };

test('the log offers the users and the action types it holds', (t) => {
  const db = freshDb(t);
  F.deposit(db, { amount_cents: 5000, note: 'اختبار' }, admin);
  const r = F.listAudit(db, {});
  assert.ok(r.ok);
  assert.ok(Array.isArray(r.users) && r.users.length >= 1, 'the users list is there');
  assert.ok(Array.isArray(r.actions) && r.actions.length >= 1, 'the action list is there');
  const cash = r.actions.find((a) => a.action === 'cash.deposit');
  assert.ok(cash && cash.n >= 1, 'the action carries its count');
  assert.ok(r.users.every((u) => u.n >= 1), 'each user carries a count');
});

test('filtering by user returns only that user, and by action only that action', (t) => {
  const db = freshDb(t);
  F.deposit(db, { amount_cents: 2500, note: 'إيداع المدير' }, admin);
  const cashier = db.prepare("SELECT * FROM users WHERE lower(email)='cashier@hamada.app'").get();
  F.withdraw(db, { amount_cents: 1000, note: 'سحب الكاشير' }, { id: cashier.id, name: cashier.name, role: 'cashier' });
  const all = F.listAudit(db, {});
  const byAdmin = F.listAudit(db, { user: admin.id });
  assert.ok(byAdmin.rows.length > 0);
  assert.ok(byAdmin.rows.every((r) => r.user_id === admin.id), 'only the manager rows');
  assert.ok(byAdmin.rows.length < all.rows.length, 'and fewer than the whole log');
  const byAction = F.listAudit(db, { action: 'cash.withdraw' });
  assert.ok(byAction.rows.length > 0);
  assert.ok(byAction.rows.every((r) => r.action === 'cash.withdraw'));
});

test('a date range and a search still narrow together with the new filters', (t) => {
  const db = freshDb(t);
  F.deposit(db, { amount_cents: 1500, note: 'ملاحظة مميزة' }, admin);
  const today = new Date().toISOString().slice(0, 10);
  const inRange = F.listAudit(db, { from: today + 'T00:00:00', to: today + 'T23:59:59' });
  assert.ok(inRange.rows.length > 0, 'today holds rows');
  const old = F.listAudit(db, { to: '2020-01-01T00:00:00' });
  assert.strictEqual(old.rows.length, 0, 'a range before anything was written holds nothing');
  const found = F.listAudit(db, { q: 'ملاحظة مميزة', action: 'cash.deposit' });
  assert.ok(found.rows.length >= 1, 'the search reaches into the details');
});
