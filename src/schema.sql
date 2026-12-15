-- من الإبرة للصاروخ — SQLite schema (phase 1)
-- Money is stored as INTEGER piasters (1 EGP = 100). Quantities as INTEGER thousandths (0.001 unit).
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  role          TEXT NOT NULL CHECK (role IN ('admin','cashier')),
  password_hash TEXT NOT NULL,
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT);

CREATE TABLE IF NOT EXISTS warehouses (
  id        INTEGER PRIMARY KEY,
  name      TEXT NOT NULL,
  is_main   INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS units (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  step_milli INTEGER NOT NULL DEFAULT 1000,
  is_active  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS categories (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  parent_id  INTEGER REFERENCES categories(id),
  is_active  INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (name, parent_id)
);

CREATE TABLE IF NOT EXISTS products (
  id                  INTEGER PRIMARY KEY,
  sku                 TEXT NOT NULL UNIQUE,
  barcode             TEXT UNIQUE,
  custom_barcode      TEXT UNIQUE,
  name                TEXT NOT NULL,
  description         TEXT,
  category_id         INTEGER REFERENCES categories(id),
  subcategory_id      INTEGER REFERENCES categories(id),
  brand               TEXT,
  unit_id             INTEGER NOT NULL REFERENCES units(id),
  purchase_price_cents INTEGER NOT NULL DEFAULT 0,
  retail_price_cents   INTEGER NOT NULL DEFAULT 0,
  cost_cents           INTEGER NOT NULL DEFAULT 0,
  min_stock_milli      INTEGER NOT NULL DEFAULT 0,
  storage_location     TEXT,
  image                TEXT,
  is_active            INTEGER NOT NULL DEFAULT 1,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stock (
  product_id   INTEGER NOT NULL REFERENCES products(id),
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
  qty_milli    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, warehouse_id)
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id              INTEGER PRIMARY KEY,
  product_id      INTEGER NOT NULL REFERENCES products(id),
  warehouse_id    INTEGER NOT NULL REFERENCES warehouses(id),
  kind            TEXT NOT NULL CHECK (kind IN ('opening','purchase','sale','sale_return','purchase_return','adjustment','damage','loss','stocktake')),
  qty_milli       INTEGER NOT NULL,
  unit_cost_cents INTEGER NOT NULL DEFAULT 0,
  ref_type        TEXT,
  ref_id          INTEGER,
  note            TEXT,
  user_id         INTEGER REFERENCES users(id),
  created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id                 INTEGER PRIMARY KEY,
  name               TEXT NOT NULL,
  phone              TEXT,
  address            TEXT,
  customer_type      TEXT NOT NULL DEFAULT 'retail' CHECK (customer_type IN ('craftsman','retail','contractor')),
  credit_limit_cents INTEGER NOT NULL DEFAULT 0,
  balance_cents      INTEGER NOT NULL DEFAULT 0,
  is_active          INTEGER NOT NULL DEFAULT 1,
  created_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suppliers (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  phone         TEXT,
  address       TEXT,
  balance_cents INTEGER NOT NULL DEFAULT 0,
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shifts (
  id                  INTEGER PRIMARY KEY,
  user_id             INTEGER NOT NULL REFERENCES users(id),
  opened_at           TEXT NOT NULL,
  closed_at           TEXT,
  opening_cash_cents  INTEGER NOT NULL DEFAULT 0,
  counted_cash_cents  INTEGER,
  status              TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed'))
);

CREATE TABLE IF NOT EXISTS invoices (
  id                INTEGER PRIMARY KEY,
  number            TEXT NOT NULL UNIQUE,
  type              TEXT NOT NULL DEFAULT 'sale' CHECK (type IN ('sale','sale_return')),
  customer_id       INTEGER REFERENCES customers(id),
  user_id           INTEGER NOT NULL REFERENCES users(id),
  shift_id          INTEGER REFERENCES shifts(id),
  subtotal_cents    INTEGER NOT NULL DEFAULT 0,
  discount_cents    INTEGER NOT NULL DEFAULT 0,
  total_cents       INTEGER NOT NULL DEFAULT 0,
  paid_cash_cents   INTEGER NOT NULL DEFAULT 0,
  paid_card_cents   INTEGER NOT NULL DEFAULT 0,
  credit_cents      INTEGER NOT NULL DEFAULT 0,
  cost_cents        INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL DEFAULT 'committed' CHECK (status IN ('committed','cancelled')),
  cancel_reason     TEXT,
  cancelled_by      INTEGER REFERENCES users(id),
  discount_approved_by INTEGER REFERENCES users(id),
  credit_approved_by   INTEGER REFERENCES users(id),
  client_token      TEXT UNIQUE,
  created_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id               INTEGER PRIMARY KEY,
  invoice_id       INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  product_id       INTEGER NOT NULL REFERENCES products(id),
  qty_milli        INTEGER NOT NULL,
  price_level      TEXT NOT NULL DEFAULT 'retail', -- only 'retail' is written now; old databases may still hold 'half'/'whole' on past lines
  unit_price_cents INTEGER NOT NULL,
  unit_cost_cents  INTEGER NOT NULL,
  line_total_cents INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cashbox_movements (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('sale','collection','expense','withdrawal','deposit','opening','purchase_payment','refund')),
  method       TEXT NOT NULL CHECK (method IN ('cash','card','wallet')),
  amount_cents INTEGER NOT NULL,
  ref_type     TEXT,
  ref_id       INTEGER,
  note         TEXT,
  user_id      INTEGER REFERENCES users(id),
  shift_id     INTEGER REFERENCES shifts(id),
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS expense_categories (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS expenses (
  id                  INTEGER PRIMARY KEY,
  category_id         INTEGER REFERENCES expense_categories(id),
  amount_cents        INTEGER NOT NULL,
  method              TEXT NOT NULL DEFAULT 'cash',
  note                TEXT,
  user_id             INTEGER REFERENCES users(id),
  created_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS held_invoices (
  id          INTEGER PRIMARY KEY,
  label       TEXT NOT NULL,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  customer_id INTEGER REFERENCES customers(id),
  payload     TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER REFERENCES users(id),
  action     TEXT NOT NULL,
  entity     TEXT,
  entity_id  INTEGER,
  details    TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_products_name   ON products(name);
CREATE INDEX IF NOT EXISTS idx_products_cat    ON products(category_id);
CREATE INDEX IF NOT EXISTS idx_moves_product   ON stock_movements(product_id, created_at);
CREATE INDEX IF NOT EXISTS idx_invoices_date   ON invoices(created_at);
CREATE INDEX IF NOT EXISTS idx_cash_date       ON cashbox_movements(created_at);

-- ===== phase 2 =====
CREATE TABLE IF NOT EXISTS purchases (
  id             INTEGER PRIMARY KEY,
  number         TEXT NOT NULL UNIQUE,
  supplier_id    INTEGER NOT NULL REFERENCES suppliers(id),
  user_id        INTEGER NOT NULL REFERENCES users(id),
  subtotal_cents INTEGER NOT NULL DEFAULT 0,
  paid_cents     INTEGER NOT NULL DEFAULT 0,
  credit_cents   INTEGER NOT NULL DEFAULT 0,
  pay_method     TEXT NOT NULL DEFAULT 'cash' CHECK (pay_method IN ('cash','credit','partial')),
  status         TEXT NOT NULL DEFAULT 'committed' CHECK (status IN ('committed','cancelled')),
  client_token   TEXT,
  created_at     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS purchase_lines (
  id               INTEGER PRIMARY KEY,
  purchase_id      INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  product_id       INTEGER NOT NULL REFERENCES products(id),
  qty_milli        INTEGER NOT NULL,
  unit_cost_cents  INTEGER NOT NULL,
  line_total_cents INTEGER NOT NULL,
  cost_after_cents INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS purchase_returns (
  id           INTEGER PRIMARY KEY,
  number       TEXT NOT NULL UNIQUE,
  purchase_id  INTEGER NOT NULL REFERENCES purchases(id),
  supplier_id  INTEGER NOT NULL REFERENCES suppliers(id),
  product_id   INTEGER NOT NULL REFERENCES products(id),
  qty_milli    INTEGER NOT NULL,
  unit_cost_cents INTEGER NOT NULL,
  total_cents  INTEGER NOT NULL,
  note         TEXT,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sale_returns (
  id            INTEGER PRIMARY KEY,
  number        TEXT NOT NULL UNIQUE,
  invoice_id    INTEGER NOT NULL REFERENCES invoices(id),
  customer_id   INTEGER REFERENCES customers(id),
  total_cents   INTEGER NOT NULL DEFAULT 0,
  refund_method TEXT NOT NULL CHECK (refund_method IN ('cash','card','credit')),
  reason        TEXT NOT NULL,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sale_return_lines (
  id              INTEGER PRIMARY KEY,
  return_id       INTEGER NOT NULL REFERENCES sale_returns(id) ON DELETE CASCADE,
  invoice_line_id INTEGER NOT NULL REFERENCES invoice_lines(id),
  product_id      INTEGER NOT NULL REFERENCES products(id),
  qty_milli       INTEGER NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  restock         INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS supplier_payments (
  id           INTEGER PRIMARY KEY,
  supplier_id  INTEGER NOT NULL REFERENCES suppliers(id),
  amount_cents INTEGER NOT NULL,
  method       TEXT NOT NULL DEFAULT 'cash',
  note         TEXT,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stocktakes (
  id           INTEGER PRIMARY KEY,
  number       TEXT NOT NULL UNIQUE,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
  reason       TEXT,
  approved_by  INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL,
  approved_at  TEXT
);
CREATE TABLE IF NOT EXISTS stocktake_lines (
  id            INTEGER PRIMARY KEY,
  stocktake_id  INTEGER NOT NULL REFERENCES stocktakes(id) ON DELETE CASCADE,
  product_id    INTEGER NOT NULL REFERENCES products(id),
  system_milli  INTEGER NOT NULL,
  counted_milli INTEGER NOT NULL,
  diff_milli    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_purch_date ON purchases(created_at);
CREATE INDEX IF NOT EXISTS idx_sret_date ON sale_returns(created_at);

-- "remember me" on the device: a random token kept in the browser, never the password.
CREATE TABLE IF NOT EXISTS web_sessions (
  id         INTEGER PRIMARY KEY,
  token      TEXT NOT NULL UNIQUE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
