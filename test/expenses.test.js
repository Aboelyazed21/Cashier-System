'use strict';
/*
 * Expense categories: they save, they show up, they survive a restart, duplicates and blank
 * names are refused, and a database error never comes back as a success.
 * Run with `npm test`.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbModule = require('../src/db');
const finance = require('../src/finance');

const USER = { id: 1, name: 'test manager', role: 'admin' };

function freshDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-'));
  const file = path.join(dir, 'pos.db');
  const db = dbModule.open(file);
  finance.ensureSchema(db);
  t.after(() => { try { db.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  return { db, file, dir };
}

const names = (db) => finance.listExpenseCategories(db).categories.map((c) => c.name);

test('a new category is saved and comes back in the list', (t) => {
  const { db } = freshDb(t);
  const before = names(db).length;

  const res = finance.saveExpenseCategory(db, { name: 'حراسة' }, USER);

  assert.strictEqual(res.ok, true, res.error);
  assert.ok(res.id > 0);
  const list = finance.listExpenseCategories(db).categories;
  assert.strictEqual(list.length, before + 1);
  assert.strictEqual(list[list.length - 1].name, 'حراسة');
  assert.strictEqual(list[list.length - 1].used, 0);
  const row = db.prepare('SELECT * FROM expense_categories WHERE id=?').get(res.id);
  assert.ok(row, 'the row is really in the database, not only in the response');
});

test('the saved name is trimmed before it is stored', (t) => {
  const { db } = freshDb(t);
  const res = finance.saveExpenseCategory(db, { name: '   صيانة معدات   ' }, USER);
  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(db.prepare('SELECT name FROM expense_categories WHERE id=?').get(res.id).name, 'صيانة معدات');
});

test('a duplicate is refused, also when it only differs by case or spaces', (t) => {
  const { db } = freshDb(t);
  const first = finance.saveExpenseCategory(db, { name: 'Guard' }, USER);
  assert.strictEqual(first.ok, true, first.error);
  const count = names(db).length;

  const same = finance.saveExpenseCategory(db, { name: 'Guard' }, USER);
  const lower = finance.saveExpenseCategory(db, { name: 'guard' }, USER);
  const spaced = finance.saveExpenseCategory(db, { name: '  GUARD  ' }, USER);

  for (const r of [same, lower, spaced]) {
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /بالفعل/);
  }
  assert.strictEqual(names(db).length, count, 'no duplicate row was written');
});

test('an empty or whitespace-only name is refused', (t) => {
  const { db } = freshDb(t);
  const count = names(db).length;
  for (const value of ['', '   ', '\n\t', undefined, null]) {
    const r = finance.saveExpenseCategory(db, { name: value }, USER);
    assert.strictEqual(r.ok, false, 'accepted ' + JSON.stringify(value));
    assert.match(r.error, /مطلوب/);
  }
  assert.strictEqual(names(db).length, count);
});

test('a category is still there after the app is closed and opened again', (t) => {
  const { db, file } = freshDb(t);
  const res = finance.saveExpenseCategory(db, { name: 'تأمين' }, USER);
  assert.strictEqual(res.ok, true, res.error);
  db.close();

  const reopened = dbModule.open(file);
  finance.ensureSchema(reopened);
  t.after(() => { try { reopened.close(); } catch (e) {} });
  const list = finance.listExpenseCategories(reopened).categories;
  assert.ok(list.some((c) => c.name === 'تأمين'), 'the category survived the restart');
});

test('renaming keeps the expenses attached and refuses a name already in use', (t) => {
  const { db } = freshDb(t);
  const cat = finance.listExpenseCategories(db).categories[0];
  const other = finance.listExpenseCategories(db).categories[1];
  const usedBefore = cat.used;
  const expense = finance.createExpense(db, { category_id: cat.id, amount_cents: 5000, method: 'cash', note: 'اختبار' }, USER);
  assert.strictEqual(expense.ok, true, expense.error);

  const renamed = finance.saveExpenseCategory(db, { id: cat.id, name: 'إيجار المحل' }, USER);
  assert.strictEqual(renamed.ok, true, renamed.error);
  assert.strictEqual(renamed.name, 'إيجار المحل');
  assert.strictEqual(db.prepare('SELECT category_id FROM expenses WHERE id=?').get(expense.id).category_id, cat.id, 'the expense still points at the same category');
  assert.strictEqual(finance.listExpenseCategories(db).categories.find((c) => c.id === cat.id).used, usedBefore + 1);

  const clash = finance.saveExpenseCategory(db, { id: cat.id, name: other.name }, USER);
  assert.strictEqual(clash.ok, false);
  assert.match(clash.error, /بالفعل/);
  assert.strictEqual(db.prepare('SELECT name FROM expense_categories WHERE id=?').get(cat.id).name, 'إيجار المحل', 'the name did not change');
});

test('a category used by an expense cannot be deleted, and its expenses are untouched', (t) => {
  const { db } = freshDb(t);
  const cat = finance.listExpenseCategories(db).categories[0];
  const expense = finance.createExpense(db, { category_id: cat.id, amount_cents: 7000, method: 'cash' }, USER);
  assert.strictEqual(expense.ok, true, expense.error);

  const del = finance.deleteExpenseCategory(db, cat.id, USER);
  assert.strictEqual(del.ok, false);
  assert.match(del.error, /مستخدم/);
  assert.ok(finance.listExpenseCategories(db).categories.some((c) => c.id === cat.id));
  assert.strictEqual(finance.listExpenses(db, {}).expenses.find((e) => e.id === expense.id).amount_cents, 7000);
});

test('a database error is reported as an error, never as a success', (t) => {
  const { db } = freshDb(t);
  db.exec('ALTER TABLE expense_categories RENAME TO expense_categories_offline');
  const res = finance.saveExpenseCategory(db, { name: 'حراسة' }, USER);
  db.exec('ALTER TABLE expense_categories_offline RENAME TO expense_categories');

  assert.strictEqual(res.ok, false, 'a broken table must not look like a saved category');
  assert.ok(res.error && res.error.length > 0);
});
