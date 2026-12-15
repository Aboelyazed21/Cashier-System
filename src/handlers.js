'use strict';
/* One dispatcher shared by the Electron main process and the local dev server. */
const S = require('./services');
const { audit } = require('./services');
const F = require('./finance');
const X = require('./excel');

function build(db, opts = {}) {
  const fs = require('fs');
  const path = require('path');
  const crypto = require('crypto');
  const imagesDir = opts.imagesDir || path.join(process.cwd(), 'data', 'images');
  const templatesDir = opts.templatesDir || path.join(imagesDir, '..', 'templates');
  F.ensureSchema(db);
  const session = { user: null };
  const need = () => {
    if (!session.user) throw new Error('لازم تسجل دخول الأول');
    return session.user;
  };

  const ADMIN_ONLY = new Set([
    'settings.update', 'dashboard.get',
    'products.save', 'products.setActive', 'products.adjustStock', 'products.setStock', 'products.movements',
    'categories.save', 'categories.delete', 'customers.save',
    'suppliers.save', 'suppliers.pay', 'suppliers.list', 'suppliers.delete',
    'purchases.list', 'purchases.get', 'purchases.create', 'purchases.return', 'purchases.returns',
    'purchases.template', 'purchases.parseFile',
    'returns.sale.create', 'exchange.create', 'products.import', 'stocktakes.list', 'stocktakes.create',
    'images.save', 'images.remove',
    'shifts.list', 'shifts.any', 'shifts.setOpening', 'cashbox.summary', 'cashbox.movements', 'cashbox.withdraw', 'cashbox.deposit',
    'expenses.list', 'expenses.create', 'expenses.update', 'expense_categories.list',
    'expense_categories.save', 'expense_categories.delete',
    'reports.get', 'audit.list', 'users.list', 'users.save', 'users.resetPassword', 'users.unlock',
  ]);

  const H = {
    'auth.login': (p) => {
      const r = S.login(db, p);
      if (r.ok) { session.user = r.user; const remember = !p || p.remember !== false; if (remember) r.token = S.replaceSession(db, p && p.previous_token, r.user.id); }
      return r;
    },
    'auth.resume': (p) => { const r = S.resumeSession(db, p && p.token); if (r.ok) session.user = r.user; return r; },
    'auth.status': () => ({ ok: true, needsSetup: S.needsSetup(db) }),
    'auth.setup': (p) => {
      const r = S.createFirstAdmin(db, p || {});
      if (r.ok) { session.user = r.user; r.token = S.createSession(db, r.user.id); }
      return r;
    },
    'auth.logout': (p) => { session.user = null; if (p && p.token) S.dropSession(db, p.token); return { ok: true }; },
    'auth.me': () => ({ ok: !!session.user, user: session.user }),
    'auth.verifyManager': (p) => S.verifyManager(db, p.password),

    'images.save': (p) => {
      const m = String(p.dataUrl || '').match(/^data:image\/(png|jpe?g|webp|gif);base64,(.+)$/);
      if (!m) return { ok: false, error: 'الملف لازم يكون صورة PNG أو JPG أو WEBP' };
      const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
      const dir = path.join(imagesDir, 'products');
      fs.mkdirSync(dir, { recursive: true });
      const name = crypto.randomBytes(8).toString('hex') + '.' + ext;
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length > 8 * 1024 * 1024) return { ok: false, error: 'الصورة أكبر من ٨ ميجا' };
      fs.writeFileSync(path.join(dir, name), buf);
      audit(db, session.user, 'product.image', 'product', p.product_id || null, { file: name });
      return { ok: true, image: 'images/products/' + name };
    },
    'images.remove': (p) => {
      const rel = String(p.image || '');
      if (!rel.startsWith('images/products/')) return { ok: false, error: 'الصورة دي مش من صور البرنامج' };
      const file = path.join(imagesDir, rel.replace('images/', ''));
      try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch (e) {}
      return { ok: true };
    },
    'settings.get': () => ({ ok: true, settings: S.settingsAll(db) }),
    'settings.update': (p) => S.updateSettings(db, p.patch || {}, need()),

    'dashboard.get': () => S.dashboard(db),

    'products.list': (p) => S.listProducts(db, p || {}),
    'products.get': (p) => S.getProduct(db, p.id),
    'products.save': (p) => S.saveProduct(db, p.product || {}, need()),
    'products.setActive': (p) => S.setProductActive(db, p.id, !!p.active, need()),
    'products.movements': (p) => S.productMovements(db, p.id),
    'products.adjustStock': (p) => S.adjustStock(db, p, need()),
    'products.setStock': (p) => S.setStockCount(db, p, need()),

    'categories.list': () => S.listCategories(db),
    'categories.save': (p) => S.saveCategory(db, p.category || {}, need()),
    'categories.delete': (p) => S.deleteCategory(db, p.id, need()),
    'units.list': () => S.listUnits(db),

    'customers.list': () => S.listCustomers(db),
    'customers.save': (p) => S.saveCustomer(db, p.customer || {}, need()),
    'customers.delete': (p) => S.deleteCustomer(db, p || {}, need()),
    'suppliers.list': () => S.listSuppliers(db),

    'suppliers.save': (p) => S.saveSupplier(db, p.supplier || {}, need()),
    'suppliers.delete': (p) => S.deleteSupplier(db, p || {}, need()),
    'suppliers.pay': (p) => S.paySupplier(db, p, need()),
    'purchases.list': () => S.listPurchases(db),
    'purchases.template': () => X.writeTemplate(templatesDir),
    'purchases.parseFile': (p) => X.parsePurchaseFile(db, p && p.base64),
    'purchases.get': (p) => S.getPurchase(db, p.id),
    'purchases.create': (p) => S.commitPurchase(db, p, need()),
    'purchases.return': (p) => S.commitPurchaseReturn(db, p, need()),
    'purchases.returns': () => S.listPurchaseReturns(db),
    'returns.sale.create': (p) => S.commitSaleReturn(db, p, need()),
    'users.list': () => S.listUsers(db),
    'users.save': (p) => S.saveUser(db, p, need()),
    'users.resetPassword': (p) => S.resetUserPassword(db, p, need()),
    'users.unlock': (p) => S.unlockUser(db, p, need()),
    'exchange.create': (p) => S.commitExchange(db, p, need()),
    'products.import': (p) => S.importProducts(db, p, need()),
    'returns.sale.list': () => S.listSaleReturns(db),
    'returns.sale.context': (p) => S.getSaleReturnContext(db, p || {}),
    'stocktakes.list': () => S.listStocktakes(db),
    'stocktakes.create': (p) => S.commitStocktake(db, p, need()),
    'invoices.create': (p) => S.commitInvoice(db, p, need()),
    'invoices.list': (p) => S.listInvoices(db, p || {}),
    'invoices.get': (p) => S.getInvoice(db, p.id),
    'invoices.cancel': (p) => S.cancelInvoice(db, p, need()),

    'held.list': () => S.listHeld(db, need()),
    'held.save': (p) => S.holdInvoice(db, p, need()),
    'held.drop': (p) => S.dropHeld(db, p.id),

    /* phase 3: shifts, cashbox, expenses, collections, reports, audit */
    'shifts.current': () => F.currentShift(db, need()),
    'shifts.open': (p) => F.openShift(db, p, need()),
    'shifts.close': (p) => F.closeShift(db, p, need()),
    'shifts.setOpening': (p) => F.setShiftOpening(db, p, need()),
    'shifts.report': (p) => {
      const u = need();
      const r = F.shiftReport(db, p.id);
      if (u.role !== 'admin' && r.ok && r.shift.user_id !== u.id) return { ok: false, error: 'الوردية دي مش بتاعتك' };
      return r;
    },
    'shifts.list': (p) => F.listShifts(db, p || {}),
    'cashbox.summary': (p) => F.cashboxSummary(db, p || {}),
    'cashbox.movements': (p) => F.cashboxMovements(db, p || {}),
    'cashbox.withdraw': (p) => F.withdraw(db, p, need()),
    'cashbox.deposit': (p) => F.deposit(db, p, need()),
    'expenses.list': (p) => F.listExpenses(db, p || {}),
    'expenses.create': (p) => F.createExpense(db, p, need()),
    'expenses.update': (p) => F.updateExpense(db, p, need()),
    'expense_categories.list': () => F.listExpenseCategories(db),
    'expense_categories.save': (p) => F.saveExpenseCategory(db, p.category || {}, need()),
    'expense_categories.delete': (p) => F.deleteExpenseCategory(db, p.id, need()),
    'customers.pay': (p) => F.createCustomerPayment(db, p, need()),
    'customers.payments': (p) => F.listCustomerPayments(db, p || {}),
    'reports.get': (p) => F.report(db, p.key, p || {}),
    'audit.list': (p) => F.listAudit(db, p || {}),
  };

  return async function dispatch(channel, payload) {
    const fn = H[channel];
    if (!fn) throw new Error('unknown channel: ' + channel);
    if (ADMIN_ONLY.has(channel) && (!session.user || session.user.role !== 'admin'))
      throw new Error('الشاشة دي لمدير المحل بس');
    return fn(payload || {});
  };
}

module.exports = { build };
