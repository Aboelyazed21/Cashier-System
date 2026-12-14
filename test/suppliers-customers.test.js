'use strict';
/*
 * Suppliers (BUG-003) and customers (BUG-004): the field rules, editing in place, the delete
 * safeguards, and the customer type with its migration. Every case the batch 2 spec lists.
 * Run with `npm test`.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbModule = require('../src/db');
const svc = require('../src/services');
const finance = require('../src/finance');

const USER = { id: 1, name: 'test manager', role: 'admin' };
const VALID = { name: 'نوبال للعدد – القاهرة', phone: '01012345678', address: 'شارع الجمهورية، أسيوط' };

function freshDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-'));
  const file = path.join(dir, 'pos.db');
  const db = dbModule.open(file);
  finance.ensureSchema(db);
  t.after(() => { try { db.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  return { db, file, dir };
}

const count = (db, table) => db.prepare('SELECT COUNT(*) n FROM ' + table).get().n;
const auditFor = (db, action) => db.prepare('SELECT COUNT(*) n FROM audit_log WHERE action=?').get(action).n;

/* ======================= suppliers ======================= */

test('supplier: a valid supplier is saved with all three fields', (t) => {
  const { db } = freshDb(t);
  const r = svc.saveSupplier(db, VALID, USER);
  assert.strictEqual(r.ok, true, r.error);
  const row = db.prepare('SELECT * FROM suppliers WHERE id=?').get(r.id);
  assert.strictEqual(row.name, VALID.name);
  assert.strictEqual(row.phone, '01012345678', 'the leading zero is kept as typed');
  assert.strictEqual(row.address, VALID.address);
  assert.strictEqual(row.is_active, 1);
});

test('supplier: name, phone and address are all mandatory', (t) => {
  const { db } = freshDb(t);
  const before = count(db, 'suppliers');

  const noName = svc.saveSupplier(db, { ...VALID, name: '   ' }, USER);
  assert.strictEqual(noName.ok, false);
  assert.strictEqual(noName.field, 'name');
  assert.match(noName.error, /مطلوب/);

  const noPhone = svc.saveSupplier(db, { ...VALID, phone: '' }, USER);
  assert.strictEqual(noPhone.ok, false);
  assert.strictEqual(noPhone.field, 'phone');

  const noAddress = svc.saveSupplier(db, { ...VALID, address: '  ' }, USER);
  assert.strictEqual(noAddress.ok, false);
  assert.strictEqual(noAddress.field, 'address');

  assert.strictEqual(count(db, 'suppliers'), before, 'nothing was written');
});

test('supplier: the phone must be exactly eleven digits', (t) => {
  const { db } = freshDb(t);
  const before = count(db, 'suppliers');
  for (const bad of ['0101234567', '010123456789', '0101234567a', '0101 234 567', '+201012345678', '01012-34567', '٠١٠١٢٣٤٥٦٧٨']) {
    const r = svc.saveSupplier(db, { ...VALID, phone: bad }, USER);
    assert.strictEqual(r.ok, false, 'accepted ' + bad);
    assert.strictEqual(r.field, 'phone', 'field for ' + bad);
    assert.match(r.error, /(١١|11) رقم/);
  }
  assert.strictEqual(count(db, 'suppliers'), before);
  const good = svc.saveSupplier(db, { ...VALID, phone: ' 01012345678 ' }, USER);
  assert.strictEqual(good.ok, true, good.error);
  assert.strictEqual(db.prepare('SELECT phone FROM suppliers WHERE id=?').get(good.id).phone, '01012345678');
});

test('supplier: editing updates the same row, keeps the history and is audited', (t) => {
  const { db } = freshDb(t);
  const created = svc.saveSupplier(db, VALID, USER);
  const before = count(db, 'suppliers');

  const edited = svc.saveSupplier(db, { id: created.id, name: 'نوبال للعدد – أسيوط', phone: '01198765432', address: 'الميدان' }, USER);
  assert.strictEqual(edited.ok, true, edited.error);
  assert.strictEqual(edited.updated, true);
  assert.strictEqual(count(db, 'suppliers'), before, 'no duplicate row was created');
  const row = db.prepare('SELECT * FROM suppliers WHERE id=?').get(created.id);
  assert.strictEqual(row.name, 'نوبال للعدد – أسيوط');
  assert.strictEqual(row.phone, '01198765432');
  assert.strictEqual(auditFor(db, 'supplier.update'), 1, 'the edit is in the audit log');

  const missing = svc.saveSupplier(db, { id: 999999, ...VALID }, USER);
  assert.strictEqual(missing.ok, false);
  assert.match(missing.error, /مش موجود|غير موجود/);
});

test('supplier: a supplier with an outstanding balance cannot be deleted or deactivated', (t) => {
  const { db } = freshDb(t);
  const suppliersBefore = count(db, 'suppliers');
  const sup = svc.saveSupplier(db, VALID, USER).id;
  const p = svc.listProducts(db, {}).find((x) => x.is_active);
  svc.commitPurchase(db, { supplier_id: sup, items: [{ product_id: p.id, qty_milli: 1000, unit_cost_cents: 1100 }], pay_method: 'credit' }, USER);

  const del = svc.deleteSupplier(db, { id: sup }, USER);
  assert.strictEqual(del.ok, false);
  assert.strictEqual(del.code, 'has_debt');
  assert.strictEqual(del.error, 'لا يمكن حذف المورد لوجود مستحقات مالية.');

  /* even an explicit archive request is refused while money is owed */
  const off = svc.deleteSupplier(db, { id: sup, confirm_deactivate: true }, USER);
  assert.strictEqual(off.ok, false);
  assert.strictEqual(off.code, 'has_debt');
  assert.strictEqual(db.prepare('SELECT is_active FROM suppliers WHERE id=?').get(sup).is_active, 1);
  assert.strictEqual(count(db, 'suppliers'), suppliersBefore + 1, 'the supplier is still there');
});

test('supplier: a fully paid supplier with history is deactivated, never deleted', (t) => {
  const { db } = freshDb(t);
  const sup = svc.saveSupplier(db, VALID, USER).id;
  const p = svc.listProducts(db, {}).find((x) => x.is_active);
  svc.commitPurchase(db, { supplier_id: sup, items: [{ product_id: p.id, qty_milli: 1000, unit_cost_cents: 1100 }], pay_method: 'credit' }, USER);
  svc.paySupplier(db, { supplier_id: sup, amount_cents: 1100, method: 'cash' }, USER);
  assert.strictEqual(db.prepare('SELECT balance_cents FROM suppliers WHERE id=?').get(sup).balance_cents, 0);

  const del = svc.deleteSupplier(db, { id: sup }, USER);
  assert.strictEqual(del.ok, false);
  assert.strictEqual(del.code, 'has_history');
  assert.strictEqual(del.error, 'تم سداد جميع مستحقات المورد، هل تريد تعطيل حسابه؟');

  const off = svc.deleteSupplier(db, { id: sup, confirm_deactivate: true }, USER);
  assert.strictEqual(off.ok, true, off.error);
  assert.strictEqual(off.deactivated, true);
  assert.strictEqual(db.prepare('SELECT is_active FROM suppliers WHERE id=?').get(sup).is_active, 0);

  // the history is still readable and the invoice still points at the supplier
  const invoices = svc.listPurchases(db);
  assert.strictEqual(invoices.length, 1);
  assert.strictEqual(invoices[0].supplier_name, VALID.name);
  assert.strictEqual(svc.getPurchase(db, invoices[0].id).lines.length, 1);
  assert.strictEqual(auditFor(db, 'supplier.deactivate'), 1);
});

test('supplier: one with no transactions at all is deleted permanently', (t) => {
  const { db } = freshDb(t);
  const sup = svc.saveSupplier(db, VALID, USER).id;
  const del = svc.deleteSupplier(db, { id: sup }, USER);
  assert.strictEqual(del.ok, true, del.error);
  assert.strictEqual(del.deleted, true);
  assert.strictEqual(db.prepare('SELECT * FROM suppliers WHERE id=?').get(sup), undefined);
  assert.strictEqual(auditFor(db, 'supplier.delete'), 1);
});

/* ======================= customers ======================= */

const CUST = { name: 'أسطى محمود', phone: '01011112222', address: 'الوليدية', customer_type: 'craftsman', credit_limit_cents: 50000 };

test('customer: the three types can be created and are stored', (t) => {
  const { db } = freshDb(t);
  for (const type of ['craftsman', 'retail', 'contractor']) {
    const r = svc.saveCustomer(db, { ...CUST, name: 'عميل ' + type, customer_type: type }, USER);
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(db.prepare('SELECT customer_type FROM customers WHERE id=?').get(r.id).customer_type, type);
  }
  const listed = svc.listCustomers(db, {});
  assert.strictEqual(listed.filter((c) => ['craftsman', 'retail', 'contractor'].includes(c.customer_type)).length >= 3, true);
  assert.strictEqual(listed.find((c) => c.customer_type === 'craftsman').type_label, 'صاحب صنعة / فني');
});

test('customer: the type is required on create and must be one of the three', (t) => {
  const { db } = freshDb(t);
  const none = svc.saveCustomer(db, { ...CUST, customer_type: '' }, USER);
  assert.strictEqual(none.ok, false);
  assert.strictEqual(none.field, 'type');
  assert.match(none.error, /نوع العميل/);

  const wrong = svc.saveCustomer(db, { ...CUST, customer_type: 'wholesale' }, USER);
  assert.strictEqual(wrong.ok, false);
  assert.strictEqual(wrong.field, 'type');
});

test('customer: name, phone and address follow the same rules as suppliers', (t) => {
  const { db } = freshDb(t);
  const before = count(db, 'customers');
  const cases = [
    [{ ...CUST, name: ' ' }, 'name'],
    [{ ...CUST, phone: '0101111222' }, 'phone'],
    [{ ...CUST, phone: '010111122233' }, 'phone'],
    [{ ...CUST, phone: '0101111222x' }, 'phone'],
    [{ ...CUST, address: '\t' }, 'address'],
  ];
  for (const [payload, field] of cases) {
    const r = svc.saveCustomer(db, payload, USER);
    assert.strictEqual(r.ok, false, 'accepted ' + JSON.stringify(payload));
    assert.strictEqual(r.field, field);
  }
  assert.strictEqual(count(db, 'customers'), before);
});

test('customer: editing keeps one row, can change the type, and is audited', (t) => {
  const { db } = freshDb(t);
  const created = svc.saveCustomer(db, CUST, USER);
  const before = count(db, 'customers');

  const edited = svc.saveCustomer(db, { id: created.id, name: 'أسطى محمود عبد الله', phone: '01099998888', address: 'أسيوط الجديدة', customer_type: 'contractor', credit_limit_cents: 90000 }, USER);
  assert.strictEqual(edited.ok, true, edited.error);
  assert.strictEqual(count(db, 'customers'), before, 'no duplicate row');
  const row = db.prepare('SELECT * FROM customers WHERE id=?').get(created.id);
  assert.strictEqual(row.customer_type, 'contractor');
  assert.strictEqual(row.credit_limit_cents, 90000);
  assert.strictEqual(row.phone, '01099998888');
  assert.strictEqual(auditFor(db, 'customer.update'), 1);
});

test('customer: the list can be filtered by type and searched', (t) => {
  const { db } = freshDb(t);
  /* The demo seed already ships customers with types, so the counts below are taken over the
     three rows this test writes, matched by their phone numbers. */
  const mine = (rows) => rows.filter((c) => ['01000000001', '01000000002', '01000000003'].includes(c.phone));
  svc.saveCustomer(db, { ...CUST, name: 'أسطى سيد', customer_type: 'craftsman', phone: '01000000001' }, USER);
  svc.saveCustomer(db, { ...CUST, name: 'مهندس كريم', customer_type: 'contractor', phone: '01000000002' }, USER);
  svc.saveCustomer(db, { ...CUST, name: 'حاج فتحي', customer_type: 'retail', phone: '01000000003' }, USER);

  const contractors = mine(svc.listCustomers(db, { customer_type: 'contractor' }));
  assert.strictEqual(contractors.length, 1);
  assert.strictEqual(contractors[0].name, 'مهندس كريم');

  const byName = mine(svc.listCustomers(db, { q: 'أسطى' }));
  assert.strictEqual(byName.length, 1);
  const byPhone = mine(svc.listCustomers(db, { q: '01000000003' }));
  assert.strictEqual(byPhone.length, 1);
  assert.strictEqual(byPhone[0].name, 'حاج فتحي');
});

test('customer: the delete safeguards mirror the supplier ones', (t) => {
  const { db } = freshDb(t);
  const cust = svc.saveCustomer(db, { ...CUST, credit_limit_cents: 100000 }, USER).id;

  // no transactions yet: permanent delete
  const free = svc.saveCustomer(db, { ...CUST, name: 'عميل بلا معاملات', phone: '01000000009' }, USER).id;
  assert.strictEqual(svc.deleteCustomer(db, { id: free }, USER).ok, true);

  // a credit invoice leaves a debt: blocked with the customer wording
  const p = svc.listProducts(db, {}).find((x) => x.is_active && x.stock_milli > 2000);
  const invoicesBefore = db.prepare('SELECT COUNT(*) n FROM invoices').get().n;
  const sale = svc.commitInvoice(db, { items: [{ product_id: p.id, qty_milli: 1000 }], customer_id: cust, payment: { method: 'credit' } }, USER);
  assert.strictEqual(sale.ok, true, sale.error);
  const blocked = svc.deleteCustomer(db, { id: cust }, USER);
  assert.strictEqual(blocked.ok, false);
  assert.strictEqual(blocked.code, 'has_debt');
  assert.strictEqual(blocked.error, 'لا يمكن حذف العميل لوجود مديونية مستحقة.');

  // pay the debt: history remains, so it becomes a deactivation
  const owed = db.prepare('SELECT balance_cents FROM customers WHERE id=?').get(cust).balance_cents;
  db.prepare('UPDATE customers SET balance_cents=0 WHERE id=?').run(cust);
  assert.ok(owed > 0);
  const history = svc.deleteCustomer(db, { id: cust }, USER);
  assert.strictEqual(history.ok, false);
  assert.strictEqual(history.code, 'has_history');
  assert.strictEqual(history.error, 'تم سداد جميع مستحقات العميل، هل تريد تعطيل حسابه؟');

  const off = svc.deleteCustomer(db, { id: cust, confirm_deactivate: true }, USER);
  assert.strictEqual(off.ok, true, off.error);
  assert.strictEqual(off.deactivated, true);
  assert.strictEqual(svc.listCustomers(db, {}).some((c) => c.id === cust), false, 'a deactivated customer leaves the default list');
  assert.strictEqual(svc.listCustomers(db, { include_inactive: true }).some((c) => c.id === cust), true);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM invoices').get().n, invoicesBefore + 1, 'the invoice is untouched');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM invoices WHERE customer_id=?').get(cust).n, 1);
});

/* ======================= migration ======================= */

test('migration: an old database without the type column opens with every customer intact', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-migrate-'));
  const file = path.join(dir, 'old.db');
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {} });

  /* Build the exact pre-batch-2 shape: the shipped schema with the customers.type line taken out. */
  const Database = require('better-sqlite3');
  const schema = fs.readFileSync(path.join(__dirname, '..', 'src', 'schema.sql'), 'utf8')
    .replace(/^\s*customer_type\s+TEXT NOT NULL DEFAULT 'retail' CHECK \(customer_type IN \('craftsman','retail','contractor'\)\),\n/m, '');
  const old = new Database(file);
  old.exec(schema);
  /* a real install already has products, so the demo seed stays out of the way */
  old.prepare('INSERT INTO units (id, name, step_milli) VALUES (1, ?, 1000)').run('قطعة');
  old.prepare("INSERT INTO warehouses (id, name, is_main) VALUES (1, ?, 1)").run('المخزن الرئيسي');
  old.prepare("INSERT INTO users (id, name, email, role, password_hash, is_active, created_at) VALUES (1, ?, ?, 'admin', ?, 1, ?)")
    .run('مدير', 'manager@hamada.app', '$2b$12$0000000000000000000000000000000000000000000000000000', '2024-01-01T00:00:00.000Z');
  old.prepare("INSERT INTO products (id, sku, name, unit_id, created_at, updated_at) VALUES (1, 'OLD-1', ?, 1, ?, ?)").run('صنف قديم', '2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z');
  old.prepare('INSERT INTO stock (product_id, warehouse_id, qty_milli) VALUES (1, 1, 10000)').run();
  const ins = old.prepare('INSERT INTO customers (name, phone, address, credit_limit_cents, balance_cents, is_active, created_at) VALUES (?,?,?,?,?,?,?)');
  ins.run('عميل قديم ١', '01000000001', 'أسيوط', 50000, 12000, 1, '2024-01-01T00:00:00.000Z');
  ins.run('عميل قديم ٢', '01000000002', 'القاهرة', 0, 0, 1, '2024-02-01T00:00:00.000Z');
  ins.run('عميل معطّل', '01000000003', 'المنيا', 20000, 0, 0, '2024-03-01T00:00:00.000Z');
  const colsBefore = old.prepare("SELECT name FROM pragma_table_info('customers')").all().map((c) => c.name);
  const rowsBefore = old.prepare('SELECT id, name, phone, address, credit_limit_cents, balance_cents, is_active FROM customers ORDER BY id').all();
  old.close();
  assert.strictEqual(colsBefore.includes('customer_type'), false, 'the old database really has no customer_type column');

  /* open it the way the app does */
  const db = dbModule.open(file);
  const colsAfter = db.prepare("SELECT name FROM pragma_table_info('customers')").all().map((c) => c.name);
  assert.strictEqual(colsAfter.includes('customer_type'), true, 'the column was added');
  const rowsAfter = db.prepare('SELECT id, name, phone, address, credit_limit_cents, balance_cents, is_active, customer_type FROM customers ORDER BY id').all();
  assert.ok(rowsAfter.length >= rowsBefore.length, 'no row was lost');
  for (const r of rowsAfter) assert.strictEqual(r.customer_type, 'retail', 'every customer has a type after the migration');
  for (const oldRow of rowsBefore) {
    const now = rowsAfter.find((r) => r.id === oldRow.id);
    assert.ok(now, 'customer ' + oldRow.id + ' survived');
    const { customer_type, ...rest } = now;
    assert.deepStrictEqual(rest, oldRow, 'every old value of customer ' + oldRow.id + ' is untouched');
  }

  /* the migrated database works: a credit invoice for the old customer, then a restart */
  const sale = svc.commitInvoice(db, { items: [{ product_id: 1, qty_milli: 1000 }], customer_id: 1, payment: { method: 'credit' } }, USER);
  assert.strictEqual(sale.ok, true, sale.error);
  const saved = svc.saveCustomer(db, { ...CUST, name: 'عميل جديد بعد الترقية', phone: '01000000077', customer_type: 'contractor' }, USER);
  assert.strictEqual(saved.ok, true, saved.error);
  db.close();

  const afterRestart = dbModule.open(file);
  assert.strictEqual(afterRestart.prepare('SELECT customer_type FROM customers WHERE id=?').get(saved.id).customer_type, 'contractor', 'the type survives a restart');
  assert.strictEqual(afterRestart.prepare('SELECT customer_type FROM customers WHERE id=1').get().customer_type, 'retail', 'and the migrated default survives a restart too');
  assert.ok(afterRestart.prepare('SELECT COUNT(*) n FROM customers').get().n >= rowsBefore.length + 1);
  assert.strictEqual(afterRestart.prepare('SELECT COUNT(*) n FROM invoices').get().n, 1, 'the invoice written after the migration is still there');
  assert.strictEqual(svc.listCustomers(afterRestart, { customer_type: 'contractor' }).length, 1, 'the filter works on the migrated database');
  afterRestart.close();
});
