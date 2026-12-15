'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

const SCHEMA = path.join(__dirname, 'schema.sql');

/* bcrypt hashes only. The plaintext passwords live in the user's vault, never in this app. */
function checkPassword(password, stored) {
  if (!stored || !password) return false;
  try { return bcrypt.compareSync(String(password), stored); } catch (e) { return false; }
}

/* The two accounts the app used to ship with. No password material lives here any more: a fresh
   install has no users at all and asks the shop to create the manager account on first run, so this
   list is only the identity used to rename those two rows on databases created before that change. */
const ACCOUNTS = [
  { id: 1, name: 'حماده', email: 'manager@hamada.app', role: 'admin' },
  { id: 2, name: 'حماده', email: 'cashier@hamada.app', role: 'cashier' },
];

function open(file) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(SCHEMA, 'utf8'));
  migrateAccounts(db);
  dropWholesalePrices(db);
  migrateCustomerType(db);
  migrateAuditDetails(db);
  seed(db);
  migrateSecurityDefaults(db);
  syncAccountNames(db);
  return db;
}

/* The shop asked for the security defaults to be quiet: nothing signs a cashier out on its own, and
   no run of wrong passwords can lock an account. An install that already carries the earlier
   defaults (idle 15, lockout on) is moved over once, so a choice made later is kept, and any account
   locked right now is opened so nobody is left stuck outside the till. */
function migrateSecurityDefaults(db) {
  const get = (k) => { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? r.value : null; };
  if (get('security_defaults_v2') === '1') return;
  const up = db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const tx = db.transaction(() => {
    // an install from before this batch has neither column yet, and this runs before the rest of the
    // schema additions, so add them here rather than failing on an older database
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    if (!cols.includes('failed_logins')) db.exec('ALTER TABLE users ADD COLUMN failed_logins INTEGER NOT NULL DEFAULT 0');
    if (!cols.includes('locked_until')) db.exec('ALTER TABLE users ADD COLUMN locked_until TEXT');
    up.run('idle_logout_minutes', '0');
    up.run('lockout_enabled', '0');
    const freed = db.prepare('UPDATE users SET failed_logins=0, locked_until=NULL WHERE failed_logins<>0 OR locked_until IS NOT NULL').run().changes;
    up.run('security_defaults_v2', '1');
    db.__securityDefaults = { freed };
  });
  tx();
}

/* The display name of the two shipped accounts follows ACCOUNTS on every open, so an older
   database picks up a renamed account without touching invoices, receipts or audit rows. */
function syncAccountNames(db) {
  /* Runs once per database. After that the manager owns the accounts from the users screen. */
  if (db.prepare("SELECT 1 FROM settings WHERE key='accounts_synced'").get()) return;
  const up = db.prepare('UPDATE users SET name=?, email=? WHERE id=? AND (name<>? OR email<>?)');
  for (const a of ACCOUNTS) up.run(a.name, a.email, a.id, a.name, a.email);
  db.prepare("INSERT INTO settings (key, value) VALUES ('accounts_synced', '1')").run();
}

const now = () => new Date().toISOString();

/* audit_log.details was written as a JSON string inside a JSON column by older call sites, so those
   rows read back as escaped text. This decodes each affected row exactly one level and writes the
   single-encoded object back, in place, keeping every value. It is idempotent: after the first run
   the affected rows are JSON objects, not JSON strings, so a second open selects nothing. A row
   whose payload is a plain string is left alone, and nothing is ever deleted. */
function migrateAuditDetails(db) {
  const cols = db.prepare("SELECT name FROM pragma_table_info('audit_log')").all().map((c) => c.name);
  if (!cols.includes('details')) return { scanned: 0, migrated: 0 };
  const rows = db.prepare(`SELECT id, details FROM audit_log
    WHERE details IS NOT NULL AND json_valid(details) AND json_type(details) = 'text'`).all();
  const scanned = rows.length;
  const up = db.prepare('UPDATE audit_log SET details=? WHERE id=?');
  let migrated = 0;
  db.transaction(() => {
    for (const r of rows) {
      let v = JSON.parse(r.details);
      for (let i = 0; i < 4 && typeof v === 'string'; i++) {
        try { v = JSON.parse(v); } catch (e) { break; }
      }
      if (!v || typeof v !== 'object') continue;
      const next = JSON.stringify(v);
      if (next !== r.details) { up.run(next, r.id); migrated++; }
    }
  })();
  db.__auditDetailsMigration = { scanned, migrated };
  return { scanned, migrated };
}

/* Wholesale and half-wholesale prices were removed. Old databases drop the two columns.
   Past invoice lines keep the price they were sold at (unit_price_cents) and their price_level. */
function dropWholesalePrices(db) {
  const cols = db.prepare("SELECT name FROM pragma_table_info('products')").all().map((c) => c.name);
  for (const c of ['half_wholesale_cents', 'wholesale_cents']) {
    if (cols.includes(c)) db.exec('ALTER TABLE products DROP COLUMN ' + c);
  }
}

/* BUG-004: add customer classification. Existing rows default to retail (عميل عادي). */
function migrateCustomerType(db) {
  const cols = db.prepare("SELECT name FROM pragma_table_info('customers')").all().map((c) => c.name);
  if (!cols.includes('customer_type')) {
    db.exec("ALTER TABLE customers ADD COLUMN customer_type TEXT NOT NULL DEFAULT 'retail' CHECK (customer_type IN ('craftsman','retail','contractor'))");
  }
}

/* Older databases carry username/pin_hash and the four old roles. The account model changed to
   email + password with two roles, so rebuild the table with the two seeded accounts, keeping
   ids 1 and 2 so invoice and movement references stay valid. */
function migrateAccounts(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get();
  if (!row) return;
  if (!/pin_hash|username|inventory/.test(row.sql)) return;
  // pragmas are ignored inside a transaction, so they go outside it
  db.pragma('foreign_keys = OFF');
  db.pragma('legacy_alter_table = ON');
  const tx = db.transaction(() => {
    db.exec(`CREATE TABLE users_new (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK (role IN ('admin','cashier')), password_hash TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)`);
    /* the old rows only carried a PIN hash that this schema cannot carry over, so the table comes
       back empty and the shop sets its manager password on the next start */
    db.exec('DROP TABLE users');
    db.exec('ALTER TABLE users_new RENAME TO users');
  });
  tx();
  db.pragma('legacy_alter_table = OFF');
  db.pragma('foreign_keys = ON');
}

function seed(db) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM products').get().n;
  if (count > 0) return;

  const tx = db.transaction(() => {
    const s = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    const settings = {
      store_name: 'من الإبرة للصاروخ',
      store_phone: '088 234 5566',
      store_address: 'شارع الجمهورية، أسيوط',
      vat_enabled: '0',
      vat_percent: '0',
      stagnant_days: '90',
      max_discount_percent: '5',
      max_discount_amount_cents: '10000',
      allow_negative_stock: '0',
      invoice_prefix: 'INV-',
      idle_logout_minutes: '0',
      lockout_enabled: '0',
      currency: 'EGP',
    };
    for (const [k, v] of Object.entries(settings)) s.run(k, String(v));


    /* The accounts exist as rows from the first run, because the opening stock, the demo shift and
       the sample invoices are attributed to them. Their passwords are random bytes hashed here and
       thrown away, so nothing usable is in this repository: the shop sets the manager password on
       the setup screen, and the manager sets the cashier's from the users screen. */
    const u = db.prepare('INSERT INTO users (id, name, email, role, password_hash, is_active, created_at) VALUES (?,?,?,?,?,1,?)');
    for (const a of ACCOUNTS) u.run(a.id, a.name, a.email, a.role, hashPassword(crypto.randomBytes(32).toString('hex')), now());
    db.prepare("INSERT INTO settings (key, value) VALUES ('setup_needed', '1')").run();

    db.prepare('INSERT INTO warehouses (name, is_main, is_active) VALUES (?,1,1)').run('المخزن الرئيسي');

    const unit = db.prepare('INSERT INTO units (name, step_milli) VALUES (?, ?)');
    unit.run('قطعة', 1000);
    unit.run('علبة', 1000);
    unit.run('كيلو', 250);
    unit.run('متر', 250);
    unit.run('طقم', 1000);
    const U = Object.fromEntries(db.prepare('SELECT id, name FROM units').all().map((r) => [r.name, r.id]));

    const cat = db.prepare('INSERT INTO categories (name, parent_id, created_at) VALUES (?,?,?)');
    const CATS = [
      ['العدد اليدوية', ['مفكات', 'مفاتيح', 'مطارق', 'زراديات', 'مناشير']],
      ['العدد الكهربائية', ['شنيور', 'صاروخ', 'منشار كهربائي']],
      ['المسامير والمثبتات', ['مسامير', 'براغي', 'صواميل وورد']],
      ['أدوات القطع والتجليخ', ['أقراص قطع', 'بنط', 'صنفرة']],
      ['مستلزمات الورش', ['أمان', 'شنط عدد']],
      ['المنتجات المتنوعة', ['قياس']],
    ];
    const SUB = {};
    const CAT = {};
    for (const [name, subs] of CATS) {
      const id = cat.run(name, null, now()).lastInsertRowid;
      CAT[name] = id;
      for (const sn of subs) SUB[sn] = { id: cat.run(sn, id, now()).lastInsertRowid, parent: id };
    }

    const P = [
      ['wrench', 'مفتاح إنجليزي ١٠ بوصة', 'SKU-1001', '6221001000011', 'العدد اليدوية', 'مفاتيح', 'ستانلي', 'قطعة', 21000, 28500, 5000, 'أ-٠١', 6000],
      ['screwdrivers', 'طقم مفكات ٣ قطع', 'SKU-1002', '6221002000018', 'العدد اليدوية', 'مفكات', 'توتال', 'طقم', 14500, 19500, 4000, 'أ-٠٢', 12000],
      ['hammer', 'شاكوش حديد ٥٠٠ جم', 'SKU-1003', '6221003000015', 'العدد اليدوية', 'مطارق', 'ستانلي', 'قطعة', 13000, 17500, 5000, 'أ-٠٣', 3000],
      ['pliers', 'زردية قص ٨ بوصة', 'SKU-1004', '6221004000012', 'العدد اليدوية', 'زراديات', 'توتال', 'قطعة', 9500, 13000, 4000, 'أ-٠٤', 0],
      ['hacksaw', 'منشار حديد ١٢ بوصة', 'SKU-1005', '6221005000019', 'العدد اليدوية', 'مناشير', 'ستانلي', 'قطعة', 8800, 12000, 3000, 'أ-٠٥', 5000],
      ['drill', 'شنيور كهربائي ٦٥٠ وات', 'SKU-2001', '6222001000010', 'العدد الكهربائية', 'شنيور', 'توتال', 'قطعة', 112000, 139500, 2000, 'ب-٠١', 3000],
      ['grinder', 'صاروخ قطع ٤.٥ بوصة', 'SKU-2002', '6222002000017', 'العدد الكهربائية', 'صاروخ', 'بوش', 'قطعة', 145000, 179000, 2000, 'ب-٠٢', 2000],
      ['nails', 'مسامير ٢ بوصة', 'SKU-3001', '6223001000009', 'المسامير والمثبتات', 'مسامير', 'مصنع مسامير أسيوط', 'كيلو', 3200, 4500, 10000, 'ج-٠١', 42000],
      ['screws', 'براغي خشب ١ بوصة', 'SKU-3002', '6223002000006', 'المسامير والمثبتات', 'براغي', 'مصنع مسامير أسيوط', 'كيلو', 3800, 5200, 10000, 'ج-٠٢', 18000],
      ['bolts', 'صواميل وورد ١٠ مم', 'SKU-3003', '6223003000003', 'المسامير والمثبتات', 'صواميل وورد', 'مصنع مسامير أسيوط', 'كيلو', 4000, 5800, 10000, 'ج-٠٣', 33000],
      ['disc', 'أسطوانة قطع ٤.٥ بوصة', 'SKU-4001', '6224001000008', 'أدوات القطع والتجليخ', 'أقراص قطع', 'بوش', 'قطعة', 2200, 3500, 15000, 'د-٠١', 60000],
      ['bits', 'طقم بنط ٦ قطع', 'SKU-4002', '6224002000005', 'أدوات القطع والتجليخ', 'بنط', 'توتال', 'طقم', 7500, 11000, 4000, 'د-٠٢', 7000],
      ['gloves', 'قفاز عمل', 'SKU-5001', '6225001000007', 'مستلزمات الورش', 'أمان', 'دلتا', 'قطعة', 4500, 6500, 6000, 'هـ-٠١', 15000],
      ['goggles', 'نظارة أمان', 'SKU-5002', '6225002000004', 'مستلزمات الورش', 'أمان', 'دلتا', 'قطعة', 3500, 5500, 6000, 'هـ-٠٢', 3000],
      ['bag', 'شنطة عدد', 'SKU-5003', '6225003000001', 'مستلزمات الورش', 'شنط عدد', 'توتال', 'قطعة', 24000, 32000, 2000, 'هـ-٠٣', 4000],
      ['tape', 'متر قياس ٥ متر', 'SKU-6001', '6226001000004', 'المنتجات المتنوعة', 'قياس', 'ستانلي', 'قطعة', 6800, 9500, 6000, 'و-٠١', 24000],
    ];
    const insProduct = db.prepare(`INSERT INTO products
      (sku, barcode, custom_barcode, name, category_id, subcategory_id, brand, unit_id,
       purchase_price_cents, retail_price_cents,
       cost_cents, min_stock_milli, storage_location, image, is_active, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`);
    const insStock = db.prepare('INSERT INTO stock (product_id, warehouse_id, qty_milli) VALUES (?,1,?)');
    const insMove = db.prepare(`INSERT INTO stock_movements
      (product_id, warehouse_id, kind, qty_milli, unit_cost_cents, ref_type, ref_id, note, user_id, created_at)
      VALUES (?,1,\'opening\',?,?,?,NULL,?,1,?)`);
    for (const r of P) {
      const [img, name, sku, barcode, catName, subName, brand, unitName, cost, retail, min, loc, stock] = r;
      const id = insProduct.run(sku, barcode, null, name, CAT[catName], SUB[subName].id, brand, U[unitName],
        cost, retail, cost, min, loc, 'assets/photos/hw/' + img + '.webp', now(), now()).lastInsertRowid;
      insStock.run(id, stock);
      insMove.run(id, stock, cost, 'opening', 'رصيد افتتاحي', now());
    }

    const cust = db.prepare('INSERT INTO customers (name, phone, address, customer_type, credit_limit_cents, balance_cents, created_at) VALUES (?,?,?,?,?,?,?)');
    cust.run('ورشة الحاج سيد', '01005551212', 'شارع الوليدية، أسيوط', 'craftsman', 500000, 145000, now());
    cust.run('مقاول محمد الديب', '01112228899', 'الأربعين، أسيوط', 'contractor', 300000, 89000, now());
    cust.run('عم مصطفى النجار', '01223334411', 'شارع النميس', 'craftsman', 200000, 32000, now());
    cust.run('ورشة الأمل', '01067773322', 'المنفلوط', 'retail', 150000, 0, now());

    const sup = db.prepare('INSERT INTO suppliers (name, phone, address, balance_cents, created_at) VALUES (?,?,?,?,?)');
    sup.run('شركة ستانلي — أسيوط', '088 222 3344', 'أسيوط', 1840000, now());
    sup.run('توتال للعدد — القاهرة', '02 2456 7788', 'القاهرة', 1225000, now());
    sup.run('مصنع مسامير أسيوط', '088 233 4455', 'أسيوط', 438000, now());
    sup.run('بوش مصر — التجمع', '02 2678 9900', 'القاهرة', 0, now());

    const exp = db.prepare('INSERT INTO expense_categories (name) VALUES (?)');
    ['الإيجار', 'الكهرباء والمياه', 'الرواتب', 'النقل والشحن', 'الصيانة', 'الضيافة والمستلزمات', 'مصروفات أخرى']
      .forEach((n) => exp.run(n));

    db.prepare('INSERT INTO expenses (category_id, amount_cents, method, note, user_id, created_at) VALUES (1, 80000, \'cash\', \'إيجار ديسمبر\', 1, ?)').run(now());
db.prepare('INSERT INTO expenses (category_id, amount_cents, method, note, user_id, created_at) VALUES (4, 15000, \'cash\', \'نقل توريد مسامير\', 1, ?)').run(now());

    // one open shift for today so the cashier screen has a session
    db.prepare('INSERT INTO shifts (user_id, opened_at, opening_cash_cents, status) VALUES (2, ?, 50000, \'open\')').run(now());

    /* demo activity so the dashboard has real rows on first run (all of it is demo data) */
    const prod = (sku) => db.prepare('SELECT * FROM products WHERE sku=?').get(sku);
    const mk = (number, items, opt) => {
      const subtotal = items.reduce((t, [p, q]) => t + Math.round(p.retail_price_cents * q / 1000), 0);
      const discount = opt.discount || 0;
      const total = subtotal - discount;
      const cost = items.reduce((t, [p, q]) => t + Math.round(p.cost_cents * q / 1000), 0);
      const cash = opt.method === 'cash' ? total : (opt.cash || 0);
      const card = opt.method === 'card' ? total : (opt.card || 0);
      const credit = total - cash - card;
      const id = db.prepare(`INSERT INTO invoices (number, type, customer_id, user_id, shift_id, subtotal_cents, discount_cents, total_cents,
        paid_cash_cents, paid_card_cents, credit_cents, cost_cents, status, created_at) VALUES (?,?,?,2,1,?,?,?,?,?,?,?, 'committed', ?)`)
        .run(number, 'sale', opt.customer || null, subtotal, discount, total, cash, card, credit, cost, now()).lastInsertRowid;
      for (const [p, q] of items) {
        db.prepare('INSERT INTO invoice_lines (invoice_id, product_id, qty_milli, price_level, unit_price_cents, unit_cost_cents, line_total_cents) VALUES (?,?,?,?,?,?,?)')
          .run(id, p.id, q, 'retail', p.retail_price_cents, p.cost_cents, Math.round(p.retail_price_cents * q / 1000));
        db.prepare('UPDATE stock SET qty_milli = qty_milli - ? WHERE product_id=? AND warehouse_id=1').run(q, p.id);
        db.prepare(`INSERT INTO stock_movements (product_id, warehouse_id, kind, qty_milli, unit_cost_cents, ref_type, ref_id, note, user_id, created_at)
          VALUES (?,1,'sale',?,?, 'invoice', ?, ?, 2, ?)`).run(p.id, -q, p.cost_cents, id, 'بيع فاتورة ' + number, now());
      }
      if (cash) db.prepare(`INSERT INTO cashbox_movements (kind, method, amount_cents, ref_type, ref_id, note, user_id, shift_id, created_at) VALUES ('sale','cash',?, 'invoice', ?, ?, 2, 1, ?)`).run(cash, id, 'تحصيل فاتورة ' + number, now());
      if (card) db.prepare(`INSERT INTO cashbox_movements (kind, method, amount_cents, ref_type, ref_id, note, user_id, shift_id, created_at) VALUES ('sale','card',?, 'invoice', ?, ?, 2, 1, ?)`).run(card, id, 'تحصيل فاتورة ' + number, now());
      if (credit && opt.customer) db.prepare('UPDATE customers SET balance_cents = balance_cents + ? WHERE id=?').run(credit, opt.customer);
      db.prepare('INSERT INTO audit_log (user_id, action, entity, entity_id, details, created_at) VALUES (2, \'invoice.create\', \'invoice\', ?, ?, ?)')
        .run(id, JSON.stringify({ number, total }), now());
      return id;
    };
    mk('INV-00001', [[prod('SKU-2001'), 1000], [prod('SKU-2002'), 1000], [prod('SKU-5003'), 1000]], { method: 'cash' });
    mk('INV-00002', [[prod('SKU-3001'), 20000], [prod('SKU-4001'), 20000], [prod('SKU-3002'), 10000]], { method: 'credit', customer: 1 });
    mk('INV-00003', [[prod('SKU-4002'), 2000], [prod('SKU-5001'), 10000], [prod('SKU-6001'), 2000]], { method: 'mixed', cash: 30000, card: 20000, customer: 2 });
    mk('INV-00004', [[prod('SKU-1001'), 1000], [prod('SKU-1003'), 1000], [prod('SKU-3003'), 5000]], { method: 'cash', discount: 500 });
  });
  tx();
}

const hashPassword = (pw) => bcrypt.hashSync(String(pw), 10);
module.exports = { open, checkPassword, hashPassword, now, ACCOUNTS };
