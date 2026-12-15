'use strict';
/* Phase 3: shifts, cashbox, expenses, customer collections, the reports centre and the audit screen.
   All money is integer piasters. Nothing here writes a password or a secret. */
const S = require('./services');

const now = () => new Date().toISOString();
const { audit, getSetting } = S;
const shiftIdFor = (db, user) => {
  if (!user) return null;
  const r = db.prepare("SELECT id FROM shifts WHERE status='open' AND user_id=? ORDER BY id DESC LIMIT 1").get(user.id);
  return r ? r.id : null;
};
const day = (iso) => (iso || '').slice(0, 10);
const money = (c) => Math.round(c || 0);

/* ---------- shifts ---------- */
/* amount_cents is signed: money in is positive, money out is negative. */
function shiftTotals(db, shiftId) {
  const row = db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN method='cash' AND amount_cents>0 THEN amount_cents ELSE 0 END),0) AS cash_in,
      COALESCE(-SUM(CASE WHEN method='cash' AND amount_cents<0 THEN amount_cents ELSE 0 END),0) AS cash_out,
      COALESCE(SUM(CASE WHEN method<>'cash' THEN amount_cents ELSE 0 END),0) AS non_cash,
      COALESCE(SUM(CASE WHEN method='cash' THEN amount_cents ELSE 0 END),0) AS cash_net,
      COUNT(*) AS moves
    FROM cashbox_movements WHERE shift_id=?`).get(shiftId);
  const sales = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(total_cents),0) t FROM invoices
      WHERE shift_id=? AND status='committed'`).get(shiftId);
  const expected = money(row.cash_net);
  return { opening: 0, cash_in: money(row.cash_in), cash_out: money(row.cash_out), non_cash: money(row.non_cash),
    moves: row.moves, expected, sales_count: sales.n, sales_total: money(sales.t) };
}

function currentShift(db, user) {
  if (!user) return { ok: true, shift: null };
  const sh = db.prepare("SELECT * FROM shifts WHERE status='open' AND user_id=? ORDER BY id DESC LIMIT 1").get(user.id);
  if (!sh) return { ok: true, shift: null };
  const t = shiftTotals(db, sh.id);
  return { ok: true, shift: { ...sh, ...t, expected_cash_cents: t.expected } };
}

function openShift(db, { opening_cash_cents }, user) {
  const open = db.prepare("SELECT id FROM shifts WHERE status='open' AND user_id=?").get(user.id);
  if (open) return { ok: false, error: 'فيه وردية مفتوحة بالفعل — اقفلها الأول' };
  const amount = Math.max(0, money(opening_cash_cents));
  const ts = now();
  const tx = db.transaction(() => {
    const info = db.prepare(`INSERT INTO shifts (user_id, opened_at, opening_cash_cents, status) VALUES (?,?,?,'open')`)
      .run(user.id, ts, amount);
    const id = info.lastInsertRowid;
    db.prepare(`INSERT INTO cashbox_movements (kind, method, amount_cents, ref_type, ref_id, note, user_id, shift_id, created_at)
      VALUES ('opening','cash',?, 'shift', ?, 'رصيد افتتاحي للوردية', ?, ?, ?)`).run(amount, id, user.id, id, ts);
    audit(db, user, 'shift.open', 'shifts', id, { opening_cash_cents: amount });
    return id;
  });
  const id = tx();
  return currentShift(db, user);
}

/* A shift opened by the build that let the button go through with an empty field sits at 0.00, and
   the drawer would then be reconciled against a number nobody counted. The manager can set the real
   figure while the shift is still open; the change is written to the audit log with both numbers. */
function setShiftOpening(db, { id, opening_cash_cents, reason }, user) {
  if (!user || user.role !== 'admin') return { ok: false, error: 'تصحيح الرصيد الافتتاحي محتاج مدير المحل' };
  const sh = db.prepare('SELECT * FROM shifts WHERE id=?').get(id);
  if (!sh) return { ok: false, error: 'الوردية مش موجودة' };
  if (sh.status !== 'open') return { ok: false, error: 'الوردية اتقفلت، مينفعش يتعدل رصيدها' };
  const amount = Math.max(0, money(opening_cash_cents));
  const ts = now();
  const tx = db.transaction(() => {
    db.prepare('UPDATE shifts SET opening_cash_cents=? WHERE id=?').run(amount, id);
    db.prepare('UPDATE cashbox_movements SET amount_cents=? WHERE ref_type=\'shift\' AND ref_id=? AND kind=\'opening\'').run(amount, id);
    audit(db, user, 'shift.opening_fix', 'shifts', id, { from: sh.opening_cash_cents || 0, to: amount, reason: String(reason || '').trim() });
  });
  tx();
  return { ok: true, opening_cash_cents: amount };
}

function closeShift(db, { counted_cash_cents, reason }, user) {
  const sh = db.prepare("SELECT * FROM shifts WHERE status='open' AND user_id=? ORDER BY id DESC LIMIT 1").get(user.id);
  if (!sh) return { ok: false, error: 'مفيش وردية مفتوحة' };
  if (counted_cash_cents === '' || counted_cash_cents === null || counted_cash_cents === undefined) {
    return { ok: false, error: 'لازم تدخل النقدية الفعلية اللي في الدرج' };
  }
  const counted = money(counted_cash_cents);
  const t = shiftTotals(db, sh.id);
  const diff = counted - t.expected;
  if (diff !== 0 && !(reason && String(reason).trim())) {
    return { ok: false, error: 'فيه فرق ' + (diff / 100).toFixed(2) + ' ج.م — لازم تكتب سببه' };
  }
  const ts = now();
  const tx = db.transaction(() => {
    db.prepare(`UPDATE shifts SET status='closed', closed_at=?, counted_cash_cents=?, expected_cash_cents=?, difference_cents=?, difference_reason=?, closed_by=? WHERE id=?`)
      .run(ts, counted, t.expected, diff, reason || null, user.id, sh.id);
    audit(db, user, 'shift.close', 'shifts', sh.id, { expected: t.expected, counted, difference: diff, reason: reason || null });
  });
  tx();
  return shiftReport(db, sh.id);
}

function listShifts(db, f = {}) {
  const rows = db.prepare(`SELECT s.*, u.name AS user_name,
      (SELECT COUNT(*) FROM invoices i WHERE i.shift_id=s.id AND i.status='committed') AS sales_count,
      (SELECT COALESCE(SUM(i.total_cents),0) FROM invoices i WHERE i.shift_id=s.id AND i.status='committed') AS sales_total
    FROM shifts s LEFT JOIN users u ON u.id=s.user_id
    WHERE ($from='' OR s.opened_at >= $from) AND ($to='' OR s.opened_at <= $to)
    ORDER BY s.id DESC LIMIT 200`).all({ from: f.from || '', to: f.to || '' });
  return { ok: true, shifts: rows };
}

function shiftReport(db, id) {
  const sh = db.prepare(`SELECT s.*, u.name AS user_name FROM shifts s LEFT JOIN users u ON u.id=s.user_id WHERE s.id=?`).get(id);
  if (!sh) return { ok: false, error: 'الوردية مش موجودة' };
  const moves = db.prepare(`SELECT c.*, u.name AS user_name FROM cashbox_movements c LEFT JOIN users u ON u.id=c.user_id
    WHERE c.shift_id=? ORDER BY c.id`).all(id);
  const t = shiftTotals(db, id);
  const invoices = db.prepare(`SELECT id, number, total_cents, paid_cash_cents, paid_card_cents, credit_cents, status, created_at
    FROM invoices WHERE shift_id=? ORDER BY id`).all(id);
  const expected = sh.expected_cash_cents === null || sh.expected_cash_cents === undefined ? t.expected : sh.expected_cash_cents;
  return { ok: true, shift: { ...sh, ...t, expected_cash_cents: expected,
    difference: sh.difference_cents === null || sh.difference_cents === undefined ? null : sh.difference_cents },
    moves, invoices };
}

/* ---------- cashbox ---------- */
function cashboxSummary(db, f = {}) {
  const from = f.from || '';
  const to = f.to || '';
  const lastClosed = db.prepare("SELECT * FROM shifts WHERE status='closed' ORDER BY closed_at DESC LIMIT 1").get();
  const base = lastClosed ? (lastClosed.counted_cash_cents || 0) : money(Number(getSetting(db, 'cashbox_opening_cents', '0')));
  const after = lastClosed ? lastClosed.closed_at : '';
  const w = (col) => `(${col} >= $from OR $from='') AND (${col} <= $to OR $to='')`;
  const row = db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN kind='sale' AND method='cash' THEN amount_cents ELSE 0 END),0) sales_cash,
      COALESCE(SUM(CASE WHEN kind='sale' AND method<>'cash' THEN amount_cents ELSE 0 END),0) sales_card,
      COALESCE(SUM(CASE WHEN kind='collection' THEN amount_cents ELSE 0 END),0) collections,
      COALESCE(SUM(CASE WHEN kind='deposit' THEN amount_cents ELSE 0 END),0) deposits,
      COALESCE(-SUM(CASE WHEN kind='expense' AND method='cash' THEN amount_cents ELSE 0 END),0) expenses,
      COALESCE(-SUM(CASE WHEN kind='withdrawal' THEN amount_cents ELSE 0 END),0) withdrawals,
      COALESCE(-SUM(CASE WHEN kind='purchase_payment' AND method='cash' THEN amount_cents ELSE 0 END),0) purchase_payments,
      COALESCE(-SUM(CASE WHEN kind='refund' THEN amount_cents ELSE 0 END),0) refunds,
      COALESCE(SUM(CASE WHEN method='cash' THEN amount_cents ELSE 0 END),0) cash_net
    FROM cashbox_movements WHERE kind<>'opening' AND ${w('created_at')}`).get({ from, to });
  const openShiftRow = db.prepare("SELECT * FROM shifts WHERE status='open' ORDER BY id DESC LIMIT 1").get();
  const receipts = money(row.sales_cash + row.collections + row.deposits);
  const payments = money(row.expenses + row.withdrawals + row.purchase_payments + row.refunds);
  const expected = money(base + row.cash_net);
  const actual = openShiftRow ? (shiftTotals(db, openShiftRow.id).expected) : null;
  const counted = openShiftRow ? null : (lastClosed ? lastClosed.counted_cash_cents : null);
  return { ok: true, summary: {
    opening_balance_cents: base, since: after || null,
    receipts_cents: receipts, payments_cents: payments,
    sales_cash_cents: money(row.sales_cash), sales_card_cents: money(row.sales_card),
    collections_cents: money(row.collections), deposits_cents: money(row.deposits),
    expenses_cents: money(row.expenses), withdrawals_cents: money(row.withdrawals),
    purchase_payments_cents: money(row.purchase_payments), refunds_cents: money(row.refunds),
    expected_cents: expected,
    actual_cents: counted === null ? actual : counted,
    difference_cents: counted === null ? null : money(counted - expected),
    open_shift_id: openShiftRow ? openShiftRow.id : null,
  } };
}

function cashboxMovements(db, f = {}) {
  const rows = db.prepare(`SELECT c.*, u.name AS user_name, s.id AS shift
    FROM cashbox_movements c LEFT JOIN users u ON u.id=c.user_id LEFT JOIN shifts s ON s.id=c.shift_id
    WHERE ($from='' OR c.created_at >= $from) AND ($to='' OR c.created_at <= $to)
      AND ($kind='' OR c.kind = $kind)
    ORDER BY c.id DESC LIMIT 500`).all({ from: f.from || '', to: f.to || '', kind: f.kind || '' });
  return { ok: true, movements: rows };
}

function cashMove(db, { kind, method, amount_cents, note, ref_type, ref_id }, user) {
  const ts = now();
  const info = db.prepare(`INSERT INTO cashbox_movements (kind, method, amount_cents, ref_type, ref_id, note, user_id, shift_id, created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(kind, method || 'cash', money(amount_cents), ref_type || null, ref_id || null, note || null, user.id, shiftIdFor(db, user), ts);
  return info.lastInsertRowid;
}

function withdraw(db, { amount_cents, note }, user) {
  const amount = money(amount_cents);
  if (amount <= 0) return { ok: false, error: 'المبلغ لازم يكون أكبر من صفر' };
  if (!note || !String(note).trim()) return { ok: false, error: 'سبب السحب مطلوب' };
  const id = cashMove(db, { kind: 'withdrawal', method: 'cash', amount_cents: -amount, note }, user);
  audit(db, user, 'cash.withdraw', 'cashbox_movements', id, { amount_cents: amount, note });
  return { ok: true, id };
}

function deposit(db, { amount_cents, note }, user) {
  const amount = money(amount_cents);
  if (amount <= 0) return { ok: false, error: 'المبلغ لازم يكون أكبر من صفر' };
  const id = cashMove(db, { kind: 'deposit', method: 'cash', amount_cents: amount, note }, user);
  audit(db, user, 'cash.deposit', 'cashbox_movements', id, { amount_cents: amount, note: note || null });
  return { ok: true, id };
}

/* ---------- expense categories + expenses ---------- */
const SEED_EXPENSE_CATEGORIES = ['الإيجار', 'الكهرباء والمياه', 'الرواتب', 'النقل والشحن', 'الصيانة', 'الضيافة والمستلزمات', 'مصروفات أخرى'];

function seedExpenseCategories(db) {
  const n = db.prepare('SELECT COUNT(*) n FROM expense_categories').get().n;
  if (n > 0) return;
  const ins = db.prepare('INSERT INTO expense_categories (name) VALUES (?)');
  SEED_EXPENSE_CATEGORIES.forEach((name) => ins.run(name));
}

function listExpenseCategories(db) {
  const rows = db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM expenses e WHERE e.category_id=c.id) used FROM expense_categories c ORDER BY c.id`).all();
  return { ok: true, categories: rows };
}

/* Names are compared after trimming and without case, so "حراسة", " حراسة " and
   "HARESSA" vs "haressa" cannot both exist. The row and its audit line are written in one
   transaction, and a database error is reported as an error, never as a success. */
const DUP_CATEGORY = 'فيه تصنيف بنفس الاسم بالفعل';
function saveExpenseCategory(db, c, user) {
  const name = String(c.name == null ? '' : c.name).trim();
  if (!name) return { ok: false, error: 'اسم التصنيف مطلوب' };
  const id = c.id ? Number(c.id) : null;
  try {
    const clash = db.prepare('SELECT id, name FROM expense_categories WHERE lower(trim(name)) = lower(?) AND id IS NOT ?').get(name, id);
    if (clash) return { ok: false, error: DUP_CATEGORY + ' (' + clash.name + ')' };
    if (id) {
      const old = db.prepare('SELECT * FROM expense_categories WHERE id=?').get(id);
      if (!old) return { ok: false, error: 'التصنيف مش موجود' };
      db.transaction(() => {
        db.prepare('UPDATE expense_categories SET name=? WHERE id=?').run(name, id);
        audit(db, user, 'expense_category.update', 'expense_categories', id, { old: old.name, new: name });
      })();
      return { ok: true, id, name };
    }
    const newId = db.transaction(() => {
      const info = db.prepare('INSERT INTO expense_categories (name) VALUES (?)').run(name);
      audit(db, user, 'expense_category.create', 'expense_categories', info.lastInsertRowid, { name });
      return info.lastInsertRowid;
    })();
    return { ok: true, id: newId, name };
  } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) return { ok: false, error: DUP_CATEGORY };
    return { ok: false, error: 'مش قادر أحفظ التصنيف: ' + (e && e.message ? e.message : 'خطأ غير معروف') };
  }
}

function deleteExpenseCategory(db, id, user) {
  const used = db.prepare('SELECT COUNT(*) n FROM expenses WHERE category_id=?').get(id).n;
  if (used > 0) return { ok: false, error: 'التصنيف مستخدم في ' + used + ' مصروف — مش هينفع يتمسح' };
  const old = db.prepare('SELECT * FROM expense_categories WHERE id=?').get(id);
  if (!old) return { ok: false, error: 'التصنيف مش موجود' };
  db.prepare('DELETE FROM expense_categories WHERE id=?').run(id);
  audit(db, user, 'expense_category.delete', 'expense_categories', id, { name: old.name });
  return { ok: true };
}

function createExpense(db, e, user) {
  const amount = money(e.amount_cents);
  if (amount <= 0) return { ok: false, error: 'المبلغ لازم يكون أكبر من صفر' };
  const cat = e.category_id ? db.prepare('SELECT * FROM expense_categories WHERE id=?').get(e.category_id) : null;
  if (!cat) return { ok: false, error: 'اختار تصنيف المصروف' };
  const method = ['cash', 'wallet'].includes(e.method) ? e.method : 'cash';
  const spent_at = (e.spent_at || '').trim() || day(now());
  const ts = now();
  const tx = db.transaction(() => {
    const info = db.prepare(`INSERT INTO expenses (category_id, amount_cents, method, note, user_id, created_at, spent_at, shift_id)
      VALUES (?,?,?,?,?,?,?,?)`).run(cat.id, amount, method, e.note || null, user.id, ts, spent_at, shiftIdFor(db, user));
    const id = info.lastInsertRowid;
    if (method === 'cash') cashMove(db, { kind: 'expense', method: 'cash', amount_cents: -amount, note: 'مصروف: ' + cat.name + (e.note ? ' — ' + e.note : ''), ref_type: 'expense', ref_id: id }, user);
    audit(db, user, 'expense.create', 'expenses', id, { category: cat.name, amount_cents: amount, method, spent_at });
    return id;
  });
  return { ok: true, id: tx() };
}

function updateExpense(db, e, user) {
  const old = db.prepare('SELECT * FROM expenses WHERE id=?').get(e.id);
  if (!old) return { ok: false, error: 'المصروف مش موجود' };
  const amount = money(e.amount_cents === undefined ? old.amount_cents : e.amount_cents);
  if (amount <= 0) return { ok: false, error: 'المبلغ لازم يكون أكبر من صفر' };
  const cat = e.category_id ? db.prepare('SELECT * FROM expense_categories WHERE id=?').get(e.category_id) : null;
  if (!cat) return { ok: false, error: 'اختار تصنيف المصروف' };
  const method = ['cash', 'wallet'].includes(e.method) ? e.method : old.method;
  db.prepare('UPDATE expenses SET category_id=?, amount_cents=?, method=?, note=?, spent_at=?, edited_by=? WHERE id=?')
    .run(cat.id, amount, method, e.note === undefined ? old.note : e.note, (e.spent_at || old.spent_at), user.id, old.id);
  audit(db, user, 'expense.update', 'expenses', old.id, {
    old: { category_id: old.category_id, amount_cents: old.amount_cents, method: old.method, note: old.note, spent_at: old.spent_at },
    new: { category_id: cat.id, amount_cents: amount, method, note: e.note === undefined ? old.note : e.note, spent_at: e.spent_at || old.spent_at } });
  return { ok: true, id: old.id };
}

function listExpenses(db, f = {}) {
  const rows = db.prepare(`SELECT e.*, c.name AS category_name, u.name AS user_name
    FROM expenses e LEFT JOIN expense_categories c ON c.id=e.category_id LEFT JOIN users u ON u.id=e.user_id
    WHERE (COALESCE(e.spent_at, substr(e.created_at,1,10)) >= $from OR $from='')
      AND (COALESCE(e.spent_at, substr(e.created_at,1,10)) <= $to OR $to='')
      AND ($cat=0 OR e.category_id = $cat)
      AND ($q='' OR COALESCE(e.note,'') LIKE '%'||$q||'%' OR COALESCE(c.name,'') LIKE '%'||$q||'%')
    ORDER BY e.id DESC LIMIT 500`).all({ from: f.from || '', to: f.to || '', cat: Number(f.category_id || 0), q: f.q || '' });
  const total = rows.reduce((s, r) => s + r.amount_cents, 0);
  return { ok: true, expenses: rows, total_cents: total };
}

/* ---------- customer collections ---------- */
function nextPaymentNumber(db) {
  const n = db.prepare("SELECT COUNT(*) n FROM customer_payments").get().n + 1;
  return 'PAY-' + String(n).padStart(4, '0');
}

function createCustomerPayment(db, p, user) {
  const amount = money(p.amount_cents);
  if (amount <= 0) return { ok: false, error: 'المبلغ لازم يكون أكبر من صفر' };
  const cust = db.prepare('SELECT * FROM customers WHERE id=?').get(p.customer_id);
  if (!cust) return { ok: false, error: 'اختار عميل' };
  if (amount > cust.balance_cents) {
    return { ok: false, error: 'المبلغ أكبر من المديونية — المستحق على العميل ' + (cust.balance_cents / 100).toFixed(2) + ' ج.م' };
  }
  const method = ['cash', 'wallet'].includes(p.method) ? p.method : 'cash';
  const ts = now();
  const number = nextPaymentNumber(db);
  const tx = db.transaction(() => {
    const info = db.prepare(`INSERT INTO customer_payments (number, customer_id, amount_cents, method, note, user_id, shift_id, created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(number, cust.id, amount, method, p.note || null, user.id, shiftIdFor(db, user), ts);
    const id = info.lastInsertRowid;
    db.prepare('UPDATE customers SET balance_cents = balance_cents - ? WHERE id=?').run(amount, cust.id);
    if (method === 'cash') cashMove(db, { kind: 'collection', method: 'cash', amount_cents: amount, note: 'تحصيل من ' + cust.name + ' — ' + number, ref_type: 'customer_payment', ref_id: id }, user);
    else cashMove(db, { kind: 'collection', method, amount_cents: amount, note: 'تحصيل من ' + cust.name + ' — ' + number, ref_type: 'customer_payment', ref_id: id }, user);
    audit(db, user, 'customer.payment', 'customers', cust.id, { number, amount_cents: amount, method,
      old_balance: cust.balance_cents, new_balance: cust.balance_cents - amount });
    return id;
  });
  const id = tx();
  const row = db.prepare(`SELECT p.*, c.name AS customer_name, u.name AS user_name FROM customer_payments p
    LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN users u ON u.id=p.user_id WHERE p.id=?`).get(id);
  const after = db.prepare('SELECT balance_cents FROM customers WHERE id=?').get(cust.id);
  return { ok: true, payment: row, balance_cents: after.balance_cents };
}

function listCustomerPayments(db, f = {}) {
  const rows = db.prepare(`SELECT p.*, c.name AS customer_name, u.name AS user_name FROM customer_payments p
    LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN users u ON u.id=p.user_id
    WHERE ($from='' OR p.created_at >= $from) AND ($to='' OR p.created_at <= $to) AND ($customer=0 OR p.customer_id=$customer)
    ORDER BY p.id DESC LIMIT 300`).all({ from: f.from || '', to: f.to || '', customer: Number(f.customer_id || 0) });
  return { ok: true, payments: rows };
}

/* ---------- reports centre ---------- */
function R(db, f, key) {
  const from = f.from || '';
  const to = f.to || '';
  const q = (f.q || '').trim();
  const params = { from, to, q };
  const range = (col) => `(${col} >= $from OR $from='') AND (${col} <= $to OR $to='')`;
  const like = (col) => `($q='' OR COALESCE(${col},'') LIKE '%'||$q||'%')`;
  switch (key) {
    case 'sales': {
      const rows = db.prepare(`SELECT i.number, i.created_at, i.total_cents, i.discount_cents, i.paid_cash_cents, i.paid_card_cents,
          i.credit_cents, i.cost_cents, i.status, COALESCE(c.name,'—') AS customer, u.name AS user_name
        FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id LEFT JOIN users u ON u.id=i.user_id
        WHERE ${range('i.created_at')} AND (${like('i.number')} OR ${like('c.name')})
        ORDER BY i.id DESC LIMIT 1000`).all(params);
      const live = rows.filter((r) => r.status === 'committed');
      return { key, title: 'تقرير المبيعات',
        columns: [{ k: 'number', t: 'الفاتورة' }, { k: 'created_at', t: 'التاريخ' }, { k: 'customer', t: 'العميل' },
          { k: 'total_cents', t: 'الإجمالي', money: true }, { k: 'discount_cents', t: 'الخصم', money: true },
          { k: 'paid_cash_cents', t: 'نقدي', money: true },
          { k: 'credit_cents', t: 'آجل', money: true }, { k: 'status', t: 'الحالة' }, { k: 'user_name', t: 'الكاشير' }],
        rows,
        totals: { count: live.length, total_cents: live.reduce((s, r) => s + r.total_cents, 0),
          discount_cents: live.reduce((s, r) => s + r.discount_cents, 0),
          cash_cents: live.reduce((s, r) => s + r.paid_cash_cents, 0),
          card_cents: live.reduce((s, r) => s + r.paid_card_cents, 0),
          credit_cents: live.reduce((s, r) => s + r.credit_cents, 0),
          cancelled: rows.length - live.length } };
    }
    case 'profit': {
      const s = db.prepare(`SELECT COALESCE(SUM(total_cents),0) rev, COALESCE(SUM(cost_cents),0) cost, COUNT(*) n
        FROM invoices WHERE status='committed' AND ${range('created_at')}`).get({ from, to });
      const e = db.prepare(`SELECT COALESCE(SUM(amount_cents),0) t FROM expenses
        WHERE ${range("COALESCE(spent_at, substr(created_at,1,10))")}`).get({ from, to });
      const r = db.prepare(`SELECT COALESCE(SUM(total_cents),0) t FROM sale_returns WHERE ${range('created_at')}`).get({ from, to });
      const gross = s.rev - s.cost - r.t;
      const rows = db.prepare(`SELECT substr(i.created_at,1,10) d, COUNT(*) n, COALESCE(SUM(i.total_cents),0) rev,
          COALESCE(SUM(i.cost_cents),0) cost, COALESCE(SUM(i.total_cents - i.cost_cents),0) profit
        FROM invoices i WHERE i.status='committed' AND ${range('i.created_at')}
        GROUP BY d ORDER BY d DESC LIMIT 400`).all({ from, to });
      return { key, title: 'تقرير الأرباح',
        columns: [{ k: 'd', t: 'اليوم' }, { k: 'n', t: 'فواتير' }, { k: 'rev', t: 'المبيعات', money: true },
          { k: 'cost', t: 'التكلفة', money: true }, { k: 'profit', t: 'الربح', money: true }],
        rows,
        totals: { sales_cents: s.rev, cost_cents: s.cost, returns_cents: r.t, gross_profit_cents: gross,
          expenses_cents: e.t, net_profit_cents: gross - e.t, invoices: s.n } };
    }
    case 'purchases': {
      const rows = db.prepare(`SELECT p.number, p.created_at, s.name AS supplier, p.subtotal_cents, p.paid_cents, p.credit_cents, p.pay_method, u.name AS user_name
        FROM purchases p LEFT JOIN suppliers s ON s.id=p.supplier_id LEFT JOIN users u ON u.id=p.user_id
        WHERE ${range('p.created_at')} AND (${like('p.number')} OR ${like('s.name')}) ORDER BY p.id DESC LIMIT 800`).all(params);
      const pays = db.prepare(`SELECT COALESCE(SUM(amount_cents),0) t FROM supplier_payments WHERE ${range('created_at')}`).get({ from, to });
      const rets = db.prepare(`SELECT COALESCE(SUM(total_cents),0) t FROM purchase_returns WHERE ${range('created_at')}`).get({ from, to });
      return { key, title: 'تقرير المشتريات',
        columns: [{ k: 'number', t: 'فاتورة الشراء' }, { k: 'created_at', t: 'التاريخ' }, { k: 'supplier', t: 'المورد' },
          { k: 'subtotal_cents', t: 'الإجمالي', money: true }, { k: 'paid_cents', t: 'مدفوع', money: true },
          { k: 'credit_cents', t: 'آجل', money: true }, { k: 'user_name', t: 'المستخدم' }],
        rows,
        totals: { count: rows.length, total_cents: rows.reduce((s, r) => s + r.subtotal_cents, 0),
          paid_cents: rows.reduce((s, r) => s + r.paid_cents, 0), credit_cents: rows.reduce((s, r) => s + r.credit_cents, 0),
          supplier_payments_cents: pays.t, returns_cents: rets.t } };
    }
    case 'inventory': {
      const rows = db.prepare(`SELECT p.sku, p.name, COALESCE(c.name,'—') AS category,
          COALESCE(st.qty_milli,0) AS qty_milli, p.cost_cents, p.retail_price_cents, p.min_stock_milli,
          ROUND(COALESCE(st.qty_milli,0) * p.cost_cents / 1000) AS stock_cost_cents,
          ROUND(COALESCE(st.qty_milli,0) * p.retail_price_cents / 1000) AS stock_retail_cents
        FROM products p LEFT JOIN categories c ON c.id=p.category_id
        LEFT JOIN (SELECT product_id, SUM(qty_milli) qty_milli FROM stock GROUP BY product_id) st ON st.product_id=p.id
        WHERE p.is_active=1 AND ${like('p.name')}
        ORDER BY p.name LIMIT 2000`).all(params);
      return { key, title: 'تقرير المخزون',
        columns: [{ k: 'sku', t: 'الكود' }, { k: 'name', t: 'الصنف' }, { k: 'category', t: 'التصنيف' },
          { k: 'qty_milli', t: 'الكمية', qty: true }, { k: 'cost_cents', t: 'متوسط التكلفة', money: true },
          { k: 'retail_price_cents', t: 'سعر البيع', money: true }, { k: 'stock_cost_cents', t: 'قيمة المخزون (تكلفة)', money: true },
          { k: 'stock_retail_cents', t: 'قيمة المخزون (بيع)', money: true }],
        rows,
        totals: { items: rows.length, stock_cost_cents: rows.reduce((s, r) => s + r.stock_cost_cents, 0),
          stock_retail_cents: rows.reduce((s, r) => s + r.stock_retail_cents, 0),
          low: rows.filter((r) => r.qty_milli <= r.min_stock_milli).length,
          out: rows.filter((r) => r.qty_milli <= 0).length } };
    }
    case 'products': {
      const rows = db.prepare(`SELECT p.name, p.sku, COALESCE(SUM(l.qty_milli),0) qty_milli,
          COALESCE(SUM(l.line_total_cents),0) revenue_cents,
          COALESCE(SUM(l.line_total_cents - (l.unit_cost_cents * l.qty_milli / 1000)),0) profit_cents
        FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id AND i.status='committed'
        JOIN products p ON p.id=l.product_id
        WHERE ${range('i.created_at')} AND ${like('p.name')}
        GROUP BY p.id ORDER BY revenue_cents DESC LIMIT 1000`).all(params);
      return { key, title: 'أداء المنتجات',
        columns: [{ k: 'sku', t: 'الكود' }, { k: 'name', t: 'الصنف' }, { k: 'qty_milli', t: 'الكمية المباعة', qty: true },
          { k: 'revenue_cents', t: 'الإيراد', money: true }, { k: 'profit_cents', t: 'الربح', money: true }],
        rows,
        totals: { products: rows.length, revenue_cents: rows.reduce((s, r) => s + r.revenue_cents, 0),
          profit_cents: rows.reduce((s, r) => s + r.profit_cents, 0) } };
    }
    case 'customers': {
      const rows = db.prepare(`SELECT c.name, c.phone, c.balance_cents, c.credit_limit_cents,
          (c.credit_limit_cents - c.balance_cents) AS available_cents
        FROM customers c WHERE c.is_active=1 AND ${like('c.name')} ORDER BY c.balance_cents DESC LIMIT 1000`).all(params);
      return { key, title: 'تقرير العملاء ومديونياتهم',
        columns: [{ k: 'name', t: 'العميل' }, { k: 'phone', t: 'التليفون' }, { k: 'balance_cents', t: 'المديونية', money: true },
          { k: 'credit_limit_cents', t: 'حد الائتمان', money: true }, { k: 'available_cents', t: 'المتاح', money: true }],
        rows,
        totals: { customers: rows.length, balance_cents: rows.reduce((s, r) => s + r.balance_cents, 0),
          over_limit: rows.filter((r) => r.available_cents < 0).length } };
    }
    case 'suppliers': {
      const rows = db.prepare(`SELECT s.name, s.phone, s.balance_cents,
          (SELECT COALESCE(SUM(subtotal_cents),0) FROM purchases p WHERE p.supplier_id=s.id AND p.status='committed' AND ${range('p.created_at')}) AS purchases_cents
        FROM suppliers s WHERE s.is_active=1 AND ${like('s.name')} ORDER BY s.balance_cents DESC LIMIT 1000`).all(params);
      return { key, title: 'تقرير الموردين والمستحقات',
        columns: [{ k: 'name', t: 'المورد' }, { k: 'phone', t: 'التليفون' }, { k: 'purchases_cents', t: 'مشتريات الفترة', money: true },
          { k: 'balance_cents', t: 'المستحق له', money: true }],
        rows, totals: { suppliers: rows.length, balance_cents: rows.reduce((s, r) => s + r.balance_cents, 0) } };
    }
    case 'expenses': {
      const rows = db.prepare(`SELECT COALESCE(c.name,'—') AS category, COUNT(*) n, COALESCE(SUM(e.amount_cents),0) amount_cents
        FROM expenses e LEFT JOIN expense_categories c ON c.id=e.category_id
        WHERE ${range("COALESCE(e.spent_at, substr(e.created_at,1,10))")} AND ${like('c.name')}
        GROUP BY e.category_id ORDER BY amount_cents DESC`).all(params);
      const detail = db.prepare(`SELECT e.created_at, COALESCE(e.spent_at, substr(e.created_at,1,10)) spent_at, COALESCE(c.name,'—') AS category,
          e.amount_cents, e.method, e.note, u.name AS user_name
        FROM expenses e LEFT JOIN expense_categories c ON c.id=e.category_id LEFT JOIN users u ON u.id=e.user_id
        WHERE ${range("COALESCE(e.spent_at, substr(e.created_at,1,10))")} AND ${like('c.name')} ORDER BY e.id DESC LIMIT 1000`).all(params);
      return { key, title: 'تقرير المصروفات',
        columns: [{ k: 'category', t: 'التصنيف' }, { k: 'n', t: 'عدد المصروفات' }, { k: 'amount_cents', t: 'الإجمالي', money: true }],
        rows, detail,
        totals: { categories: rows.length, amount_cents: rows.reduce((s, r) => s + r.amount_cents, 0) } };
    }
    case 'financial': {
      const s = db.prepare(`SELECT COALESCE(SUM(total_cents),0) t, COALESCE(SUM(paid_cash_cents),0) cash, COALESCE(SUM(paid_card_cents),0) card,
          COALESCE(SUM(credit_cents),0) credit FROM invoices WHERE status='committed' AND ${range('created_at')}`).get({ from, to });
      const col = db.prepare(`SELECT COALESCE(SUM(amount_cents),0) t FROM customer_payments WHERE ${range('created_at')}`).get({ from, to });
      const exp = db.prepare(`SELECT COALESCE(SUM(amount_cents),0) t FROM expenses WHERE ${range("COALESCE(spent_at, substr(created_at,1,10))")}`).get({ from, to });
      const wd = db.prepare(`SELECT COALESCE(SUM(amount_cents),0) t FROM cashbox_movements WHERE kind='withdrawal' AND ${range('created_at')}`).get({ from, to });
      const dp = db.prepare(`SELECT COALESCE(SUM(amount_cents),0) t FROM cashbox_movements WHERE kind='deposit' AND ${range('created_at')}`).get({ from, to });
      const sup = db.prepare(`SELECT COALESCE(SUM(amount_cents),0) t FROM supplier_payments WHERE ${range('created_at')}`).get({ from, to });
      const ret = db.prepare(`SELECT COALESCE(SUM(total_cents),0) t FROM sale_returns WHERE ${range('created_at')}`).get({ from, to });
      const rows = [
        { item: 'إيرادات تشغيلية (مبيعات)', amount_cents: s.t, note: 'بتتحسب في الربح' },
        { item: 'تحصيلات من العملاء', amount_cents: col.t, note: 'مش ربح — بتقفل مديونية قديمة' },
        { item: 'إيداعات نقدية في الخزينة', amount_cents: dp.t, note: 'رأس مال أو تحويل — مش إيراد' },
        { item: 'مرتجعات بيع', amount_cents: -ret.t, note: 'بتقلل الإيراد' },
        { item: 'مصروفات', amount_cents: -exp.t, note: 'بتقلل الربح' },
        { item: 'سداد موردين', amount_cents: -sup.t, note: 'مش مصروف — بتقفل مستحق' },
        { item: 'سحب من الخزينة', amount_cents: -wd.t, note: 'تحويل مالك — مش مصروف' },
      ];
      return { key, title: 'التقرير المالي',
        columns: [{ k: 'item', t: 'البند' }, { k: 'amount_cents', t: 'المبلغ', money: true }, { k: 'note', t: 'ملاحظة' }],
        rows,
        totals: { sales_cents: s.t, cash_cents: s.cash, card_cents: s.card, credit_cents: s.credit,
          collections_cents: col.t, expenses_cents: exp.t, net_profit_cents: s.t - ret.t - exp.t } };
    }
    case 'shifts': {
      const rows = db.prepare(`SELECT s.id, u.name AS user_name, s.opened_at, s.closed_at, s.opening_cash_cents,
          s.expected_cash_cents, s.counted_cash_cents, s.difference_cents, s.difference_reason, s.status
        FROM shifts s LEFT JOIN users u ON u.id=s.user_id
        WHERE ${range('s.opened_at')} AND ${like('u.name')} ORDER BY s.id DESC LIMIT 500`).all(params);
      return { key, title: 'تقرير الورديات',
        columns: [{ k: 'id', t: '#' }, { k: 'user_name', t: 'المستخدم' }, { k: 'opened_at', t: 'الفتح' }, { k: 'closed_at', t: 'الإغلاق' },
          { k: 'opening_cash_cents', t: 'افتتاحي', money: true }, { k: 'expected_cash_cents', t: 'متوقع', money: true },
          { k: 'counted_cash_cents', t: 'فعلي', money: true }, { k: 'difference_cents', t: 'الفرق', money: true },
          { k: 'status', t: 'الحالة' }],
        rows,
        totals: { shifts: rows.length, open: rows.filter((r) => r.status === 'open').length,
          shortage_cents: rows.filter((r) => (r.difference_cents || 0) < 0).reduce((s, r) => s + r.difference_cents, 0),
          overage_cents: rows.filter((r) => (r.difference_cents || 0) > 0).reduce((s, r) => s + r.difference_cents, 0) } };
    }
    default:
      return { ok: false, error: 'تقرير غير معروف' };
  }
}

const REPORTS = [
  ['sales', 'المبيعات'], ['profit', 'الأرباح'], ['purchases', 'المشتريات'], ['inventory', 'المخزون'],
  ['products', 'أداء المنتجات'], ['customers', 'ديون العملاء'], ['suppliers', 'مستحقات الموردين'],
  ['expenses', 'المصروفات'], ['financial', 'التقرير المالي'], ['shifts', 'الورديات'],
];

function report(db, key, f = {}) {
  const r = R(db, f, key);
  return r.ok === false ? r : { ok: true, report: r, list: REPORTS.map(([k, t]) => ({ key: k, title: t })) };
}

/* ---------- audit log ---------- */
function listAudit(db, f = {}) {
  const rows = db.prepare(`SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id
    WHERE ($from='' OR a.created_at >= $from) AND ($to='' OR a.created_at <= $to)
      AND ($user='' OR a.user_id = $user)
      AND ($action='' OR a.action = $action)
      AND ($q='' OR a.action LIKE '%'||$q||'%' OR COALESCE(a.entity,'') LIKE '%'||$q||'%'
           OR COALESCE(u.name,'') LIKE '%'||$q||'%' OR COALESCE(a.details,'') LIKE '%'||$q||'%')
    ORDER BY a.id DESC LIMIT 800`).all({ from: f.from || '', to: f.to || '', q: f.q || '', user: f.user ? Number(f.user) : '', action: f.action || '' });
  /* details_obj is the payload as an object, so the screen never parses JSON itself and a
     double-encoded legacy row reads the same as a new one. `details` stays as the raw column. */
  /* the filter bar needs to know what it can offer: the people who have rows, and the actions that
     exist in the log, each with its own count */
  const users = db.prepare(`SELECT u.id, u.name, COUNT(a.id) n FROM audit_log a JOIN users u ON u.id=a.user_id GROUP BY u.id ORDER BY u.name`).all();
  const actions = db.prepare(`SELECT a.action, COUNT(*) n FROM audit_log a GROUP BY a.action ORDER BY n DESC`).all();
  return { ok: true, rows: rows.map((r) => ({ ...r, details_obj: S.parseDetails(r.details) })), users, actions };
}

module.exports = {
  ensureSchema, seedExpenseCategories, currentShift, openShift, closeShift, setShiftOpening, listShifts, shiftReport, shiftTotals, shiftIdFor,
  cashboxSummary, cashboxMovements, withdraw, deposit, cashMove,
  listExpenseCategories, saveExpenseCategory, deleteExpenseCategory, createExpense, updateExpense, listExpenses,
  createCustomerPayment, listCustomerPayments, report, REPORTS, listAudit,
};

/* ---------- schema additions (idempotent) ---------- */
function ensureSchema(db) {
  const add = (table, col, def) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  add('users', 'failed_logins', 'INTEGER NOT NULL DEFAULT 0');
  add('users', 'locked_until', 'TEXT');
  add('shifts', 'expected_cash_cents', 'INTEGER');
  add('shifts', 'difference_cents', 'INTEGER');
  add('shifts', 'difference_reason', 'TEXT');
  add('shifts', 'closed_by', 'INTEGER');
  add('purchases', 'client_token', 'TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_purchases_token ON purchases(client_token) WHERE client_token IS NOT NULL');
  add('expenses', 'spent_at', 'TEXT');
  add('expenses', 'shift_id', 'INTEGER');
  add('expenses', 'edited_by', 'INTEGER');
  add('audit_log', 'old_value', 'TEXT');
  add('audit_log', 'new_value', 'TEXT');
  add('audit_log', 'reason', 'TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS customer_payments (
    id          INTEGER PRIMARY KEY,
    number      TEXT NOT NULL UNIQUE,
    customer_id INTEGER NOT NULL REFERENCES customers(id),
    amount_cents INTEGER NOT NULL,
    method      TEXT NOT NULL DEFAULT 'cash',
    note        TEXT,
    user_id     INTEGER NOT NULL REFERENCES users(id),
    shift_id    INTEGER REFERENCES shifts(id),
    created_at  TEXT NOT NULL)`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_cpay_date ON customer_payments(created_at)');
  seedExpenseCategories(db);
}
