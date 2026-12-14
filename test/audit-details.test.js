'use strict';
/*
 * audit_log.details must hold ONE level of JSON, and old rows that were written with a JSON string
 * inside the JSON column must still read back as objects. The migration that fixes those old rows is
 * idempotent and keeps every value.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbModule = require('../src/db');
const svc = require('../src/services');
const F = require('../src/finance');

const USER = { id: 1, name: 'test manager', role: 'admin' };

function dbPath(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-audit-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {} });
  return path.join(dir, 'pos.db');
}

const levels = (raw) => {
  let v = raw;
  let n = 0;
  while (typeof v === 'string') { v = JSON.parse(v); n++; }
  return { value: v, levels: n };
};

test('a plain object is stored as one level of JSON', (t) => {
  const db = dbModule.open(dbPath(t));
  t.after(() => db.close());
  svc.audit(db, USER, 'expense.create', 'expenses', 7, { category: 'نقل', amount_cents: 2500 });
  const row = db.prepare("SELECT details FROM audit_log WHERE action='expense.create' ORDER BY id DESC LIMIT 1").get();
  const l = levels(row.details);
  assert.strictEqual(l.levels, 1, 'one parse is enough');
  assert.deepStrictEqual(l.value, { category: 'نقل', amount_cents: 2500 });
});

test('a caller that hands audit() an already-stringified payload still stores one level', (t) => {
  const db = dbModule.open(dbPath(t));
  t.after(() => db.close());
  svc.audit(db, USER, 'cash.deposit', 'cashbox_movements', 3, JSON.stringify({ amount_cents: 5000, note: 'x' }));
  const row = db.prepare("SELECT details FROM audit_log WHERE action='cash.deposit' ORDER BY id DESC LIMIT 1").get();
  const l = levels(row.details);
  assert.strictEqual(l.levels, 1);
  assert.deepStrictEqual(l.value, { amount_cents: 5000, note: 'x' });
});

test('a non-JSON string payload is kept as text instead of being lost', (t) => {
  const db = dbModule.open(dbPath(t));
  t.after(() => db.close());
  svc.audit(db, USER, 'settings.update', 'settings', null, 'ملاحظة حرة');
  const row = db.prepare("SELECT details FROM audit_log WHERE action='settings.update' ORDER BY id DESC LIMIT 1").get();
  assert.deepStrictEqual(levels(row.details).value, { text: 'ملاحظة حرة' });
});

test('parseDetails reads new rows, double-encoded rows, plain text and nothing', () => {
  assert.deepStrictEqual(svc.parseDetails('{"a":1}'), { a: 1 });
  assert.deepStrictEqual(svc.parseDetails(JSON.stringify(JSON.stringify({ a: 1 }))), { a: 1 }, 'legacy double encoding');
  assert.deepStrictEqual(svc.parseDetails('ملاحظة'), { text: 'ملاحظة' });
  assert.strictEqual(svc.parseDetails(null), null);
  assert.strictEqual(svc.parseDetails(''), null);
});

test('the audit list and the dashboard hand the screen a decoded payload', (t) => {
  const db = dbModule.open(dbPath(t));
  t.after(() => db.close());
  F.deposit(db, { amount_cents: 5000, note: 'إيداع تجريبي' }, USER);
  const list = F.listAudit(db, {});
  const row = list.rows.find((r) => r.action === 'cash.deposit');
  assert.ok(row, 'the deposit is in the log');
  assert.strictEqual(typeof row.details_obj, 'object');
  assert.strictEqual(row.details_obj.amount_cents, 5000, 'not a string of JSON');
  const dash = svc.dashboard(db);
  const latest = dash.latest.find((r) => r.action === 'cash.deposit');
  assert.ok(latest, 'the deposit is on the dashboard');
  assert.strictEqual(latest.details_obj.amount_cents, 5000);
});

test('the migration decodes old double-encoded rows once, keeps every value, and is idempotent', (t) => {
  const file = dbPath(t);
  let db = dbModule.open(file);
  /* rows shaped the way the old call sites wrote them, plus one plain-string row that must survive */
  const old = JSON.stringify(JSON.stringify({ number: 'INV-00009', amount_cents: 12345, method: 'cash' }));
  db.prepare("INSERT INTO audit_log (user_id, action, entity, entity_id, details, created_at) VALUES (1,'customer.payment','customers',4,?,?)")
    .run(old, new Date().toISOString());
  db.prepare("INSERT INTO audit_log (user_id, action, entity, entity_id, details, created_at) VALUES (1,'settings.update','settings',null,?,?)")
    .run(JSON.stringify('ملاحظة قديمة'), new Date().toISOString());
  const before = db.prepare("SELECT details FROM audit_log WHERE action='customer.payment' ORDER BY id DESC LIMIT 1").get();
  assert.strictEqual(levels(before.details).levels, 2, 'the old shape really is double encoded');
  db.close();

  db = dbModule.open(file);
  const after = db.prepare("SELECT details FROM audit_log WHERE action='customer.payment' ORDER BY id DESC LIMIT 1").get();
  const l = levels(after.details);
  assert.strictEqual(l.levels, 1, 'one parse is enough after the migration');
  assert.deepStrictEqual(l.value, { number: 'INV-00009', amount_cents: 12345, method: 'cash' }, 'no value lost');
  assert.deepStrictEqual(svc.parseDetails(after.details), { number: 'INV-00009', amount_cents: 12345, method: 'cash' });
  const textRow = db.prepare("SELECT details FROM audit_log WHERE action='settings.update' ORDER BY id DESC LIMIT 1").get();
  assert.strictEqual(textRow.details, JSON.stringify('ملاحظة قديمة'), 'a plain-string payload is left alone');
  const firstRun = db.__auditDetailsMigration;
  assert.strictEqual(firstRun.migrated, 1);
  db.close();

  db = dbModule.open(file);
  t.after(() => db.close());
  assert.strictEqual(db.__auditDetailsMigration.migrated, 0, 'second run changes nothing');
  assert.strictEqual(db.__auditDetailsMigration.scanned, 1, 'only the plain-string row is still a JSON string');
});
