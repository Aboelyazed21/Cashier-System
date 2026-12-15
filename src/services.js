'use strict';
/* Business logic for phase 1. Every function takes (db, ...) and never touches the UI. */
const { checkPassword, hashPassword, now } = require('./db');

const getSetting = (db, key, dflt) => {
  const r = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return r ? r.value : dflt;
};
const settingsAll = (db) => Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));

/* audit_log.details holds ONE level of JSON: a plain object written as a single JSON string.
   Older code handed `audit` an already-stringified payload, so those rows ended up with a JSON
   string inside the JSON column and read back as escaped text. `encodeDetails` normalises whatever
   it is given to a single encoding, so new rows are always one level deep. */
function encodeDetails(details) {
  if (details === null || details === undefined) return null;
  let v = details;
  for (let i = 0; i < 4 && typeof v === 'string'; i++) {
    const text = v.trim();
    if (!text) return null;
    try { v = JSON.parse(text); } catch (e) { return JSON.stringify({ text: v }); }
  }
  if (typeof v === 'string') return JSON.stringify({ text: v });
  try { return JSON.stringify(v); } catch (e) { return null; }
}

/* The read side. Returns the stored payload as an object, decoding a double-encoded legacy row
   once so old history reads like new history. Never throws: a row that is not JSON comes back as
   { text: <raw> } and an empty row as null. */
function parseDetails(raw) {
  if (raw === null || raw === undefined) return null;
  let v = raw;
  for (let i = 0; i < 4 && typeof v === 'string'; i++) {
    const text = v.trim();
    if (!text) return null;
    try { v = JSON.parse(text); } catch (e) { return { text: String(raw) }; }
  }
  if (v && typeof v === 'object') return v;
  return { text: String(v) };
}

function audit(db, user, action, entity, entityId, details) {
  db.prepare('INSERT INTO audit_log (user_id, action, entity, entity_id, details, created_at) VALUES (?,?,?,?,?,?)')
    .run(user ? user.id : null, action, entity || null, entityId || null, encodeDetails(details), now());
}

/* ---------------- products ---------------- */
const PRODUCT_SELECT = `
  SELECT p.*, c.name AS category_name, s.name AS subcategory_name, u.name AS unit_name,
         COALESCE(st.qty_milli,0) AS stock_milli
  FROM products p
  LEFT JOIN categories c ON c.id = p.category_id
  LEFT JOIN categories s ON s.id = p.subcategory_id
  LEFT JOIN units u ON u.id = p.unit_id
  LEFT JOIN stock st ON st.product_id = p.id AND st.warehouse_id = 1`;

function listProducts(db, f = {}) {
  let sql = PRODUCT_SELECT;
  const where = [];
  const args = [];
  if (f.q) { where.push('(p.name LIKE ? OR p.sku LIKE ? OR p.barcode LIKE ? OR p.custom_barcode LIKE ?)'); const q = '%' + f.q + '%'; args.push(q, q, q, q); }
  if (f.category_id) { where.push('(p.category_id = ? OR p.subcategory_id = ?)'); args.push(f.category_id, f.category_id); }
  if (f.status === 'active') where.push('p.is_active = 1');
  if (f.status === 'inactive') where.push('p.is_active = 0');
  if (f.stock === 'low') where.push('COALESCE(st.qty_milli,0) > 0 AND COALESCE(st.qty_milli,0) <= p.min_stock_milli');
  if (f.stock === 'out') where.push('COALESCE(st.qty_milli,0) <= 0');
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY p.name LIMIT 500';
  return db.prepare(sql).all(...args);
}

function getProduct(db, id) {
  return db.prepare(PRODUCT_SELECT + ' WHERE p.id = ?').get(id);
}

function saveProduct(db, data, user) {
  const id = data.id || null;
  const clean = {
    sku: String(data.sku || '').trim(),
    barcode: (String(data.barcode || '').trim() || null),
    custom_barcode: (String(data.custom_barcode || '').trim() || null),
    name: String(data.name || '').trim(),
    description: data.description || null,
    category_id: data.category_id || null,
    subcategory_id: data.subcategory_id || null,
    brand: data.brand || null,
    unit_id: data.unit_id || null,
    purchase_price_cents: Math.round(data.purchase_price_cents || 0),
    retail_price_cents: Math.round(data.retail_price_cents || 0),
    min_stock_milli: Math.round(data.min_stock_milli || 0),
    storage_location: data.storage_location || null,
    image: data.image || null,
    is_active: data.is_active === false ? 0 : 1,
  };
  if (!clean.name) return { ok: false, error: 'اسم المنتج مطلوب' };
  if (!clean.sku) return { ok: false, error: 'كود SKU مطلوب' };
  if (!clean.unit_id) return { ok: false, error: 'وحدة القياس مطلوبة' };

  const dup = (col, val) => val && db.prepare(`SELECT id, name FROM products WHERE ${col} = ? AND id IS NOT ?`).get(val, id);
  for (const [col, val, label] of [['sku', clean.sku, 'كود SKU'], ['barcode', clean.barcode, 'الباركود'], ['custom_barcode', clean.custom_barcode, 'الباركود الداخلي']]) {
    const d = dup(col, val);
    if (d) return { ok: false, error: `${label} مستخدم بالفعل في: ${d.name}` };
  }

  if (id) {
    db.prepare(`UPDATE products SET sku=@sku, barcode=@barcode, custom_barcode=@custom_barcode, name=@name, description=@description,
      category_id=@category_id, subcategory_id=@subcategory_id, brand=@brand, unit_id=@unit_id,
      purchase_price_cents=@purchase_price_cents, retail_price_cents=@retail_price_cents,
      min_stock_milli=@min_stock_milli, storage_location=@storage_location, image=@image, is_active=@is_active, updated_at=@u
      WHERE id=@id`).run({ ...clean, u: now(), id });
    audit(db, user, 'product.update', 'product', id, { name: clean.name, prices: [clean.purchase_price_cents, clean.retail_price_cents] });
  } else {
    const info = db.prepare(`INSERT INTO products (sku, barcode, custom_barcode, name, description, category_id, subcategory_id, brand, unit_id,
      purchase_price_cents, retail_price_cents, cost_cents, min_stock_milli, storage_location, image, is_active, created_at, updated_at)
      VALUES (@sku,@barcode,@custom_barcode,@name,@description,@category_id,@subcategory_id,@brand,@unit_id,
      @purchase_price_cents,@retail_price_cents,@purchase_price_cents,@min_stock_milli,@storage_location,@image,@is_active,@n,@n)`)
      .run({ ...clean, n: now() });
    db.prepare('INSERT OR IGNORE INTO stock (product_id, warehouse_id, qty_milli) VALUES (?,1,0)').run(info.lastInsertRowid);
    audit(db, user, 'product.create', 'product', info.lastInsertRowid, { name: clean.name, sku: clean.sku });
    return { ok: true, id: info.lastInsertRowid };
  }
  return { ok: true, id };
}

function setProductActive(db, id, active, user) {
  db.prepare('UPDATE products SET is_active=?, updated_at=? WHERE id=?').run(active ? 1 : 0, now(), id);
  audit(db, user, active ? 'product.activate' : 'product.deactivate', 'product', id, {});
  return { ok: true };
}

function productMovements(db, id) {
  return db.prepare(`SELECT m.*, u.name AS user_name FROM stock_movements m LEFT JOIN users u ON u.id = m.user_id
    WHERE m.product_id = ? ORDER BY m.created_at DESC, m.id DESC LIMIT 100`).all(id);
}

function adjustStock(db, { product_id, qty_milli, kind, note }, user) {
  const p = getProduct(db, product_id);
  if (!p) return { ok: false, error: 'المنتج غير موجود' };
  const tx = db.transaction(() => {
    db.prepare('UPDATE stock SET qty_milli = qty_milli + ? WHERE product_id=? AND warehouse_id=1').run(qty_milli, product_id);
    db.prepare(`INSERT INTO stock_movements (product_id, warehouse_id, kind, qty_milli, unit_cost_cents, ref_type, note, user_id, created_at)
      VALUES (?,1,?,?,?, 'manual', ?, ?, ?)`).run(product_id, kind || 'adjustment', qty_milli, p.cost_cents, note || null, user ? user.id : null, now());
    audit(db, user, 'stock.adjust', 'product', product_id, { qty_milli, kind, note });
  });
  tx();
  return { ok: true };
}

/* Correcting a count is not a purchase and not a sale: the manager states the quantity that is really
   on the shelf, with a reason and his own password, and the difference is written as its own kind of
   movement so the الحركة list and the reports can tell it apart from a real sale or purchase. */
function setStockCount(db, { product_id, counted_milli, reason, approver_password }, user) {
  if (!user || user.role !== 'admin') return { ok: false, error: 'تعديل المخزون محتاج مدير المحل' };
  const why = String(reason || '').trim();
  if (!why) return { ok: false, error: 'اكتب سبب التعديل' };
  const counted = Number(counted_milli);
  if (!Number.isFinite(counted)) return { ok: false, error: 'الكمية مش صح' };
  if (counted < 0) return { ok: false, error: 'الكمية مينفعش تكون بالسالب' };
  const approver = verifyApprover(db, approver_password);
  if (!approver) return { ok: false, error: 'تعديل المخزون محتاج كلمة سر مدير المحل' };
  const p = getProduct(db, product_id);
  if (!p) return { ok: false, error: 'المنتج غير موجود' };
  const from = Number(db.prepare('SELECT COALESCE(qty_milli,0) q FROM stock WHERE product_id=? AND warehouse_id=1').get(product_id)?.q || 0);
  const to = Math.round(counted);
  const delta = to - from;
  const ts = now();
  const tx = db.transaction(() => {
    db.prepare(`INSERT INTO stock (product_id, warehouse_id, qty_milli) VALUES (?,1,?)
      ON CONFLICT(product_id, warehouse_id) DO UPDATE SET qty_milli = excluded.qty_milli`).run(product_id, to);
    db.prepare(`INSERT INTO stock_movements (product_id, warehouse_id, kind, qty_milli, unit_cost_cents, ref_type, note, user_id, created_at)
      VALUES (?,1,'adjustment',?,?, 'adjust', ?, ?, ?)`).run(product_id, delta, p.cost_cents, why, user.id, ts);
    audit(db, user, 'stock.adjust', 'product', product_id, { from_milli: from, to_milli: to, delta_milli: delta, reason: why, approved_by: approver.name });
  });
  tx();
  return { ok: true, from_milli: from, to_milli: to, delta_milli: delta };
}

/* moving weighted average cost — used by purchases (phase 2) and opening stock */
function applyIncomingCost(db, product_id, in_qty_milli, in_unit_cost_cents) {
  const p = db.prepare('SELECT cost_cents, COALESCE((SELECT qty_milli FROM stock WHERE product_id=? AND warehouse_id=1),0) q FROM products WHERE id=?').get(product_id, product_id);
  const oldQty = Math.max(0, p.q);
  const newQty = oldQty + in_qty_milli;
  const newCost = newQty > 0 ? Math.round((oldQty * p.cost_cents + in_qty_milli * in_unit_cost_cents) / newQty) : in_unit_cost_cents;
  db.prepare('UPDATE products SET cost_cents=? WHERE id=?').run(newCost, product_id);
  return newCost;
}

/* ---------------- categories & units ---------------- */
function listCategories(db) {
  const all = db.prepare('SELECT * FROM categories ORDER BY parent_id IS NOT NULL, name').all();
  const counts = Object.fromEntries(db.prepare('SELECT category_id id, COUNT(*) n FROM products WHERE is_active=1 GROUP BY category_id').all().map((r) => [r.id, r.n]));
  const subCounts = Object.fromEntries(db.prepare('SELECT subcategory_id id, COUNT(*) n FROM products WHERE is_active=1 GROUP BY subcategory_id').all().map((r) => [r.id, r.n]));
  const roots = all.filter((c) => !c.parent_id);
  return roots.map((c) => ({
    ...c,
    product_count: counts[c.id] || 0,
    subs: all.filter((s) => s.parent_id === c.id).map((s) => ({ ...s, product_count: subCounts[s.id] || 0 })),
  }));
}

function saveCategory(db, data, user) {
  const name = String(data.name || '').trim();
  if (!name) return { ok: false, error: 'اسم التصنيف مطلوب' };
  const parent = data.parent_id || null;
  const dup = db.prepare('SELECT id FROM categories WHERE name=? AND IFNULL(parent_id,0)=IFNULL(?,0)').get(name, parent);
  if (dup && dup.id !== data.id) return { ok: false, error: 'التصنيف موجود بالفعل' };
  if (data.id) {
    db.prepare('UPDATE categories SET name=?, parent_id=? WHERE id=?').run(name, parent, data.id);
    audit(db, user, 'category.update', 'category', data.id, { name });
    return { ok: true, id: data.id };
  }
  const info = db.prepare('INSERT INTO categories (name, parent_id, created_at) VALUES (?,?,?)').run(name, parent, now());
  audit(db, user, 'category.create', 'category', info.lastInsertRowid, { name });
  return { ok: true, id: info.lastInsertRowid };
}

function deleteCategory(db, id, user) {
  const used = db.prepare('SELECT COUNT(*) n FROM products WHERE category_id=? OR subcategory_id=?').get(id, id).n;
  if (used) return { ok: false, error: `التصنيف مستخدم في ${used} منتج — لا يمكن حذفه` };
  const kids = db.prepare('SELECT COUNT(*) n FROM categories WHERE parent_id=?').get(id).n;
  if (kids) return { ok: false, error: 'التصنيف عليه تصنيفات فرعية — احذفها أو انقلها أولًا' };
  db.prepare('DELETE FROM categories WHERE id=?').run(id);
  audit(db, user, 'category.delete', 'category', id, {});
  return { ok: true };
}

const listUnits = (db) => db.prepare('SELECT * FROM units WHERE is_active=1 ORDER BY id').all();

/* ---------------- customers & suppliers ---------------- */
const CUSTOMER_TYPE_LABEL = { craftsman: 'صاحب صنعة / فني', retail: 'عميل عادي', contractor: 'مقاول' };
const listCustomers = (db, f = {}) => {
  const type = String((f.customer_type != null ? f.customer_type : f.type) || '').trim();
  const q = String(f.q == null ? '' : f.q).trim();
  return db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM invoices i WHERE i.customer_id=c.id AND i.status='committed') invoices_count,
      (SELECT COUNT(*) FROM invoices i WHERE i.customer_id=c.id)
    + (SELECT COUNT(*) FROM sale_returns r WHERE r.customer_id=c.id) history_count
    FROM customers c
    WHERE ($type = '' OR c.customer_type = $type)
      AND ($q = '' OR c.name LIKE '%' || $q || '%' OR COALESCE(c.phone,'') LIKE '%' || $q || '%'
           OR COALESCE(c.address,'') LIKE '%' || $q || '%' OR c.customer_type LIKE '%' || $q || '%')
      AND ($inactive = 1 OR c.is_active = 1)
    ORDER BY c.name`).all({ type, q, inactive: f.include_inactive ? 1 : 0 })
    .map((c) => ({ ...c, type_label: CUSTOMER_TYPE_LABEL[c.customer_type] || 'عميل عادي' }));
};

const CUSTOMER_TYPES = new Set(['craftsman','retail','contractor']);
function saveCustomer(db, data, user) {
  const name = String(data.name || '').trim();
  const phone = String(data.phone || '').trim();
  const address = String(data.address || '').trim();
  const customer_type = String(data.customer_type || '').trim();
  const credit_limit_cents = Math.round(Number(data.credit_limit_cents) || 0);
  if (!name) return { ok: false, error: 'اسم العميل مطلوب', field: 'name' };
  if (!phone) return { ok: false, error: 'رقم تليفون العميل مطلوب', field: 'phone' };
  if (!/^\d{11}$/.test(phone)) return { ok: false, error: 'رقم التليفون لازم يكون 11 رقم بالضبط', field: 'phone' };
  if (!address) return { ok: false, error: 'عنوان العميل مطلوب', field: 'address' };
  if (!CUSTOMER_TYPES.has(customer_type)) return { ok: false, error: 'نوع العميل مطلوب', field: 'type' };
  if (credit_limit_cents < 0) return { ok: false, error: 'الحد الائتماني لازم يكون صفر أو أكبر', field: 'credit_limit_cents' };
  const vals = [name, phone, address, customer_type, credit_limit_cents];
  if (data.id) {
    const ex = db.prepare('SELECT * FROM customers WHERE id=?').get(data.id);
    if (!ex) return { ok: false, error: 'العميل غير موجود' };
    db.prepare('UPDATE customers SET name=?, phone=?, address=?, customer_type=?, credit_limit_cents=? WHERE id=?').run(...vals, data.id);
    audit(db, user, 'customer.update', 'customer', data.id, { before: { name: ex.name, phone: ex.phone, address: ex.address, customer_type: ex.customer_type, credit_limit_cents: ex.credit_limit_cents }, after: { name, phone, address, customer_type, credit_limit_cents } });
    return { ok: true, id: data.id, updated: true };
  }
  const info = db.prepare('INSERT INTO customers (name, phone, address, customer_type, credit_limit_cents, created_at) VALUES (?,?,?,?,?,?)').run(...vals, now());
  audit(db, user, 'customer.create', 'customer', info.lastInsertRowid, { name, phone, address, customer_type });
  return { ok: true, id: info.lastInsertRowid };
}

function deleteCustomer(db, { id, confirm_deactivate }, user) {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(id);
  if (!c) return { ok: false, error: 'العميل غير موجود' };
  if (Number(c.balance_cents || 0) > 0) return { ok: false, code: 'has_debt', error: 'لا يمكن حذف العميل لوجود مديونية مستحقة.' };
  const hasHistory = db.prepare("SELECT 1 FROM invoices WHERE customer_id=? LIMIT 1").get(id)
    || (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='customer_payments'").get() ? db.prepare("SELECT 1 FROM customer_payments WHERE customer_id=? LIMIT 1").get(id) : null)
    || db.prepare("SELECT 1 FROM sale_returns WHERE customer_id=? LIMIT 1").get(id);
  /* Same rule as suppliers: the archive step waits for an explicit yes. */
  if (hasHistory && !confirm_deactivate) {
    return { ok: false, code: 'has_history', error: 'تم سداد جميع مستحقات العميل، هل تريد تعطيل حسابه؟' };
  }
  if (hasHistory) {
    db.prepare('UPDATE customers SET is_active=0 WHERE id=?').run(id);
    audit(db, user, 'customer.deactivate', 'customer', id, { name: c.name });
    return { ok: true, deactivated: true };
  }
  db.prepare('DELETE FROM customers WHERE id=?').run(id);
  audit(db, user, 'customer.delete', 'customer', id, { name: c.name });
  return { ok: true, deleted: true };
}

/* Every supplier is listed, including archived ones, so a deactivated account can still be found
   and reopened. history_count lets the delete flow ask the archive question before acting. */
const listSuppliers = (db) => db.prepare(`SELECT s.*,
    (SELECT COUNT(*) FROM purchases p WHERE p.supplier_id=s.id)
  + (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.supplier_id=s.id)
  + (SELECT COUNT(*) FROM purchase_returns pr WHERE pr.supplier_id=s.id) history_count
  FROM suppliers s ORDER BY s.name`).all();

/* ---------------- invoices ---------------- */
function nextInvoiceNumber(db) {
  const prefix = getSetting(db, 'invoice_prefix', 'INV-');
  const last = db.prepare("SELECT number FROM invoices ORDER BY id DESC LIMIT 1").get();
  let n = 1;
  if (last) {
    const m = String(last.number).match(/(\d+)$/);
    if (m) n = parseInt(m[1], 10) + 1;
  }
  return prefix + String(n).padStart(5, '0');
}

function priceFor(product) {
  return product.retail_price_cents;
}

function verifyApprover(db, password) {
  if (!password) return null;
  const users = db.prepare("SELECT * FROM users WHERE is_active=1 AND role = 'admin'").all();
  return users.find((u) => checkPassword(password, u.password_hash)) || null;
}

function commitInvoice(db, payload, user) {
  const token = payload.client_token || null;
  if (token) {
    const ex = db.prepare('SELECT id FROM invoices WHERE client_token=?').get(token);
    if (ex) return { ok: true, duplicate: true, invoice: getInvoice(db, ex.id) };
  }
  const items = (payload.items || []).filter((i) => i && i.product_id && i.qty_milli > 0);
  if (!items.length) return { ok: false, error: 'الفاتورة فاضية' };

  const level = 'retail';
  const products = items.map((i) => ({ ...i, p: getProduct(db, i.product_id) }));
  if (products.some((i) => !i.p)) return { ok: false, error: 'فيه منتج مش موجود' };

  const subtotal = products.reduce((s, i) => s + Math.round(priceFor(i.p, level) * i.qty_milli / 1000), 0);
  const discount = Math.max(0, Math.round(payload.discount_cents || 0));
  const total = subtotal - discount;
  if (total < 0) return { ok: false, error: 'الخصم أكبر من قيمة الفاتورة' };

  const maxPct = Number(getSetting(db, 'max_discount_percent', '5'));
  const maxAmt = Number(getSetting(db, 'max_discount_amount_cents', '10000'));
  const limit = Math.min(Math.round(subtotal * maxPct / 100), maxAmt);
  let discountApprover = null;
  if (discount > limit) {
    discountApprover = verifyApprover(db, payload.approver_password);
    if (!discountApprover) return { ok: false, error: `الخصم ${(discount / 100).toFixed(2)} ج.م أكبر من الحد المسموح (${(limit / 100).toFixed(2)} ج.م) — محتاج موافقة المدير`, needsApproval: 'discount', limit_cents: limit };
  }

  const method = payload.payment && payload.payment.method ? payload.payment.method : 'cash';
  /* Only cash and deferred are sold now; old invoices keep whatever method they were saved with. */
  if (method !== 'cash' && method !== 'credit') return { ok: false, error: 'طريقة الدفع غير متاحة — كاش أو آجل بس' };
  let cash = 0, card = 0, credit = 0;
  if (method === 'cash') cash = total;
  else if (method === 'card') card = total;
  else if (method === 'credit') credit = total;
  else if (method === 'mixed') {
    cash = Math.round((payload.payment && payload.payment.cash_cents) || 0);
    card = Math.round((payload.payment && payload.payment.card_cents) || 0);
    credit = total - cash - card;
    if (cash < 0 || card < 0 || credit < 0) return { ok: false, error: 'توزيع الدفع المختلط غلط' };
  } else return { ok: false, error: 'طريقة دفع غير معروفة' };

  let customer = null;
  if (credit > 0) {
    customer = payload.customer_id ? db.prepare('SELECT * FROM customers WHERE id=?').get(payload.customer_id) : null;
    if (!customer) return { ok: false, error: 'البيع الآجل محتاج عميل' };
  }

  const allowNegative = getSetting(db, 'allow_negative_stock', '0') === '1';
  for (const i of products) {
    if (!allowNegative && i.p.stock_milli < i.qty_milli)
      return { ok: false, error: `المخزون مش كافي في: ${i.p.name} (المتاح ${(i.p.stock_milli / 1000)} ${i.p.unit_name})` };
  }

  let creditApprover = null;
  if (credit > 0 && customer) {
    const projected = customer.balance_cents + credit;
    if (projected > customer.credit_limit_cents) {
      creditApprover = verifyApprover(db, payload.credit_approver_password);
      if (!creditApprover)
        return { ok: false, error: `تجاوز الحد الائتماني للعميل ${customer.name} (المتاح ${((customer.credit_limit_cents - customer.balance_cents) / 100).toFixed(2)} ج.م) — محتاج موافقة المدير`, needsApproval: 'credit', available_cents: customer.credit_limit_cents - customer.balance_cents };
    }
  }

  const shift = db.prepare("SELECT id FROM shifts WHERE status='open' ORDER BY id DESC LIMIT 1").get();
  const ts = now();
  const run = db.transaction(() => {
    const number = nextInvoiceNumber(db);
    const cost = products.reduce((s, i) => s + Math.round(i.p.cost_cents * i.qty_milli / 1000), 0);
    const info = db.prepare(`INSERT INTO invoices (number, type, customer_id, user_id, shift_id, subtotal_cents, discount_cents, total_cents,
      paid_cash_cents, paid_card_cents, credit_cents, cost_cents, status, discount_approved_by, credit_approved_by, client_token, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'committed', ?,?,?,?)`)
      .run(number, 'sale', customer ? customer.id : null, user.id, shift ? shift.id : null, subtotal, discount, total,
        cash, card, credit, cost, discountApprover ? discountApprover.id : null, creditApprover ? creditApprover.id : null, token, ts);
    const invoiceId = info.lastInsertRowid;
    const lineIns = db.prepare(`INSERT INTO invoice_lines (invoice_id, product_id, qty_milli, price_level, unit_price_cents, unit_cost_cents, line_total_cents)
      VALUES (?,?,?,?,?,?,?)`);
    const stockUpd = db.prepare('UPDATE stock SET qty_milli = qty_milli - ? WHERE product_id=? AND warehouse_id=1');
    const moveIns = db.prepare(`INSERT INTO stock_movements (product_id, warehouse_id, kind, qty_milli, unit_cost_cents, ref_type, ref_id, note, user_id, created_at)
      VALUES (?,1,'sale',?,?, 'invoice', ?, ?, ?, ?)`);
    for (const i of products) {
      const price = priceFor(i.p, level);
      lineIns.run(invoiceId, i.p.id, i.qty_milli, level, price, i.p.cost_cents, Math.round(price * i.qty_milli / 1000));
      stockUpd.run(i.qty_milli, i.p.id);
      moveIns.run(i.p.id, -i.qty_milli, i.p.cost_cents, invoiceId, 'بيع فاتورة ' + number, user.id, ts);
    }
    const cashIns = db.prepare(`INSERT INTO cashbox_movements (kind, method, amount_cents, ref_type, ref_id, note, user_id, shift_id, created_at)
      VALUES ('sale',?,?, 'invoice', ?, ?, ?, ?, ?)`);
    if (cash > 0) cashIns.run('cash', cash, invoiceId, 'تحصيل فاتورة ' + number, user.id, shift ? shift.id : null, ts);
    if (card > 0) cashIns.run('card', card, invoiceId, 'تحصيل فاتورة ' + number, user.id, shift ? shift.id : null, ts);
    if (credit > 0 && customer) db.prepare('UPDATE customers SET balance_cents = balance_cents + ? WHERE id=?').run(credit, customer.id);
    audit(db, user, 'invoice.create', 'invoice', invoiceId, { number, total, method, credit });
    if (discountApprover) audit(db, discountApprover, 'discount.override', 'invoice', invoiceId, { discount, limit });
    if (creditApprover) audit(db, creditApprover, 'credit.override', 'invoice', invoiceId, { credit, customer: customer.name });
    return invoiceId;
  });
  const invoiceId = run();
  return { ok: true, invoice: getInvoice(db, invoiceId) };
}

function getInvoice(db, id) {
  const inv = db.prepare(`SELECT i.*, c.name AS customer_name, u.name AS cashier_name
    FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id LEFT JOIN users u ON u.id=i.user_id WHERE i.id=?`).get(id);
  if (!inv) return null;
  inv.lines = db.prepare(`SELECT l.*, p.name, p.sku, un.name AS unit_name FROM invoice_lines l
    JOIN products p ON p.id=l.product_id JOIN units un ON un.id=p.unit_id WHERE l.invoice_id=?`).all(id);
  return inv;
}

function listInvoices(db, f = {}) {
  let sql = `SELECT i.*, c.name AS customer_name, u.name AS cashier_name FROM invoices i
    LEFT JOIN customers c ON c.id=i.customer_id LEFT JOIN users u ON u.id=i.user_id`;
  const where = [];
  const args = [];
  if (f.from) { where.push('i.created_at >= ?'); args.push(f.from); }
  if (f.to) { where.push('i.created_at <= ?'); args.push(f.to); }
  if (f.q) { where.push('(i.number LIKE ? OR c.name LIKE ?)'); args.push('%' + f.q + '%', '%' + f.q + '%'); }
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY i.id DESC LIMIT 200';
  return db.prepare(sql).all(...args);
}

function cancelInvoice(db, { id, reason, approver_password }, user) {
  const inv = getInvoice(db, id);
  if (!inv) return { ok: false, error: 'الفاتورة غير موجودة' };
  if (inv.status === 'cancelled') return { ok: false, error: 'الفاتورة ملغية بالفعل' };
  if (!reason || !String(reason).trim()) return { ok: false, error: 'سبب الإلغاء مطلوب' };
  const approver = verifyApprover(db, approver_password);
  if (!approver) return { ok: false, error: 'إلغاء الفاتورة محتاج كلمة سر مدير المحل' };
  const ts = now();
  const run = db.transaction(() => {
    db.prepare("UPDATE invoices SET status='cancelled', cancel_reason=?, cancelled_by=? WHERE id=?").run(String(reason).trim(), approver.id, id);
    const stockUpd = db.prepare('UPDATE stock SET qty_milli = qty_milli + ? WHERE product_id=? AND warehouse_id=1');
    const moveIns = db.prepare(`INSERT INTO stock_movements (product_id, warehouse_id, kind, qty_milli, unit_cost_cents, ref_type, ref_id, note, user_id, created_at)
      VALUES (?,1,'sale_return',?,?, 'invoice_cancel', ?, ?, ?, ?)`);
    for (const l of inv.lines) {
      stockUpd.run(l.qty_milli, l.product_id);
      moveIns.run(l.product_id, l.qty_milli, l.unit_cost_cents, id, 'إلغاء فاتورة ' + inv.number, user.id, ts);
    }
    const cashIns = db.prepare(`INSERT INTO cashbox_movements (kind, method, amount_cents, ref_type, ref_id, note, user_id, created_at)
      VALUES ('refund',?,?, 'invoice_cancel', ?, ?, ?, ?)`);
    if (inv.paid_cash_cents) cashIns.run('cash', -inv.paid_cash_cents, id, 'إلغاء فاتورة ' + inv.number, user.id, ts);
    if (inv.paid_card_cents) cashIns.run('card', -inv.paid_card_cents, id, 'إلغاء فاتورة ' + inv.number, user.id, ts);
    if (inv.credit_cents && inv.customer_id) db.prepare('UPDATE customers SET balance_cents = balance_cents - ? WHERE id=?').run(inv.credit_cents, inv.customer_id);
    audit(db, user, 'invoice.cancel', 'invoice', id, { number: inv.number, reason, approved_by: approver.name });
  });
  run();
  return { ok: true, invoice: getInvoice(db, id) };
}

/* ---------------- held invoices ---------------- */
const listHeld = (db, user) => db.prepare('SELECT * FROM held_invoices WHERE user_id=? ORDER BY id DESC').all(user.id);
function holdInvoice(db, payload, user) {
  const label = payload.label || 'فاتورة معلقة';
  const info = db.prepare('INSERT INTO held_invoices (label, user_id, customer_id, payload, created_at) VALUES (?,?,?,?,?)')
    .run(label, user.id, payload.customer_id || null, JSON.stringify(payload), now());
  return { ok: true, id: info.lastInsertRowid };
}
function dropHeld(db, id) { db.prepare('DELETE FROM held_invoices WHERE id=?').run(id); return { ok: true }; }

/* ---------------- dashboard ---------------- */
function dayRange(d) {
  const start = new Date(d); start.setHours(0, 0, 0, 0);
  const end = new Date(d); end.setHours(23, 59, 59, 999);
  return [start.toISOString(), end.toISOString()];
}

function dashboard(db) {
  const [from, to] = dayRange(new Date());
  const q = (sql, ...a) => db.prepare(sql).get(...a);
  const sales = q("SELECT COALESCE(SUM(total_cents),0) t, COUNT(*) n FROM invoices WHERE status='committed' AND created_at BETWEEN ? AND ?", from, to);
  const salesCost = q("SELECT COALESCE(SUM(cost_cents),0) c FROM invoices WHERE status='committed' AND created_at BETWEEN ? AND ?", from, to);
  const expenses = q('SELECT COALESCE(SUM(amount_cents),0) t FROM expenses WHERE created_at BETWEEN ? AND ?', from, to);
  const cashbox = q("SELECT COALESCE(SUM(amount_cents),0) t FROM cashbox_movements WHERE method='cash'");
  const debts = q('SELECT COALESCE(SUM(balance_cents),0) t FROM customers');
  const payables = q('SELECT COALESCE(SUM(balance_cents),0) t FROM suppliers');
  const low = q('SELECT COUNT(*) n FROM products p JOIN stock s ON s.product_id=p.id WHERE p.is_active=1 AND s.qty_milli>0 AND s.qty_milli<=p.min_stock_milli');
  const out = q('SELECT COUNT(*) n FROM products p JOIN stock s ON s.product_id=p.id WHERE p.is_active=1 AND s.qty_milli<=0');
  const stagnantDays = Number(getSetting(db, 'stagnant_days', '90'));
  const cutoff = new Date(Date.now() - stagnantDays * 864e5).toISOString();
  const stagnant = q(`SELECT COUNT(*) n FROM products p WHERE p.is_active=1 AND NOT EXISTS (
      SELECT 1 FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id
      WHERE l.product_id=p.id AND i.status='committed' AND i.created_at >= ?)`, cutoff);
  const latest = db.prepare(`SELECT a.created_at, a.action, a.entity, a.entity_id, a.details, u.name AS user_name FROM audit_log a
    LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 8`).all()
    .map((r) => ({ ...r, details_obj: parseDetails(r.details) }));
  return {
    sales_cents: sales.t, sales_count: sales.n,
    profit_cents: sales.t - salesCost.c - expenses.t,
    purchases_cents: 0,
    expenses_cents: expenses.t,
    cashbox_cents: cashbox.t,
    debts_cents: debts.t,
    payables_cents: payables.t,
    low_stock: low.n, out_stock: out.n, stagnant: stagnant.n,
    stagnant_days: stagnantDays,
    latest,
  };
}

/* ---------------- settings & auth ---------------- */
function updateSettings(db, patch, user) {
  const up = db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const tx = db.transaction(() => { for (const [k, v] of Object.entries(patch)) up.run(k, String(v)); });
  tx();
  audit(db, user, 'settings.update', 'settings', null, patch);
  return { ok: true, settings: settingsAll(db) };
}

/* A run of wrong passwords can lock an account for a few minutes, but only when the shop turns that
   on: the shipped default is off, because a busy counter where the cashier mistypes his own password
   must not end up locked out mid-shift. Off means a wrong password only gets the generic answer, no
   counter is kept, and a lock left from an earlier version is cleared on the spot. An email that does
   not exist gets the same generic answer and no counter, so the screen never says which accounts
   exist. */
const LOCK_AFTER = 5;
const LOCK_MINUTES = 5;
function lockMessage(until) {
  const mins = Math.max(1, Math.ceil((Date.parse(until) - Date.now()) / 60000));
  return 'الحساب مقفول مؤقتًا بعد ' + LOCK_AFTER + ' محاولات غلط. جرب بعد ' + mins + ' دقيقة، أو خلي مدير المحل يفتحه من شاشة المستخدمين.';
}
const lockoutEnabled = (db) => String(getSetting(db, 'lockout_enabled', '0')) === '1';

function login(db, { email, password }) {
  const u = db.prepare('SELECT * FROM users WHERE lower(email)=lower(?) AND is_active=1').get(String(email || '').trim());
  if (!u) return { ok: false, error: 'الإيميل أو كلمة السر غلط' };
  if (!lockoutEnabled(db)) {
    if (u.failed_logins || u.locked_until) db.prepare('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=?').run(u.id);
    if (!checkPassword(password, u.password_hash)) return { ok: false, code: 'wrong', error: 'الإيميل أو كلمة السر غلط' };
    const { password_hash, failed_logins, locked_until, ...safe } = u;
    return { ok: true, user: safe };
  }
  if (u.locked_until && String(u.locked_until) > now()) return { ok: false, code: 'locked', error: lockMessage(u.locked_until) };
  if (!checkPassword(password, u.password_hash)) {
    const fails = Number(u.failed_logins || 0) + 1;
    if (fails >= LOCK_AFTER) {
      const until = new Date(Date.now() + LOCK_MINUTES * 60000).toISOString();
      db.prepare('UPDATE users SET failed_logins=0, locked_until=? WHERE id=?').run(until, u.id);
      return { ok: false, code: 'locked', error: lockMessage(until) };
    }
    db.prepare('UPDATE users SET failed_logins=? WHERE id=?').run(fails, u.id);
    return { ok: false, code: 'wrong', error: 'الإيميل أو كلمة السر غلط', attempts_left: LOCK_AFTER - fails };
  }
  if (u.failed_logins || u.locked_until) db.prepare('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=?').run(u.id);
  const { password_hash, failed_logins, locked_until, ...safe } = u;
  return { ok: true, user: safe };
}

/* First run: a fresh install has no accounts, so the shop creates the manager account once. The
   rule is the same as the shipped code always had — the first account is the manager — but the
   password is chosen here and never comes from the repository. */
function needsSetup(db) {
  try { return getSetting(db, 'setup_needed', '0') === '1'; } catch (e) { return false; }
}

const EMAIL_RE_SETUP = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function createFirstAdmin(db, p = {}) {
  if (!needsSetup(db)) return { ok: false, code: 'already_setup', error: 'البرنامج متظبط خلاص، سجل دخول بحسابك' };
  const name = String(p.name || '').trim();
  const email = String(p.email || '').trim().toLowerCase();
  const pw = String(p.password || '');
  if (!name) return { ok: false, field: 'name', error: 'اسم المدير مطلوب' };
  if (!EMAIL_RE_SETUP.test(email)) return { ok: false, field: 'email', error: 'الإيميل مش صحيح' };
  if (pw.length < 8) return { ok: false, field: 'password', error: 'كلمة السر لازم ٨ حروف على الأقل' };
  if (String(p.confirm == null ? pw : p.confirm) !== pw) return { ok: false, field: 'confirm', error: 'كلمة السر وتأكيدها مش زي بعض' };
  const id = db.transaction(() => {
    const first = db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get();
    let userId;
    if (first) {
      db.prepare('UPDATE users SET name=?, email=?, role=?, password_hash=?, failed_logins=0, locked_until=NULL WHERE id=?')
        .run(name, email, 'admin', hashPassword(pw), first.id);
      userId = first.id;
    } else {
      userId = db.prepare('INSERT INTO users (name, email, role, password_hash, is_active, created_at) VALUES (?,?,?,?,1,?)')
        .run(name, email, 'admin', hashPassword(pw), now()).lastInsertRowid;
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('setup_needed', '0') ON CONFLICT(key) DO UPDATE SET value='0'").run();
    audit(db, { id: userId, name, role: 'admin' }, 'user.setup', 'user', userId, { email });
    return userId;
  })();
  return { ok: true, user: { id, name, email, role: 'admin', is_active: 1 } };
}

function unlockUser(db, { id }, actor) {
  const u = db.prepare('SELECT id, email, failed_logins, locked_until FROM users WHERE id=?').get(id);
  if (!u) return { ok: false, error: 'الحساب مش موجود' };
  db.prepare('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=?').run(id);
  audit(db, actor, 'user.unlock', 'user', id, { email: u.email, failed_logins: u.failed_logins || 0, locked_until: u.locked_until || null });
  return { ok: true };
}

/* Remember-me on one device: a random token stored in the browser, checked against this table.
   The password itself is never stored anywhere. */
function makeToken() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.randomUUID) {
      return globalThis.crypto.randomUUID().replace(/-/g, '') + globalThis.crypto.randomUUID().replace(/-/g, '');
    }
  } catch (e) { /* fall through */ }
  return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function createSession(db, userId, days) {
  const token = makeToken();
  const expires = new Date(Date.now() + (days || 30) * 86400000).toISOString();
  db.prepare('INSERT INTO web_sessions (token, user_id, created_at, expires_at) VALUES (?,?,?,?)')
    .run(token, userId, now(), expires);
  return token;
}

function resumeSession(db, token) {
  if (!token) return { ok: false, reason: 'missing' };
  const row = db.prepare(`SELECT u.*, s.token AS session_token, s.expires_at AS session_expires
    FROM web_sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`).get(String(token));
  if (!row) return { ok: false, reason: 'invalid' };
  if (row.session_expires < now()) { db.prepare('DELETE FROM web_sessions WHERE token = ?').run(String(token)); return { ok: false, reason: 'expired' }; }
  if (!row.is_active) { db.prepare('DELETE FROM web_sessions WHERE token = ?').run(String(token)); return { ok: false, reason: 'inactive' }; }
  const { password_hash, session_token, session_expires, ...safe } = row;
  return { ok: true, user: safe };
}

/* A device keeps one remembered session at a time: signing in again (same or another account)
   drops the token that was on the device before. */
function replaceSession(db, previousToken, userId, days) {
  if (previousToken) dropSession(db, previousToken);
  return createSession(db, userId, days);
}

function dropSession(db, token) {
  if (token) db.prepare('DELETE FROM web_sessions WHERE token = ?').run(String(token));
  return { ok: true };
}

function verifyManager(db, password) {
  const u = verifyApprover(db, password);
  return u ? { ok: true, user: { id: u.id, name: u.name, role: u.role } } : { ok: false, error: 'كلمة سر مدير المحل غلط' };
}

module.exports = {
  settingsAll, getSetting, audit, listProducts, getProduct, saveProduct, setProductActive, productMovements, adjustStock,
  applyIncomingCost, setStockCount, listCategories, saveCategory, deleteCategory, listUnits, listCustomers, saveCustomer, listSuppliers,
  commitInvoice, getInvoice, listInvoices, cancelInvoice, listHeld, holdInvoice, dropHeld, dashboard, updateSettings,
  login, unlockUser, needsSetup, createFirstAdmin, verifyManager, createSession, resumeSession, dropSession, replaceSession, priceFor,
};

/* ================= phase 2 ================= */
function nextNumber(db, table, prefix) {
  const last = db.prepare(`SELECT number FROM ${table} ORDER BY id DESC LIMIT 1`).get();
  let n = 1;
  if (last) { const m = String(last.number).match(/(\d+)$/); if (m) n = parseInt(m[1], 10) + 1; }
  return prefix + String(n).padStart(5, '0');
}

function saveSupplier(db, data, user) {
  const name = String(data.name || '').trim();
  const phone = String(data.phone || '').trim();
  const address = String(data.address || '').trim();
  if (!name) return { ok: false, error: 'اسم المورد مطلوب', field: 'name' };
  if (!phone) return { ok: false, error: 'رقم تليفون المورد مطلوب', field: 'phone' };
  if (!/^\d{11}$/.test(phone)) return { ok: false, error: 'رقم التليفون لازم يكون 11 رقم بالضبط', field: 'phone' };
  if (!address) return { ok: false, error: 'عنوان المورد مطلوب', field: 'address' };
  const vals = [name, phone, address];
  if (data.id) {
    const ex = db.prepare('SELECT * FROM suppliers WHERE id=?').get(data.id);
    if (!ex) return { ok: false, error: 'المورد غير موجود' };
    db.prepare('UPDATE suppliers SET name=?, phone=?, address=? WHERE id=?').run(...vals, data.id);
    audit(db, user, 'supplier.update', 'supplier', data.id, { before: { name: ex.name, phone: ex.phone, address: ex.address }, after: { name, phone, address } });
    return { ok: true, id: data.id, updated: true };
  }
  const info = db.prepare('INSERT INTO suppliers (name, phone, address, created_at) VALUES (?,?,?,?)').run(...vals, now());
  audit(db, user, 'supplier.create', 'supplier', info.lastInsertRowid, { name, phone, address });
  return { ok: true, id: info.lastInsertRowid };
}

function deleteSupplier(db, { id, confirm_deactivate }, user) {
  const sup = db.prepare('SELECT * FROM suppliers WHERE id=?').get(id);
  if (!sup) return { ok: false, error: 'المورد غير موجود' };
  if (Number(sup.balance_cents || 0) > 0) return { ok: false, code: 'has_debt', error: 'لا يمكن حذف المورد لوجود مستحقات مالية.' };
  const hasHistory = db.prepare('SELECT 1 FROM purchases WHERE supplier_id=? LIMIT 1').get(id)
    || db.prepare('SELECT 1 FROM supplier_payments WHERE supplier_id=? LIMIT 1').get(id)
    || db.prepare('SELECT 1 FROM purchase_returns WHERE supplier_id=? LIMIT 1').get(id);
  /* A supplier with history is archived, never deleted, and only after the user says yes to
     that specific question. Without the confirmation this returns the question instead of acting,
     so nothing is deactivated behind the user's back. */
  if (hasHistory && !confirm_deactivate) {
    return { ok: false, code: 'has_history', error: 'تم سداد جميع مستحقات المورد، هل تريد تعطيل حسابه؟' };
  }
  if (hasHistory) {
    db.prepare('UPDATE suppliers SET is_active=0 WHERE id=?').run(id);
    audit(db, user, 'supplier.deactivate', 'supplier', id, { name: sup.name });
    return { ok: true, deactivated: true };
  }
  db.prepare('DELETE FROM suppliers WHERE id=?').run(id);
  audit(db, user, 'supplier.delete', 'supplier', id, { name: sup.name });
  return { ok: true, deleted: true };
}

function commitPurchase(db, payload, user) {
  /* The cashier's Save button can be clicked twice before the screen closes; the token makes
     the second call return the invoice the first one wrote instead of writing another. */
  const token = payload.client_token || null;
  if (token) {
    const ex = db.prepare('SELECT id FROM purchases WHERE client_token=?').get(token);
    if (ex) return { ok: true, duplicate: true, purchase: getPurchase(db, ex.id) };
  }
  const rawItems = (payload.items || []);
  if (!rawItems.length) return { ok: false, error: 'فاتورة المشتريات فاضية' };
  const items = rawItems.map((i) => ({
    product_id: Number(i.product_id),
    qty_milli: Math.round(Number(i.qty_milli) || 0),
    unit_cost_cents: Math.round(Number(i.unit_cost_cents) || 0),
  }));
  if (items.some((i) => !i.product_id || i.qty_milli <= 0)) return { ok: false, error: 'كل صنف لازم يكون له منتج وكمية أكبر من صفر' };
  if (items.some((i) => i.unit_cost_cents < 0)) return { ok: false, error: 'سعر الشراء لا يمكن أن يكون سالباً' };
  const supplier = db.prepare('SELECT * FROM suppliers WHERE id=?').get(payload.supplier_id);
  if (!supplier) return { ok: false, error: 'اختار المورد' };
  const method = ['cash', 'credit', 'partial'].includes(payload.pay_method) ? payload.pay_method : 'cash';
  const subtotal = items.reduce((s, i) => s + Math.round(i.unit_cost_cents * i.qty_milli / 1000), 0);
  let paid = method === 'cash' ? subtotal : method === 'credit' ? 0 : Math.round(payload.paid_cents || 0);
  if (paid < 0 || paid > subtotal) return { ok: false, error: 'المدفوع لازم يكون بين صفر وإجمالي الفاتورة' };
  const credit = subtotal - paid;
  const ts = now();

  const run = db.transaction(() => {
    const number = nextNumber(db, 'purchases', 'PUR-');
    const pid = db.prepare(`INSERT INTO purchases (number, supplier_id, user_id, subtotal_cents, paid_cents, credit_cents, pay_method, client_token, created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(number, supplier.id, user.id, subtotal, paid, credit, method, token, ts).lastInsertRowid;
    const lineIns = db.prepare(`INSERT INTO purchase_lines (purchase_id, product_id, qty_milli, unit_cost_cents, line_total_cents, cost_after_cents) VALUES (?,?,?,?,?,?)`);
    for (const i of items) {
      const newCost = applyIncomingCost(db, i.product_id, i.qty_milli, i.unit_cost_cents); // moving weighted average
      db.prepare('UPDATE stock SET qty_milli = qty_milli + ? WHERE product_id=? AND warehouse_id=1').run(i.qty_milli, i.product_id);
      db.prepare(`INSERT INTO stock_movements (product_id, warehouse_id, kind, qty_milli, unit_cost_cents, ref_type, ref_id, note, user_id, created_at)
        VALUES (?,1,'purchase',?,?, 'purchase', ?, ?, ?, ?)`).run(i.product_id, i.qty_milli, i.unit_cost_cents, pid, 'مشتريات ' + number, user.id, ts);
      lineIns.run(pid, i.product_id, i.qty_milli, i.unit_cost_cents, Math.round(i.unit_cost_cents * i.qty_milli / 1000), newCost);
    }
    if (paid > 0) {
      db.prepare(`INSERT INTO cashbox_movements (kind, method, amount_cents, ref_type, ref_id, note, user_id, created_at)
        VALUES ('purchase_payment','cash',?, 'purchase', ?, ?, ?, ?)`).run(-paid, pid, 'سداد مشتريات ' + number, user.id, ts);
    }
    if (credit > 0) db.prepare('UPDATE suppliers SET balance_cents = balance_cents + ? WHERE id=?').run(credit, supplier.id);
    audit(db, user, 'purchase.create', 'purchase', pid, { number, total: subtotal, paid, credit, method });
    return pid;
  });
  const id = run();
  return { ok: true, purchase: getPurchase(db, id) };
}

function getPurchase(db, id) {
  const p = db.prepare(`SELECT p.*, s.name AS supplier_name, u.name AS user_name FROM purchases p
    JOIN suppliers s ON s.id=p.supplier_id JOIN users u ON u.id=p.user_id WHERE p.id=?`).get(id);
  if (!p) return null;
  p.lines = db.prepare(`SELECT l.*, pr.name, pr.sku, un.name AS unit_name FROM purchase_lines l
    JOIN products pr ON pr.id=l.product_id JOIN units un ON un.id=pr.unit_id WHERE l.purchase_id=?`).all(id);
  return p;
}

const listPurchases = (db) => db.prepare(`SELECT p.*, s.name AS supplier_name, u.name AS user_name FROM purchases p
  JOIN suppliers s ON s.id=p.supplier_id JOIN users u ON u.id=p.user_id ORDER BY p.id DESC LIMIT 200`).all();

function paySupplier(db, { supplier_id, amount_cents, method, note }, user) {
  const sup = db.prepare('SELECT * FROM suppliers WHERE id=?').get(supplier_id);
  if (!sup) return { ok: false, error: 'المورد غير موجود' };
  const amount = Math.round(amount_cents || 0);
  if (amount <= 0) return { ok: false, error: 'المبلغ لازم يكون أكبر من صفر' };
  if (amount > sup.balance_cents) return { ok: false, error: `المبلغ أكبر من المستحق (${(sup.balance_cents / 100).toFixed(2)} ج.م)` };
  const ts = now();
  db.transaction(() => {
    db.prepare('INSERT INTO supplier_payments (supplier_id, amount_cents, method, note, user_id, created_at) VALUES (?,?,?,?,?,?)')
      .run(supplier_id, amount, method || 'cash', note || null, user.id, ts);
    db.prepare('UPDATE suppliers SET balance_cents = balance_cents - ? WHERE id=?').run(amount, supplier_id);
    db.prepare(`INSERT INTO cashbox_movements (kind, method, amount_cents, ref_type, ref_id, note, user_id, created_at)
      VALUES ('purchase_payment',?,?, 'supplier_payment', ?, ?, ?, ?)`).run(method || 'cash', -amount, supplier_id, 'سداد مورد: ' + sup.name, user.id, ts);
    audit(db, user, 'supplier.payment', 'supplier', supplier_id, { amount, method: method || 'cash' });
  })();
  return { ok: true, balance_cents: sup.balance_cents - amount };
}

function commitPurchaseReturn(db, { purchase_id, product_id, qty_milli, note }, user) {
  const pur = getPurchase(db, purchase_id);
  if (!pur) return { ok: false, error: 'فاتورة المشتريات غير موجودة' };
  const line = pur.lines.find((l) => l.product_id === Number(product_id));
  if (!line) return { ok: false, error: 'المنتج مش في الفاتورة دي' };
  if (qty_milli <= 0 || qty_milli > line.qty_milli) return { ok: false, error: 'الكمية أكبر من الكمية المشتراة' };
  const stock = db.prepare('SELECT qty_milli FROM stock WHERE product_id=? AND warehouse_id=1').get(product_id).qty_milli;
  if (qty_milli > stock) return { ok: false, error: 'الكمية أكبر من المخزون الحالي' };
  const total = Math.round(line.unit_cost_cents * qty_milli / 1000);
  const ts = now();
  db.transaction(() => {
    const number = nextNumber(db, 'purchase_returns', 'PRT-');
    db.prepare(`INSERT INTO purchase_returns (number, purchase_id, supplier_id, product_id, qty_milli, unit_cost_cents, total_cents, note, user_id, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(number, purchase_id, pur.supplier_id, product_id, qty_milli, line.unit_cost_cents, total, note || null, user.id, ts);
    db.prepare('UPDATE stock SET qty_milli = qty_milli - ? WHERE product_id=? AND warehouse_id=1').run(qty_milli, product_id);
    db.prepare(`INSERT INTO stock_movements (product_id, warehouse_id, kind, qty_milli, unit_cost_cents, ref_type, ref_id, note, user_id, created_at)
      VALUES (?,1,'purchase_return',?,?, 'purchase_return', ?, ?, ?, ?)`).run(product_id, -qty_milli, line.unit_cost_cents, purchase_id, 'مرتجع مشتريات ' + number, user.id, ts);
    db.prepare('UPDATE suppliers SET balance_cents = balance_cents - ? WHERE id=?').run(total, pur.supplier_id);
    db.prepare(`INSERT INTO cashbox_movements (kind, method, amount_cents, ref_type, ref_id, note, user_id, created_at)
      VALUES ('refund','cash',?, 'purchase_return', ?, ?, ?, ?)`).run(total, purchase_id, 'مرتجع مشتريات ' + number, user.id, ts);
    audit(db, user, 'purchase.return', 'purchase', purchase_id, { number, total, qty_milli });
  })();
  return { ok: true };
}

function commitSaleReturn(db, payload, user) {
  const { invoice_id, lines, refund_method, reason, manager_password, force_without_invoice, override_refund_cents } = payload || {};
  const inv = getInvoice(db, invoice_id);
  if (!inv) return { ok: false, error: 'الفاتورة غير موجودة' };
  if (inv.status === 'cancelled') return { ok: false, error: 'الفاتورة ملغية' };
  if (!reason || !String(reason).trim()) return { ok: false, error: 'سبب المرتجع مطلوب' };
  const picked = (lines || []).filter((l) => Number(l.qty_milli) > 0);
  if (!picked.length) return { ok: false, error: 'اختار صنف وكمية' };

  const method = ['cash', 'card', 'credit', 'apply_new'].includes(refund_method) ? refund_method : 'cash';
  /* "تسوية معلقة" used to be accepted and then written down with no cash movement, no customer
     balance and no settlement path anywhere: the return looked done and the customer was never paid.
     Until a settlement flow exists, refusing it is the only honest answer. */
  if (refund_method === 'pending') return { ok: false, error: 'التسوية المعلقة مش متاحة — اختار نقدي أو رصيد عميل' };
  const ts = now();
  let total = 0;
  const prepared = [];
  for (const p of picked) {
    const line = inv.lines.find((l) => l.id === Number(p.invoice_line_id));
    if (!line) return { ok: false, error: 'بند مش موجود في الفاتورة' };
    const prev = db.prepare(`SELECT COALESCE(SUM(l.qty_milli),0) q FROM sale_return_lines l JOIN sale_returns r ON r.id=l.return_id WHERE l.invoice_line_id=?`).get(line.id).q;
    const remaining = line.qty_milli - prev;
    if (Number(p.qty_milli) > remaining) return { ok: false, error: `الكمية أكبر من المتاح في البند: ${line.name}` };
    const lineTotal = Math.round(line.unit_price_cents * Number(p.qty_milli) / 1000);
    total += lineTotal;
    const condition = ['sellable', 'damaged', 'inspection'].includes(p.condition) ? p.condition : (p.restock === false ? 'damaged' : 'sellable');
    prepared.push({ line, qty_milli: Math.round(Number(p.qty_milli)), lineTotal, condition, restock: condition === 'sellable' ? 1 : 0 });
  }

  // refund safety: do not refund more than amount actually paid by the customer
  const paidTotal = Number(inv.paid_cash_cents || 0) + Number(inv.paid_card_cents || 0);
  if ((method === 'cash' || method === 'card') && total > paidTotal) {
    return { ok: false, error: 'لا يمكن رد مبلغ نقدي أكبر من المبلغ المدفوع فعليًا في الفاتورة. استخدم رصيد عميل أو تسوية معلقة.' };
  }
  /* A refund that goes on the customer's account can only cancel debt the customer actually has.
     Both credit routes are capped the same way: otherwise a 300 return against a 100 balance would
     leave the shop owing the customer 200 with nothing recorded to pay it. */
  if ((method === 'credit' || method === 'apply_new') && inv.customer_id) {
    const cust = db.prepare('SELECT balance_cents FROM customers WHERE id=?').get(inv.customer_id);
    const outstanding = Math.max(0, Number((cust && cust.balance_cents) || 0));
    if (total > outstanding) {
      return { ok: false, error: 'قيمة المرتجع أكبر من مديونية العميل الحالية (' + (outstanding / 100).toFixed(2) + ' ج.م) — استرد الباقي نقدًا' };
    }
  }

  // manager approval for exceptional cases (basic)
  let approver = null;
  const needsManager = !!force_without_invoice || (Number(override_refund_cents) > 0 && Number(override_refund_cents) !== total);
  if (needsManager) {
    approver = verifyApprover(db, manager_password);
    if (!approver) return { ok: false, error: 'هذه العملية تحتاج موافقة المدير (كلمة سر المدير)' };
  }

  let done = null;
  db.transaction(() => {
    const number = nextNumber(db, 'sale_returns', 'SRT-');
    const rid = db.prepare(`INSERT INTO sale_returns (number, invoice_id, customer_id, total_cents, refund_method, reason, user_id, created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(number, invoice_id, inv.customer_id, total, method, String(reason).trim(), user.id, ts).lastInsertRowid;
    const lineIns = db.prepare(`INSERT INTO sale_return_lines (return_id, invoice_line_id, product_id, qty_milli, unit_price_cents, restock) VALUES (?,?,?,?,?,?)`);
    for (const p of prepared) {
      const line = p.line;
      lineIns.run(rid, line.id, line.product_id, p.qty_milli, line.unit_price_cents, p.restock);
      if (p.restock) {
        db.prepare('UPDATE stock SET qty_milli = qty_milli + ? WHERE product_id=? AND warehouse_id=1').run(p.qty_milli, line.product_id);
        db.prepare(`INSERT INTO stock_movements (product_id, warehouse_id, kind, qty_milli, unit_cost_cents, ref_type, ref_id, note, user_id, created_at)
          VALUES (?,1,'sale_return',?,?, 'sale_return', ?, ?, ?, ?)`).run(line.product_id, p.qty_milli, line.unit_cost_cents, invoice_id, 'مرتجع بيع ' + number, user.id, ts);
      } else {
        db.prepare(`INSERT INTO stock_movements (product_id, warehouse_id, kind, qty_milli, unit_cost_cents, ref_type, ref_id, note, user_id, created_at)
          VALUES (?,1,'damage',0,?, 'sale_return', ?, ?, ?, ?)`).run(line.product_id, line.unit_cost_cents, invoice_id, 'مرتجع (' + (p.condition === 'inspection' ? 'يحتاج فحص' : 'تالف') + ') - لن يرجع للمخزون ' + number, user.id, ts);
      }
    }

    if (method === 'credit' || method === 'apply_new') {
      if (inv.customer_id) db.prepare('UPDATE customers SET balance_cents = balance_cents - ? WHERE id=?').run(total, inv.customer_id);
      // apply_new reduces customer due / creates credit effect; if no customer, keep as pending record only.
    } else if (method === 'pending') {
      // no cash movement, no customer balance change now; settlement handled later
    } else {
      // cash/card
      db.prepare(`INSERT INTO cashbox_movements (kind, method, amount_cents, ref_type, ref_id, note, user_id, created_at)
        VALUES ('refund',?,?, 'sale_return', ?, ?, ?, ?)`).run(method, -total, invoice_id, 'مرتجع بيع ' + number, user.id, ts);
    }

    audit(db, user, 'sale.return', 'invoice', invoice_id, { number, total, method, reason: String(reason).trim(), approved_by: approver ? approver.name : null, conditions: prepared.map((p)=>({product_id:p.line.product_id, condition:p.condition, qty_milli:p.qty_milli})) });
    done = { number, total };
  })();
  return { ok: true, number: done.number, total_cents: done.total };
}

function getSaleReturnContext(db, { invoice_id, invoice_number }) {
  let inv = null;
  if (invoice_id) inv = getInvoice(db, invoice_id);
  if (!inv && invoice_number) {
    const row = db.prepare("SELECT id FROM invoices WHERE number=? AND type='sale'").get(String(invoice_number).trim());
    if (row) inv = getInvoice(db, row.id);
  }
  if (!inv) return { ok: false, error: 'الفاتورة غير موجودة' };
  const lines = (inv.lines || []).map((l) => {
    const prev = db.prepare(`SELECT COALESCE(SUM(sl.qty_milli),0) q FROM sale_return_lines sl JOIN sale_returns r ON r.id=sl.return_id WHERE sl.invoice_line_id=?`).get(l.id).q;
    return { ...l, returned_milli: prev, remaining_milli: Math.max(0, l.qty_milli - prev) };
  });
  return { ok: true, invoice: { ...inv, lines } };
}

const listSaleReturns = (db) => db.prepare(`SELECT r.*, i.number AS invoice_number, c.name AS customer_name, u.name AS user_name
  FROM sale_returns r JOIN invoices i ON i.id=r.invoice_id LEFT JOIN customers c ON c.id=r.customer_id JOIN users u ON u.id=r.user_id
  ORDER BY r.id DESC LIMIT 200`).all();

const listPurchaseReturns = (db) => db.prepare(`SELECT r.*, s.name AS supplier_name, p.number AS purchase_number, pr.name AS product_name
  FROM purchase_returns r JOIN suppliers s ON s.id=r.supplier_id JOIN purchases p ON p.id=r.purchase_id JOIN products pr ON pr.id=r.product_id
  ORDER BY r.id DESC LIMIT 200`).all();

function commitStocktake(db, { items, reason, approver_password }, user) {
  const rows = (items || []).filter((i) => i.product_id && i.counted_milli >= 0);
  if (!rows.length) return { ok: false, error: 'مفيش أصناف في الجرد' };
  const approver = verifyApprover(db, approver_password);
  if (!approver) return { ok: false, error: 'اعتماد الجرد محتاج كلمة سر مدير المحل' };
  if (!reason || !String(reason).trim()) return { ok: false, error: 'سبب التسوية مطلوب' };
  const ts = now();
  db.transaction(() => {
    const number = nextNumber(db, 'stocktakes', 'STK-');
    const sid = db.prepare('INSERT INTO stocktakes (number, user_id, status, reason, approved_by, created_at, approved_at) VALUES (?,?,?,?,?,?,?)')
      .run(number, user.id, 'approved', String(reason).trim(), approver.id, ts, ts).lastInsertRowid;
    const lineIns = db.prepare('INSERT INTO stocktake_lines (stocktake_id, product_id, system_milli, counted_milli, diff_milli) VALUES (?,?,?,?,?)');
    for (const i of rows) {
      const cur = db.prepare('SELECT qty_milli FROM stock WHERE product_id=? AND warehouse_id=1').get(i.product_id);
      const sys = cur ? cur.qty_milli : 0;
      const diff = Math.round(i.counted_milli) - sys;
      lineIns.run(sid, i.product_id, sys, Math.round(i.counted_milli), diff);
      if (diff !== 0) {
        db.prepare('UPDATE stock SET qty_milli = ? WHERE product_id=? AND warehouse_id=1').run(Math.round(i.counted_milli), i.product_id);
        db.prepare(`INSERT INTO stock_movements (product_id, warehouse_id, kind, qty_milli, unit_cost_cents, ref_type, ref_id, note, user_id, created_at)
          VALUES (?,1,'stocktake',?,?, 'stocktake', ?, ?, ?, ?)`).run(i.product_id, diff, 0, sid, 'تسوية جرد ' + number + ': ' + String(reason).trim(), user.id, ts);
      }
    }
    audit(db, user, 'stocktake.approve', 'stocktake', sid, { number, reason: String(reason).trim(), approved_by: approver.name });
  })();
  return { ok: true };
}

const listStocktakes = (db) => db.prepare(`SELECT s.*, u.name AS user_name, a.name AS approver_name,
  (SELECT COUNT(*) FROM stocktake_lines l WHERE l.stocktake_id=s.id) lines,
  (SELECT COALESCE(SUM(ABS(l.diff_milli)),0) FROM stocktake_lines l WHERE l.stocktake_id=s.id) diff_total
  FROM stocktakes s LEFT JOIN users u ON u.id=s.user_id LEFT JOIN users a ON a.id=s.approved_by ORDER BY s.id DESC LIMIT 100`).all();

module.exports.saveSupplier = saveSupplier;
module.exports.deleteSupplier = deleteSupplier;
module.exports.deleteCustomer = deleteCustomer;
module.exports.commitPurchase = commitPurchase;
module.exports.getPurchase = getPurchase;
module.exports.listPurchases = listPurchases;
module.exports.paySupplier = paySupplier;
module.exports.commitPurchaseReturn = commitPurchaseReturn;
module.exports.commitSaleReturn = commitSaleReturn;
module.exports.listSaleReturns = listSaleReturns;
module.exports.getSaleReturnContext = getSaleReturnContext;
module.exports.listPurchaseReturns = listPurchaseReturns;
module.exports.commitStocktake = commitStocktake;
module.exports.listStocktakes = listStocktakes;


/* ---------------- exchange: a sale return and a new sale in ONE transaction ---------------- */
function commitExchange(db, p, user) {
  const fail = (r) => Object.assign(new Error(r.error || 'مشكلة في الاستبدال'), { biz: r });
  let out = null;
  try {
    db.transaction(() => {
      const orig = getInvoice(db, p.invoice_id);
      if (!orig) throw fail({ error: 'الفاتورة غير موجودة' });
      if (!(p.new_items || []).some((i) => i.qty_milli > 0)) throw fail({ error: 'اختار المنتج الجديد للاستبدال' });
      const ret = commitSaleReturn(db, { invoice_id: p.invoice_id, lines: p.lines, refund_method: p.refund_method || 'cash', reason: p.reason }, user);
      if (!ret.ok) throw fail(ret);
      const sale = commitInvoice(db, {
        items: p.new_items, price_level: p.price_level, discount_cents: 0, payment: p.payment || { method: 'cash' },
        customer_id: p.customer_id || orig.customer_id || null, approver_password: p.approver_password,
        credit_approver_password: p.credit_approver_password, client_token: p.client_token || null,
      }, user);
      if (!sale.ok) throw fail(sale);
      audit(db, user, 'exchange.create', 'invoice', sale.invoice.id, {
        original_invoice: orig.number, return_number: ret.number, returned_cents: ret.total_cents, new_invoice: sale.invoice.number,
        new_total_cents: sale.invoice.total_cents, net_cents: sale.invoice.total_cents - ret.total_cents, reason: String(p.reason || '').trim(),
      });
      out = { ok: true, invoice: sale.invoice, return_number: ret.number, returned_cents: ret.total_cents, net_cents: sale.invoice.total_cents - ret.total_cents };
    })();
  } catch (e) {
    if (e.biz) return e.biz;
    throw e;
  }
  return out;
}

/* ---------------- Excel / CSV product import (also used for opening stock) ---------------- */
const HDR = {
  sku: ['sku', 'الكود', 'كود', 'كود sku'], barcode: ['barcode', 'الباركود', 'باركود'], custom_barcode: ['الباركود الداخلي', 'باركود داخلي', 'custom barcode'],
  name: ['name', 'الاسم', 'اسم المنتج', 'المنتج'], category: ['category', 'التصنيف'], subcategory: ['subcategory', 'التصنيف الفرعي'],
  unit: ['unit', 'الوحدة', 'وحدة القياس'], brand: ['brand', 'العلامة التجارية', 'الماركة'],
  purchase: ['purchase price', 'purchase', 'سعر الشراء'], retail: ['retail price', 'retail', 'سعر القطاعي', 'القطاعي'],
  min: ['minimum stock', 'min stock', 'الحد الأدنى'], location: ['storage location', 'location', 'مكان التخزين'],
  qty: ['opening quantity', 'opening qty', 'qty', 'الكمية الافتتاحية', 'الرصيد الافتتاحي', 'الكمية'], cost: ['unit cost', 'cost', 'تكلفة الوحدة'],
};
const IMPORT_COLUMNS = ['SKU', 'الباركود', 'الاسم', 'التصنيف', 'التصنيف الفرعي', 'الوحدة', 'العلامة التجارية', 'سعر الشراء', 'سعر القطاعي', 'الحد الأدنى', 'مكان التخزين', 'الكمية الافتتاحية', 'تكلفة الوحدة'];
const norm = (h) => String(h || '').trim().toLowerCase().replace(/\s+/g, ' ');
const num = (v) => {
  if (v === null || v === undefined || String(v).trim() === '') return { v: 0, empty: true };
  const n = Number(String(v).replace(/[,٬\s]/g, '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.'));
  return Number.isFinite(n) && n >= 0 ? { v: n } : { bad: true };
};

function importProducts(db, { rows, mode, dry }, user) {
  if (!Array.isArray(rows) || !rows.length) return { ok: false, error: 'الملف فاضي' };
  if (rows.length > 5000) return { ok: false, error: 'الملف أكبر من ٥٠٠٠ صف، قسّمه' };
  const errors = [];
  const E = (i, m) => errors.push({ row: i + 2, error: m });
  const units = Object.fromEntries(db.prepare('SELECT id, name FROM units WHERE is_active=1').all().map((u) => [u.name.trim(), u.id]));
  const cats = db.prepare('SELECT id, name, parent_id FROM categories').all();
  const newCats = new Set();
  const seen = new Set();
  const plan = [];
  rows.forEach((raw, i) => {
    const r = {};
    for (const [k, v] of Object.entries(raw)) {
      const key = Object.keys(HDR).find((f) => HDR[f].includes(norm(k)));
      if (key) r[key] = typeof v === 'string' ? v.trim() : v;
    }
    if (!Object.values(r).some((v) => v !== '' && v !== null && v !== undefined)) return; // blank line
    const sku = String(r.sku || '').trim();
    const name = String(r.name || '').trim();
    if (!sku) return E(i, 'كود SKU ناقص');
    if (!name) return E(i, 'اسم المنتج ناقص');
    if (seen.has(sku.toLowerCase())) return E(i, 'كود SKU مكرر جوه الملف: ' + sku);
    seen.add(sku.toLowerCase());
    const unitName = String(r.unit || '').trim();
    if (!units[unitName]) return E(i, `وحدة القياس "${unitName}" مش معروفة (المتاح: ${Object.keys(units).join('، ')})`);
    const P = {};
    for (const [f, label] of [['purchase', 'سعر الشراء'], ['retail', 'سعر القطاعي'], ['min', 'الحد الأدنى'], ['qty', 'الكمية الافتتاحية'], ['cost', 'تكلفة الوحدة']]) {
      P[f] = num(r[f]);
      if (P[f].bad) return E(i, `${label} لازم يكون رقم موجب`);
    }
    let catId = null, subId = null;
    const cn = String(r.category || '').trim();
    const sn = String(r.subcategory || '').trim();
    if (cn) {
      const c = cats.find((x) => !x.parent_id && x.name === cn);
      if (c) catId = c.id; else newCats.add(cn);
      if (sn) {
        const s = c && cats.find((x) => x.parent_id === c.id && x.name === sn);
        if (s) subId = s.id; else newCats.add(cn + ' / ' + sn);
      }
    } else if (sn) return E(i, 'التصنيف الفرعي من غير تصنيف رئيسي');
    const existing = db.prepare('SELECT id FROM products WHERE lower(sku)=lower(?)').get(sku);
    const bc = String(r.barcode || '').trim() || null;
    if (bc) {
      const d = db.prepare('SELECT id, sku FROM products WHERE (barcode=? OR custom_barcode=?) AND id IS NOT ?').get(bc, bc, existing ? existing.id : null);
      if (d) return E(i, `الباركود ${bc} مستخدم في المنتج ${d.sku}`);
    }
    if (existing && mode !== 'update') { plan.push({ skip: true, sku }); return; }
    plan.push({ existingId: existing ? existing.id : null, sku, name, barcode: bc, cn, sn, catId, subId, unitId: units[unitName], brand: r.brand || null,
      purchase: Math.round(P.purchase.v * 100), retail: Math.round(P.retail.v * 100),
      min: Math.round(P.min.v * 1000), loc: r.location || null, qty: Math.round(P.qty.v * 1000), cost: P.cost.empty ? null : Math.round(P.cost.v * 100),
      emp: { purchase: !!P.purchase.empty, retail: !!P.retail.empty, min: !!P.min.empty } });
  });
  if (errors.length) return { ok: false, error: `فيه ${errors.length} صف فيه مشكلة، ومفيش حاجة اتستوردت`, errors: errors.slice(0, 100), error_count: errors.length };
  const summary = { create: plan.filter((p) => !p.skip && !p.existingId).length, update: plan.filter((p) => p.existingId).length, skip: plan.filter((p) => p.skip).length,
    new_categories: Array.from(newCats), opening_value_cents: plan.filter((p) => !p.skip && !p.existingId).reduce((s, p) => s + Math.round(p.qty * (p.cost === null ? p.purchase : p.cost) / 1000), 0) };
  if (dry) return { ok: true, dry: true, ...summary };

  let failure = null;
  try { db.transaction(() => {
    const ts = now();
    for (const p of plan) {
      if (p.skip) continue;
      let catId = p.catId, subId = p.subId;
      if (p.cn && !catId) {
        const ex = db.prepare('SELECT id FROM categories WHERE name=? AND parent_id IS NULL').get(p.cn);
        catId = ex ? ex.id : db.prepare('INSERT INTO categories (name, parent_id, created_at) VALUES (?,NULL,?)').run(p.cn, ts).lastInsertRowid;
      }
      if (p.sn && !subId) {
        const ex = db.prepare('SELECT id FROM categories WHERE name=? AND parent_id=?').get(p.sn, catId);
        subId = ex ? ex.id : db.prepare('INSERT INTO categories (name, parent_id, created_at) VALUES (?,?,?)').run(p.sn, catId, ts).lastInsertRowid;
      }
      const base = p.existingId ? db.prepare('SELECT * FROM products WHERE id=?').get(p.existingId) : {};
      const keep = (blank, mine, theirs) => (p.existingId && blank ? theirs : mine);
      const res = saveProduct(db, { ...base, id: p.existingId || undefined, sku: p.sku, barcode: keep(!p.barcode, p.barcode, base.barcode), name: p.name,
        category_id: keep(!p.cn && !catId, catId, base.category_id), subcategory_id: keep(!p.sn && !subId, subId, base.subcategory_id),
        brand: keep(!p.brand, p.brand, base.brand), unit_id: p.unitId,
        purchase_price_cents: keep(p.emp.purchase, p.purchase, base.purchase_price_cents), retail_price_cents: keep(p.emp.retail, p.retail, base.retail_price_cents),
        min_stock_milli: keep(p.emp.min, p.min, base.min_stock_milli), storage_location: keep(!p.loc, p.loc, base.storage_location), is_active: true }, user);
      if (!res.ok) { failure = { ok: false, error: `${p.sku}: ${res.error}` }; throw new Error('rollback'); }
      const id = p.existingId || res.id;
      if (!p.existingId) {
        const unitCost = p.cost === null ? p.purchase : p.cost;
        db.prepare('UPDATE products SET cost_cents=? WHERE id=?').run(unitCost, id);
        if (p.qty > 0) {
          db.prepare('INSERT OR IGNORE INTO stock (product_id, warehouse_id, qty_milli) VALUES (?,1,0)').run(id);
          db.prepare('UPDATE stock SET qty_milli = qty_milli + ? WHERE product_id=? AND warehouse_id=1').run(p.qty, id);
          db.prepare(`INSERT INTO stock_movements (product_id, warehouse_id, kind, qty_milli, unit_cost_cents, ref_type, ref_id, note, user_id, created_at)
            VALUES (?,1,'opening',?,?, 'import', NULL, 'رصيد افتتاحي من Excel', ?, ?)`).run(id, p.qty, unitCost, user.id, ts);
        }
      }
    }
    audit(db, user, 'products.import', 'product', null, { created: summary.create, updated: summary.update, skipped: summary.skip, opening_value_cents: summary.opening_value_cents, mode: mode || 'skip' });
  })(); } catch (e) { if (!failure) throw e; }
  if (failure) return failure;
  return { ok: true, dry: false, ...summary };
}
Object.assign(module.exports, { commitExchange, importProducts, IMPORT_COLUMNS });

/* ---------------- users (manager only) ---------------- */
const listUsers = (db) => db.prepare('SELECT id, name, email, role, is_active, created_at, failed_logins, locked_until FROM users ORDER BY id').all();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function saveUser(db, p, actor) {
  const name = String(p.name || '').trim();
  const email = String(p.email || '').trim().toLowerCase();
  const role = p.role;
  if (!name) return { ok: false, error: 'الاسم مطلوب' };
  if (!EMAIL_RE.test(email)) return { ok: false, error: 'الإيميل مش صحيح' };
  if (role !== 'admin' && role !== 'cashier') return { ok: false, error: 'الصلاحية لازم تكون مدير المحل أو كاشير' };
  const dup = db.prepare('SELECT id FROM users WHERE lower(email)=? AND id IS NOT ?').get(email, p.id || null);
  if (dup) return { ok: false, error: 'الإيميل ده مستخدم لحساب تاني' };
  if (!p.id) {
    const pw = String(p.password || '');
    if (pw.length < 8) return { ok: false, error: 'كلمة السر لازم ٨ حروف على الأقل' };
    const r = db.prepare('INSERT INTO users (name, email, role, password_hash, is_active, created_at) VALUES (?,?,?,?,1,?)').run(name, email, role, hashPassword(pw), now());
    audit(db, actor, 'user.create', 'user', r.lastInsertRowid, { email, role });
    return { ok: true, id: r.lastInsertRowid };
  }
  const cur = db.prepare('SELECT * FROM users WHERE id=?').get(p.id);
  if (!cur) return { ok: false, error: 'الحساب مش موجود' };
  const active = p.is_active === undefined ? cur.is_active : (p.is_active ? 1 : 0);
  const losesAdmin = cur.role === 'admin' && cur.is_active && (role !== 'admin' || !active);
  if (losesAdmin) {
    if (cur.id === actor.id) return { ok: false, error: 'مينفعش تعطّل أو تنزّل صلاحية حسابك أنت' };
    const others = db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND is_active=1 AND id<>?").get(cur.id).n;
    if (!others) return { ok: false, error: 'لازم يفضل مدير محل واحد شغال على الأقل' };
  }
  db.prepare('UPDATE users SET name=?, email=?, role=?, is_active=? WHERE id=?').run(name, email, role, active, cur.id);
  audit(db, actor, active !== cur.is_active ? (active ? 'user.enable' : 'user.disable') : 'user.update', 'user', cur.id, { email, role });
  return { ok: true, id: cur.id };
}
function resetUserPassword(db, p, actor) {
  const pw = String(p.password || '');
  if (pw.length < 8) return { ok: false, error: 'كلمة السر لازم ٨ حروف على الأقل' };
  const u = db.prepare('SELECT id, email FROM users WHERE id=?').get(p.id);
  if (!u) return { ok: false, error: 'الحساب مش موجود' };
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(pw), u.id);
  audit(db, actor, 'user.password_reset', 'user', u.id, { email: u.email });
  return { ok: true };
}
Object.assign(module.exports, { listUsers, saveUser, resetUserPassword, audit, encodeDetails, parseDetails });
