/* من الإبرة للصاروخ — واجهة المرحلة الأولى (Electron + SQLite) */
(() => {
  'use strict';

  /* ---------- transport ---------- */
  const api = async (channel, payload) => {
    try {
      if (window.api && window.api.invoke) return await window.api.invoke(channel, payload);
      const r = await fetch('/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, payload }) });
      return await r.json();
    } catch (e) {
      return { ok: false, error: e.message };
    }
  };

  /* ---------- helpers ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const money = (cents) => (Math.round(cents || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const qty = (milli) => {
    const v = (milli || 0) / 1000;
    return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const dtime = (iso) => new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const ddate = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const toast = (msg, bad) => {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (bad ? ' is-bad' : '');
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.hidden = true), 2600);
  };
  /* the delete guards on the supplier and customer rows answer through this; it was called in four
     places but never defined, so pressing حذف on a supplier or customer that still owes money threw
     and said nothing at all */
  const showErr = (msg) => toast(msg || 'مشكلة', true);

  const state = {
    user: null, view: 'cashier', products: [], cats: [], units: [], customers: [],
    cart: [], priceLevel: 'retail', discount: 0, query: '', cat: 'all',
    settings: {}, held: [], clientToken: null, pay: { method: 'cash', cash: '', card: '', customer_id: null, pass: '' },
  };

  let IMAGE_BASE = '';
  const imgUrl = (img) => {
    if (!img) return '';
    if (String(img).startsWith('data:')) return img;
    if (String(img).startsWith('images/')) return IMAGE_BASE + '/' + String(img).slice(7);
    return img;
  };
  const PLACEHOLDER = '<svg viewBox="0 0 24 24" fill="none"><path d="M12 3.2 20.4 7.6v8.8L12 20.8 3.6 16.4V7.6L12 3.2Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M3.6 7.6 12 12l8.4-4.4M12 12v8.8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" opacity=".6"/></svg>';
  const LEVEL_LABEL = { retail: 'قطاعي', half: 'قطاعي', whole: 'قطاعي' }; // retail only
  /* Every action the backend writes, in Arabic. The dashboard panel and the audit screen share this
     map, so a new action shows a real label in both places instead of a dotted key. */
  const ACTION_LABEL = {
    'invoice.create': 'فاتورة بيع', 'invoice.cancel': 'إلغاء فاتورة', 'discount.override': 'موافقة على خصم',
    'credit.override': 'موافقة على تجاوز حد الآجل', 'sale.return': 'مرتجع بيع', 'exchange.create': 'استبدال صنف',
    'product.create': 'إضافة منتج', 'product.update': 'تعديل منتج', 'product.deactivate': 'تعطيل منتج',
    'product.activate': 'تفعيل منتج', 'products.import': 'استيراد منتجات', 'stock.adjust': 'تسوية مخزون',
    'stocktake.approve': 'اعتماد جرد',
    'purchase.create': 'فاتورة شراء', 'purchase.return': 'مرتجع شراء',
    'supplier.create': 'إضافة مورد', 'supplier.update': 'تعديل مورد', 'supplier.delete': 'حذف مورد', 'supplier.payment': 'سداد مورد',
    'customer.create': 'إضافة عميل', 'customer.update': 'تعديل عميل', 'customer.delete': 'حذف عميل', 'customer.payment': 'تحصيل من عميل',
    'category.create': 'إضافة تصنيف', 'category.update': 'تعديل تصنيف', 'category.delete': 'حذف تصنيف',
    'expense.create': 'إضافة مصروف', 'expense.update': 'تعديل مصروف',
    'expense_category.create': 'إضافة تصنيف مصروف', 'expense_category.update': 'تعديل تصنيف مصروف',
    'expense_category.delete': 'حذف تصنيف مصروف',
    'shift.open': 'فتح وردية', 'shift.close': 'إغلاق وردية',
    'cash.withdraw': 'سحب من الخزينة', 'cash.deposit': 'إيداع في الخزينة',
    'settings.update': 'تعديل إعدادات', 'user.create': 'إضافة مستخدم', 'user.password_reset': 'تغيير كلمة سر مستخدم',
  };
  const DETAIL_KEY_LABEL = {
    number: 'الرقم', total: 'الإجمالي', amount_cents: 'المبلغ', method: 'طريقة الدفع', note: 'ملاحظة',
    reason: 'السبب', name: 'الاسم', old: 'قبل', new: 'بعد', old_balance: 'الرصيد قبل', new_balance: 'الرصيد بعد',
    expected: 'المتوقع', counted: 'المعدود', difference: 'الفرق', opening_cash_cents: 'رصيد بداية الوردية',
    category: 'التصنيف', spent_at: 'التاريخ', qty_milli: 'الكمية', product: 'المنتج', supplier: 'المورد',
    customer: 'العميل', phone: 'الهاتف', address: 'العنوان', sku: 'الكود', credit_limit_cents: 'حد الآجل',
    type: 'النوع', price: 'السعر', barcode: 'الباركود', imported: 'عدد المستورد', skipped: 'تم تخطيه',
    errors: 'أخطاء', items: 'الأصناف', shift: 'الوردية', user: 'المستخدم', role: 'الصلاحية', email: 'الإيميل',
    key: 'الإعداد', value: 'القيمة', text: 'نص', lines: 'البنود', payment: 'الدفع', entity: 'السجل',
  };
  const ENTITY_LABEL = {
    invoice: 'فاتورة', invoices: 'فاتورة', product: 'منتج', products: 'منتج', customer: 'عميل', customers: 'عميل',
    supplier: 'مورد', suppliers: 'مورد', expense: 'مصروف', expenses: 'مصروف', category: 'تصنيف', categories: 'تصنيف',
    expense_categories: 'تصنيف مصروف', purchase: 'فاتورة شراء', purchases: 'فاتورة شراء', shift: 'وردية', shifts: 'وردية',
    cashbox_movements: 'حركة خزينة', settings: 'إعدادات', users: 'مستخدم', stocktake: 'جرد', sale_returns: 'مرتجع بيع',
    customer_payments: 'تحصيل', supplier_payments: 'سداد', stock_movements: 'حركة مخزون',
  };
  const METHOD_LABEL = { cash: 'كاش', card: 'كارت', credit: 'آجل', mixed: 'مختلط' };
  const ROLE_LABEL = { admin: 'مدير المحل', cashier: 'كاشير' };
  const NAV_ROLES = { dashboard: ['admin'], purchases: ['admin'], suppliers: ['admin'], returns: ['admin'],
    stocktaking: ['admin'], customers: ['admin'], settings: ['admin'], categories: ['admin'],
    cashier: ['admin', 'cashier'], invoices: ['admin', 'cashier'], products: ['admin', 'cashier'],
    shifts: ['admin', 'cashier'], cashbox: ['admin'], expenses: ['admin'], reports: ['admin'], audit: ['admin'] };
  const canSee = (view) => (NAV_ROLES[view] || ['admin']).includes(state.user && state.user.role);
  const priceOf = (p) => p.retail_price_cents;

  /* ---------- login ---------- */
  const TOKEN_KEY = 'minibra.session';
  const LAST_EMAIL_KEY = 'minibra.lastEmail';
  const storedToken = () => { try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; } };
  const storedEmail = () => { try { return localStorage.getItem(LAST_EMAIL_KEY) || ''; } catch (e) { return ''; } };

  const loginFieldFail = (sel, message) => {
    const wrap = $(sel);
    if (wrap) wrap.classList.add('is-invalid');
    const err = $('#loginErr');
    if (err) { err.classList.remove('is-info'); err.textContent = message; }
  };
  const loginClear = () => {
    $$('#loginScreen .fld').forEach((f) => f.classList.remove('is-invalid'));
    const err = $('#loginErr');
    if (err) { err.textContent = ''; err.classList.remove('is-info'); }
  };

  const showLogin = async (message, isInfo) => {
    $('#loginScreen').hidden = false;
    loginClear();
    if (message) {
      const err = $('#loginErr');
      err.textContent = message;
      if (isInfo) err.classList.add('is-info');
    }
    $('#loginPass').value = '';
    const em = $('#loginEmail');
    if (em && !em.value) em.value = storedEmail();
    setTimeout(() => (em && em.value ? $('#loginPass') : em).focus(), 30);
  };

  /* the login page ends in a real footer: the year is written by the clock, not by hand, and the
     links that are not wired yet say so instead of pretending to be dead ends */
  const wireLoginFooter = () => {
    const year = $('#sfYear');
    if (year) year.textContent = String(new Date().getFullYear());
    const foot = $('#loginFooter');
    if (foot && !foot.dataset.wired) {
      foot.dataset.wired = '1';
      foot.addEventListener('click', (e) => {
        const a = e.target.closest('a[data-soon]');
        if (!a) return;
        e.preventDefault();
        toast('الصفحة دي لسه مش متاحة');
      });
    }
  };
  wireLoginFooter();

  /* The install pill on the login page used to be a button that did nothing. It now runs the real
     install flow: the prompt captured by the service-worker script is fired on the press, the person's
     answer is reported, and when the browser cannot install the app the button says so instead of
     staying silent. */
  const wireInstallPill = () => {
    const pill = $('#loginInstall');
    if (!pill || pill.dataset.wired) return;
    pill.dataset.wired = '1';
    const api = () => window.ibInstall || null;
    const paint = () => {
      const a = api();
      pill.hidden = !!(a && a.installed && a.installed());
      pill.dataset.ready = a && a.canInstall && a.canInstall() ? '1' : '0';
      pill.title = pill.dataset.ready === '1' ? 'تثبيت البرنامج على الجهاز' : 'المتصفح مش بيعرض تثبيت دلوقتي';
    };
    paint();
    window.addEventListener('beforeinstallprompt', () => setTimeout(paint, 0));
    window.addEventListener('appinstalled', () => { paint(); toast('تم تثبيت البرنامج على الجهاز'); });
    pill.addEventListener('click', async () => {
      const a = api();
      if (!a || !a.canInstall()) {
        toast('المتصفح ده مش بيعرض تثبيت للبرنامج. افتح الموقع من Chrome أو Edge على الكمبيوتر، وبعدين من قائمة المتصفح اختار «تثبيت التطبيق»', true);
        return;
      }
      pill.disabled = true;
      const outcome = await a.prompt();
      pill.disabled = false;
      paint();
      if (outcome === 'accepted') toast('تم تثبيت البرنامج على الجهاز');
      else if (outcome === 'dismissed') toast('التثبيت اتلغى');
      else toast('المتصفح ماردّش على طلب التثبيت', true);
    });
  };
  wireInstallPill();

  /* four login directions live in the build at once. B, the dark premium direction the shop picked, is
     what the page renders with no query string; ?design=a|a2|c still opens the others for comparison.
     The markup is shared; only the stylesheet of the chosen direction applies. */
  const DEFAULT_LOGIN_DESIGN = 'b';
  const loginDesign = () => {
    const screen = $('#loginScreen');
    if (!screen) return;
    const wanted = (new URLSearchParams(location.search).get('design') || '').toLowerCase();
    const design = ['a', 'a2', 'b', 'c'].includes(wanted) ? wanted : DEFAULT_LOGIN_DESIGN;
    screen.dataset.design = design;
    document.documentElement.dataset.loginDesign = design;
    /* A2 puts the three features in a row under the card instead of a list on the panel, so the row
       is moved there rather than duplicated in the markup */
    const feats = screen.querySelector('.login-side .login-feats');
    const card = screen.querySelector('.login-card');
    if (feats && card) {
      if (design === 'a2') { if (card.nextElementSibling !== feats) card.after(feats); }
      else { const side = screen.querySelector('.login-side-inner'); if (side && feats.parentElement !== side) side.appendChild(feats); }
    }
  };
  loginDesign();

  const startAuthed = async () => {
    $('#ticketCashier').textContent = state.user.name;
    $('#railUser').textContent = (state.user.name || '').split(' ')[0];
    $('#railUser').title = state.user.name + ' — ' + (ROLE_LABEL[state.user.role] || state.user.role);
    await boot();
  };

  const doLogin = async (email, password) => {
    const btn = $('#loginBtn');
    if (btn && btn.dataset.busy) return;
    loginClear();
    if (!String(email || '').trim()) { loginFieldFail('#fLoginEmail', 'اكتب البريد الإلكتروني'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) { loginFieldFail('#fLoginEmail', 'البريد الإلكتروني مش صحيح'); return; }
    if (!String(password || '')) { loginFieldFail('#fLoginPass', 'اكتب كلمة السر'); return; }
    if (btn) { btn.dataset.busy = '1'; btn.disabled = true; btn.textContent = 'جاري الدخول…'; }
    const remember = $('#loginRemember') ? $('#loginRemember').checked : true;
    const previous = storedToken();
    const r = await api('auth.login', { email: String(email).trim(), password, remember, previous_token: previous || null });
    if (btn) { delete btn.dataset.busy; btn.disabled = false; btn.textContent = 'دخول'; }
    if (!r.ok) {
      loginFieldFail('#fLoginPass', r.error || 'الإيميل أو كلمة السر غلط');
      $('#loginPass').value = '';
      return;
    }
    /* the device keeps a random token, never the password */
    try { if (r.token) localStorage.setItem(TOKEN_KEY, r.token); else localStorage.removeItem(TOKEN_KEY); localStorage.setItem(LAST_EMAIL_KEY, String(email || '').trim()); } catch (e) {}
    state.user = r.user;
    $('#loginScreen').hidden = true;
    await startAuthed();
    startIdleWatch();
  };

  /* ---------- idle logout ----------
     A counter is left unattended with a session open. After the configured idle minutes the session
     is signed out, but never while an invoice is open or a dialog is up: losing a half-typed sale
     would be worse than leaving the screen unlocked for another minute. */
  const IDLE_DEFAULT_MINUTES = 0;
  let idleTimer = null;
  let lastActivity = Date.now();
  const idleMinutes = () => {
    const raw = state.settings && state.settings.idle_logout_minutes;
    const n = Number(raw);
    return Number.isFinite(n) && raw !== '' && raw != null ? n : IDLE_DEFAULT_MINUTES;
  };
  const markActivity = () => { lastActivity = Date.now(); };
  const stopIdleWatch = () => {
    if (idleTimer) clearInterval(idleTimer);
    idleTimer = null;
    ['pointerdown', 'keydown', 'touchstart', 'wheel'].forEach((ev) => document.removeEventListener(ev, markActivity));
  };
  const startIdleWatch = () => {
    stopIdleWatch();
    ['pointerdown', 'keydown', 'touchstart', 'wheel'].forEach((ev) => document.addEventListener(ev, markActivity, { passive: true }));
    lastActivity = Date.now();
    idleTimer = setInterval(async () => {
      if (!state.user) return;
      const mins = idleMinutes();
      if (!mins || mins <= 0) return;
      if (Date.now() - lastActivity < mins * 60000) return;
      const modalOpen = $('#modalLayer') && !$('#modalLayer').hidden;
      if (modalOpen || (state.cart && state.cart.length)) return;  /* never throw away work */
      stopIdleWatch();
      await api('auth.logout', { token: storedToken() });
      try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
      state.user = null; state.cart = []; state.discount = 0;
      renderCart();
      $('#railUser').textContent = 'دخول';
      $('#loginScreen').hidden = false;
      await showLogin('خرجت تلقائيًا بعد ' + mins + ' دقيقة من غير حركة، سجّل الدخول من تاني', true);
    }, 20000);
  };

  /* ---------- first run ---------- */
  const showSetup = () => {
    $('#loginScreen').hidden = false;
    const lf = $('#loginForm'); if (lf) lf.hidden = true;
    const sf = $('#setupForm'); if (sf) sf.hidden = false;
    const title = document.querySelector('.login-title');
    const sub = document.querySelector('.login-sub');
    if (title) title.textContent = 'أول تشغيل';
    if (sub) sub.textContent = 'اعمل حساب المدير للمحل';
    const first = $('#setupName'); if (first) first.focus();
  };
  const doSetup = async () => {
    const btn = $('#setupBtn');
    if (btn && btn.dataset.busy) return;
    const err = $('#setupErr');
    if (err) err.textContent = '';
    const payload = { name: $('#setupName').value.trim(), email: $('#setupEmail').value.trim(), password: $('#setupPass').value, confirm: $('#setupConfirm').value };
    if (btn) { btn.dataset.busy = '1'; btn.disabled = true; btn.textContent = 'جاري الإنشاء…'; }
    const r = await api('auth.setup', payload);
    if (btn) { delete btn.dataset.busy; btn.disabled = false; btn.textContent = 'إنشاء حساب المدير'; }
    if (!r.ok) { if (err) err.textContent = r.error || 'مش قادر أعمل الحساب'; return; }
    try { if (r.token) localStorage.setItem(TOKEN_KEY, r.token); localStorage.setItem(LAST_EMAIL_KEY, payload.email); } catch (e) {}
    state.user = r.user;
    $('#loginScreen').hidden = true;
    await startAuthed();
  };

  const applyRole = () => {
    $$('.rail-btn').forEach((b) => { b.hidden = !canSee(b.dataset.view); });
  };

  /* ---------- shell ---------- */
  const TITLES = {
    cashier: ['الكاشير', 'بيع سريع بالاسم أو SKU أو الباركود'],
    shifts: ['الوردية', 'افتح وردية برصيد افتتاحي، واقفلها بالنقدية الفعلية وتقرير'],
    cashbox: ['الخزينة', 'الرصيد الافتتاحي والمقبوضات والمدفوعات والمتوقع والفعلي والعجز'],
    expenses: ['المصروفات', 'تصنيفات قابلة للإدارة، مبلغ وتاريخ وطريقة دفع وملاحظات'],
    reports: ['مركز التقارير', 'عشرة تقارير بمدى تاريخ وبحث وتفاصيل وتصدير'],
    audit: ['سجل التدقيق', 'كل عملية حساسة: المستخدم والوقت والقديم والجديد والسبب — للقراءة فقط'],
    dashboard: ['لوحة التحكم', 'ملخص اليوم — كل رقم بيفتح تفاصيله'],
    invoices: ['الفواتير', 'كل الفواتير المسجلة وإعادة الطباعة والإلغاء'],
    products: ['المنتجات', 'بيانات المنتج كاملة والأسعار الثلاثة والمخزون'],
    categories: ['الأصناف', 'تصنيفات وتصنيفات فرعية قابلة للتعديل'],
    customers: ['العملاء', 'حد ائتماني لكل عميل ورصيد المديونية'],
    purchases: ['المشتريات', 'فواتير الشراء ومتوسط التكلفة المرجح'],
    suppliers: ['الموردون', 'المستحقات والسداد ومرتجعات المشتريات'],
    returns: ['المرتجعات', 'مرتجع بيع مرتبط بالفاتورة الأصلية ومرتجع للمورد'],
    stocktaking: ['الجرد', 'الكمية الفعلية والفرق والاعتماد والسبب'],
    settings: ['الإعدادات', 'حدود الخصم والمنتج الراكد والضريبة وبيانات المحل'],
    receipt: ['الفاتورة', 'نسخة للطباعة'],
  };

  /* The view keeps its head fixed and the table head sticks right under it. Every view uses the same
     pad, so one measurement here covers all of them, including any screen added later. */
  /* One fixed head per view. The title row, the toolbar and the filter row are moved into a single
     sticky block, so nothing can show through between them and the table head below sticks flush
     against it. Written against the classes the views already use, so a new screen inherits it. */
  const HEAD_SELECTORS = ['.mhead', '.rep-tabs', '.rep-bar', '.head-row', '.toolbar-row', '.view-tools'];
  const syncSticky = () => {
    const pad = document.querySelector('.view.is-active > .view-pad');
    if (!pad) return;
    let head = pad.querySelector(':scope > .view-head');
    if (!head) {
      const heads = Array.from(pad.children).filter((el) => HEAD_SELECTORS.some((sel) => el.matches && el.matches(sel)));
      if (!heads.length) { pad.style.setProperty('--vh-sticky', '0px'); return; }
      head = document.createElement('div');
      head.className = 'view-head';
      pad.insertBefore(head, heads[0]);
      heads.forEach((el) => head.appendChild(el));
    }
    /* the head sticks at the pad's padding edge, so the table head belongs exactly one head-height
       below it. Height does not change with the scroll position, which keeps this stable. */
    pad.style.setProperty('--vh-sticky', Math.max(0, Math.round(head.offsetHeight)) + 'px');
  };

  const setView = (v) => {
    if (!canSee(v)) { toast('الشاشة دي لمدير المحل بس', true); return; }
    state.view = v; if (typeof setPageSize === 'function' && v !== 'receipt') setPageSize(false);
    $$('.view').forEach((s) => s.classList.toggle('is-active', s.id === 'view-' + v));
    $$('.rail-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.view === v));
    const t = TITLES[v] || ['', ''];
    $('#pageTitle').textContent = t[0];
    $('#pageSub').textContent = t[1];
    $('#ticket').style.display = v === 'cashier' ? '' : 'none';
    $('#tbSearch').style.display = v === 'cashier' ? '' : 'none';
    $('.topbar').classList.toggle('is-plain', v !== 'cashier');
    requestAnimationFrame(() => { syncSticky(); setTimeout(syncSticky, 120); });
    if (v === 'dashboard') renderDashboard();
    if (v === 'invoices') renderInvoices();
    if (v === 'products') renderProducts();
    if (v === 'categories') renderCategories();
    if (v === 'customers') renderCustomers();
    if (v === 'purchases') renderPurchases();
    if (v === 'suppliers') renderSuppliers();
    if (v === 'returns') renderReturns();
    if (v === 'stocktaking') renderStocktaking();
    if (v === 'settings') renderSettings();
    if (v === 'shifts') renderShifts();
    if (v === 'cashbox') renderCashbox();
    if (v === 'expenses') renderExpenses();
    if (v === 'reports') renderReports();
    if (v === 'audit') renderAudit();
  };

  /* ---------- POS: catalogue ---------- */
  const visible = () => state.products.filter((p) => {
    const q = state.query.trim().toLowerCase();
    const okQ = !q || p.name.toLowerCase().includes(q) || (p.sku || '').toLowerCase().includes(q) || (p.barcode || '').includes(q) || (p.custom_barcode || '').includes(q);
    const okC = state.cat === 'all' || p.category_id === Number(state.cat) || p.subcategory_id === Number(state.cat);
    return okQ && okC;
  });

  const renderCats = () => {
    const counts = {};
    state.products.forEach((p) => { counts[p.category_id] = (counts[p.category_id] || 0) + 1; });
    const items = [{ id: 'all', name: 'كل الأصناف', n: state.products.length }]
      .concat(state.cats.map((c) => ({ id: c.id, name: c.name, n: counts[c.id] || 0 })));
    $('#catbar').innerHTML = items.map((c) =>
      `<button class="cat${String(c.id) === String(state.cat) ? ' is-active' : ''}" data-cat="${c.id}">${esc(c.name)}<b>${c.n}</b></button>`).join('');
  };

  const card = (p) => {
    const inCart = state.cart.find((c) => c.product_id === p.id);
    const price = priceOf(p, state.priceLevel);
    const out = p.stock_milli <= 0;
    return `<button class="pcard${out ? ' is-out' : ''}" data-id="${p.id}">
      <div class="pcard-media">
        ${p.image ? `<img src="${esc(imgUrl(p.image))}" alt="${esc(p.name)}" draggable="false" onerror="this.parentNode.classList.add('no-img');this.remove()">` : `<div class="pcard-ph">${PLACEHOLDER}</div>`}
        <span class="pcard-unit">${esc(p.unit_name)}</span>
        ${out ? '<span class="pcard-out">نافد</span>' : ''}
        <span class="pcard-badge"${inCart ? '' : ' hidden'}>${inCart ? qty(inCart.qty_milli) : ''}</span>
      </div>
      <div class="pcard-body">
        <div class="pcard-name">${esc(p.name)}</div>
        <div class="pcard-meta"><span class="pcard-price">${money(price)}</span><span class="pcard-cur">ج.م</span></div>
      </div>
    </button>`;
  };

  const renderGrid = () => {
    const list = visible();
    $('#pgrid').innerHTML = list.map(card).join('');
    $('#gridEmpty').hidden = list.length > 0;
  };

  /* ---------- POS: cart ---------- */
  /* What the shop allows off this invoice, by percent and by cap. Nothing on screen is allowed to show
     a total below this, because a cashier reading a total he cannot collect is how money goes missing. */
  const discountAllowed = (sub) => {
    const pct = Number(state.settings.max_discount_percent || 0);
    const amt = Number(state.settings.max_discount_amount_cents || 0);
    return Math.max(0, Math.min(Math.round(sub * pct / 100), amt));
  };
  const cartTotals = () => {
    const sub = state.cart.reduce((s, l) => s + Math.round(l.price_cents * l.qty_milli / 1000), 0);
    const disc = Math.min(state.discount || 0, sub);
    const allowed = discountAllowed(sub);
    return { sub, disc, allowed, applied: Math.min(disc, allowed), total: sub - Math.min(disc, allowed) };
  };

  const renderCart = () => {
    const list = $('#cartList');
    if (!state.cart.length) {
      list.innerHTML = `<div class="cart-empty"><div class="cart-empty-ico">🛒</div><strong>الفاتورة فاضية</strong><p>اضغط على أي منتج، أو امسح الباركود في خانة البحث.</p></div>`;
    } else {
      list.innerHTML = state.cart.map((l) => `<div class="crow" data-id="${l.product_id}">
        <div>
          <div class="crow-name">${esc(l.name)}</div>
          <div class="crow-sub">${qty(l.qty_milli)} ${esc(l.unit_name)} × ${money(l.price_cents)}</div>
        </div>
        <div class="stepper">
          <button data-act="minus">−</button>
          <b>${qty(l.qty_milli)}</b>
          <button data-act="plus">+</button>
        </div>
        <div class="crow-amt">${money(Math.round(l.price_cents * l.qty_milli / 1000))}</div>
      </div>`).join('');
    }
    const t = cartTotals();
    $('#totSub').textContent = money(t.sub);
    $('#totDisc').textContent = money(t.disc);
    $('#totGrand').innerHTML = money(t.total) + ' <small>ج.م</small>';
    $('#heldCount').textContent = state.held.length;
    $$('.pcard').forEach((c) => {
      const l = state.cart.find((x) => x.product_id === Number(c.dataset.id));
      const b = $('.pcard-badge', c);
      if (!b) return;
      b.hidden = !l;
      if (l) b.textContent = qty(l.qty_milli);
    });
  };

  const addToCart = (p) => {
    if (p.stock_milli <= 0) { toast('المنتج نافد من المخزون', true); return; }
    const step = p.unit_name === 'كيلو' || p.unit_name === 'متر' ? 250 : 1000;
    const line = state.cart.find((l) => l.product_id === p.id);
    if (line) {
      if (line.qty_milli + step > p.stock_milli) { toast('المتاح في المخزون: ' + qty(p.stock_milli), true); return; }
      line.qty_milli += step;
    } else {
      state.cart.push({ product_id: p.id, name: p.name, unit_name: p.unit_name, qty_milli: step, price_cents: priceOf(p, state.priceLevel), price_level: state.priceLevel, stock_milli: p.stock_milli });
    }
    renderCart();
  };

  const bump = (id, dir) => {
    const line = state.cart.find((l) => l.product_id === id);
    if (!line) return;
    const step = line.unit_name === 'كيلو' || line.unit_name === 'متر' ? 250 : 1000;
    line.qty_milli += dir * step;
    if (line.qty_milli <= 0) state.cart = state.cart.filter((l) => l.product_id !== id);
    else if (line.qty_milli > line.stock_milli) { line.qty_milli -= dir * step; toast('المتاح في المخزون: ' + qty(line.stock_milli), true); }
    renderCart();
  };

  const applyLevel = () => {
    state.priceLevel = 'retail';
    state.cart.forEach((l) => {
      const p = state.products.find((x) => x.id === l.product_id);
      if (p) { l.price_level = 'retail'; l.price_cents = priceOf(p); }
    });
    renderGrid();
    renderCart();
  };

  /* ---------- modals ---------- */
  const openModal = (html, cls) => {
    const layer = $('#modalLayer');
    layer.innerHTML = `<div class="modal ${cls || ''}" role="dialog" aria-modal="true">${html}</div>`;
    layer.hidden = false;
    /* Fixed header and action buttons, scrolling middle: the form never runs past the window. */
    const m = layer.firstElementChild;
    const head = m.querySelector(':scope > .modal-head');
    const acts = Array.from(m.querySelectorAll(':scope > .modal-actions')).pop();
    const body = document.createElement('div');
    body.className = 'modal-body';
    Array.from(m.children).forEach((c) => { if (c !== head && c !== acts) body.appendChild(c); });
    if (head) head.after(body); else m.prepend(body);
    if (acts) m.appendChild(acts);
  };
  const closeModal = () => { const l = $('#modalLayer'); l.hidden = true; l.innerHTML = ''; };

  const limitNow = () => cartTotals().allowed;

  const renderPay = () => {
    const t = cartTotals();
    const p = state.pay;
    const cust = state.customers.find((c) => c.id === Number(p.customer_id));
    const avail = cust ? cust.credit_limit_cents - cust.balance_cents : 0;
    const cashNum = Math.round(Number(p.cash || 0) * 100);
    const change = p.method === 'cash' ? cashNum - t.total : 0;

    const over = t.disc > t.allowed;
    let pane = '';
    if (p.method === 'cash') {
      pane = `<label class="fld"><span>المبلغ المستلم</span><input class="input" id="payCash" inputmode="decimal" value="${esc(p.cash)}" placeholder="${money(t.total)}"></label>
        <div class="sum-row"><span>${change < 0 ? 'ناقص' : 'الباقي'}</span><b>${money(Math.abs(change))} ج.م</b></div>`;
    } else {
      pane = `<label class="fld"><span>العميل</span><select class="input" id="payCustomer">
          <option value="">— اختار عميل —</option>
          ${state.customers.map((c) => `<option value="${c.id}"${String(p.customer_id) === String(c.id) ? ' selected' : ''}>${esc(c.name)} — متاح ${money(c.credit_limit_cents - c.balance_cents)}</option>`).join('')}
        </select></label>
        ${cust ? `<div class="sum-row"><span>المتاح للآجل</span><b>${money(avail)} ج.م</b></div>` : ''}
        <label class="fld"><span>كلمة سر مدير المحل (لو تجاوز الحد)</span><input class="input" id="payPin" type="password" dir="ltr" autocomplete="off" value="${esc(p.pass)}" placeholder="اختياري"></label>`;
    }
    if (p.method !== 'credit') {
      pane += `<label class="fld"><span>كلمة سر مدير المحل (لو الخصم فوق الحد)</span><input class="input" id="payPin" type="password" dir="ltr" autocomplete="off" value="${esc(p.pass)}" placeholder="اختياري"></label>`;
    }

    openModal(`
      <div class="modal-head"><div><h3>الدفع</h3><p>${state.cart.length} صنف</p></div><button class="icon-btn" data-close>×</button></div>
      <div class="pay-amount-big"><span>الإجمالي المطلوب</span><b>${money(t.total)}<small>ج.م</small></b></div>
      <div class="pay-note" id="payDiscNote"${over ? '' : ' hidden'}>الخصم اللي طلبته ${money(t.disc)} ج.م، والمسموح ${money(t.allowed)} ج.م. الإجمالي فوق محسوب على المسموح بس، والفرق محتاج كلمة سر مدير المحل.</div>
      <div class="methods">
        ${['cash', 'credit'].map((m) => `<button class="method${p.method === m ? ' is-active' : ''}" data-method="${m}">${METHOD_LABEL[m]}</button>`).join('')}
      </div>
      <div class="pay-pane">
        <label class="fld"><span>خصم على الفاتورة (ج.م) — الحد المسموح ${money(limitNow())}</span><input class="input" id="payDisc" inputmode="decimal" value="${state.discount ? (state.discount / 100).toFixed(2) : ''}"></label>
        ${pane}
        <div class="pay-err" id="payErr"></div>
        <div class="pay-acts">
          <button class="pay-btn" id="confirmPay">تأكيد وحفظ</button>
          <button class="ghost-btn" id="confirmPayPrint">حفظ وطباعة</button>
        </div>
      </div>`);
  };

  const doPay = async (printAfter) => {
    const t = cartTotals();
    const p = state.pay;
    const payload = {
      client_token: state.clientToken,
      price_level: state.priceLevel,
      items: state.cart.map((l) => ({ product_id: l.product_id, qty_milli: l.qty_milli })),
      discount_cents: t.disc,
      payment: { method: p.method },
      customer_id: p.customer_id ? Number(p.customer_id) : null,
    };
    if (p.method === 'credit' || p.method === 'mixed') {
      if (p.pass) payload.credit_approver_password = p.pass;
      payload.approver_password = p.pass || undefined;
    }
    if (t.disc > limitNow() && p.pass) payload.approver_password = p.pass;

    const btn = printAfter ? $('#confirmPayPrint') : $('#confirmPay');
    const label = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'جاري الحفظ…'; }
    const r = await api('invoices.create', payload);
    if (!r.ok) {
      const err = $('#payErr');
      if (err) err.textContent = r.error || 'مشكلة في الحفظ';
      if (btn) { btn.disabled = false; btn.textContent = label; }
      return;
    }
    closeModal();
    state.cart = [];
    state.discount = 0;
    state.pay = { method: 'cash', cash: '', card: '', customer_id: null, pass: '' };
    state.clientToken = null;
    await reloadData();
    renderCart();
    toast('الفاتورة ' + r.invoice.number + ' اتسجلت');
    if (printAfter) { showReceipt(r.invoice); printReceiptRaster(r.invoice); }
  };

  /* ---------- receipt ---------- */
  const setPageSize = (on) => {
    let st = document.getElementById('rcPage');
    if (!on) { if (st) st.remove(); return; }
    if (!st) { st = document.createElement('style'); st.id = 'rcPage'; document.head.appendChild(st); }
    st.textContent = '@page{size:80mm 297mm;margin:0}';
  };
  /* The software house line that closes every printed document. One definition, used by every
     receipt renderer, so no print path can drift from it. */
  const BRAND_LINES = ['CORTX للبرمجيات', '01067815669'];
  const receiptBrand = (id) => `<div class="rc-brand"${id ? ` id="${id}"` : ''}><span>${BRAND_LINES[0]}</span><span dir="ltr">${BRAND_LINES[1]}</span></div>`;

  const showReceipt = (inv) => {
    state.lastReceipt = inv;
    setPageSize(true);
    const shop = state.settings;
    $('#receiptPad').innerHTML = `
      <div class="rc-tools"><button class="ghost-btn" id="printBtn">طباعة</button><button class="ghost-btn" id="backBtn">رجوع للكاشير</button></div>
      <div class="rc-hint">الطباعة بتفتح نافذة الطباعة بتاعة المتصفح: اختار الطابعة الحرارية من القايمة، وخلي المقاس 80mm والمقاس (Scale) على 100%. لو مفيش طابعة ظاهرة في القايمة، يبقى الطابعة محتاجة تثبيت في ويندوز الأول.</div>
      <div class="receipt-paper" id="receiptPaper">
        <div class="rc-shop"><h4>${esc(shop.store_name || '')}</h4><p>${esc(shop.store_address || '')}<br>ت: ${esc(shop.store_phone || '')}</p></div>
        <div class="rc-meta">
          <div><span>فاتورة</span><b>${esc(inv.number)}</b></div>
          <div><span>التاريخ</span><b>${ddate(inv.created_at)} ${new Date(inv.created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</b></div>
          <div><span>الكاشير</span><b>${esc(inv.cashier_name || '')}</b></div>
          ${inv.customer_name ? `<div><span>العميل</span><b>${esc(inv.customer_name)}</b></div>` : ''}
          ${inv.status === 'cancelled' ? '<div><span>الحالة</span><b>ملغية</b></div>' : ''}
        </div>
        <div class="rc-items">${inv.lines.map((l) => `<div class="rc-item"><div><div class="rc-item-name">${esc(l.name)}</div><div class="rc-item-sub">${qty(l.qty_milli)} ${esc(l.unit_name)} × ${money(l.unit_price_cents)}</div></div><div class="rc-item-amt">${money(l.line_total_cents)}</div></div>`).join('')}</div>
        <div class="rc-totals"><div><span>المجموع</span><b>${money(inv.subtotal_cents)}</b></div><div><span>الخصم</span><b>${money(inv.discount_cents)}</b></div></div>
        <div class="rc-grand"><span>الإجمالي</span><b>${money(inv.total_cents)} ج.م</b></div>
        <div class="rc-pay"><span>الدفع</span><b>${inv.paid_cash_cents ? 'كاش ' + money(inv.paid_cash_cents) : ''} ${inv.paid_card_cents ? '· كارت ' + money(inv.paid_card_cents) : ''} ${inv.credit_cents ? '· آجل ' + money(inv.credit_cents) : ''}</b></div>
        <div class="rc-foot">شكرًا لتعاملكم معانا</div>
        ${receiptBrand('receiptBrand')}
      </div>`;
    setView('receipt');
  };

  /* A thermal printer in text mode substitutes "?" for every Arabic character, because its code page
     has no Arabic glyphs. So the receipt is printed as a bitmap at the printer's own dot width: the
     printer then receives pixels and cannot mangle the script. */
  /* The paper the bitmap lands on comes from the bitmap itself: see printPageCss in
     receipt-image.js. Two things used to go wrong here. The page was asked for as "80mm auto", which
     a browser drops as invalid, so the receipt fell back to whatever the printer offered (a full
     A4-height sheet for the sale receipt, a Letter sheet for the collection receipt, with the bitmap
     stretched across 216mm of paper). And the receipt screen's own @page rule outranked this one, so
     even a valid size would have lost. Both are handled: an explicit width and height in millimetres,
     and the screen's rule steps aside while this one prints. */
  const rasterPageCss = (dots, imgW, imgH) => {
    const RI = window.ReceiptImage;
    if (RI && RI.printPageCss) return RI.printPageCss(dots, imgW, imgH);
    return '@page{size:' + (dots > 480 ? '72mm' : '48mm') + ';margin:0}';
  };

  const printImageRaster = (dataUrl, dots, imgW, imgH) => {
    /* the exact image the printer is handed, kept so a check can read it back after the print */
    window.__lastPrintRaster = dataUrl;
    let host = document.getElementById('printRaster');
    if (!host) { host = document.createElement('div'); host.id = 'printRaster'; document.body.appendChild(host); }
    host.innerHTML = '<img alt=""' + (imgW ? ' width="' + imgW + '" height="' + imgH + '"' : '') + ' src="' + dataUrl + '">';
    const screenPage = document.getElementById('rcPage');
    const screenPageCss = screenPage ? screenPage.textContent : '';
    if (screenPage) screenPage.textContent = '';
    let page = document.getElementById('rcRasterPage');
    if (!page) { page = document.createElement('style'); page.id = 'rcRasterPage'; document.head.appendChild(page); }
    page.textContent = rasterPageCss(dots, imgW, imgH);
    document.body.classList.add('print-raster');
    let cleaned = false;
    const done = () => {
      if (cleaned) return;
      cleaned = true;
      document.body.classList.remove('print-raster');
      if (screenPage && screenPageCss) screenPage.textContent = screenPageCss;
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    /* afterprint is what ends a print in a browser, including a cancelled one. The timer is only a
       safety net for a shell that never fires it; it must never be short enough to take the bitmap
       away while the print dialog is still open, because a paper-size change re-renders from the live
       page and would then print a blank sheet. */
    setTimeout(done, 5 * 60 * 1000);
    /* A blank sheet is what a receipt looks like when the bitmap has not finished decoding yet, so the
       print waits for the image itself rather than for a fixed delay: on a slow machine a 60ms timer
       fired before the picture was ready and the printer got an empty page. */
    const img = host.querySelector('img');
    const fire = () => {
      try { window.print(); } catch (e) { toast('المتصفح رفض يفتح نافذة الطباعة، جرّب من قائمة المتصفح', true); }
    };
    const ready = img && img.decode ? img.decode().catch(() => {}) : Promise.resolve();
    ready.then(() => setTimeout(fire, 40));
  };

  /* The shift report and the reports centre follow their filters, so what must come out is exactly
     what is on screen. A text print path is not an option: the shop's thermal printer has no Arabic
     code page, so every Arabic character it receives as text prints as "?". The document is therefore
     drawn onto a canvas here in the renderer, from its own markup and its own stylesheet, and that one
     image is printed through the same bitmap path the receipts use. Nothing here needs the desktop
     shell, so the browser build and the shell produce the same page. */
  const documentCss = () => {
    let css = '';
    Array.from(document.styleSheets).forEach((sheet) => {
      let rules = null;
      try { rules = sheet.cssRules; } catch (e) { return; } /* a sheet from another origin cannot be read */
      Array.from(rules || []).forEach((rule) => { css += rule.cssText + '\n'; });
    });
    return css;
  };

  /* a phone browser will not allocate a canvas much bigger than this, and 2x is already print-sharp */
  const RENDER_PIXEL_BUDGET = 40e6;

  const rasterizeNode = async (node) => {
    const rect = node.getBoundingClientRect();
    const width = Math.max(1, Math.ceil(rect.width));
    const height = Math.max(1, Math.ceil(Math.max(node.scrollHeight, rect.height)));
    const scale = Math.min(2, Math.max(1, Math.sqrt(RENDER_PIXEL_BUDGET / (width * height))));
    /* the drawing keeps the window's own width, so the responsive rules resolve exactly as they do on
       screen (a narrow drawing viewport would collapse the columns), and the document is placed where
       it sits on screen, then cut out of the drawing */
    const viewportW = Math.max(width, Math.min(4096, Math.round(window.innerWidth)));
    const left = Math.max(0, Math.min(Math.round(rect.left), viewportW - width));
    const clone = node.cloneNode(true);
    clone.removeAttribute('id');
    const markup = new XMLSerializer().serializeToString(clone);
    const css = documentCss().replace(/&/g, '&amp;').replace(/</g, '&lt;');
    /* the viewBox keeps the layout at window width (so the responsive rules resolve as on screen) while
       the drawing itself comes out at the scale the printer needs */
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + Math.round(viewportW * scale) + '" height="' + Math.round(height * scale) + '" viewBox="0 0 ' + viewportW + ' ' + height + '">'
      + '<foreignObject x="0" y="0" width="' + viewportW + '" height="' + height + '">'
      + '<div xmlns="http://www.w3.org/1999/xhtml" style="position:relative;direction:ltr;width:' + viewportW + 'px;height:' + height + 'px;overflow:hidden;background:#fff">'
      + '<style>' + css + '</style>'
      + '<div style="position:absolute;top:0;left:' + left + 'px;width:' + width + 'px;direction:rtl">' + markup + '</div>'
      + '</div></foreignObject></svg>';
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('the document could not be drawn'));
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, Math.round(left * scale), 0, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
    return { canvas, width, height, scale };
  };

  const printRegionRaster = async (el) => {
    const target = typeof el === 'string' ? $(el) : el;
    if (!target) return { ok: false, error: 'nothing to print' };
    const dots = Number(state.settings.receipt_width_dots || 0) || 576;
    try {
      const { canvas, width, height } = await rasterizeNode(target);
      const dataUrl = canvas.toDataURL('image/png');
      window.__lastPrintRaster = dataUrl;
      printImageRaster(dataUrl, dots, canvas.width, canvas.height);
      return { ok: true, width: canvas.width, height: canvas.height, cssWidth: width, cssHeight: height, dataUrl };
    } catch (e) {
      /* never leave him with no print at all: the browser's own print of the page is the last resort */
      window.print();
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  };

  /* exposed so a rendered check can drive the print path without a printer */
  window.__printRegion = printRegionRaster;

  const printModelRaster = (model) => {
    const RI = window.ReceiptImage;
    if (!RI) { window.print(); return; }
    const dots = Number(state.settings.receipt_width_dots || 0) || RI.WIDTHS[80];
    let shot = null;
    try {
      shot = RI.renderReceipt(model, { width: dots });
    } catch (e) {
      /* Code 128B holds Latin characters and digits only, so a document number written in Arabic (a
         shop that sets the invoice prefix to "ف-") makes the barcode refuse the value. The receipt is
         worth more than the barcode: it prints without one, and he is told why. */
      window.__printError = e && e.message ? e.message : String(e);
      if (model && model.barcode) {
        try {
          shot = RI.renderReceipt({ ...model, barcode: null }, { width: dots });
          toast('الإيصال اتطبع من غير باركود: رقم المستند فيه حروف مش مدعومة في الباركود', true);
        } catch (e2) { shot = null; window.__printError += ' / ' + (e2 && e2.message ? e2.message : String(e2)); }
      }
    }
    if (!shot) { window.print(); return { ok: false, error: window.__printError }; }
    printImageRaster(shot.canvas.toDataURL('image/png'), shot.width, shot.width, shot.height);
    return { ok: true, width: shot.width, height: shot.height };
  };
  const printReceiptRaster = (inv) => {
    const RI = window.ReceiptImage;
    if (!RI) { window.print(); return; }
    return printModelRaster(RI.buildReceiptModel(inv, state.settings, BRAND_LINES));
  };
  const printCollectRaster = (payment, balanceCents) => {
    const RI = window.ReceiptImage;
    if (!RI) { window.print(); return; }
    return printModelRaster(RI.buildCollectModel(payment, balanceCents, state.settings, BRAND_LINES));
  };

  /* ---------- dashboard ---------- */
  const renderDashboard = async () => {
    const d = await api('dashboard.get');
    const tile = (label, val, sub, goto, accent) => `<button class="stat stat-btn${accent ? ' is-accent' : ''}" data-goto="${goto}">
      <div class="stat-label">${label}</div><div class="stat-val">${val}</div><div class="stat-sub">${sub || ''}</div></button>`;
    $('#dashPad').innerHTML = `
      <div class="stat-row">${tile('مبيعات اليوم', money(d.sales_cents) + ' <small>ج.م</small>', d.sales_count + ' فاتورة', 'invoices', true)}
        ${tile('مشتريات اليوم', money(d.purchases_cents) + ' <small>ج.م</small>', 'فواتير الشراء', 'purchases')}
        ${tile('صافي الربح التقديري', money(d.profit_cents) + ' <small>ج.م</small>', 'بعد التكلفة والمصروفات', 'invoices')}
        ${tile('مصروفات اليوم', money(d.expenses_cents) + ' <small>ج.م</small>', 'إيجار ونقل', 'expenses')}</div>
      <div class="stat-row">${tile('رصيد الخزينة', money(d.cashbox_cents) + ' <small>ج.م</small>', 'نقدي فقط', 'cashbox', true)}
        ${tile('مديونية العملاء', money(d.debts_cents) + ' <small>ج.م</small>', 'إجمالي الآجل', 'customers')}
        ${tile('مستحقات الموردين', money(d.payables_cents) + ' <small>ج.م</small>', 'الفلوس اللي عليا للموردين', 'suppliers')}
        ${tile('منتجات راكدة', d.stagnant, 'مفيش بيع في ' + d.stagnant_days + ' يوم', 'products')}</div>
      <div class="stat-row">${tile('منتجات تحت الحد الأدنى', d.low_stock, 'محتاجة توريد', 'products')}
        ${tile('منتجات نافدة', d.out_stock, 'رصيد صفر', 'products')}
        ${tile('عدد المنتجات النشطة', state.products.length, 'في الكتالوج', 'products')}
        ${tile('فواتير النهاردة', d.sales_count, 'مسجلة باسم المستخدم', 'invoices')}</div>
      <div class="panel"><div class="panel-head"><h3>آخر العمليات</h3><span class="panel-note">مسجلة في سجل التدقيق</span></div>
        <div class="rtable-head" style="grid-template-columns:1.1fr 1fr 1.2fr 2fr"><span>الوقت</span><span>المستخدم</span><span>العملية</span><span>التفاصيل</span></div>
        ${(d.latest || []).map((a) => `<div class="rtable-row" style="grid-template-columns:1.1fr 1fr 1.2fr 2fr">
          <span class="n">${dtime(a.created_at)}</span><span>${esc(a.user_name || '')}</span><span class="strong">${esc(ACTION_LABEL[a.action] || a.action)}</span>
          <span class="n" style="text-align:start;color:var(--muted)">${esc(auditSummary(a))}</span></div>`).join('') || '<div class="empty-note">مفيش عمليات لسه</div>'}
      </div>`;
  };

  /* audit_log.details comes back as an object from the backend (`details_obj`), already decoded one
     level even for old double-encoded rows. The fallback below keeps an older server working. */
  const auditObj = (a) => {
    if (a && a.details_obj && typeof a.details_obj === 'object') return a.details_obj;
    let v = a && a.details;
    for (let i = 0; i < 4 && typeof v === 'string'; i++) {
      const text = String(v).trim();
      if (!text) return null;
      try { v = JSON.parse(text); } catch (e) { return { text: String(a.details) }; }
    }
    return v && typeof v === 'object' ? v : (v == null ? null : { text: String(v) });
  };
  const actionLabel = (a) => ACTION_LABEL[a.action] || String(a.action || '').replace(/[._]/g, ' ');
  /* ---- audit text -------------------------------------------------------------------------
     Every row is a sentence a shop owner can read, and the expanded panel shows labelled fields.
     Raw JSON never reaches the screen: objects are walked into their fields, and an old row that
     only carries free text shows that text. Numbers use the same Egyptian formatting as the rest of
     the app (1,234.50). */
  const AK = {
    name: 'الاسم', phone: 'التليفون', address: 'العنوان', customer_type: 'نوع العميل', credit_limit_cents: 'حد الائتمان',
    email: 'الإيميل', role: 'الصلاحية', password: 'كلمة السر', amount_cents: 'المبلغ', method: 'طريقة الدفع',
    note: 'ملاحظة', reason: 'السبب', number: 'الفاتورة', total: 'الإجمالي', discount: 'الخصم', limit: 'الحد المسموح',
    credit: 'الآجل', paid: 'المدفوع', opening_cash_cents: 'الرصيد الافتتاحي', expected: 'المتوقع', counted: 'المعدود',
    difference: 'الفرق', qty_milli: 'الكمية', from_milli: 'الكمية قبل', to_milli: 'الكمية بعد', delta_milli: 'الفرق',
    approved_by: 'الموافقة', prices: 'الأسعار', sku: 'الكود', category: 'التصنيف', supplier: 'المورد',
    customer: 'العميل', product: 'المنتج', imported: 'اللي اتضاف', updated: 'اللي اتحدث', skipped: 'اللي اتخطى',
    created: 'جديد', errors: 'أخطاء', conditions: 'حالة الأصناف', condition: 'الحالة', old: 'قبل', new: 'بعد',
    before: 'قبل', after: 'بعد', value: 'القيمة', key: 'الإعداد', kind: 'النوع', text: 'ملاحظة',
    items: 'عدد الأصناف', shift: 'الوردية', user: 'المستخدم', balance_cents: 'الرصيد', spent_at: 'التاريخ',
    store_name: 'اسم المحل', store_phone: 'تليفون المحل', store_address: 'عنوان المحل', vat_enabled: 'الضريبة',
    vat_percent: 'نسبة الضريبة', stagnant_days: 'أيام الركود', max_discount_percent: 'أقصى نسبة خصم',
    max_discount_amount_cents: 'أقصى مبلغ خصم', allow_negative_stock: 'البيع بالسالب', invoice_prefix: 'بادئة الفواتير',
    idle_logout_minutes: 'الخروج التلقائي', lockout_enabled: 'قفل الحساب', receipt_width_dots: 'عرض الإيصال',
    currency: 'العملة', parent_id: 'التصنيف الأب', price_level: 'مستوى السعر', stock_milli: 'المخزون',
  };
  const METHOD_TEXT = { cash: 'نقدي', card: 'كارت', credit: 'آجل', wallet: 'محفظة', mixed: 'مختلط' };
  const CTYPE_TEXT = { craftsman: 'صاحب صنعة', retail: 'عميل عادي', contractor: 'مقاول' };
  const ROLE_TEXT = { admin: 'مدير المحل', cashier: 'كاشير' };
  const valText = (k, v) => {
    if (v === null || v === undefined || v === '') return '—';
    if (typeof v === 'object') return '';
    if (/_cents$/.test(k) && !isNaN(Number(v))) return money(Number(v)) + ' ج.م';
    if (/_milli$/.test(k) && !isNaN(Number(v))) return qty(Number(v));
    if (k === 'method') return METHOD_TEXT[v] || v;
    if (k === 'customer_type') return CTYPE_TEXT[v] || v;
    if (k === 'role') return ROLE_TEXT[v] || v;
    if (k === 'vat_enabled' || k === 'allow_negative_stock' || k === 'lockout_enabled') return String(v) === '1' ? 'مفعّل' : 'مقفول';
    if (k === 'prices' && Array.isArray(v)) return v.map((x) => money(Number(x)) + ' ج.م').join(' / ');
    if (k === 'conditions' && Array.isArray(v)) return v.length + ' صنف';
    if (k === 'spent_at' || k === 'created_at') return String(v).slice(0, 10);
    return String(v);
  };
  const moneyT = (v) => (v === null || v === undefined || v === '' ? '' : money(Number(v)) + ' ج.م');
  const join = (parts) => parts.filter(Boolean).join('، ');
  /* what changed between two versions of a record, in words */
  const diffText = (before, after) => {
    const keys = Object.keys(Object.assign({}, before, after)).filter((k) => String((before || {})[k]) !== String((after || {})[k]));
    return keys.map((k) => {
      const label = AK[k] || k;
      const from = valText(k, (before || {})[k]);
      const to = valText(k, (after || {})[k]);
      if (from === '—') return label + ' اتحدد ' + to;
      if (to === '—') return label + ' اتشال (كان ' + from + ')';
      return label + ' من ' + from + ' لـ ' + to;
    });
  };
  const auditSummary = (a) => {
    const d = auditObj(a) || {};
    const num = d.number ? String(d.number) : '';
    const who = d.customer || d.supplier || d.name || '';
    switch (a.action) {
      case 'invoice.create':
        return 'فاتورة بيع' + (num ? ' ' + num : '') + (d.total != null ? ' بإجمالي ' + moneyT(d.total) : '') + (d.method ? ' — ' + (METHOD_TEXT[d.method] || d.method) : '') + (d.credit ? '، منها آجل ' + moneyT(d.credit) : '');
      case 'invoice.cancel':
        return 'ألغى فاتورة' + (num ? ' ' + num : '') + (d.reason ? ' — السبب: ' + d.reason : '') + (d.approved_by ? ' (بموافقة ' + d.approved_by + ')' : '');
      case 'discount.override':
        return 'وافق على خصم ' + moneyT(d.discount) + (d.limit != null ? ' فوق الحد المسموح (' + moneyT(d.limit) + ')' : '');
      case 'credit.override':
        return 'وافق على بيع آجل ' + moneyT(d.credit) + (d.customer ? ' للعميل ' + d.customer : '');
      case 'sale.return':
        return 'سجّل مرتجع بيع' + (num ? ' على فاتورة ' + num : '') + (d.total != null ? ' بقيمة ' + moneyT(d.total) : '') + (d.reason ? ' — السبب: ' + d.reason : '') + (d.approved_by ? ' (بموافقة ' + d.approved_by + ')' : '');
      case 'exchange.create':
        return 'سجّل استبدال' + (num ? ' على فاتورة ' + num : '') + (d.total != null ? ' بفرق ' + moneyT(d.total) : '');
      case 'purchase.create':
        return 'فاتورة مشتريات' + (num ? ' ' + num : '') + (d.total != null ? ' بقيمة ' + moneyT(d.total) : '') + (d.credit ? '، آجل ' + moneyT(d.credit) : d.paid ? '، مدفوع ' + moneyT(d.paid) : '');
      case 'purchase.return':
        return 'مرتجع مشتريات' + (num ? ' ' + num : '') + (d.total != null ? ' بقيمة ' + moneyT(d.total) : '');
      case 'customer.create':
        return 'أضاف عميل: ' + (d.name || '') + (d.phone ? ' — تليفون ' + d.phone : '') + (d.customer_type ? ' (' + (CTYPE_TEXT[d.customer_type] || d.customer_type) + ')' : '');
      case 'customer.update': {
        const changes = diffText(d.before, d.after);
        const label = (d.after && d.after.name) || (d.before && d.before.name) || '';
        return 'عدّل بيانات العميل ' + label + (changes.length ? ': ' + changes.join('، ') : '');
      }
      case 'customer.delete':
        return 'حذف العميل ' + (d.name || '') + (d.phone ? ' (كان رقمه ' + d.phone + ')' : '');
      case 'customer.deactivate':
        return 'عطّل حساب العميل ' + (d.name || '');
      case 'customer.payment':
        return 'حصّل ' + moneyT(d.amount_cents) + (d.customer ? ' من ' + d.customer : '') + (d.method ? ' — ' + (METHOD_TEXT[d.method] || d.method) : '');
      case 'supplier.create':
        return 'أضاف مورد: ' + (d.name || '') + (d.phone ? ' — تليفون ' + d.phone : '');
      case 'supplier.update': {
        const changes = diffText(d.before, d.after);
        const label = (d.after && d.after.name) || (d.before && d.before.name) || '';
        return 'عدّل بيانات المورد ' + label + (changes.length ? ': ' + changes.join('، ') : '');
      }
      case 'supplier.delete':
        return 'حذف المورد ' + (d.name || '') + (d.phone ? ' (كان رقمه ' + d.phone + ')' : '');
      case 'supplier.deactivate':
        return 'عطّل حساب المورد ' + (d.name || '');
      case 'supplier.payment':
        return 'سدّد ' + moneyT(d.amount_cents) + (d.supplier ? ' للمورد ' + d.supplier : '') + (d.method ? ' — ' + (METHOD_TEXT[d.method] || d.method) : '');
      case 'product.create':
        return 'أضاف منتج: ' + (d.name || '') + (d.sku ? ' (كود ' + d.sku + ')' : '');
      case 'product.update':
        return 'عدّل منتج: ' + (d.name || '') + (Array.isArray(d.prices) ? ' — الأسعار ' + d.prices.map((x) => moneyT(x)).join(' / ') : '');
      case 'product.image':
        return 'غيّر صورة المنتج: ' + (d.name || '');
      case 'product.deactivate':
        return 'عطّل منتج: ' + (d.name || '');
      case 'product.activate':
        return 'فعّل منتج: ' + (d.name || '');
      case 'stock.adjust': {
        if (d.from_milli != null || d.to_milli != null) return 'ظبط مخزون' + (d.product ? ' ' + d.product : '') + ' من ' + qty(Number(d.from_milli || 0)) + ' لـ ' + qty(Number(d.to_milli || 0)) + (d.reason ? ' — السبب: ' + d.reason : '');
        return 'تسوية مخزون' + (d.product ? ' ' + d.product : '') + (d.qty_milli != null ? ' بمقدار ' + qty(Number(d.qty_milli)) : '') + (d.note ? ' — ' + d.note : '');
      }
      case 'stocktake.approve':
        return 'اعتمد جرد' + (num ? ' ' + num : '') + (d.items != null ? ' (' + d.items + ' صنف)' : '') + (d.reason ? ' — ' + d.reason : '');
      case 'products.import':
        return 'استورد أصناف من ملف: اتضاف ' + (d.created != null ? d.created : d.imported != null ? d.imported : 0) + '، اتحدث ' + (d.updated || 0) + '، اتخطى ' + (d.skipped || 0) + (d.errors && d.errors.length ? '، فيه ' + d.errors.length + ' خطأ' : '');
      case 'shift.open':
        return 'فتح وردية' + (d.opening_cash_cents != null ? ' برصيد افتتاحي ' + moneyT(d.opening_cash_cents) : '');
      case 'shift.opening_fix':
        return 'صحّح الرصيد الافتتاحي من ' + moneyT(d.from) + ' لـ ' + moneyT(d.to) + (d.reason ? ' — السبب: ' + d.reason : '');
      case 'shift.close':
        return 'أقفل وردية' + (d.counted != null ? ': المتوقع ' + moneyT(d.expected) + '، المعدود ' + moneyT(d.counted) + '، الفرق ' + moneyT(d.difference) : '') + (d.reason ? ' — ' + d.reason : '');
      case 'cash.deposit':
        return 'إيداع في الخزينة ' + moneyT(d.amount_cents) + (d.note ? ' — ' + d.note : '');
      case 'cash.withdraw':
        return 'سحب من الخزينة ' + moneyT(d.amount_cents) + (d.note ? ' — ' + d.note : '');
      case 'expense.create':
        return 'سجّل مصروف ' + (d.category ? d.category + ' ' : '') + moneyT(d.amount_cents) + (d.note ? ' — ' + d.note : '');
      case 'expense.update':
        return 'عدّل مصروف ' + (d.category ? d.category + ' ' : '') + moneyT(d.amount_cents) + (d.note ? ' — ' + d.note : '');
      case 'expense_category.create':
        return 'أضاف تصنيف مصروف: ' + (d.name || '');
      case 'expense_category.update':
        return 'غيّر اسم تصنيف مصروف من ' + (d.old || '') + ' لـ ' + (d.new || '');
      case 'expense_category.delete':
        return 'حذف تصنيف مصروف: ' + (d.name || '');
      case 'category.create':
        return 'أضاف تصنيف أصناف: ' + (d.name || '');
      case 'category.update':
        return 'غيّر اسم تصنيف من ' + (d.old || '') + ' لـ ' + (d.new || '');
      case 'category.delete':
        return 'حذف تصنيف أصناف: ' + (d.name || '');
      case 'user.create':
        return 'أضاف مستخدم: ' + (d.name || d.email || '') + (d.role ? ' (' + (ROLE_TEXT[d.role] || d.role) + ')' : '');
      case 'user.password_reset':
        return 'غيّر كلمة سر ' + (d.email || d.name || 'مستخدم');
      case 'user.unlock':
        return 'فتح حساب ' + (d.email || 'مستخدم') + ' بعد محاولات كلمة سر غلط';
      case 'settings.update': {
        const keys = Object.keys(d).filter((k) => k !== 'text' && typeof d[k] !== 'object');
        if (!keys.length) return 'عدّل الإعدادات';
        return 'عدّل الإعدادات: ' + keys.slice(0, 4).map((k) => (AK[k] || k) + ' ' + valText(k, d[k])).join('، ');
      }
      case 'auth.login':
        return 'دخل على البرنامج';
      case 'auth.logout':
        return 'خرج من البرنامج';
      default: break;
    }
    if (d.text) return String(d.text);
    const pairs = detailPairs(a).slice(0, 3);
    if (pairs.length) return pairs.map((p) => p.label + ': ' + p.value).join('، ');
    return actionLabel(a);
  };
  /* the Excel backup writes the same sentence into its سجل التدقيق sheet */
  window.__auditSummary = auditSummary;
  /* the expanded panel: labelled fields, before/after turned into "من … لـ …", never JSON */
  const detailPairs = (a) => {
    const d = auditObj(a);
    if (!d) return [];
    if (d.before || d.after) {
      const rows = diffText(d.before, d.after);
      return rows.length ? rows.map((text) => ({ key: 'change', label: 'التغيير', value: text })) : [];
    }
    return Object.entries(d)
      .filter(([k, v]) => k !== 'text' && (v === null || typeof v !== 'object'))
      .map(([k, v]) => ({ key: k, label: AK[k] || k.replace(/_/g, ' '), value: valText(k, v) }));
  };
  /* The row's full payload, reachable under the sentence instead of dumped into the column. */
  const auditDetailHtml = (a) => {
    const pairs = detailPairs(a);
    const d = auditObj(a) || {};
    const ent = a.entity ? (ENTITY_LABEL[a.entity] || a.entity) + (a.entity_id ? ' #' + a.entity_id : '') : '';
    const head = `<div class="audit-more-head"><span>${esc(actionLabel(a))}</span>${ent ? `<span>${esc(ent)}</span>` : ''}<span>${esc(a.user_name || '—')}</span><span class="n">${dtime(a.created_at)}</span></div>`;
    const extra = Array.isArray(d.conditions) && d.conditions.length
      ? `<div class="audit-more-grid">${d.conditions.map((c) => `<span class="k">صنف #${esc(String(c.product_id || ''))}</span><span class="v">${esc(qty(Number(c.qty_milli || 0)))} — ${esc(String(c.condition || ''))}</span>`).join('')}</div>`
      : '';
    const body = pairs.length || extra
      ? `<div class="audit-more-grid">${pairs.map((p) => `<span class="k">${esc(p.label)}</span><span class="v">${esc(p.value)}</span>`).join('')}</div>${extra}`
      : `<div class="empty-note" style="padding:8px 0">${esc(auditSummary(a))}</div>`;
    return `<div class="audit-more" hidden>${head}${body}</div>`;
  };

  /* ---------- invoices ---------- */
  const renderInvoices = async () => {
    const list = await api('invoices.list', {});
    $('#invPad').innerHTML = `
      <div class="mhead"><div><p>${list.length} فاتورة — آخر ٢٠٠</p></div>
        <div class="mhead-acts">${window.webExcel && state.user && state.user.role === 'admin' ? '<button class="ghost-btn" id="invExport">تصدير Excel</button>' : ''}<button class="ghost-btn" data-goto="cashier">فاتورة جديدة</button></div></div>
      <div class="panel">
        <div class="rtable-head" style="grid-template-columns:.9fr 1fr 1.4fr 1fr 1fr 1fr .9fr"><span>الفاتورة</span><span>التاريخ</span><span>العميل</span><span>الإجمالي</span><span>الدفع</span><span>الحالة</span><span>إجراء</span></div>
        ${list.map((i) => `<div class="rtable-row" style="grid-template-columns:.9fr 1fr 1.4fr 1fr 1fr 1fr .9fr">
          <span class="strong">${esc(i.number)}</span><span class="n">${dtime(i.created_at)}</span>
          <span>${esc(i.customer_name || 'بيع نقدي')}</span>
          <span class="n strong">${money(i.total_cents)}</span>
          <span>${i.credit_cents && (i.paid_cash_cents || i.paid_card_cents) ? 'مختلط' : i.credit_cents ? 'آجل' : i.paid_card_cents ? 'كارت' : 'كاش'}</span>
          <span><span class="pill ${i.status === 'cancelled' ? 'pill-off' : 'pill-on'}">${i.status === 'cancelled' ? 'ملغية' : 'مؤكدة'}</span></span>
          <span><button class="mini-btn" data-print="${i.id}">عرض</button>${i.status !== 'cancelled' ? ` <button class="mini-btn" data-cancel="${i.id}">إلغاء</button>` : ''}</span>
        </div>`).join('') || '<div class="empty-note">مفيش فواتير</div>'}
      </div>`;
  };

  /* ---------- products ---------- */
  const prodFilters = { q: '', category_id: '', status: '', stock: '' };
  const renderProducts = async () => {
    const list = await api('products.list', prodFilters);
    $('#prodPad').innerHTML = `
      <div class="mhead"><div><p>${list.length} منتج — SKU والباركود فريدين، والتعديل بيتسجل في سجل التدقيق</p></div>
        <div class="mhead-acts">${state.user && state.user.role === 'admin' ? (window.webExcel ? '<button class="ghost-btn" id="prodTemplate">نموذج Excel</button><button class="ghost-btn" id="prodImport">استيراد Excel</button><button class="ghost-btn" id="prodExport">تصدير Excel</button><input type="file" id="prodFile" accept=".xlsx,.xls,.csv" hidden>' : '') + '<button class="ghost-btn" id="newProduct">+ منتج جديد</button>' : ''}</div></div>
      <div class="filter-row">
        <input class="input" id="fq" placeholder="بحث بالاسم أو SKU أو الباركود" value="${esc(prodFilters.q)}">
        <select class="input" id="fcat"><option value="">كل الأصناف</option>
          ${state.cats.map((c) => `<option value="${c.id}"${String(prodFilters.category_id) === String(c.id) ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
        <select class="input" id="fstock"><option value="">كل المخزون</option>
          <option value="low"${prodFilters.stock === 'low' ? ' selected' : ''}>تحت الحد الأدنى</option>
          <option value="out"${prodFilters.stock === 'out' ? ' selected' : ''}>نافد</option></select>
        <select class="input" id="fstatus"><option value="">نشط وغير نشط</option>
          <option value="active"${prodFilters.status === 'active' ? ' selected' : ''}>نشط</option>
          <option value="inactive"${prodFilters.status === 'inactive' ? ' selected' : ''}>غير نشط</option></select>
      </div>
      <div class="panel">
        <div class="rtable-head" style="grid-template-columns:38px 1.9fr .9fr .7fr .8fr .8fr .7fr 1.1fr"><span></span><span>المنتج</span><span>SKU</span><span>الوحدة</span><span>سعر الشراء</span><span>قطاعي</span><span>المخزون</span><span>إجراء</span></div>
        ${list.map((p) => `<div class="rtable-row" style="grid-template-columns:38px 1.9fr .9fr .7fr .8fr .8fr .7fr 1.1fr">
          <span class="thumb">${p.image ? `<img src="${esc(imgUrl(p.image))}" alt="">` : `<span class="thumb-ph">${PLACEHOLDER}</span>`}</span>
          <span class="strong">${esc(p.name)}${p.is_active ? '' : ' <span class="pill pill-off">موقوف</span>'}</span>
          <span class="n">${esc(p.sku)}</span><span>${esc(p.unit_name)}</span>
          <span class="n">${money(p.purchase_price_cents)}</span><span class="n">${money(p.retail_price_cents)}</span>
          <span class="n${p.stock_milli <= 0 ? ' is-bad' : p.stock_milli <= p.min_stock_milli ? ' is-warn' : ''}">${qty(p.stock_milli)}</span>
          <span>${state.user && state.user.role === 'admin' ? `<button class="mini-btn" data-edit="${p.id}">تعديل</button> <button class="mini-btn" data-stockadj="${p.id}">تعديل مخزون</button> <button class="mini-btn" data-moves="${p.id}">الحركة</button>` : '—'}</span>
        </div>`).join('') || '<div class="empty-note">مفيش منتجات مطابقة</div>'}
      </div>`;
  };

  const productForm = (p) => {
    const v = p || { unit_id: state.units[0] && state.units[0].id, is_active: 1, min_stock_milli: 0 };
    const subOptions = (catId, sel) => (state.cats.find((c) => c.id === Number(catId)) || { subs: [] }).subs
      .map((s) => `<option value="${s.id}"${Number(sel) === s.id ? ' selected' : ''}>${esc(s.name)}</option>`).join('');
    openModal(`
      <div class="modal-head"><div><h3>${p ? 'تعديل منتج' : 'منتج جديد'}</h3><p>${p ? esc(p.sku) : 'SKU داخلي'}</p></div><button class="icon-btn" data-close>×</button></div>
      <div class="img-row">
        <div class="img-prev" id="imgPrev">${v.image ? `<img src="${esc(imgUrl(v.image))}" alt="">` : PLACEHOLDER}</div>
        <div class="img-acts">
          <b>صورة المنتج</b>
          <span class="hint">بتتنسخ جوه مجلد بيانات البرنامج، فمش بتتأثر لو الملف الأصلي اتنقل</span>
          <div class="mhead-acts">
            <label class="mini-btn" for="pImage">اختيار صورة</label>
            <input type="file" id="pImage" accept="image/png,image/jpeg,image/webp" hidden>
            <button class="mini-btn danger" id="pImageDel"${v.image ? '' : ' hidden'}>إزالة</button>
          </div>
        </div>
      </div>
      <div class="fgrid">
        <label class="fld"><span>اسم المنتج</span><input class="input" id="pName" value="${esc(v.name || '')}"></label>
        <label class="fld"><span>SKU</span><input class="input" id="pSku" value="${esc(v.sku || '')}"></label>
        <label class="fld"><span>الباركود الأصلي</span><input class="input" id="pBarcode" value="${esc(v.barcode || '')}"></label>
        <label class="fld"><span>باركود داخلي</span><input class="input" id="pCustom" value="${esc(v.custom_barcode || '')}"></label>
        <label class="fld"><span>التصنيف</span><select class="input" id="pCat"><option value="">—</option>
          ${state.cats.map((c) => `<option value="${c.id}"${Number(v.category_id) === c.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
        <label class="fld"><span>التصنيف الفرعي</span><select class="input" id="pSub"><option value="">—</option>${subOptions(v.category_id, v.subcategory_id)}</select></label>
        <label class="fld"><span>الماركة</span><input class="input" id="pBrand" value="${esc(v.brand || '')}"></label>
        <label class="fld"><span>وحدة القياس</span><select class="input" id="pUnit">
          ${state.units.map((u) => `<option value="${u.id}"${Number(v.unit_id) === u.id ? ' selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>
        <label class="fld"><span>سعر الشراء</span><input class="input" id="pBuy" inputmode="decimal" value="${v.purchase_price_cents ? (v.purchase_price_cents / 100).toFixed(2) : ''}"></label>
        <label class="fld"><span>سعر القطاعي</span><input class="input" id="pRetail" inputmode="decimal" value="${v.retail_price_cents ? (v.retail_price_cents / 100).toFixed(2) : ''}"></label>
        <label class="fld"><span>الحد الأدنى للمخزون</span><input class="input" id="pMin" inputmode="decimal" value="${v.min_stock_milli ? qty(v.min_stock_milli) : '0'}"></label>
        <label class="fld"><span>مكان التخزين</span><input class="input" id="pLoc" value="${esc(v.storage_location || '')}"></label>
        <label class="fld" style="grid-column:1/-1"><span>وصف</span><input class="input" id="pDesc" value="${esc(v.description || '')}"></label>
      </div>
      <div class="pay-err" id="pErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="saveProduct">حفظ</button>
        ${p ? `<button class="ghost-btn danger" id="toggleProduct">${p.is_active ? 'تعطيل المنتج' : 'تفعيل المنتج'}</button>` : ''}</div>`, 'modal-wide');
    state._editing = p ? p.id : null;
    state._image = (p && p.image) || null;
    const inp = $('#pImage');
    inp.addEventListener('change', () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      const fr = new FileReader();
      fr.onload = async () => {
        const r = await api('images.save', { dataUrl: fr.result, product_id: state._editing });
        if (!r.ok) { $('#pErr').textContent = r.error; return; }
        state._image = r.image;
        $('#imgPrev').innerHTML = `<img src="${esc(imgUrl(r.image))}" alt="">`;
        $('#pImageDel').hidden = false;
      };
      fr.readAsDataURL(f);
    });
    $('#pImageDel').addEventListener('click', async () => {
      if (state._image) {
        const rm = await api('images.remove', { image: state._image });
        if (!rm.ok) { toast(rm.error || 'الصورة ما اتشالتش', true); return; }
      }
      state._image = null;
      $('#imgPrev').innerHTML = PLACEHOLDER;
      $('#pImageDel').hidden = true;
    });
  };

  const saveProduct = async () => {
    const cents = (id) => Math.round(Number($(id).value || 0) * 100);
    const body = {
      id: state._editing,
      name: $('#pName').value, sku: $('#pSku').value, barcode: $('#pBarcode').value, custom_barcode: $('#pCustom').value,
      category_id: Number($('#pCat').value) || null, subcategory_id: Number($('#pSub').value) || null,
      brand: $('#pBrand').value, unit_id: Number($('#pUnit').value),
      purchase_price_cents: cents('#pBuy'), retail_price_cents: cents('#pRetail'),
      min_stock_milli: Math.round(Number($('#pMin').value || 0) * 1000),
      storage_location: $('#pLoc').value, description: $('#pDesc').value, is_active: true,
      image: state._image || null,
    };
    const r = await api('products.save', { product: body });
    if (!r.ok) { $('#pErr').textContent = r.error; return; }
    closeModal();
    await reloadData();
    renderProducts();
    toast('المنتج اتحفظ');
  };

  const MOVEMENT_KIND = { purchase: 'شراء', sale: 'بيع', adjustment: 'تعديل مخزون', return: 'مرتجع', opening: 'رصيد افتتاحي', stocktake: 'جرد', exchange: 'استبدال', purchase_return: 'مرتجع مشتريات' };
  const showMovements = async (id) => {
    const rows = await api('products.movements', { id });
    openModal(`<div class="modal-head"><div><h3>حركة المخزون</h3><p>آخر ١٠٠ حركة</p></div><button class="icon-btn" data-close>×</button></div>
      <div class="rtable-head" style="grid-template-columns:1fr 1fr 1fr 1.6fr"><span>التاريخ</span><span>النوع</span><span>الكمية</span><span>ملاحظة</span></div>
      ${rows.map((m) => `<div class="rtable-row" style="grid-template-columns:1fr 1fr 1fr 1.6fr"><span class="n">${dtime(m.created_at)}</span><span>${esc(MOVEMENT_KIND[m.kind] || m.kind)}</span>
        <span class="n${m.qty_milli < 0 ? ' is-bad' : ''}">${m.qty_milli > 0 ? '+' : ''}${qty(m.qty_milli)}</span><span style="color:var(--muted)">${esc(m.note || '')}</span></div>`).join('') || '<div class="empty-note">مفيش حركات</div>'}`, 'modal-wide');
  };

  /* Correcting a count: the shelf is what it is, so the form asks for the quantity that is really
     there, the reason, and the manager's password. It never pretends to be a purchase. */
  const stockAdjustForm = async (id) => {
    const p = state.products.find((x) => x.id === Number(id));
    if (!p) return;
    const current = Number(p.stock_milli != null ? p.stock_milli : p.qty_milli) || 0;
    openModal(`<div class="modal-head"><div><h3>تعديل مخزون</h3><p>${esc(p.name)} — ${esc(p.sku)}</p></div><button class="icon-btn" data-close>×</button></div>
      <div class="sum-row"><span>الكمية المسجلة دلوقتي</span><b>${qty(current)}</b></div>
      <label class="fld"><span>الكمية الفعلية اللي عدّيتها *</span><input class="input" id="saQty" inputmode="decimal" dir="ltr" placeholder="0"></label>
      <label class="fld"><span>سبب التعديل *</span><input class="input" id="saReason" placeholder="مثال: جرد لقيت ٣ زيادة"></label>
      <label class="fld"><span>كلمة سر مدير المحل *</span><input class="input" id="saPin" type="password" dir="ltr" autocomplete="off"></label>
      <p class="pane-hint">الفرق بيتسجل حركة اسمها "تعديل مخزون" في الحركة والتقارير، ومعاه في سجل التدقيق الكمية القديمة والجديدة والسبب ومين عمل التعديل. مش بيطلع فاتورة شراء ولا بيع.</p>
      <div class="pay-err" id="saErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="saSave">حفظ التعديل</button></div>`);
    $('#saSave').onclick = async () => {
      const raw = ($('#saQty').value || '').trim();
      const reason = ($('#saReason').value || '').trim();
      const err = $('#saErr');
      if (raw === '') { err.textContent = 'اكتب الكمية الفعلية'; return; }
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) { err.textContent = 'الكمية مش صح — لازم تكون صفر أو أكتر'; return; }
      if (!reason) { err.textContent = 'اكتب سبب التعديل'; return; }
      if (!($('#saPin').value || '').trim()) { err.textContent = 'كلمة سر مدير المحل مطلوبة'; return; }
      const btn = $('#saSave'); btn.disabled = true; btn.textContent = 'جاري الحفظ…';
      const r = await api('products.setStock', { product_id: Number(id), counted_milli: Math.round(n * 1000), reason, approver_password: $('#saPin').value });
      if (!r.ok) { err.textContent = r.error || 'مشكلة'; btn.disabled = false; btn.textContent = 'حفظ التعديل'; return; }
      closeModal();
      await reloadData(); renderProducts();
      toast('المخزون اتظبط: ' + qty(r.from_milli) + ' ← ' + qty(r.to_milli));
    };
  };

  /* ---------- categories ---------- */
  const renderCategories = async () => {
    const cats = await api('categories.list');
    state.cats = cats;
    $('#catPad').innerHTML = `
      <div class="mhead"><div><p>${cats.length} تصنيف رئيسي — التصنيفات الفرعية جوه كل كارت</p></div>
        <div class="mhead-acts"><button class="ghost-btn" id="newCat">+ تصنيف رئيسي</button></div></div>
      <div class="cat-grid">
        ${cats.map((c) => `<div class="cat-card">
          <div class="cat-card-head"><b>${esc(c.name)}</b><span>${c.product_count} منتج</span></div>
          <div class="sub-chips">${c.subs.map((s) => `<span class="sub-chip">${esc(s.name)} · ${s.product_count}</span>`).join('') || '<span class="sub-chip">مفيش فرعي</span>'}</div>
          <div class="cat-card-acts">
            <button class="mini-btn" data-addsub="${c.id}">+ فرعي</button>
            <button class="mini-btn" data-editcat="${c.id}" data-name="${esc(c.name)}">تعديل</button>
            <button class="mini-btn" data-delcat="${c.id}">حذف</button>
          </div>
        </div>`).join('')}
      </div>`;
  };

  const catPrompt = (title, value, cb) => {
    openModal(`<div class="modal-head"><div><h3>${title}</h3></div><button class="icon-btn" data-close>×</button></div>
      <label class="fld"><span>الاسم</span><input class="input" id="catName" value="${esc(value || '')}"></label>
      <div class="pay-err" id="catErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="catSave">حفظ</button></div>`);
    $('#catSave').onclick = async () => {
      const r = await cb($('#catName').value);
      if (!r.ok) { $('#catErr').textContent = r.error; return; }
      closeModal(); await reloadData(); renderCategories(); toast('اتحفظ');
    };
  };

  /* ---------- customers ---------- */
  const CTYPE = { craftsman: 'صاحب صنعة / فني', retail: 'عميل عادي', contractor: 'مقاول' };
  const ctypeLabel = (v) => CTYPE[v] || 'عميل عادي';
  const XLSX_COLUMNS = ['كود الصنف', 'الباركود', 'الكمية', 'سعر الشراء'];
  const renderCustomers = async () => {
    const list = await api('customers.list');
    state.customers = list;
    const active = list.filter((c) => c.is_active !== 0);
    const filter = (state._custTypeFilter || 'all');
    const shown = filter === 'all' ? active : active.filter((c) => (c.customer_type || 'retail') === filter);
    $('#custPad').innerHTML = `
      <div class="mhead"><div><p>${active.length} عميل — حد ائتماني وحد مدينونية لكل عميل</p></div>
        <div class="mhead-acts">
          <select class="input" id="custTypeFilter" style="height:34px;max-width:180px">
            <option value="all"${filter==='all'?' selected':''}>كل الأنواع</option>
            <option value="craftsman"${filter==='craftsman'?' selected':''}>صاحب صنعة / فني</option>
            <option value="retail"${filter==='retail'?' selected':''}>عميل عادي</option>
            <option value="contractor"${filter==='contractor'?' selected':''}>مقاول</option>
          </select>
          ${window.webExcel ? '<button class="ghost-btn" id="custExport">تصدير Excel</button>' : ''}<button class="ghost-btn" id="newCol">سداد عميل</button><button class="ghost-btn" id="newCust">+ عميل جديد</button>
        </div></div>
      <div class="panel">
        <div class="rtable-head" style="grid-template-columns:1.4fr .9fr .9fr .8fr .8fr .8fr .6fr 1.2fr"><span>العميل</span><span>التليفون</span><span>النوع</span><span>الحد الائتماني</span><span>المديونية</span><span>المتاح</span><span>فواتير</span><span>إجراء</span></div>
        ${shown.map((c) => `<div class="rtable-row" style="grid-template-columns:1.4fr .9fr .9fr .8fr .8fr .8fr .6fr 1.2fr">
          <span class="strong">${esc(c.name)}</span><span class="n">${esc(c.phone || '')}</span>
          <span>${esc(ctypeLabel(c.customer_type))}</span>
          <span class="n">${money(c.credit_limit_cents)}</span><span class="n${c.balance_cents > 0 ? ' is-warn' : ''}">${money(c.balance_cents)}</span>
          <span class="n">${money(c.credit_limit_cents - c.balance_cents)}</span><span class="n">${c.invoices_count}</span>
          <span style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="mini-btn" data-editcust="${c.id}">تعديل</button>
            <button class="mini-btn danger" data-delcust="${c.id}">حذف</button>
          </span>
        </div>`).join('') || '<div class="empty-note">مفيش عملاء</div>'}
      </div>`;
  };

  /* ---------- settings ---------- */
  const renderSettings = async () => {
    const s = state.settings;
    const f = (label, id, val, hint) => `<label class="fld"><span>${label}</span><input class="input" id="${id}" value="${esc(val)}">${hint ? `<em class="hint">${hint}</em>` : ''}</label>`;
    $('#setPad').innerHTML = `
      <div class="mhead"><div><p>القيم اللي الوثيقة سابتها مفتوحة متخزنة هنا مش في الكود</p></div></div>
      <div class="set-grid">
        <div class="set-card"><div class="panel-head"><h3>حدود الخصم</h3></div><div class="panel-body">
          ${f('أقصى نسبة خصم %', 'sPct', s.max_discount_percent)}
          ${f('أقصى مبلغ خصم (ج.م)', 'sAmt', (Number(s.max_discount_amount_cents || 0) / 100).toFixed(2))}
          <p class="pane-hint">بيتطبق الحدين مع بعض: الأقل هو المسموح، وأي زيادة محتاجة كلمة سر مدير المحل.</p></div></div>
        <div class="set-card"><div class="panel-head"><h3>المخزون والمنتج الراكد</h3></div><div class="panel-body">
          ${f('فترة اعتبار المنتج راكد (يوم)', 'sStagnant', s.stagnant_days)}
          ${f('منع البيع عند النفاد (1 = يمنع)', 'sNeg', s.allow_negative_stock)}</div></div>
        <div class="set-card"><div class="panel-head"><h3>الضريبة</h3></div><div class="panel-body">
          ${f('ضريبة القيمة المضافة مفعّلة (0/1)', 'sVat', s.vat_enabled)}
          ${f('نسبة الضريبة %', 'sVatPct', s.vat_percent)}
          <p class="pane-hint">مقفولة افتراضيًا لحد ما وضع المحل الضريبي يتحدد.</p></div></div>
        <div class="set-card"><div class="panel-head"><h3>بيانات المحل</h3></div><div class="panel-body">
          ${f('اسم المحل', 'sName', s.store_name)}${f('التليفون', 'sPhone', s.store_phone)}${f('العنوان', 'sAddr', s.store_address)}</div></div>
        <div class="set-card"><div class="panel-head"><h3>الأمان</h3></div><div class="panel-body">
          ${f('تسجيل الخروج التلقائي بعد سكون (دقيقة، 0 = مقفول)', 'sIdle', s.idle_logout_minutes == null ? '0' : s.idle_logout_minutes)}
          <p class="pane-hint">مقفول افتراضيًا: البرنامج ما بيخرجش من الحساب لوحده. لو خليته رقم، بيخرج بعد المدة دي من غير حركة، ومش بيخرج وفيه فاتورة مفتوحة أو نافذة مفتوحة عشان ما يضيعش شغل.</p>
          ${f('قفل الحساب بعد 5 محاولات كلمة سر غلط (0 = مقفول، 1 = مفعّل)', 'sLockout', s.lockout_enabled == null ? '0' : s.lockout_enabled)}
          <p class="pane-hint">مقفول افتراضيًا: كلمة السر الغلط بتطلع رسالة وخلاص، ومفيش قفل. لو فتحته، الحساب بيتقفل 5 دقايق بعد 5 محاولات غلط، ومدير المحل يقدر يفتحه من شاشة المستخدمين.</p></div></div>
      </div>
      <div class="mhead-acts" style="justify-content:flex-end"><button class="pay-btn" id="saveSettings">حفظ الإعدادات</button></div>`;
    renderUsersCard();
    if (window.webBackup) renderBackupCard();
  };

  /* ---------- local backup (web build only) ---------- */
  /* ---------- users (manager only) ---------- */
  const renderUsersCard = async () => {
    if (!state.user || state.user.role !== 'admin') return;
    const list = await api('users.list');
    const old = $('#setPad .users-card'); if (old) old.remove();
    const card = document.createElement('div');
    card.className = 'set-card users-card'; card.style.gridColumn = '1 / -1';
    const roleName = (r) => (r === 'admin' ? 'مدير المحل' : 'كاشير');
    card.innerHTML = `<div class="panel-head"><h3>المستخدمين والصلاحيات</h3><button class="ghost-btn" id="usrNew">+ حساب جديد</button></div><div class="panel-body">
      <p class="pane-hint" style="margin-top:0">مدير المحل بيضيف الكاشير ويحدد كلمة سره. كلمات السر بتتخزن مشفّرة ومحدش (ولا إنت) يقدر يشوفها بعد الحفظ، لو اتنست بتتعمل كلمة جديدة.</p>
      <div class="receipt-lite">${list.map((u) => {
        const locked = u.locked_until && u.locked_until > new Date().toISOString();
        const state = locked ? ` · <b style="color:var(--danger,#b3261e)">مقفول لحد ${dtime(u.locked_until)}</b>` : (u.failed_logins ? ` · <b style="color:var(--amber,#b26b00)">محاولات غلط: ${u.failed_logins}</b>` : '');
        return `<div class="rl-row" style="gap:10px;align-items:center;flex-wrap:wrap"><span><b>${esc(u.name)}</b> · <span dir="ltr">${esc(u.email)}</span> · ${roleName(u.role)}${u.is_active ? '' : ' · <b style="color:var(--danger,#b3261e)">معطّل</b>'}${state}</span>
        <span><button class="mini-btn" data-usredit="${u.id}">تعديل</button> <button class="mini-btn" data-usrpw="${u.id}">كلمة سر جديدة</button> <button class="mini-btn" data-usrtog="${u.id}">${u.is_active ? 'تعطيل' : 'تفعيل'}</button>${locked || u.failed_logins ? ` <button class="mini-btn" data-unlock="${u.id}">فتح الحساب</button>` : ''}</span></div>`;
      }).join('')}</div></div>`;
    const grid = $('#setPad .set-grid'); grid.insertBefore(card, grid.firstChild);
    const byId = (id) => list.find((u) => u.id === Number(id));
    const form = (u) => {
      openModal(`<div class="modal-head"><div><h3>${u ? 'تعديل حساب' : 'حساب جديد'}</h3></div><button class="icon-btn" data-close>×</button></div>
        <label class="fld"><span>الاسم الظاهر</span><input class="input" id="uName" value="${u ? esc(u.name) : ''}"></label>
        <label class="fld"><span>الإيميل (لتسجيل الدخول)</span><input class="input" id="uEmail" dir="ltr" value="${u ? esc(u.email) : ''}"></label>
        <label class="fld"><span>الصلاحية</span><select class="input" id="uRole"><option value="cashier"${u && u.role === 'cashier' ? ' selected' : ''}>كاشير</option><option value="admin"${u && u.role === 'admin' ? ' selected' : ''}>مدير المحل</option></select></label>
        ${u ? '' : '<label class="fld"><span>كلمة السر (٨ حروف على الأقل)</span><input class="input" id="uPass" type="password" dir="ltr" autocomplete="new-password"></label>'}
        <div class="pay-err" id="uErr"></div>
        <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="uSave">حفظ</button></div>`);
      $('#uSave').onclick = async () => {
        const r = await api('users.save', { id: u ? u.id : undefined, name: $('#uName').value, email: $('#uEmail').value, role: $('#uRole').value, password: u ? undefined : $('#uPass').value });
        if (!r.ok) { $('#uErr').textContent = r.error; return; }
        closeModal(); toast('اتحفظ الحساب'); renderUsersCard();
      };
    };
    $('#usrNew').onclick = () => form(null);
    $$('[data-usredit]').forEach((b) => { b.onclick = () => form(byId(b.dataset.usredit)); });
    $$('[data-unlock]').forEach((b) => { b.onclick = async () => {
      const r = await api('users.unlock', { id: Number(b.dataset.unlock) });
      toast(r.ok ? 'الحساب اتفتح' : r.error, !r.ok);
      renderUsersCard();
    }; });
    $$('[data-usrtog]').forEach((b) => { b.onclick = async () => {
      const u = byId(b.dataset.usrtog);
      const r = await api('users.save', { id: u.id, name: u.name, email: u.email, role: u.role, is_active: !u.is_active });
      toast(r.ok ? (u.is_active ? 'اتعطّل الحساب' : 'اتفعّل الحساب') : r.error, !r.ok); renderUsersCard();
    }; });
    $$('[data-usrpw]').forEach((b) => { b.onclick = () => {
      const u = byId(b.dataset.usrpw);
      openModal(`<div class="modal-head"><div><h3>كلمة سر جديدة</h3><p>${esc(u.email)}</p></div><button class="icon-btn" data-close>×</button></div>
        <label class="fld"><span>كلمة السر الجديدة (٨ حروف على الأقل)</span><input class="input" id="pwNew" type="password" dir="ltr" autocomplete="new-password"></label>
        <div class="pay-err" id="pwErr"></div><div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="pwSave">حفظ</button></div>`);
      $('#pwSave').onclick = async () => {
        const r = await api('users.resetPassword', { id: u.id, password: $('#pwNew').value });
        if (!r.ok) { $('#pwErr').textContent = r.error; return; }
        closeModal(); toast('اتغيرت كلمة السر');
      };
    }; });
  };

  /* A passphrase is typed into the app's own dialog, never into a browser prompt(), and it is never
     stored anywhere: it goes straight into the key derivation and is dropped. */
  const askPassphrase = (title, hint, withConfirm) => new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); };
    openModal(`<div class="modal-head"><div><h3>${esc(title)}</h3><p>${esc(hint)}</p></div><button class="icon-btn" data-close>×</button></div>
      <label class="fld"><span>كلمة السر (٨ حروف على الأقل)</span><input class="input" id="encPass" type="password" dir="ltr" autocomplete="new-password"></label>
      ${withConfirm ? '<label class="fld"><span>تأكيد كلمة السر</span><input class="input" id="encPass2" type="password" dir="ltr" autocomplete="new-password"></label>' : ''}
      <div class="pay-err" id="encErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="encGo">تأكيد</button></div>`);
    const layer = $('#modalLayer');
    layer.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => finish(null)));
    $('#encGo').onclick = () => {
      const p1 = $('#encPass').value;
      const p2 = withConfirm ? $('#encPass2').value : p1;
      if (String(p1).length < 8) { $('#encErr').textContent = 'كلمة السر لازم ٨ حروف على الأقل'; return; }
      if (p1 !== p2) { $('#encErr').textContent = 'كلمتين السر مش زي بعض'; return; }
      const v = p1;
      closeModal();
      finish(v);
    };
  });

  const renderBackupCard = async () => {
    const i = await window.webBackup.info();
    const autos = await window.webBackup.listAuto();
    const mb = (n) => (n / 1048576).toFixed(1);
    const when = (iso) => (iso ? ddate(iso) + ' ' + new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : 'لسه ما اتعملتش');
    const old = $('#setPad .backup-card'); if (old) old.remove();
    const card = document.createElement('div');
    card.className = 'set-card backup-card';
    card.style.gridColumn = '1 / -1';
    card.innerHTML = `<div class="panel-head"><h3>النسخ الاحتياطي والبيانات</h3></div><div class="panel-body">
      <p class="pane-hint" style="margin-top:0">كل بيانات المحل محفوظة على الجهاز ده فقط في المتصفح ده بس. لو مسحت بيانات المتصفح هتضيع. خد نسخة من وقت للتاني.</p>
      <p class="pane-hint">آخر نسخة يدوية: <b>${when(i.lastBackup)}</b><br>آخر نسخة تلقائية: <b>${when(i.lastAuto)}</b><br>التخزين الدائم: <b>${i.persisted ? 'مفعّل' : 'مش مفعّل (المتصفح ممكن يمسح البيانات لو المساحة قلت)'}</b>${i.usage != null ? `<br>المساحة المستخدمة: <b>${mb(i.usage)} ميجا</b>` : ''}</p>
      <div class="backup-actions"><button class="pay-btn" id="bkExport">تنزيل نسخة احتياطية</button>
      <label class="ghost-btn" style="cursor:pointer">استرجاع من ملف<input type="file" id="bkImport" accept=".sqlite,.db,application/x-sqlite3" hidden></label></div>
      <h4 class="ex-h">نسخة Excel لكل البيانات</h4>
      <p class="pane-hint" style="margin-top:0">ملف Excel واحد، فيه شيت لكل جدول (الأصناف، الفواتير وبنودها، العملاء، الموردين، المشتريات، المصروفات، الخزينة، الورديات، المرتجعات، التحصيل، حركة المخزون، سجل التدقيق والإعدادات) بعناوين عربي من اليمين للشمال. الأرقام أرقام والتواريخ تواريخ، فتقدر تجمع وترتب في Excel أو Google Sheets. مفيش فيه كلمات سر ولا أي حاجة تخص الدخول.</p>
      <div class="backup-actions"><button class="pay-btn" id="bkExportAll">تنزيل نسخة Excel</button></div>
      <h4 class="ex-h">نسخة JSON (تتنقل بين الأجهزة والمتصفحات)</h4>
      <p class="pane-hint" style="margin-top:0">ملف واحد فيه كل حاجة: المستخدمين، الأصناف، الفواتير، الإعدادات وكل الجداول، مكتوب بصيغة تقدر تفتحها وتقراها. النسخة اللي فوق ملف قاعدة بيانات، ودي نفس البيانات في ملف JSON. على الجهاز الجديد: افتح البرنامج، وروح لنفس الشاشة، واستورد الملف.</p>
      <div class="backup-actions"><button class="pay-btn" id="bkExportJson">تنزيل نسخة JSON</button>
      <label class="ghost-btn" style="cursor:pointer">استيراد من JSON<input type="file" id="bkImportJson" accept=".json,application/json" hidden></label></div>
      <h4 class="ex-h">نسخة مشفرة بكلمة سر</h4>
      <p class="pane-hint" style="margin-top:0">نفس البيانات بالظبط، بس مقفولة بكلمة سر بتختارها إنت (تشفير AES-GCM ومفتاح متولّد من كلمتك). لو الملف اتنسخ أو ضاع، محدش يقراه من غير الكلمة. لو نسيت الكلمة الملف مش هيتفتح — سجّلها في مكان آمن.</p>
      <div class="backup-actions"><button class="pay-btn" id="bkExportEnc">تنزيل نسخة مشفرة</button>
      <label class="ghost-btn" style="cursor:pointer">استيراد نسخة مشفرة<input type="file" id="bkImportEnc" accept=".enc,application/octet-stream" hidden></label></div>
      <h4 class="ex-h">النسخ التلقائي</h4>
      <p class="pane-hint" style="margin-top:0">البرنامج بيعمل نسخة تلقائية حول ما تفتح (لو عدى يوم تقريبًا على آخر واحدة) وبيحفظ برضه ٥ نسخ جوه المتصفح${i.canFolder ? '' : ' (اختيار المجلد شغال في Chrome وEdge على الكمبيوتر بس)'}. النسخ التلقائي بيشتغل والمتصفح مقفول بس.</p>
      <p class="pane-hint">المجلد: <b>${i.folder ? esc(i.folder) : 'لسه ما اتحددش'}</b>${i.needPerm ? ' — المتصفح محتاج إذنك تاني' : ''}</p>
      <div class="backup-actions"><button class="ghost-btn" id="bkFolder"${i.canFolder ? '' : ' disabled'}>اختيار مجلد للنسخ</button>${i.needPerm ? '<button class="pay-btn" id="bkAllow">السماح بالحفظ في المجلد</button>' : ''}<button class="ghost-btn" id="bkNow">نسخة تلقائية الآن</button></div>
      ${autos.length ? `<div class="receipt-lite" style="margin-top:10px">${autos.map((a) => `<div class="rl-row"><span>${when(a.at)} • ${a.reason === 'shift-close' ? 'قفل وردية' : a.reason === 'startup' ? 'بداية تشغيل' : 'يدوي'} • ${mb(a.size)} ميجا</span><button class="mini-btn" data-bkrestore="${esc(a.key)}">استرجاع</button></div>`).join('')}</div>` : ''}

      <h4 class="ex-h" style="margin-top:16px">Google Drive (نسخة احتياطية سحابية)</h4>
      <p class="pane-hint" style="margin-top:0">اربط حساب Google لرفع/استرجاع نسخة احتياطية من Google Drive (يدوي). لازم Google OAuth Client ID من Google Cloud، وتضيف رابط الموقع ضمن Authorized JavaScript origins.</p>
      <label class="fld"><span>Google OAuth Client ID</span><input class="input" id="gdClientId" dir="ltr" value="${esc(i.driveClientId || '')}" placeholder="xxxx.apps.googleusercontent.com"></label>
      <p class="pane-hint">الحساب المتصل: <b>${i.driveEmail ? esc(i.driveEmail) : 'غير متصل'}</b><br>آخر رفع إلى Drive: <b>${when(i.driveLast)}</b><br>آخر رفع تلقائي: <b>${when(i.driveLastAuto)}</b></p>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;margin:8px 0"><input type="checkbox" id="gdAuto" ${i.driveAuto ? 'checked' : ''}> رفع نسخة تلقائية إلى Google Drive (أفضل مجهود عند توفر الاتصال/الجلسة)</label>
      <div class="backup-actions">
        <button class="ghost-btn" id="gdSave">حفظ Client ID</button>
        <button class="ghost-btn" id="gdConnect">ربط Google Drive</button>
        <button class="pay-btn" id="gdUpload">رفع نسخة إلى Drive</button>
        <button class="ghost-btn" id="gdList">عرض نسخ Drive</button>
      </div>
      <div id="gdListWrap"></div>
    </div>`;
    $('#setPad .set-grid').appendChild(card);
    $('#bkExport').onclick = async () => { const r = await window.webBackup.export(); toast(r.ok ? 'النسخة اتنزلت' : 'مشكلة', !r.ok); renderBackupCard(); };
    $('#bkImport').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      if (!confirm('الاسترجاع هيستبدل كل بيانات الجهاز ده بالنسخة اللي اخترتها. نكمل؟')) { e.target.value = ''; return; }
      const r = await window.webBackup.import(f);
      if (r.ok) { toast('اتسترجعت النسخة.. هيعاد التشغيل'); setTimeout(() => location.reload(), 900); } else toast(r.error, true);
    };
    $('#bkExportAll').onclick = async () => {
      const btn = $('#bkExportAll'); btn.disabled = true; const label = btn.textContent; btn.textContent = 'جاري تجهيز الملف…';
      const r = await window.webBackup.exportAll();
      btn.disabled = false; btn.textContent = label;
      if (!r.ok) { toast(r.error || 'مشكلة في تجهيز الملف', true); return; }
      toast('اتنزل ملف Excel فيه ' + r.sheets.length + ' شيت و' + r.total + ' صف');
    };
    $('#bkExportJson').onclick = async () => {
      const btn = $('#bkExportJson'); btn.disabled = true; btn.textContent = 'جاري التحضير...';
      const r = await window.webBackup.exportJson();
      btn.disabled = false; btn.textContent = 'تنزيل نسخة JSON';
      if (!r.ok) { toast(r.error || 'مشكلة', true); return; }
      toast('اتنزلت نسخة JSON (' + mb(r.bytes) + ' ميجا)');
      renderBackupCard();
    };
    $('#bkImportJson').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      if (!confirm('استيراد ملف JSON هيستبدل كل بيانات الجهاز ده ببيانات الملف. نكمل؟')) { e.target.value = ''; return; }
      const r = await window.webBackup.importJson(f);
      e.target.value = '';
      if (!r.ok) { toast(r.error, true); return; }
      toast(r.warning ? 'اتستوردت البيانات. ' + r.warning : 'اتستوردت البيانات.. هيعاد التشغيل');
      setTimeout(() => location.reload(), r.warning ? 2500 : 900);
    };
    $('#bkExportEnc').onclick = async () => {
      const pass = await askPassphrase('كلمة سر النسخة المشفرة', 'اختار كلمة سر للنسخة دي. هتحتاجها عشان تستوردها تاني، ومفيش طريقة لاسترجاعها لو ضاعت.', true);
      if (!pass) return;
      const btn = $('#bkExportEnc'); btn.disabled = true; btn.textContent = 'جاري التشفير…';
      const r = await window.webBackup.exportEncrypted(pass);
      btn.disabled = false; btn.textContent = 'تنزيل نسخة مشفرة';
      if (!r.ok) { toast(r.error || 'مشكلة', true); return; }
      toast('اتنزلت نسخة مشفرة (' + mb(r.bytes) + ' ميجا)');
      renderBackupCard();
    };
    $('#bkImportEnc').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      const pass = await askPassphrase('كلمة سر النسخة المشفرة', 'اكتب نفس الكلمة اللي عملت بيها النسخة دي.', false);
      e.target.value = '';
      if (!pass) return;
      const r = await window.webBackup.importEncrypted(f, pass);
      if (!r.ok) { toast(r.error, true); return; }
      toast(r.warning ? 'اتستوردت البيانات. ' + r.warning : 'اتستوردت البيانات.. هيعاد التشغيل');
      setTimeout(() => location.reload(), r.warning ? 2500 : 900);
    };
    $('#bkFolder').onclick = async () => {
      const r = await window.webBackup.chooseFolder();
      toast(r.ok ? 'المجلد اتحدد: ' + r.name + (r.wrote ? ' واتكتبت أول نسخة فيه' : ' — النسخة محتاجة إذن الحفظ') : r.error, !r.ok);
      renderBackupCard();
    };
    if ($('#bkAllow')) $('#bkAllow').onclick = async () => { const r = await window.webBackup.allowFolder(); toast(r.ok ? 'تمام' : (r.error || 'مشكلة'), !r.ok); renderBackupCard(); };
    /* the toast has to say where the copy actually landed: an in-browser snapshot is not a file on
       the disk, and a folder that lost its permission writes nothing */
    $('#bkNow').onclick = async () => {
      const r = await window.__autoSnapshot('manual', true);
      const hasFolder = !!(r && r.folder);      /* a folder is chosen */
      const wrote = !!(r && r.written);         /* a file actually landed in it */
      let msg = 'اتعملت نسخة جوه المتصفح';
      let bad = false;
      if (wrote) msg += '، واتكتب ملف في المجلد';
      else if (hasFolder) {
        msg = 'اتعملت نسخة جوه المتصفح، بس ملف المجلد ما اتكتبش: المتصفح محتاج إذنك تاني — دوس "السماح بالحفظ في المجلد"';
        bad = true;
      } else msg += '، ومفيش مجلد متحدد فمفيش ملف على القرص';
      toast(msg, bad);
      renderBackupCard();
    };
    $$('[data-bkrestore]').forEach((b) => { b.onclick = async () => {
      if (!confirm('الاسترجاع هيستبدل بيانات الجهاز ده بالنسخة دي. نكمل؟')) return;
      const r = await window.webBackup.restoreAuto(b.dataset.bkrestore);
      if (r.ok) { toast('اتسترجعت النسخة.. هيعاد التشغيل'); setTimeout(() => location.reload(), 900); } else toast(r.error, true);
    }; });

    $('#gdSave').onclick = () => { window.webBackup.saveDriveClientId($('#gdClientId').value); window.webBackup.setDriveAuto($('#gdAuto').checked); toast('تم حفظ إعدادات Google Drive'); };
    $('#gdAuto').onchange = () => { window.webBackup.setDriveAuto($('#gdAuto').checked); toast($('#gdAuto').checked ? 'تم تفعيل الرفع التلقائي لـ Drive' : 'تم إيقاف الرفع التلقائي لـ Drive'); };
    $('#gdConnect').onclick = async () => { const r = await window.webBackup.driveConnect(true); toast(r.ok ? 'تم ربط Google Drive' : r.error, !r.ok); if (r.ok) renderBackupCard(); };
    $('#gdUpload').onclick = async () => {
      const btn = $('#gdUpload'); btn.disabled = true; btn.textContent = 'جاري الرفع...';
      const r = await window.webBackup.driveUpload();
      btn.disabled = false; btn.textContent = 'رفع نسخة إلى Drive';
      toast(r.ok ? 'تم رفع النسخة إلى Google Drive' : r.error, !r.ok);
      if (r.ok) renderBackupCard();
    };
    $('#gdList').onclick = async () => {
      const wrap = $('#gdListWrap'); wrap.innerHTML = '<div class="empty-note">جاري التحميل...</div>';
      const r = await window.webBackup.driveList();
      if (!r.ok) { wrap.innerHTML = '<div class="danger-box">'+esc(r.error)+'</div>'; return; }
      const files = r.files || [];
      wrap.innerHTML = files.length ? '<div class="receipt-lite" style="margin-top:10px">' + files.map((f) => '<div class="rl-row"><span>'+esc(f.name)+' • '+esc((f.createdTime||'').replace('T',' ').slice(0,16))+'</span><button class="mini-btn" data-gdrestore="'+esc(f.id)+'">استرجاع</button></div>').join('') + '</div>' : '<div class="empty-note">لا توجد نسخ على Drive</div>';
      $$('[data-gdrestore]', wrap).forEach((b) => { b.onclick = async () => {
        if (!confirm('الاسترجاع من Google Drive هيستبدل بيانات الجهاز ده. نكمل؟')) return;
        const rr = await window.webBackup.driveRestore(b.dataset.gdrestore);
        if (rr.ok) { toast('اتسترجعت النسخة.. هيعاد التشغيل'); setTimeout(() => location.reload(), 900); } else toast(rr.error, true);
      }; });
    };
  };

  const saveSettings = async () => {
    const patch = {
      max_discount_percent: $('#sPct').value, max_discount_amount_cents: Math.round(Number($('#sAmt').value || 0) * 100),
      stagnant_days: $('#sStagnant').value, allow_negative_stock: $('#sNeg').value,
      vat_enabled: $('#sVat').value, vat_percent: $('#sVatPct').value,
      store_name: $('#sName').value, store_phone: $('#sPhone').value, store_address: $('#sAddr').value,
      idle_logout_minutes: String(Math.max(0, Math.round(Number($('#sIdle') && $('#sIdle').value || 0)))),
      lockout_enabled: String(Number($('#sLockout') && $('#sLockout').value || 0) ? 1 : 0),
    };
    const r = await api('settings.update', { patch });
    if (r.ok) { state.settings = r.settings; toast('الإعدادات اتحفظت'); }
    else toast(r.error || 'مشكلة', true);
  };

  /* ---------- held invoices ---------- */
  const openHeld = async () => {
    state.held = await api('held.list');
    openModal(`<div class="modal-head"><div><h3>الفواتير المعلقة</h3><p>${state.held.length} فاتورة</p></div><button class="icon-btn" data-close>×</button></div>
      ${state.held.map((h) => `<div class="held-row"><div><b>${esc(h.label)}</b><span>${dtime(h.created_at)}</span></div>
        <div><button class="mini-btn" data-resume="${h.id}">استكمال</button> <button class="mini-btn" data-dropheld="${h.id}">حذف</button></div></div>`).join('') || '<div class="empty-note">مفيش فواتير معلقة</div>'}`);
  };

  const resumeHeld = async (id) => {
    const h = state.held.find((x) => x.id === Number(id));
    if (!h) return;
    const p = JSON.parse(h.payload);
    state.cart = (p.items || []).map((it) => {
      const prod = state.products.find((x) => x.id === it.product_id);
      return { ...it, name: prod ? prod.name : '', unit_name: prod ? prod.unit_name : '', stock_milli: prod ? prod.stock_milli : 0 };
    });
    state.priceLevel = 'retail';
    state.discount = p.discount_cents || 0;
    state.clientToken = null;
    closeModal();
    const dropped = await api('held.drop', { id });
    state.held = await api('held.list');
    setView('cashier');
    applyLevel(state.priceLevel);
    renderCart();
    /* one message, after the cart is back: if the held row could not be removed the cashier is told,
       because resuming it again would sell the same lines twice */
    toast(dropped.ok ? 'الفاتورة رجعت للسلة' : 'الفاتورة رجعت للسلة بس ما اتشالتش من المعلقة: ' + (dropped.error || ''), !dropped.ok);
  };

  const holdCurrent = async () => {
    if (!state.cart.length) return;
    const t = cartTotals();
    const label = 'فاتورة ' + new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) + ' — ' + money(t.total) + ' ج.م';
    const saved = await api('held.save', { label, items: state.cart, price_level: state.priceLevel, discount_cents: state.discount, customer_id: state.pay.customer_id });
    /* the cart is only emptied once the shop's held list really has it: clearing first and then
       failing would lose the lines the cashier just scanned, with a message saying they were kept */
    if (!saved.ok) { toast(saved.error || 'الفاتورة ما اتعُلقتش — السلة زي ما هي', true); return; }
    state.cart = []; state.discount = 0; state.clientToken = null;
    state.held = await api('held.list');
    renderCart();
    toast('الفاتورة اتعُلقت');
  };

  /* ---------- cancel invoice ---------- */
  const cancelPrompt = (id) => {
    openModal(`<div class="modal-head"><div><h3>إلغاء فاتورة</h3><p>الإلغاء بيرجع المخزون والخزينة ورصيد العميل</p></div><button class="icon-btn" data-close>×</button></div>
      <label class="fld"><span>سبب الإلغاء (مطلوب)</span><input class="input" id="cancelReason" placeholder="مثال: العميل رجع البضاعة"></label>
      <label class="fld"><span>كلمة سر مدير المحل (مطلوبة)</span><input class="input" id="cancelPin" type="password" dir="ltr" autocomplete="off" placeholder="كلمة سر المدير"></label>
      <div class="pay-err" id="cancelErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>رجوع</button><button class="pay-btn" id="doCancel">تأكيد الإلغاء</button></div>`);
    $('#doCancel').onclick = async () => {
      const r = await api('invoices.cancel', { id, reason: $('#cancelReason').value, approver_password: $('#cancelPin').value });
      if (!r.ok) { $('#cancelErr').textContent = r.error; return; }
      closeModal(); await reloadData(); renderInvoices(); toast('الفاتورة اتلغت');
    };
  };

  /* ---------- data ---------- */
  const reloadData = async () => {
    try {
      const [products, cats, units, customers, held, settings, suppliers] = await Promise.all([
        api('products.list', { status: 'active' }), api('categories.list'), api('units.list'),
        api('customers.list'), api('held.list'), api('settings.get'),
        state.user && state.user.role === 'admin' ? api('suppliers.list') : Promise.resolve([]),
      ]);
      const bad = [products,cats,units,customers,held,settings].find((x)=>x && x.ok===false && x.error);
      if (bad) toast(bad.error, true);
      state.products = Array.isArray(products) ? products : (products && Array.isArray(products.products) ? products.products : []);
      state.cats = Array.isArray(cats) ? cats : (cats && Array.isArray(cats.categories) ? cats.categories : []);
      state.units = Array.isArray(units) ? units : (units && Array.isArray(units.units) ? units.units : []);
      state.customers = Array.isArray(customers) ? customers : (customers && Array.isArray(customers.customers) ? customers.customers : []);
      state.held = Array.isArray(held) ? held : (held && Array.isArray(held.held) ? held.held : []);
      state.suppliers = Array.isArray(suppliers) ? suppliers : (suppliers && Array.isArray(suppliers.suppliers) ? suppliers.suppliers : []);
      if (settings && settings.settings) state.settings = settings.settings;
    } catch (e) {
      console.error('reloadData failed', e);
      toast('تعذر تحميل البيانات: ' + (e && e.message ? e.message : 'خطأ غير معروف'), true);
    }
    renderCats();
    renderGrid();
    renderCart();
  };


  /* ================= phase 2 screens ================= */
  const renderPurchases = async () => {
    const list = await api('purchases.list');
    const sups = state.suppliers.length ? state.suppliers : await api('suppliers.list');
    const total = list.reduce((t, p) => t + p.subtotal_cents, 0);
    const due = sups.reduce((t, s) => t + s.balance_cents, 0);
    $('#purPad').innerHTML = `
      <div class="mhead"><div><p>${list.length} فاتورة شراء — متوسط التكلفة المرجح بيتحدّث مع كل فاتورة</p></div>
        <div class="mhead-acts"><button class="ghost-btn" id="impPurchase">استيراد من Excel</button><button class="ghost-btn" id="newPurchase">+ فاتورة مشتريات</button></div></div>
      <div class="stat-row">
        <div class="stat"><div class="stat-label">إجمالي المشتريات</div><div class="stat-val">${money(total)} <small>ج.م</small></div><div class="stat-sub">كل الفواتير</div></div>
        <div class="stat"><div class="stat-label">مدفوع نقدًا</div><div class="stat-val">${money(list.reduce((t, p) => t + p.paid_cents, 0))} <small>ج.م</small></div><div class="stat-sub">خارج من الخزينة</div></div>
        <div class="stat"><div class="stat-label">آجل على الموردين</div><div class="stat-val">${money(due)} <small>ج.م</small></div><div class="stat-sub">إجمالي المستحقات</div></div>
        <div class="stat"><div class="stat-label">عدد الموردين</div><div class="stat-val">${sups.length}</div><div class="stat-sub">مسجلين</div></div>
      </div>
      <div class="panel">
        <div class="rtable-head" style="grid-template-columns:1fr 1.2fr 1.4fr 1fr 1fr 1fr 1fr"><span>الفاتورة</span><span>التاريخ</span><span>المورد</span><span>الإجمالي</span><span>مدفوع</span><span>آجل</span><span>إجراء</span></div>
        ${list.map((p) => `<div class="rtable-row" style="grid-template-columns:1fr 1.2fr 1.4fr 1fr 1fr 1fr 1fr">
          <span class="strong">${esc(p.number)}</span><span class="n">${dtime(p.created_at)}</span><span>${esc(p.supplier_name)}</span>
          <span class="n strong">${money(p.subtotal_cents)}</span><span class="n">${money(p.paid_cents)}</span><span class="n${p.credit_cents ? ' is-warn' : ''}">${money(p.credit_cents)}</span>
          <span><button class="mini-btn" data-preturn="${p.id}">مرتجع</button></span>
        </div>`).join('') || '<div class="empty-note">مفيش فواتير مشتريات</div>'}
      </div>`;
  };

  /* The invoice form keeps three things in one place: the lines already added, the row the
     cashier is filling in right now, and the supplier/payment choice. Re-rendering the modal
     (adding or deleting a line) must not drop any of them. */
  const purNewToken = () => 'pur-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const purCaptureForm = () => {
    const f = state._purForm || (state._purForm = { token: purNewToken() });
    if ($('#purSup')) f.supplier_id = Number($('#purSup').value);
    if ($('#purMethod')) f.pay_method = $('#purMethod').value;
    if ($('#purPaid')) f.paid = $('#purPaid').value;
    if (!f.token) f.token = purNewToken();
    return f;
  };
  /* The row currently typed into the form (product + qty + cost), not yet added to the lines. */
  const purPendingRow = () => {
    const sel = $('#purProd');
    if (!sel) return null;
    const p = state.products.find((x) => x.id === Number(sel.value));
    if (!p) return null;
    const qtyRaw = ($('#purQty') ? $('#purQty').value : '').trim();
    const costRaw = ($('#purCost') ? $('#purCost').value : '').trim();
    return { product: p, qtyRaw, costRaw, qty_milli: Math.round(Number(qtyRaw || 0) * 1000), unit_cost_cents: Math.round(Number(costRaw || 0) * 100) };
  };

  const purchaseForm = (lines, form) => {
    const L = lines || [];
    const f = form === null ? {} : (form || state._purForm || {});
    const supplierId = f.supplier_id != null ? Number(f.supplier_id) : (state.suppliers[0] ? state.suppliers[0].id : null);
    const method = f.pay_method || 'cash';
    const paid = f.paid == null ? '' : String(f.paid);
    const token = f.token || purNewToken();
    state._purForm = { supplier_id: supplierId, pay_method: method, paid, token };
    state._purLines = L;
    const total = L.reduce((t, l) => t + Math.round(l.unit_cost_cents * l.qty_milli / 1000), 0);
    openModal(`
      <div class="modal-head"><div><h3>فاتورة مشتريات</h3><p>${L.length} صنف · ${money(total)} ج.م</p></div><button class="icon-btn" data-close>×</button></div>
      <label class="fld"><span>المورد</span><select class="input" id="purSup">
        ${state.suppliers.filter((s)=>s.is_active!==0).map((s) => `<option value="${s.id}"${s.id === supplierId ? ' selected' : ''}>${esc(s.name)} — مستحق ${money(s.balance_cents)}</option>`).join('')}</select></label>
      <div class="fgrid">
        <label class="fld"><span>المنتج</span><select class="input" id="purProd">
          ${state.products.map((p) => `<option value="${p.id}">${esc(p.name)} (${esc(p.sku)})</option>`).join('')}</select></label>
        <label class="fld"><span>الكمية</span><input class="input" id="purQty" inputmode="decimal" placeholder="0"></label>
        <label class="fld"><span>سعر الشراء للوحدة</span><input class="input" id="purCost" inputmode="decimal" placeholder="0"></label>
        <label class="fld" style="justify-content:flex-end"><button class="ghost-btn" id="purAdd">إضافة صنف</button></label>
      </div>
      ${L.length ? `<div class="panel" style="margin:8px 0">${L.map((l, i) => `<div class="rtable-row" style="grid-template-columns:2fr 1fr 1fr .6fr"><span class="strong">${esc(l.name)}</span><span class="n">${qty(l.qty_milli)}</span><span class="n">${money(l.unit_cost_cents)}</span><span><button class="mini-btn" data-purdel="${i}">حذف</button></span></div>`).join('')}</div>` : ''}
      <div class="fgrid">
        <label class="fld"><span>طريقة الدفع</span><select class="input" id="purMethod">
          <option value="cash"${method === 'cash' ? ' selected' : ''}>نقدي بالكامل</option><option value="credit"${method === 'credit' ? ' selected' : ''}>آجل بالكامل</option><option value="partial"${method === 'partial' ? ' selected' : ''}>دفع جزئي</option></select></label>
        <label class="fld"><span>المدفوع الآن (للدفع الجزئي)</span><input class="input" id="purPaid" inputmode="decimal" placeholder="0" value="${esc(paid)}"></label>
      </div>
      <div class="pay-err" id="purErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="purSave">حفظ الفاتورة</button></div>`, 'modal-wide');
  };

  const renderSuppliers = async () => {
    const list = await api('suppliers.list');
    state.suppliers = list;
    const active = list.filter((s) => s.is_active !== 0);
    $('#supPad').innerHTML = `
      <div class="mhead"><div><p>${active.length} مورد — المستحقات بتتحدث بالمشتريات الآجلة والسداد والمرتجعات</p></div>
        <div class="mhead-acts"><button class="ghost-btn" id="newSupplier">+ مورد جديد</button></div></div>
      <div class="panel">
        <div class="rtable-head" style="grid-template-columns:1.6fr 1fr 1.2fr .8fr 1.4fr"><span>المورد</span><span>التليفون</span><span>العنوان</span><span>المستحق</span><span>إجراء</span></div>
        ${active.map((s) => `<div class="rtable-row" style="grid-template-columns:1.6fr 1fr 1.2fr .8fr 1.4fr">
          <span class="strong">${esc(s.name)}</span><span class="n">${esc(s.phone || '')}</span><span>${esc(s.address || '')}</span>
          <span class="n${s.balance_cents ? ' is-warn' : ''}">${money(s.balance_cents)}</span>
          <span style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="mini-btn" data-paysup="${s.id}">سداد</button>
            <button class="mini-btn" data-editsup="${s.id}">تعديل</button>
            <button class="mini-btn danger" data-delsup="${s.id}">حذف</button>
          </span></div>`).join('') || '<div class="empty-note">مفيش موردين</div>'}
      </div>`;
  };

  const openSaleReturnModal = async (prefillNumber) => {
    openModal(`<div class="modal-head"><div><h3>مرتجع مبيعات</h3><p>ابحث برقم الفاتورة الأصلية ونفّذ المرتجع من شاشة الكاشير</p></div><button class="icon-btn" data-close>×</button></div>
      <div class="fgrid" style="align-items:end">
        <label class="fld" style="grid-column:1/-1"><span>رقم الفاتورة / الباركود</span><input class="input" id="retInvNo" placeholder="مثال: INV-00001" value="${esc(prefillNumber||'')}"></label>
        <div class="fld" style="grid-column:1/-1"><button class="ghost-btn" id="retFind">بحث عن الفاتورة</button></div>
      </div>
      <div id="retInvMeta" class="pane-hint" style="margin:6px 0 8px"></div>
      <div id="retLines" class="stk-list"></div>
      <div class="fgrid" style="margin-top:10px">
        <label class="fld"><span>سبب المرتجع *</span>
          <select class="input" id="retReasonSel">
            <option value="">اختر السبب</option>
            <option value="المنتج غير مناسب">المنتج غير مناسب</option>
            <option value="المنتج به عيب">المنتج به عيب</option>
            <option value="تم شراء منتج بالخطأ">تم شراء منتج بالخطأ</option>
            <option value="المنتج غير مطابق للمواصفات">المنتج غير مطابق للمواصفات</option>
            <option value="أسباب أخرى">أسباب أخرى</option>
          </select></label>
        <label class="fld"><span>طريقة الاسترداد</span>
          <select class="input" id="retMethod">
            <option value="cash">نقدًا</option>
            <option value="credit">رصيد عميل</option>
            <option value="apply_new">تطبيق على فاتورة بيع جديدة</option>

          </select></label>
        <label class="fld" style="grid-column:1/-1"><span>تفاصيل إضافية (اختياري)</span><input class="input" id="retNote" placeholder="ملاحظة"></label>
        <label class="fld" style="grid-column:1/-1"><span>كلمة سر المدير (للحالات الاستثنائية فقط)</span><input class="input" id="retMgrPass" type="password" placeholder="اتركها فارغة إذا غير مطلوبة"></label>
      </div>
      <div class="sum-row" style="margin-top:8px"><span>إجمالي المرتجع</span><b id="retTotal">0.00 ج.م</b></div>
      <div class="pay-err" id="retErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="saveSaleReturnPos">حفظ المرتجع</button></div>`, 'modal-wide');

    let currentInv = null;
    const calc = () => {
      let total = 0;
      $('#modalLayer [data-retline]').forEach((el) => {
        const q = Math.round(Number(el.value || 0) * 1000);
        const price = Number(el.dataset.price || 0);
        total += Math.round(price * q / 1000);
      });
      const t = $('#retTotal'); if (t) t.textContent = money(total) + ' ج.م';
      return total;
    };
    const renderLines = (inv) => {
      currentInv = inv;
      $('#retInvMeta').innerHTML = inv ? `فاتورة <b>${esc(inv.number)}</b> — ${dtime(inv.created_at)} — العميل: <b>${esc(inv.customer_name || 'نقدي')}</b> — إجمالي ${money(inv.total_cents)} ج.م` : '';
      $('#retLines').innerHTML = (inv?.lines || []).map((l) => `
        <div class="stk-row" style="grid-template-columns:1.6fr .7fr .7fr .9fr 1fr;gap:8px;align-items:center">
          <span>${esc(l.name)}<div class="pane-hint" style="margin-top:2px">سعر الفاتورة: ${money(l.unit_price_cents)}</div></span>
          <b title="الكمية الأصلية">${qty(l.qty_milli)}</b>
          <b title="المرتجع سابقًا" style="color:var(--muted)">${qty(l.returned_milli||0)}</b>
          <input class="input" data-retline="${l.id}" data-price="${l.unit_price_cents}" data-remain="${l.remaining_milli||0}" inputmode="decimal" placeholder="0 / ${qty(l.remaining_milli||0)}">
          <select class="input" data-retcond="${l.id}">
            <option value="sellable">صالح لإعادة البيع</option>
            <option value="damaged">تالف</option>
            <option value="inspection">يحتاج إلى فحص</option>
          </select>
        </div>`).join('') || '<div class="empty-note">لا توجد أصناف قابلة للإرجاع</div>';
      $('#modalLayer [data-retline]').forEach((el) => el.addEventListener('input', calc));
      calc();
    };

    const load = async () => {
      const no = ($('#retInvNo').value || '').trim();
      if (!no) { $('#retErr').textContent = 'اكتب رقم الفاتورة'; return; }
      $('#retErr').textContent = '...';
      // try by number
      const byNum = await api('invoices.list', { q: no });
      const match = (byNum || []).find((x) => String(x.number).toLowerCase() === no.toLowerCase()) || (byNum && byNum.length === 1 ? byNum[0] : null);
      if (!match) { $('#retErr').textContent = 'لم يتم العثور على فاتورة بهذا الرقم'; renderLines(null); return; }
      const ctx = await api('returns.sale.context', { invoice_id: match.id });
      if (!ctx.ok) { $('#retErr').textContent = ctx.error; renderLines(null); return; }
      $('#retErr').textContent = '';
      renderLines(ctx.invoice);
    };

    $('#retFind').onclick = load;
    $('#retInvNo').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); load(); } });
    if (prefillNumber) await load();

    $('#saveSaleReturnPos').onclick = async () => {
      const btn = $('#saveSaleReturnPos'); if (btn.dataset.busy) return;
      if (!currentInv) { $('#retErr').textContent = 'ابحث عن الفاتورة الأصلية أولاً'; return; }
      const reasonSel = $('#retReasonSel').value;
      const note = ($('#retNote').value || '').trim();
      const reason = reasonSel === 'أسباب أخرى' ? (note || 'أسباب أخرى') : (reasonSel + (note ? (' - ' + note) : ''));
      if (!reasonSel) { $('#retErr').textContent = 'سبب المرتجع مطلوب'; return; }
      const lines = $('#modalLayer [data-retline]').map((el) => {
        const id = Number(el.dataset.retline);
        const cond = ($('#modalLayer [data-retcond="' + id + '"]') || {}).value || 'sellable';
        return { invoice_line_id: id, qty_milli: Math.round(Number(el.value || 0) * 1000), condition: cond, restock: cond === 'sellable' };
      }).filter((l) => l.qty_milli > 0);
      if (!lines.length) { $('#retErr').textContent = 'أدخل كمية مرتجع لصنف واحد على الأقل'; return; }
      // client-side remaining check
      for (const el of $('#modalLayer [data-retline]')) {
        const q = Math.round(Number(el.value || 0) * 1000);
        const rem = Number(el.dataset.remain || 0);
        if (q > rem) { $('#retErr').textContent = 'كمية المرتجع أكبر من الكمية المتاحة للإرجاع'; return; }
      }
      const method = $('#retMethod').value;
      if ((method === 'credit' || method === 'apply_new') && !currentInv.customer_id) { $('#retErr').textContent = 'هذا النوع من الاسترداد يحتاج عميل مرتبط بالفاتورة'; return; }
      const total = calc();
      const summary = 'تأكيد مرتجع المبيعات؟\nالفاتورة: ' + currentInv.number + '\nعدد الأصناف: ' + lines.length + '\nالإجمالي: ' + money(total) + ' ج.م\nطريقة الاسترداد: ' + ({cash:'نقدًا',credit:'رصيد عميل',apply_new:'تطبيق على فاتورة جديدة',pending:'تسوية معلقة (غير متاحة)'}[method]||method);
      if (!confirm(summary)) return;
      btn.dataset.busy = '1'; btn.disabled = true;
      const manager_password = ($('#retMgrPass') && $('#retMgrPass').value) || '';
      const r = await api('returns.sale.create', { invoice_id: currentInv.id, lines, refund_method: method, reason, manager_password });
      if (!r.ok) { delete btn.dataset.busy; btn.disabled = false; $('#retErr').textContent = r.error; return; }
      closeModal(); await reloadData(); if (state.view === 'returns') renderReturns(); toast('تم تسجيل مرتجع المبيعات ' + (r.number || ''));
    };
  };

  /* ---------- purchase invoice import from a spreadsheet (FR-006) ---------- */
  /* The file is read here and parsed by the process that owns the database, so nothing needs the
     network. The preview is built from the parse result; nothing is written until حفظ. */
  const readFileBase64 = (file) => new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => { const s = String(fr.result || ''); resolve(s.slice(s.indexOf(',') + 1)); };
    fr.onerror = () => reject(new Error('الملف مش مقروء'));
    fr.readAsDataURL(file);
  });

  const purchaseImport = async () => {
    const tpl = await api('purchases.template');
    openModal(`<div class="modal-head"><div><h3>استيراد فاتورة مشتريات من Excel</h3><p>الأعمدة: ${XLSX_COLUMNS.map((c) => esc(c)).join(' · ')}</p></div><button class="icon-btn" data-close>×</button></div>
      <div class="imp-tpl"><span>النموذج:</span> <code dir="ltr">${esc(tpl.path || tpl.name || '')}</code>
        <button class="mini-btn" id="impTplOpen">افتح مجلد النموذج</button></div>
      <label class="fld"><span>ملف الفاتورة (.xlsx)</span><input class="input" type="file" id="impFile" accept=".xlsx,.xls"></label>
      <label class="fld"><span>المورد</span><select class="input" id="impSup">
        ${state.suppliers.filter((s) => s.is_active).map((s) => `<option value="${s.id}">${esc(s.name)} — مستحق ${money(s.balance_cents)}</option>`).join('')}</select></label>
      <div class="fgrid">
        <label class="fld"><span>طريقة الدفع</span><select class="input" id="impMethod">
          <option value="cash">نقدي بالكامل</option><option value="credit">آجل بالكامل</option><option value="partial">دفع جزئي</option></select></label>
        <label class="fld"><span>المدفوع الآن (للدفع الجزئي)</span><input class="input" id="impPaid" inputmode="decimal" placeholder="0"></label>
      </div>
      <div id="impPreview"></div>
      <div class="pay-err" id="impErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="impSave" disabled>حفظ الفاتورة</button></div>`, 'modal-wide');
    state._imp = { parsed: null, token: 'pur-imp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) };
    $('#impTplOpen').onclick = () => { if (window.api && window.api.openDataFolder) window.api.openDataFolder(); else toast('النموذج في المسار المكتوب فوق'); };
    $('#impFile').onchange = async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      $('#impErr').textContent = '';
      $('#impPreview').innerHTML = '<p class="pane-hint">بيتقرأ الملف…</p>';
      $('#impSave').disabled = true;
      try {
        const base64 = await readFileBase64(file);
        const r = await api('purchases.parseFile', { base64 });
        if (!r.ok) { state._imp.parsed = null; $('#impPreview').innerHTML = ''; $('#impErr').textContent = r.error; return; }
        state._imp.parsed = r;
        renderImportPreview(r);
      } catch (err) {
        $('#impPreview').innerHTML = '';
        $('#impErr').textContent = err.message || 'الملف مش مقروء';
      }
    };
    $('#impSave').onclick = async () => {
      const btn = $('#impSave');
      const parsed = state._imp && state._imp.parsed;
      if (!parsed || !parsed.valid.length || btn.dataset.busy) return;
      const method = $('#impMethod').value;
      const paidRaw = $('#impPaid').value.trim();
      if (method === 'partial' && paidRaw === '') { $('#impErr').textContent = 'اكتب المبلغ المدفوع'; return; }
      btn.dataset.busy = '1'; btn.disabled = true;
      const r = await api('purchases.create', {
        supplier_id: Number($('#impSup').value),
        items: parsed.valid.map((v) => ({ product_id: v.product_id, qty_milli: v.qty_milli, unit_cost_cents: v.unit_cost_cents })),
        pay_method: method,
        paid_cents: Math.round(Number(paidRaw || 0) * 100),
        client_token: state._imp.token,
      });
      if (!r.ok) { delete btn.dataset.busy; btn.disabled = false; $('#impErr').textContent = r.error; return; }
      state._imp = null;
      closeModal(); await reloadData(); renderPurchases();
      toast('فاتورة المشتريات ' + r.purchase.number + ' اتسجلت من Excel');
    };
  };

  const renderImportPreview = (r) => {
    const rows = r.valid.map((v) => `<div class="rtable-row" style="grid-template-columns:1.6fr .7fr .8fr .8fr"><span class="strong">${esc(v.name)}</span><span class="n">${v.qty}</span><span class="n">${money(v.unit_cost_cents)}</span><span class="n strong">${money(v.line_total_cents)}</span></div>`).join('');
    const bad = r.rejected.length
      ? `<div class="imp-rej"><h4>صفوف مرفوضة (${r.rejected.length})</h4>${r.rejected.map((b) => `<div class="imp-rej-row"><b>صف ${b.row}</b><span>${esc(b.reason)}</span></div>`).join('')}</div>`
      : '';
    $('#impPreview').innerHTML = `
      <div class="imp-sum"><span class="ok">${r.valid_count} صف سليم</span><span class="${r.rejected_count ? 'bad' : ''}">${r.rejected_count} صف مرفوض</span><span class="tot">إجمالي الفاتورة ${money(r.total_cents)} ج.م</span></div>
      ${r.valid.length ? `<div class="panel"><div class="rtable-head" style="grid-template-columns:1.6fr .7fr .8fr .8fr"><span>الصنف</span><span>الكمية</span><span>سعر الشراء</span><span>الإجمالي</span></div>${rows}</div>` : '<p class="pane-hint">مفيش صفوف سليمة في الملف.</p>'}
      ${bad}`;
    $('#impSave').disabled = !r.valid.length;
  };

  const renderReturns = async () => {
    const [sales, purchases] = await Promise.all([api('returns.sale.list'), api('purchases.returns')]);
    $('#retPad').innerHTML = `
      <div class="mhead"><div><p>المرتجع بيفتح حركة مستقلة، والفاتورة الأصلية بتفضل زي ما هي</p></div>
        <div class="mhead-acts"><button class="ghost-btn" id="newExchange">+ استبدال</button><button class="ghost-btn" id="newSaleReturn">+ مرتجع بيع</button></div></div>
      <div class="panel"><div class="panel-head"><h3>مرتجعات البيع</h3><span class="panel-note">${sales.length}</span></div>
        <div class="rtable-head" style="grid-template-columns:1fr 1fr 1.4fr 1fr 1fr 1.6fr"><span>المرتجع</span><span>الفاتورة</span><span>العميل</span><span>القيمة</span><span>الرد</span><span>السبب</span></div>
        ${sales.map((r) => `<div class="rtable-row" style="grid-template-columns:1fr 1fr 1.4fr 1fr 1fr 1.6fr">
          <span class="strong">${esc(r.number)}</span><span class="n">${esc(r.invoice_number)}</span><span>${esc(r.customer_name || 'بيع نقدي')}</span>
          <span class="n strong">${money(r.total_cents)}</span><span>${r.refund_method === 'cash' ? 'كاش' : r.refund_method === 'card' ? 'كارت' : 'رصيد'}</span>
          <span style="color:var(--muted)">${esc(r.reason)}</span></div>`).join('') || '<div class="empty-note">مفيش مرتجعات بيع</div>'}
      </div>
      <div class="panel"><div class="panel-head"><h3>مرتجعات المشتريات</h3><span class="panel-note">${purchases.length}</span></div>
        <div class="rtable-head" style="grid-template-columns:1fr 1fr 1.4fr 1.4fr 1fr 1fr"><span>المرتجع</span><span>الفاتورة</span><span>المورد</span><span>المنتج</span><span>الكمية</span><span>القيمة</span></div>
        ${purchases.map((r) => `<div class="rtable-row" style="grid-template-columns:1fr 1fr 1.4fr 1.4fr 1fr 1fr">
          <span class="strong">${esc(r.number)}</span><span class="n">${esc(r.purchase_number)}</span><span>${esc(r.supplier_name)}</span>
          <span>${esc(r.product_name)}</span><span class="n">${qty(r.qty_milli)}</span><span class="n">${money(r.total_cents)}</span></div>`).join('') || '<div class="empty-note">مفيش مرتجعات مشتريات</div>'}
      </div>`;
  };

  const renderStocktaking = async () => {
    const list = await api('stocktakes.list');
    $('#stkPad').innerHTML = `
      <div class="mhead"><div><p>${list.length} جرد معتمد — الفرق بيتسجل بحركة مخزون وسبب واعتماد مدير</p></div>
        <div class="mhead-acts"><button class="ghost-btn" id="newStocktake">+ جرد جديد</button></div></div>
      <div class="panel">
        <div class="rtable-head" style="grid-template-columns:1fr 1.2fr 1fr .8fr 1fr 2fr"><span>الجرد</span><span>التاريخ</span><span>الاعتماد</span><span>أصناف</span><span>إجمالي الفرق</span><span>السبب</span></div>
        ${list.map((s) => `<div class="rtable-row" style="grid-template-columns:1fr 1.2fr 1fr .8fr 1fr 2fr">
          <span class="strong">${esc(s.number)}</span><span class="n">${dtime(s.created_at)}</span><span>${esc(s.approver_name || '—')}</span>
          <span class="n">${s.lines}</span><span class="n">${qty(s.diff_total)}</span><span style="color:var(--muted)">${esc(s.reason || '')}</span></div>`).join('') || '<div class="empty-note">مفيش جرد مسجل</div>'}
      </div>`;
  };

  const stocktakeForm = () => {
    openModal(`<div class="modal-head"><div><h3>جرد جديد</h3><p>اكتب الكمية الفعلية للأصناف اللي عدّيتها</p></div><button class="icon-btn" data-close>×</button></div>
      <div class="stk-list">${state.products.map((p) => `<div class="stk-row"><span>${esc(p.name)}</span><b>${qty(p.stock_milli)}</b>
        <input class="input" data-stk="${p.id}" inputmode="decimal" placeholder="الفعلي"></div>`).join('')}</div>
      <label class="fld" style="margin-top:10px"><span>سبب التسوية (مطلوب)</span><input class="input" id="stkReason" placeholder="مثال: جرد شهري"></label>
      <label class="fld"><span>كلمة سر مدير المحل للاعتماد</span><input class="input" id="stkPin" type="password" dir="ltr" autocomplete="off" placeholder="كلمة سر المدير"></label>
      <div class="pay-err" id="stkErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="stkSave">اعتماد الجرد</button></div>`, 'modal-wide');
  };

  /* ================= phase 3: shifts, cashbox, expenses, reports, audit ================= */
  const fmt = (c) => money(c || 0);
  const csvCell = (v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';

  /* ---------- shifts ---------- */
  /* The opening float is the first number the whole shift is reconciled against, so it is asked for in
     its own dialog, prefilled with what was actually counted at the end of the last shift. */
  const openShiftDialog = (cur) => {
    const last = cur && cur.counted != null ? Number(cur.counted) / 100 : null;
    const prefill = last != null ? last.toFixed(2) : '';
    openModal(`<div class="modal-head"><div><h3>فتح وردية</h3><p>اكتب النقدية اللي في الدرج دلوقتي</p></div><button class="icon-btn" data-close>×</button></div>
      <label class="fld"><span>الرصيد الافتتاحي (ج.م)</span><input class="input" id="soAmount" inputmode="decimal" dir="ltr" value="${prefill}" placeholder="0.00"></label>
      <p class="pane-hint">${last != null ? 'الحقل جاي بالرقم اللي عدّيته آخر وردية (' + money(Math.round(last * 100)) + ' ج.م). عدّله لو الدرج فيه رقم تاني.' : 'مفيش وردية اتقفلت قبل كده، فاكتب الرقم اللي في الدرج.'}</p>
      <div class="pay-err" id="soErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="soConfirm">فتح الوردية</button></div>`);
    $('#soConfirm').onclick = async () => {
      const raw = ($('#soAmount').value || '').trim();
      if (raw === '') { $('#soErr').textContent = 'اكتب المبلغ اللي في الدرج (اكتب 0 لو الدرج فاضي)'; return; }
      const cents = Math.round(Number(raw) * 100);
      if (!Number.isFinite(cents) || cents < 0) { $('#soErr').textContent = 'المبلغ مش صح'; return; }
      const btn = $('#soConfirm'); btn.disabled = true; btn.textContent = 'جاري الفتح…';
      const r = await api('shifts.open', { opening_cash_cents: cents });
      if (!r.ok) { $('#soErr').textContent = r.error || 'مشكلة'; btn.disabled = false; btn.textContent = 'فتح الوردية'; return; }
      closeModal();
      toast('الوردية اتفتحت برصيد افتتاحي ' + money(cents) + ' ج.م');
      renderShifts();
    };
  };
  const openShiftFixDialog = (sh) => {
    openModal(`<div class="modal-head"><div><h3>تصحيح الرصيد الافتتاحي</h3><p>وردية #${sh.id}</p></div><button class="icon-btn" data-close>×</button></div>
      <label class="fld"><span>الرصيد الافتتاحي الصح (ج.م)</span><input class="input" id="sfAmount" inputmode="decimal" dir="ltr" value="${(Number(sh.opening_cash_cents || 0) / 100).toFixed(2)}"></label>
      <label class="fld"><span>السبب</span><input class="input" id="sfReason" placeholder="مثال: الوردية اتفتحت على صفر بالغلط"></label>
      <p class="pane-hint">التصحيح بيتسجل في سجل التدقيق بالرقم القديم والجديد، وبيغيّر "المتوقع في الدرج" على طول. شغال والوردية مفتوحة بس.</p>
      <div class="pay-err" id="sfErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="sfConfirm">حفظ التصحيح</button></div>`);
    $('#sfConfirm').onclick = async () => {
      const raw = ($('#sfAmount').value || '').trim();
      if (raw === '') { $('#sfErr').textContent = 'اكتب الرصيد الصح'; return; }
      const r = await api('shifts.setOpening', { id: sh.id, opening_cash_cents: Math.round(Number(raw) * 100), reason: $('#sfReason').value });
      if (!r.ok) { $('#sfErr').textContent = r.error || 'مشكلة'; return; }
      closeModal();
      toast('الرصيد الافتتاحي اتصحح');
      renderShifts();
    };
  };
  const renderShifts = async () => {
    const cur = await api('shifts.current');
    const isAdmin = state.user.role === 'admin';
    const all = isAdmin ? await api('shifts.list', {}) : { shifts: [] };
    const sh = cur.shift;
    let head;
    if (!sh) {
      head = `<div class="panel" style="padding:16px">
        <h3 style="margin:0 0 4px">مفيش وردية مفتوحة</h3>
        <p class="pane-hint" style="margin:0 0 12px">افتح وردية واكتب الرصيد الافتتاحي اللي في الدرج. أي بيع أو تحصيل أو مصروف بعد كده بيتسجل عليها.</p>
        <button class="pay-btn" id="shiftOpenBtn" style="margin-top:10px">فتح الوردية</button>
      </div>`;
    } else {
      const diff = 0;
      head = `<div class="panel" style="padding:16px">
        <div class="mhead"><div><h3 style="margin:0">وردية مفتوحة #${sh.id}</h3>
          <p class="pane-hint" style="margin:2px 0 0">بدأت ${dtime(sh.opened_at)} — ${esc(sh.user_name || state.user.name)}</p></div></div>
        <div class="kpi-row" style="margin:14px 0">
          <div class="kpi"><span>الرصيد الافتتاحي</span><b>${fmt(sh.opening_cash_cents)} ج.م</b></div>
          <div class="kpi"><span>مبيعات الوردية</span><b>${fmt(sh.sales_total)} ج.م</b><small>${sh.sales_count} فاتورة</small></div>
          <div class="kpi"><span>داخل نقدي</span><b>${fmt(sh.cash_in)} ج.م</b></div>
          <div class="kpi"><span>خارج نقدي</span><b>${fmt(sh.cash_out)} ج.م</b></div>
          <div class="kpi"><span>المتوقع في الدرج</span><b>${fmt(sh.expected_cash_cents)} ج.م</b></div>
        </div>
        <label class="fld" style="max-width:260px"><span>النقدية الفعلية اللي عدّيتها (ج.م)</span>
          <input class="input" id="shiftCounted" inputmode="decimal" dir="ltr" placeholder="0.00"></label>
        <label class="fld" style="max-width:420px"><span>سبب الفرق (لو فيه فرق)</span>
          <input class="input" id="shiftReason" placeholder="مثال: نقص ٥٠ جنيه في الدرج"></label>
        <button class="pay-btn" id="shiftCloseBtn" style="margin-top:10px">إغلاق الوردية وتقريرها</button>
        ${isAdmin ? `<button class="ghost-btn" id="shiftFixBtn" style="margin-top:10px">تصحيح الرصيد الافتتاحي</button>` : ''}
        <div class="pay-err" id="shiftErr"></div>
      </div>`;
    }
    const rows = (all.shifts || []).map((s) => `<div class="rtable-row" style="grid-template-columns:.6fr 1.1fr 1.2fr 1.2fr 1fr 1fr 1fr .8fr">
      <span class="strong">#${s.id}</span><span>${esc(s.user_name || '')}</span><span class="n">${dtime(s.opened_at)}</span>
      <span class="n">${s.closed_at ? dtime(s.closed_at) : '—'}</span>
      <span class="n">${fmt(s.opening_cash_cents)}</span>
      <span class="n">${s.expected_cash_cents === null ? '—' : fmt(s.expected_cash_cents)}</span>
      <span class="n">${s.counted_cash_cents === null ? '—' : fmt(s.counted_cash_cents)}</span>
      <span><span class="pill ${s.status === 'open' ? 'pill-on' : 'pill-off'}">${s.status === 'open' ? 'مفتوحة' : (s.difference_cents ? (s.difference_cents < 0 ? 'عجز' : 'زيادة') : 'مقفولة')}</span></span>
    </div>`).join('');
    $('#shiftPad').innerHTML = head + (isAdmin ? `<div class="panel" style="margin-top:14px">
      <div class="mhead"><div><h3 style="margin:0">كل الورديات</h3><p class="pane-hint">${(all.shifts || []).length} وردية</p></div></div>
      <div class="rtable-head" style="grid-template-columns:.6fr 1.1fr 1.2fr 1.2fr 1fr 1fr 1fr .8fr"><span>#</span><span>المستخدم</span><span>الفتح</span><span>الإغلاق</span><span>افتتاحي</span><span>متوقع</span><span>فعلي</span><span>الحالة</span></div>
      ${rows || '<div class="empty-note">مفيش ورديات</div>'}</div>` : '');
    const ob = $('#shiftOpenBtn');
    if (ob) ob.onclick = () => openShiftDialog(cur);
    const fix = $('#shiftFixBtn');
    if (fix) fix.onclick = () => openShiftFixDialog(sh);
    const cb = $('#shiftCloseBtn');
    if (cb) cb.onclick = async () => {
      const raw = $('#shiftCounted').value;
      if (raw === '') { $('#shiftErr').textContent = 'اكتب النقدية الفعلية'; return; }
      const cents = Math.round(Number(raw) * 100);
      const r = await api('shifts.close', { counted_cash_cents: cents, reason: $('#shiftReason').value });
      if (!r.ok) { $('#shiftErr').textContent = r.error; return; }
      shiftReportModal(r); renderShifts();
    };
  };

  const shiftReportModal = (rep) => {
    const s = rep.shift;
    const diff = s.difference === null || s.difference === undefined ? null : s.difference;
    openModal(`<div class="modal-head"><div><h3>تقرير الوردية #${s.id}</h3><p>${esc(s.user_name || '')} — ${dtime(s.opened_at)}</p></div><button class="icon-btn" data-close>×</button></div>
      <div id="shiftPrintDoc">
      <div class="kpi-row">
        <div class="kpi"><span>افتتاحي</span><b>${fmt(s.opening_cash_cents)}</b></div>
        <div class="kpi"><span>داخل</span><b>${fmt(s.cash_in)}</b></div>
        <div class="kpi"><span>خارج</span><b>${fmt(s.cash_out)}</b></div>
        <div class="kpi"><span>المتوقع</span><b>${fmt(s.expected_cash_cents)}</b></div>
        <div class="kpi"><span>الفعلي</span><b>${fmt(s.counted_cash_cents)}</b></div>
        <div class="kpi"><span>الفرق</span><b style="color:${diff === 0 ? 'var(--accent)' : 'var(--danger)'}">${diff === null ? '—' : fmt(diff)}</b></div>
      </div>
      ${s.difference_reason ? `<p class="pane-hint">سبب الفرق: ${esc(s.difference_reason)}</p>` : ''}
      <div class="panel" style="margin-top:10px">
        <div class="rtable-head" style="grid-template-columns:.8fr 1.4fr 1fr 1fr"><span>النوع</span><span>البيان</span><span>الطريقة</span><span>المبلغ</span></div>
        ${(rep.moves || []).map((m) => `<div class="rtable-row" style="grid-template-columns:.8fr 1.4fr 1fr 1fr"><span>${esc(KIND_LABEL[m.kind] || m.kind)}</span><span>${esc(m.note || '')}</span><span>${esc(m.method)}</span><span class="n">${fmt(m.amount_cents)}</span></div>`).join('') || '<div class="empty-note">مفيش حركات</div>'}
      </div>
      </div>
      <div class="modal-actions"><button class="ghost-btn" data-close>إغلاق</button><button class="pay-btn" id="printModalBtn">طباعة</button></div>`);
    const pb=$('#printModalBtn'); if(pb) pb.onclick=()=>{ printRegionRaster('#shiftPrintDoc'); };
  };

  const KIND_LABEL = { sale: 'بيع', collection: 'تحصيل', expense: 'مصروف', withdrawal: 'سحب', deposit: 'إيداع', opening: 'افتتاحي', purchase_payment: 'سداد مورد', refund: 'مرتجع' };

  /* ---------- cashbox ---------- */
  const renderCashbox = async () => {
    const s = (await api('cashbox.summary', {})).summary;
    const mv = await api('cashbox.movements', {});
    $('#cashPad').innerHTML = `
      <div class="kpi-row">
        <div class="kpi"><span>رصيد افتتاحي</span><b>${fmt(s.opening_balance_cents)} ج.م</b></div>
        <div class="kpi"><span>المقبوضات</span><b>${fmt(s.receipts_cents)} ج.م</b><small>كاش ${fmt(s.sales_cash_cents)}${s.sales_card_cents ? ' · كارت (قديم) ' + fmt(s.sales_card_cents) : ''}</small></div>
        <div class="kpi"><span>المدفوعات</span><b>${fmt(s.payments_cents)} ج.م</b><small>مصروفات ${fmt(s.expenses_cents)} · سحب ${fmt(s.withdrawals_cents)}</small></div>
        <div class="kpi"><span>الرصيد المتوقع</span><b>${fmt(s.expected_cents)} ج.م</b></div>
        <div class="kpi"><span>الرصيد الفعلي</span><b>${s.actual_cents === null ? '—' : fmt(s.actual_cents)} ج.م</b><small>${s.actual_cents === null ? 'من آخر وردية مقفولة' : 'وردية مفتوحة — متوقع'}</small></div>
        <div class="kpi"><span>العجز / الزيادة</span><b style="color:${s.difference_cents ? 'var(--danger)' : 'var(--accent)'}">${s.difference_cents === null ? '—' : fmt(s.difference_cents)}</b></div>
      </div>
      <div class="mhead" style="margin-top:14px"><div><h3 style="margin:0">حركات الخزينة</h3><p class="pane-hint">${mv.movements.length} حركة — الأحدث الأول</p></div>
        <div class="mhead-acts"><button class="ghost-btn" id="cbWithdraw">سحب نقدي</button><button class="pay-btn" id="cbDeposit" style="padding:8px 14px">إيداع نقدي</button></div></div>
      <div class="panel">
        <div class="rtable-head" style="grid-template-columns:.7fr 1.6fr 1.2fr .9fr 1fr 1fr"><span>النوع</span><span>البيان</span><span>المستخدم</span><span>الطريقة</span><span>المبلغ</span><span>الوقت</span></div>
        ${mv.movements.map((m) => `<div class="rtable-row" style="grid-template-columns:.7fr 1.6fr 1.2fr .9fr 1fr 1fr">
          <span>${esc(KIND_LABEL[m.kind] || m.kind)}</span><span>${esc(m.note || '')}</span><span>${esc(m.user_name || '')}</span>
          <span>${esc(m.method)}</span><span class="n ${m.amount_cents < 0 ? 'neg' : ''}">${fmt(m.amount_cents)}</span><span class="n">${dtime(m.created_at)}</span></div>`).join('') || '<div class="empty-note">مفيش حركات</div>'}
      </div>`;
    $('#cbWithdraw').onclick = () => cashModal('withdrawal');
    $('#cbDeposit').onclick = () => cashModal('deposit');
  };

  const cashModal = (kind) => {
    const isW = kind === 'withdrawal';
    openModal(`<div class="modal-head"><div><h3>${isW ? 'سحب نقدي من الخزينة' : 'إيداع نقدي في الخزينة'}</h3><p>${isW ? 'السحب بيتسجل كمصروف من الخزينة مع سببه' : 'الإيداع مش إيراد — بيتسجل كرأس مال أو تحويل'}</p></div><button class="icon-btn" data-close>×</button></div>
      <label class="fld"><span>المبلغ (ج.م)</span><input class="input" id="cashAmt" inputmode="decimal" dir="ltr" placeholder="0.00"></label>
      <label class="fld"><span>${isW ? 'سبب السحب (مطلوب)' : 'ملاحظة'}</span><input class="input" id="cashNote" placeholder="${isW ? 'مثال: مصاريف نقل بضاعة' : 'مثال: رأس مال إضافي'}"></label>
      <div class="pay-err" id="cashErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>رجوع</button><button class="pay-btn" id="cashSave">تأكيد</button></div>`);
    $('#cashSave').onclick = async () => {
      const r = await api(isW ? 'cashbox.withdraw' : 'cashbox.deposit', {
        amount_cents: Math.round(Number($('#cashAmt').value || 0) * 100), note: $('#cashNote').value });
      if (!r.ok) { $('#cashErr').textContent = r.error; return; }
      closeModal(); renderCashbox(); toast(isW ? 'السحب اتسجل' : 'الإيداع اتسجل');
    };
  };

  /* ---------- expenses ---------- */
  const renderExpenses = async () => {
    const cats = (await api('expense_categories.list')).categories;
    const list = await api('expenses.list', {});
    $('#expPad').innerHTML = `
      <div class="mhead"><div><h3 style="margin:0">المصروفات</h3><p class="pane-hint">${list.expenses.length} مصروف — إجمالي ${fmt(list.total_cents)} ج.م</p></div>
        <div class="mhead-acts"><button class="ghost-btn" id="expCats">تصنيفات المصروفات</button><button class="pay-btn" id="expNew" style="padding:8px 14px">مصروف جديد</button></div></div>
      <div class="panel">
        <div class="rtable-head" style="grid-template-columns:.7fr 1fr .9fr 1.5fr 1fr 1fr .7fr"><span>#</span><span>التصنيف</span><span>المبلغ</span><span>ملاحظة</span><span>الطريقة</span><span>التاريخ</span><span>إجراء</span></div>
        ${list.expenses.map((e) => `<div class="rtable-row" style="grid-template-columns:.7fr 1fr .9fr 1.5fr 1fr 1fr .7fr">
          <span class="n">${e.id}</span><span>${esc(e.category_name || '')}</span><span class="n strong">${fmt(e.amount_cents)}</span>
          <span>${esc(e.note || '')}</span><span>${esc(e.method === 'cash' ? 'نقدي' : e.method === 'card' ? 'كارت (قديم)' : 'محفظة')}</span>
          <span class="n">${esc(e.spent_at || (e.created_at || '').slice(0, 10))}</span>
          <span><button class="mini-btn" data-exp="${e.id}">تعديل</button></span></div>`).join('') || '<div class="empty-note">مفيش مصروفات</div>'}
      </div>`;
    state.expenseCats = cats;
    $('#expNew').onclick = () => expenseModal(null, state.expenseCats);
    $('#expCats').onclick = () => categoriesModal();
    $$('[data-exp]').forEach((b) => { b.onclick = () => expenseModal(list.expenses.find((x) => String(x.id) === b.dataset.exp), cats); });
  };

  const expenseModal = (e, cats) => {
    openModal(`<div class="modal-head"><div><h3>${e ? 'تعديل مصروف' : 'مصروف جديد'}</h3><p>المصروف النقدي بيتخصم من الخزينة ومن الوردية المفتوحة</p></div><button class="icon-btn" data-close>×</button></div>
      <label class="fld"><span>التصنيف</span><select class="input" id="expCat">
        ${cats.map((c) => `<option value="${c.id}"${e && e.category_id === c.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <label class="fld"><span>المبلغ (ج.م)</span><input class="input" id="expAmt" inputmode="decimal" dir="ltr" value="${e ? (e.amount_cents / 100).toFixed(2) : ''}"></label>
      <label class="fld"><span>طريقة الدفع</span><select class="input" id="expMethod">
        ${['cash', 'wallet'].map((m) => `<option value="${m}"${e && e.method === m ? ' selected' : ''}>${m === 'cash' ? 'نقدي' : 'محفظة'}</option>`).join('')}</select></label>
      <label class="fld"><span>التاريخ</span><input class="input" id="expDate" type="date" dir="ltr" value="${e ? (e.spent_at || '') : new Date().toISOString().slice(0, 10)}"></label>
      <label class="fld"><span>ملاحظات</span><input class="input" id="expNote" value="${e ? esc(e.note || '') : ''}"></label>
      <div class="pay-err" id="expErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>رجوع</button><button class="pay-btn" id="expSave">حفظ</button></div>`);
    $('#expSave').onclick = async () => {
      const payload = { category_id: Number($('#expCat').value), amount_cents: Math.round(Number($('#expAmt').value || 0) * 100),
        method: $('#expMethod').value, spent_at: $('#expDate').value, note: $('#expNote').value };
      if (e) payload.id = e.id;
      const r = await api(e ? 'expenses.update' : 'expenses.create', payload);
      if (!r.ok) { $('#expErr').textContent = r.error; return; }
      closeModal(); renderExpenses(); toast('المصروف اتحفظ');
    };
  };

  /* تصنيفات المصروفات: the list, adding, renaming and deleting. The modal used to build its own
     render() and never call it, so the button opened nothing at all. A category that is used by an
     expense is not disabled here: pressing حذف asks the server and the refusal is shown, because a
     greyed button with no message is the same silence in a different colour. */
  const categoriesModal = async (cats) => {
    const start = cats || state.expenseCats || ((await api('expense_categories.list')).categories || []);
    const freshList = async () => {
      const fresh = (await api('expense_categories.list')).categories || [];
      state.expenseCats = fresh;
      return fresh;
    };
    const render = (list) => {
      openModal(`<div class="modal-head"><div><h3>تصنيفات المصروفات</h3><p>التصنيف المستخدم في مصروف مش بيتمسح</p></div><button class="icon-btn" data-close>×</button></div>
        <div class="expcat-list">
          ${list.map((c) => `<div class="expcat-row"><span class="expcat-name">${esc(c.name)}</span><span class="expcat-used">${c.used || 0} مصروف</span>
            <span class="expcat-acts"><button class="mini-btn" data-cedit="${c.id}" data-name="${esc(c.name)}">تعديل</button><button class="mini-btn danger" data-cdel="${c.id}">حذف</button></span></div>`).join('') || '<div class="empty-note">مفيش تصنيفات</div>'}
        </div>
        <label class="fld" style="margin-top:10px"><span>تصنيف جديد</span><input class="input" id="expCatName" placeholder="مثال: صيانة"></label>
        <div class="pay-err" id="expCatErr"></div>
        <div class="modal-actions"><button class="ghost-btn" data-close>إغلاق</button><button class="pay-btn" id="expCatSave">إضافة</button></div>`);
      const err = (m) => { const e = $('#expCatErr'); if (e) e.textContent = m || ''; };
      $('#expCatSave').onclick = async () => {
        const name = ($('#expCatName').value || '').trim();
        if (!name) { err('اسم التصنيف مطلوب'); return; }
        const btn = $('#expCatSave'); if (btn.dataset.busy) return; btn.dataset.busy = '1'; btn.disabled = true;
        const r = await api('expense_categories.save', { category: { name } });
        if (!r.ok) { delete btn.dataset.busy; btn.disabled = false; err(r.error || 'مشكلة'); return; }
        const fresh = await freshList();
        render(fresh);
        if (state.view === 'expenses') renderExpenses();
        toast('تم إضافة التصنيف');
      };
      $$('#modalLayer [data-cedit]').forEach((b) => { b.onclick = () => renameCategory(Number(b.dataset.cedit), b.dataset.name); });
      $$('#modalLayer [data-cdel]').forEach((b) => { b.onclick = async () => {
        const r = await api('expense_categories.delete', { id: Number(b.dataset.cdel) });
        if (!r.ok) { err(r.error || 'مشكلة'); return; }
        const fresh = await freshList();
        render(fresh);
        if (state.view === 'expenses') renderExpenses();
        toast('تم حذف التصنيف');
      }; });
    };
    const renameCategory = (id, name) => {
      openModal(`<div class="modal-head"><div><h3>تعديل تصنيف</h3><p>${esc(name || '')}</p></div><button class="icon-btn" data-close>×</button></div>
        <label class="fld"><span>الاسم</span><input class="input" id="expCatRename" value="${esc(name || '')}"></label>
        <div class="pay-err" id="expCatRenameErr"></div>
        <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="expCatRenameSave">حفظ</button></div>`);
      $('#expCatRenameSave').onclick = async () => {
        const next = ($('#expCatRename').value || '').trim();
        if (!next) { $('#expCatRenameErr').textContent = 'اسم التصنيف مطلوب'; return; }
        const r = await api('expense_categories.save', { category: { id, name: next } });
        if (!r.ok) { $('#expCatRenameErr').textContent = r.error || 'مشكلة'; return; }
        const fresh = await freshList();
        render(fresh);
        if (state.view === 'expenses') renderExpenses();
        toast('اتعدل التصنيف');
      };
    };
    render(start);
  };

  /* ---------- reports centre ---------- */
  const reportState = { key: 'sales', from: '', to: '', q: '' };
  const renderReports = async () => {
    const r = await api('reports.get', reportState);
    const list = (r.list || []);
    const rep = r.report;
    const head = `<div class="mhead"><div><h3 style="margin:0">مركز التقارير</h3><p class="pane-hint">${list.length} تقرير — كل تقرير بمدى تاريخ وبحث وتفاصيل وتصدير</p></div></div>
      <div class="rep-tabs">${list.map((x) => `<button class="rep-tab${x.key === reportState.key ? ' is-active' : ''}" data-rep="${x.key}">${esc(x.title)}</button>`).join('')}</div>
      <div class="rep-bar">
        <label class="fld"><span>من</span><input class="input" id="repFrom" type="date" dir="ltr" value="${reportState.from ? reportState.from.slice(0, 10) : ''}"></label>
        <label class="fld"><span>إلى</span><input class="input" id="repTo" type="date" dir="ltr" value="${reportState.to ? reportState.to.slice(0, 10) : ''}"></label>
        <label class="fld" style="flex:1"><span>بحث</span><input class="input" id="repQ" value="${esc(reportState.q)}" placeholder="اسم أو رقم"></label>
        <button class="pay-btn" id="repRun" style="align-self:end;padding:9px 18px">تشغيل</button>
        <button class="ghost-btn" id="repCsv" style="align-self:end">تصدير CSV</button>${window.webExcel ? '<button class="ghost-btn" id="repXlsx" style="align-self:end">تصدير Excel</button>' : ''}
        <button class="ghost-btn" id="repPrint" style="align-self:end">طباعة</button>
      </div>`;
    const totals = rep ? Object.entries(rep.totals || {}).map(([k, v]) => `<span class="rep-total"><b>${esc(TOTAL_LABEL[k] || k)}</b> ${typeof v === 'number' && /cents$/.test(k) ? fmt(v) + ' ج.م' : v}</span>`).join('') : '';
    const table = rep ? `<div class="panel" style="margin-top:12px">
        <div class="rtable-head" style="grid-template-columns:repeat(${rep.columns.length},1fr)">${rep.columns.map((c) => `<span>${esc(c.t)}</span>`).join('')}</div>
        ${rep.rows.map((row) => `<div class="rtable-row" style="grid-template-columns:repeat(${rep.columns.length},1fr)">${rep.columns.map((c) => {
          const v = row[c.k];
          const txt = c.money ? fmt(v) : c.qty ? qty(v) : (v === null || v === undefined || v === '' ? '—' : /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(String(v)) ? dtime(v) : String(v));
          return `<span class="${c.money || c.qty ? 'n' : ''}">${esc(txt)}</span>`;
        }).join('')}</div>`).join('') || '<div class="empty-note">مفيش بيانات في الفترة دي</div>'}
      </div>` : '<div class="empty-note">التقرير مش موجود</div>';
    $('#repPad').innerHTML = head + `<div id="repPrintDoc"><div class="rep-totals">${totals}</div>` + table + '</div>';
    $$('[data-rep]').forEach((b) => { b.onclick = () => { reportState.key = b.dataset.rep; renderReports(); }; });
    $('#repRun').onclick = () => {
      reportState.from = $('#repFrom').value; reportState.to = $('#repTo').value ? $('#repTo').value + 'T23:59:59' : '';
      reportState.q = $('#repQ').value; renderReports();
    };
    $('#repCsv').onclick = () => {
      if (!rep) return;
      const lines = [rep.columns.map((c) => csvCell(c.t)).join(',')];
      rep.rows.forEach((row) => lines.push(rep.columns.map((c) => csvCell(row[c.k])).join(',')));
      const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'report-' + rep.key + '.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    };
    if ($('#repXlsx')) $('#repXlsx').onclick = () => {
      if (!rep) return;
      const rows = rep.rows.map((row) => Object.fromEntries(rep.columns.map((c) => [c.t, c.money ? (row[c.k] || 0) / 100 : c.qty ? (row[c.k] || 0) / 1000 : (row[c.k] === undefined ? '' : row[c.k])])));
      window.webExcel.download('report-' + rep.key + '.xlsx', [{ name: 'التقرير', rows, header: rep.columns.map((c) => c.t), widths: rep.columns.map(() => 18) }]);
    };
    $('#repPrint').onclick = () => printRegionRaster('#repPrintDoc');
  };
  const TOTAL_LABEL = { count: 'عدد', total_cents: 'الإجمالي', discount_cents: 'خصم', cash_cents: 'نقدي', card_cents: 'كارت (قديم)', credit_cents: 'آجل',
    cancelled: 'ملغية', sales_cents: 'مبيعات', cost_cents: 'تكلفة', returns_cents: 'مرتجعات', gross_profit_cents: 'ربح إجمالي',
    expenses_cents: 'مصروفات', net_profit_cents: 'صافي الربح', invoices: 'فواتير', paid_cents: 'مدفوع', supplier_payments_cents: 'سداد موردين',
    items: 'أصناف', stock_cost_cents: 'قيمة المخزون (تكلفة)', stock_retail_cents: 'قيمة المخزون (بيع)', low: 'قارب على النفاد', out: 'نفد',
    products: 'أصناف', revenue_cents: 'إيراد', profit_cents: 'ربح', customers: 'عملاء', balance_cents: 'مديونية', over_limit: 'تجاوزوا الحد',
    suppliers: 'موردون', categories: 'تصنيفات', amount_cents: 'الإجمالي', collections_cents: 'تحصيلات', shifts: 'ورديات', open: 'مفتوحة',
    shortage_cents: 'عجز', overage_cents: 'زيادة' };

  /* ---------- audit ---------- */
  const auditState = { from: '', to: '', q: '', user: '', action: '' };
  const renderAudit = async () => {
    const r = await api('audit.list', auditState);
    $('#audPad').innerHTML = `
      <div class="mhead"><div><h3 style="margin:0">سجل التدقيق</h3><p class="pane-hint">${r.rows.length} سجل — السجل للقراءة فقط، مفيش تعديل ولا حذف من الشاشة</p></div></div>
      <div class="rep-bar">
        <label class="fld"><span>من</span><input class="input" id="audFrom" type="date" dir="ltr" value="${auditState.from ? auditState.from.slice(0, 10) : ''}"></label>
        <label class="fld"><span>إلى</span><input class="input" id="audTo" type="date" dir="ltr" value="${auditState.to ? auditState.to.slice(0, 10) : ''}"></label>
        <label class="fld"><span>المستخدم</span><select class="input" id="audUser">
          <option value="">كل المستخدمين</option>
          ${(r.users || []).map((u) => `<option value="${u.id}"${String(auditState.user) === String(u.id) ? ' selected' : ''}>${esc(u.name)} (${u.n})</option>`).join('')}
        </select></label>
        <label class="fld"><span>نوع العملية</span><select class="input" id="audAction">
          <option value="">كل العمليات</option>
          ${(r.actions || []).map((a) => `<option value="${esc(a.action)}"${auditState.action === a.action ? ' selected' : ''}>${esc(ACTION_LABEL[a.action] || a.action)} (${a.n})</option>`).join('')}
        </select></label>
        <label class="fld" style="flex:1"><span>بحث</span><input class="input" id="audQ" value="${esc(auditState.q)}" placeholder="اسم أو رقم أو كلمة في التفاصيل"></label>
        <button class="pay-btn" id="audRun" style="align-self:end;padding:9px 18px">تشغيل</button>
        <button class="ghost-btn" id="audCsv" style="align-self:end">تصدير CSV</button>${window.webExcel ? '<button class="ghost-btn" id="audXlsx" style="align-self:end">تصدير Excel</button>' : ''}
        <button class="ghost-btn" id="audPrint" style="align-self:end">طباعة</button>
      </div>
      <div class="panel" style="margin-top:12px" id="audPrintDoc">
        <div class="print-doc-head" style="padding:10px 16px;border-bottom:1px solid var(--line-2)"><b>سجل التدقيق</b> — ${r.rows.length} سجل${auditState.from || auditState.to ? ' · الفترة ' + (auditState.from || 'البداية') + ' إلى ' + (auditState.to ? auditState.to.slice(0, 10) : 'النهاردة') : ''}</div>
        <div class="rtable-head" style="grid-template-columns:.6fr 1fr 1.1fr 1.6fr 1fr"><span>#</span><span>المستخدم</span><span>العملية</span><span>التفاصيل</span><span>الوقت</span></div>
        ${r.rows.map((a) => `<div class="audit-item">
          <div class="rtable-row audit-row" style="grid-template-columns:.6fr 1fr 1.1fr 1.6fr 1fr" data-audit="${a.id}">
            <span class="n">${a.id}</span><span>${esc(a.user_name || '—')}</span><span class="strong">${esc(actionLabel(a))}</span>
            <span class="audit-details"><span class="audit-sum">${esc(auditSummary(a))}</span><span class="audit-toggle">التفاصيل</span></span>
            <span class="n">${dtime(a.created_at)}</span></div>
          ${auditDetailHtml(a)}</div>`).join('') || '<div class="empty-note">مفيش سجلات</div>'}
      </div>`;
    const applyAuditFilters = () => {
      auditState.from = $('#audFrom').value;
      auditState.to = $('#audTo').value ? $('#audTo').value + 'T23:59:59' : '';
      auditState.user = $('#audUser') ? $('#audUser').value : '';
      auditState.action = $('#audAction') ? $('#audAction').value : '';
      auditState.q = $('#audQ').value;
    };
    $('#audRun').onclick = () => { applyAuditFilters(); renderAudit(); };
    /* the two selects apply as soon as they change, so he does not have to press تشغيل each time */
    ['#audUser', '#audAction'].forEach((sel) => { const el = $(sel); if (el) el.onchange = () => { applyAuditFilters(); renderAudit(); }; });
    const auditRows = () => r.rows.map((a) => ({ 'التاريخ': String(a.created_at || '').slice(0, 16).replace('T', ' '), 'المستخدم': a.user_name || '', 'العملية': actionLabel(a), 'التفاصيل': auditSummary(a) }));
    if ($('#audCsv')) $('#audCsv').onclick = () => {
      const rows = auditRows(); const head = ['التاريخ', 'المستخدم', 'العملية', 'التفاصيل'];
      const csv = '\uFEFF' + [head, ...rows.map((x) => head.map((h) => x[h]))].map((line) => line.map((cell) => '"' + String(cell == null ? '' : cell).replace(/"/g, '""') + '"').join(',')).join('\r\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      a.download = 'سجل-التدقيق-' + stamp() + '.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast(rows.length + ' سجل اتصدر');
    };
    if ($('#audXlsx')) $('#audXlsx').onclick = () => {
      const rows = auditRows();
      window.webExcel.download('سجل-التدقيق-' + stamp() + '.xlsx', [{ name: 'سجل التدقيق', rows, widths: [18, 16, 22, 70] }]);
      toast(rows.length + ' سجل اتصدر');
    };
    if ($('#audPrint')) $('#audPrint').onclick = () => printRegionRaster('#audPrintDoc');
    /* bound once: renderAudit re-renders the panel on every search, and a listener added each time
       would toggle the row twice per click and never open it */
    if (!$('#audPad').dataset.bound) {
      $('#audPad').dataset.bound = '1';
      $('#audPad').addEventListener('click', (e) => {
        const row = e.target.closest('.audit-row');
        if (!row) return;
        const more = row.parentElement.querySelector('.audit-more');
        if (!more) return;
        more.hidden = !more.hidden;
        row.classList.toggle('is-open', !more.hidden);
      });
    }
  };

  /* ---------- collections (cashier + admin) ---------- */
  const collectModal = () => {
    openModal(`<div class="modal-head"><div><h3>سداد عميل</h3><p>التحصيل بيقلل مديونية العميل وبيتسجل في الخزينة</p></div><button class="icon-btn" data-close>×</button></div>
      <label class="fld"><span>العميل</span><select class="input" id="colCust">
        <option value="">— اختار عميل —</option>
        ${state.customers.map((c) => `<option value="${c.id}">${esc(c.name)} — مستحق ${money(c.balance_cents)}</option>`).join('')}</select></label>
      <label class="fld"><span>المبلغ (ج.م)</span><input class="input" id="colAmt" inputmode="decimal" dir="ltr" placeholder="0.00"></label>
      <label class="fld"><span>طريقة الدفع</span><select class="input" id="colMethod"><option value="cash">نقدي</option><option value="wallet">محفظة</option></select></label>
      <label class="fld"><span>ملاحظة</span><input class="input" id="colNote" placeholder="دفعة تحت الحساب"></label>
      <div class="pay-err" id="colErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>رجوع</button><button class="pay-btn" id="colSave">تحصيل وإيصال</button></div>`);
    $('#colSave').onclick = async () => {
      const r = await api('customers.pay', { customer_id: Number($('#colCust').value), amount_cents: Math.round(Number($('#colAmt').value || 0) * 100),
        method: $('#colMethod').value, note: $('#colNote').value });
      if (!r.ok) { $('#colErr').textContent = r.error; return; }
      closeModal();
      const p = r.payment;
      const shop = state.settings;
      openModal(`<div class="modal-head"><div><h3>إيصال تحصيل ${esc(p.number)}</h3><p>${esc(p.customer_name)} — ${dtime(p.created_at)}</p></div><button class="icon-btn" data-close>×</button></div>
        <div class="receipt-lite print-doc" id="collectReceipt">
          <div class="rc-shop"><h4>${esc(shop.store_name || '')}</h4><p>${esc(shop.store_address || '')}<br>ت: ${esc(shop.store_phone || '')}</p></div>
          <div class="rl-row"><span>إيصال تحصيل</span><b>${esc(p.number)}</b></div>
          <div class="rl-row"><span>التاريخ</span><b>${dtime(p.created_at)}</b></div>
          <div class="rl-row"><span>العميل</span><b>${esc(p.customer_name || '')}</b></div>
          <div class="rl-row"><span>المبلغ المحصل</span><b>${fmt(p.amount_cents)} ج.م</b></div>
          <div class="rl-row"><span>طريقة الدفع</span><b>${esc(p.method === 'cash' ? 'نقدي' : p.method === 'card' ? 'كارت' : 'محفظة')}</b></div>
          <div class="rl-row"><span>المتبقي على العميل</span><b>${fmt(r.balance_cents)} ج.م</b></div>
          <div class="rl-row"><span>الكاشير</span><b>${esc(p.user_name || '')}</b></div>
          ${p.note ? `<div class="rl-row"><span>ملاحظة</span><b>${esc(p.note)}</b></div>` : ''}
          ${receiptBrand('collectBrand')}
        </div>
        <div class="modal-actions"><button class="ghost-btn" data-close>إغلاق</button><button class="pay-btn" id="printModalBtn">طباعة الإيصال</button></div>`);
    const pb=$('#printModalBtn'); if(pb) pb.onclick=()=>{ printCollectRaster(p, r.balance_cents); };
      reloadData().then(() => { if (state.view === 'customers') renderCustomers(); });
    };
  };

  /* ---------- Excel (web build) ---------- */
  const EXCEL_COLS = ['SKU', 'الباركود', 'الاسم', 'التصنيف', 'التصنيف الفرعي', 'الوحدة', 'العلامة التجارية', 'سعر الشراء', 'سعر القطاعي', 'الحد الأدنى', 'مكان التخزين', 'الكمية الافتتاحية', 'تكلفة الوحدة'];
  const stamp = () => new Date().toISOString().slice(0, 10);
  const excelTemplate = async () => {
    const units = await api('units.list'); const cats = await api('categories.list');
    const ex = [
      ['SKU-9001', '', 'مفتاح ربط ١٢ مم', 'العدد اليدوية', 'مفاتيح', 'قطعة', 'ستانلي', 85, 120, 5, 'أ-١٠', 20, 85],
      ['SKU-9002', '', 'مسامير صاج ١ بوصة', 'المسامير والمثبتات', 'مسامير', 'كيلو', '', 30, 42, 10, 'ج-٠٥', 50, 30],
    ].map((r) => Object.fromEntries(EXCEL_COLS.map((c, i) => [c, r[i]])));
    await window.webExcel.download('نموذج-استيراد-المنتجات.xlsx', [
      { name: 'المنتجات', rows: ex, header: EXCEL_COLS, widths: EXCEL_COLS.map(() => 18) },
      { name: 'الوحدات والتصنيفات', rows: [...units.map((u) => ({ النوع: 'وحدة', الاسم: u.name })), ...cats.flatMap((c) => [{ النوع: 'تصنيف', الاسم: c.name }, ...(c.subs || []).map((s) => ({ النوع: 'تصنيف فرعي', الاسم: c.name + ' / ' + s.name }))])] },
      { name: 'تعليمات', rows: [{ ملاحظة: 'الأسعار بالجنيه (مثلاً 12.5) والكميات بوحدة المنتج (مثلاً 2.5 كيلو).' }, { ملاحظة: 'SKU والاسم والوحدة إجباريين. الوحدة لازم تكون من ورقة الوحدات.' }, { ملاحظة: 'التصنيفات الجديدة بتتعمل تلقائي. الكمية الافتتاحية بتتسجل كرصيد افتتاحي مش كشراء.' }, { ملاحظة: 'لو فيه صف فيه مشكلة مفيش حاجة بتتستورد، وبيتعرض لك رقم الصف.' }] },
    ]);
  };
  const excelExportProducts = async () => {
    const list = await api('products.list', {});
    const rows = list.map((p) => ({ 'SKU': p.sku, 'الباركود': p.barcode || '', 'الباركود الداخلي': p.custom_barcode || '', 'الاسم': p.name, 'التصنيف': p.category_name || '', 'التصنيف الفرعي': p.subcategory_name || '', 'الوحدة': p.unit_name,
      'العلامة التجارية': p.brand || '', 'سعر الشراء': p.purchase_price_cents / 100, 'سعر القطاعي': p.retail_price_cents / 100,
      'متوسط التكلفة': p.cost_cents / 100, 'الكمية الحالية': p.stock_milli / 1000, 'قيمة المخزون (تكلفة)': Math.round(p.stock_milli * p.cost_cents / 1000) / 100, 'الحد الأدنى': p.min_stock_milli / 1000, 'مكان التخزين': p.storage_location || '', 'الحالة': p.is_active ? 'نشط' : 'غير نشط' }));
    await window.webExcel.download('المنتجات-' + stamp() + '.xlsx', [{ name: 'المنتجات', rows, widths: [14, 16, 16, 28, 18, 18, 10, 14, 11, 11, 13, 11, 13, 12, 16, 11, 14, 9] }]);
    toast(list.length + ' منتج اتصدروا');
  };
  const excelExportCustomers = async () => {
    const list = await api('customers.list');
    await window.webExcel.download('العملاء-' + stamp() + '.xlsx', [{ name: 'العملاء', rows: list.map((c) => ({ 'العميل': c.name, 'التليفون': c.phone || '', 'العنوان': c.address || '', 'الحد الائتماني': c.credit_limit_cents / 100, 'المديونية': c.balance_cents / 100, 'المتاح': (c.credit_limit_cents - c.balance_cents) / 100, 'عدد الفواتير': c.invoices_count })), widths: [26, 16, 26, 14, 14, 14, 12] }]);
    toast('العملاء اتصدروا');
  };
  const excelExportInvoices = async () => {
    const list = await api('invoices.list', {});
    await window.webExcel.download('الفواتير-' + stamp() + '.xlsx', [{ name: 'الفواتير', rows: list.map((i) => ({ 'الفاتورة': i.number, 'التاريخ': i.created_at.slice(0, 16).replace('T', ' '), 'العميل': i.customer_name || '', 'الإجمالي': i.total_cents / 100, 'خصم': i.discount_cents / 100, 'نقدي': i.paid_cash_cents / 100, 'كارت': i.paid_card_cents / 100, 'آجل': i.credit_cents / 100, 'الحالة': i.status === 'cancelled' ? 'ملغية' : 'سارية' })), widths: [14, 18, 22, 12, 10, 10, 10, 10, 10] }]);
    toast(list.length + ' فاتورة اتصدرت');
  };
  const excelImportFile = async (file) => {
    let rows;
    try { rows = await window.webExcel.parse(file); } catch (e) { toast('الملف مش Excel أو CSV صالح', true); return; }
    const dry = await api('products.import', { rows, mode: 'skip', dry: true });
    const errs = (dry.errors || []).map((e) => `<div class="rl-row"><span>صف ${e.row}</span><b>${esc(e.error)}</b></div>`).join('');
    if (!dry.ok) {
      openModal(`<div class="modal-head"><div><h3>الاستيراد اتوقف</h3><p>${esc(dry.error)}</p></div><button class="icon-btn" data-close>×</button></div>
        <div class="receipt-lite" style="max-height:340px;overflow:auto">${errs || ''}</div>
        <div class="modal-actions"><button class="ghost-btn" data-close>إغلاق</button></div>`, 'modal-wide');
      return;
    }
    openModal(`<div class="modal-head"><div><h3>مراجعة الاستيراد</h3><p>${esc(file.name)} — ${rows.length} صف</p></div><button class="icon-btn" data-close>×</button></div>
      <div class="receipt-lite">
        <div class="rl-row"><span>منتجات جديدة</span><b id="impCreate">${dry.create}</b></div>
        <div class="rl-row"><span>منتجات موجودة (SKU متكرر)</span><b>${dry.skip + dry.update}</b></div>
        <div class="rl-row"><span>تصنيفات جديدة هتتعمل</span><b>${dry.new_categories.length ? esc(dry.new_categories.join('، ')) : '—'}</b></div>
        <div class="rl-row"><span>قيمة الرصيد الافتتاحي للجديد</span><b>${fmt(dry.opening_value_cents)} ج.م</b></div></div>
      <label class="fld" style="margin-top:10px"><span>لو الـ SKU موجود بالفعل</span><select class="input" id="impMode"><option value="skip">سيبه زي ما هو (تخطي)</option><option value="update">حدّث البيانات والأسعار (الكمية متتغيرش)</option></select></label>
      <div class="pay-err" id="impErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="impGo">تنفيذ الاستيراد</button></div>`, 'modal-wide');
    $('#impGo').onclick = async () => {
      $('#impGo').disabled = true;
      const r = await api('products.import', { rows, mode: $('#impMode').value, dry: false });
      if (!r.ok) { $('#impErr').textContent = r.error; $('#impGo').disabled = false; return; }
      closeModal(); await reloadData(); renderProducts(); toast(`اتستورد: ${r.create} جديد، ${r.update} متحدث، ${r.skip} متخطى`);
    };
  };

  /* ---------- exchange: return + new sale in one step ---------- */
  const exchangeForm = async () => {
    const invs = (await api('invoices.list', {})).filter((i) => i.status !== 'cancelled' && i.type !== 'sale_return');
    const X = { new: [] };
    const plist = (await api('products.list', {})).filter((p) => p.is_active && p.stock_milli > 0);
    openModal(`<div class="modal-head"><div><h3>استبدال</h3><p>مرتجع من فاتورة قديمة وبيع جديد في عملية واحدة، والفرق بيتسوّى مرة واحدة</p></div><button class="icon-btn" data-close>×</button></div>
      <label class="fld"><span>الفاتورة الأصلية</span><select class="input" id="exInv">${invs.map((i) => `<option value="${i.id}">${esc(i.number)} — ${money(i.total_cents)} ج.م${i.customer_name ? ' — ' + esc(i.customer_name) : ''}</option>`).join('')}</select></label>
      <h4 class="ex-h">١) الراجع من العميل (الكمية)</h4>
      <div id="exLines" class="stk-list"></div>
      <h4 class="ex-h">٢) المنتج الجديد</h4>
      <div class="ex-add"><select class="input" id="exProd">${plist.map((p) => `<option value="${p.id}">${esc(p.name)} — ${money(p.retail_price_cents)}</option>`).join('')}</select>
        <input class="input" id="exQty" inputmode="decimal" dir="ltr" placeholder="الكمية"><button class="ghost-btn" id="exAdd">إضافة</button></div>
      <div id="exNew" class="stk-list"></div>
      <div class="receipt-lite" id="exSum"></div>
      <div class="ex-grid">
        <label class="fld"><span>دفع الجديد</span><select class="input" id="exPay"><option value="cash">كاش</option><option value="credit">آجل على العميل</option></select></label>
        <label class="fld"><span>رد المرتجع</span><select class="input" id="exRef"><option value="cash">كاش</option><option value="credit">رصيد على حساب العميل</option></select></label>
      </div>
      <label class="fld"><span>سبب الاستبدال</span><input class="input" id="exReason" placeholder="مثال: مقاس غلط"></label>
      <label class="fld"><span>كلمة سر مدير المحل (لو الآجل تجاوز الحد)</span><input class="input" id="exPin" type="password" dir="ltr"></label>
      <div class="pay-err" id="exErr"></div>
      <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="exSave">تنفيذ الاستبدال</button></div>`, 'modal-wide');
    let inv = null;
    const retVal = () => (inv ? $$('[data-exline]').reduce((s, el) => { const l = inv.lines.find((x) => x.id === Number(el.dataset.exline)); return s + (l ? Math.round(l.unit_price_cents * Math.round(Number(el.value || 0) * 1000) / 1000) : 0); }, 0) : 0);
    const newVal = () => X.new.reduce((s, i) => s + Math.round(i.p.retail_price_cents * i.qty_milli / 1000), 0);
    const sum = () => {
      const r = retVal(), n = newVal(), d = n - r;
      $('#exSum').innerHTML = `<div class="rl-row"><span>قيمة المرتجع</span><b>${money(r)} ج.م</b></div><div class="rl-row"><span>قيمة المنتج الجديد (قطاعي)</span><b>${money(n)} ج.م</b></div>
        <div class="rl-row"><span>${d >= 0 ? 'العميل يدفع فرق' : 'نرد للعميل فرق'}</span><b>${money(Math.abs(d))} ج.م</b></div>`;
    };
    const drawNew = () => {
      $('#exNew').innerHTML = X.new.map((i, k) => `<div class="stk-row"><span>${esc(i.p.name)}</span><b>${qty(i.qty_milli)}</b><button class="mini-btn" data-exdel="${k}">حذف</button></div>`).join('');
      $$('[data-exdel]').forEach((b) => { b.onclick = () => { X.new.splice(Number(b.dataset.exdel), 1); drawNew(); sum(); }; });
    };
    const loadLines = async () => {
      inv = await api('invoices.get', { id: Number($('#exInv').value) });
      $('#exLines').innerHTML = (inv.lines || []).map((l) => `<div class="stk-row"><span>${esc(l.name)} · ${money(l.unit_price_cents)}</span><b>${qty(l.qty_milli)}</b><input class="input" data-exline="${l.id}" inputmode="decimal" dir="ltr" placeholder="الراجع"></div>`).join('');
      $$('[data-exline]').forEach((el) => { el.oninput = sum; });
      sum();
    };
    $('#exInv').onchange = loadLines; await loadLines();
    $('#exAdd').onclick = () => {
      const p = plist.find((x) => x.id === Number($('#exProd').value)); const q = Math.round(Number($('#exQty').value || 0) * 1000);
      if (!p || q <= 0) { $('#exErr').textContent = 'اكتب كمية المنتج الجديد'; return; }
      $('#exErr').textContent = ''; X.new.push({ p, product_id: p.id, qty_milli: q }); $('#exQty').value = ''; drawNew(); sum();
    };
    const token = 'ex-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    $('#exSave').onclick = async () => {
      const lines = $$('[data-exline]').map((el) => ({ invoice_line_id: Number(el.dataset.exline), qty_milli: Math.round(Number(el.value || 0) * 1000), restock: true })).filter((l) => l.qty_milli > 0);
      const pm = $('#exPay').value;
      const r = await api('exchange.create', { invoice_id: Number($('#exInv').value), lines, reason: $('#exReason').value, refund_method: $('#exRef').value, new_items: X.new.map((i) => ({ product_id: i.product_id, qty_milli: i.qty_milli })),
        price_level: 'retail', payment: { method: pm }, credit_approver_password: $('#exPin').value, client_token: token });
      if (!r.ok) { $('#exErr').textContent = r.error; return; }
      closeModal(); await reloadData(); renderReturns();
      toast(`تم الاستبدال: ${r.net_cents >= 0 ? 'العميل دفع فرق ' : 'اتردّ للعميل '}${money(Math.abs(r.net_cents))} ج.م`);
      showReceipt(r.invoice);
    };
  };

  /* ---------- bind ---------- */
  const bind = () => {
    document.addEventListener('change', (e) => { if (e.target && e.target.id === 'prodFile' && e.target.files[0]) excelImportFile(e.target.files[0]); });
    $('#railNav').addEventListener('click', (e) => { const b = e.target.closest('.rail-btn'); if (b) setView(b.dataset.view); });
    const doLogout = async () => {
      if (state.cart.length && !confirm('فيه فاتورة مفتوحة، لو خرجت هتتفرغ. نخرج؟')) return;
      await api('auth.logout', { token: storedToken() });
      try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
      stopIdleWatch();
      state.user = null; state.cart = []; state.discount = 0; state.view = 'cashier';
      renderCart();
      $('#railUser').textContent = 'دخول';
      $('#modalLayer').hidden = true; $('#modalLayer').innerHTML = '';
      $('#loginScreen').hidden = false;
      await showLogin();
    };
    $('#railUser').addEventListener('click', doLogout);
    $('#logoutBtn').addEventListener('click', doLogout);
    const lf = $('#loginForm');
    if (lf) lf.addEventListener('submit', (e) => { e.preventDefault(); doLogin($('#loginEmail').value.trim(), $('#loginPass').value); });
    const sf = $('#setupForm');
    if (sf) sf.addEventListener('submit', (e) => { e.preventDefault(); doSetup(); });
    const pt = $('#loginPassToggle');
    if (pt && $('#loginPass')) pt.addEventListener('click', () => {
      const p = $('#loginPass');
      const show = p.type === 'password';
      p.type = show ? 'text' : 'password';
      pt.classList.toggle('is-showing', show);
      pt.setAttribute('aria-label', show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور');
      pt.setAttribute('title', show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور');
    });

    $('#search').addEventListener('input', (e) => { state.query = e.target.value; renderGrid(); });
    /* barcode scanners type the code and press Enter: an exact barcode / SKU match goes straight into the invoice */
    $('#search').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const code = e.target.value.trim();
      if (!code) return;
      const p = state.products.find((x) => x.is_active && (x.barcode === code || x.custom_barcode === code || x.sku.toLowerCase() === code.toLowerCase()));
      if (!p) { toast('مفيش منتج بالباركود ده', true); return; }
      e.preventDefault();
      addToCart(p);
      e.target.value = ''; state.query = ''; renderGrid();
    });
    $('#catbar').addEventListener('click', (e) => { const b = e.target.closest('.cat'); if (!b) return; state.cat = b.dataset.cat; renderCats(); renderGrid(); });
    $('#pgrid').addEventListener('click', (e) => {
      const c = e.target.closest('.pcard');
      if (!c) return;
      const p = state.products.find((x) => x.id === Number(c.dataset.id));
      if (p) addToCart(p);
    });
    $('#cartList').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      bump(Number(b.closest('.crow').dataset.id), b.dataset.act === 'plus' ? 1 : -1);
    });
    $('#clearCart').addEventListener('click', () => { state.cart = []; state.discount = 0; state.clientToken = null; renderCart(); });
    $('#holdBtn').addEventListener('click', holdCurrent);
    $('#heldBtn').addEventListener('click', openHeld);
    $('#payBtn').addEventListener('click', () => {
      if (!state.cart.length) { toast('الفاتورة فاضية', true); return; }
      if (!state.clientToken) state.clientToken = 'tk-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      state.pay = { method: 'cash', cash: '', card: '', customer_id: state.pay.customer_id, pass: '' };
      renderPay();
    });

    $('#modalLayer').addEventListener('click', async (e) => {
      const t = e.target;
      if (t.closest('[data-close]') || t.id === 'modalLayer') { closeModal(); return; }
      const m = t.closest('[data-method]');
      if (m) { state.pay.method = m.dataset.method; renderPay(); return; }
      if (t.id === 'confirmPay') { doPay(false); return; }
      if (t.id === 'confirmPayPrint') { doPay(true); return; }
      const go = t.closest('[data-goto]');
      if (go) { closeModal(); setView(go.dataset.goto); return; }
      const res = t.closest('[data-resume]');
      if (res) { resumeHeld(res.dataset.resume); return; }
      const drop = t.closest('[data-dropheld]');
      if (drop) { await api('held.drop', { id: drop.dataset.dropheld }); state.held = await api('held.list'); openHeld(); renderCart(); return; }
      const del = t.closest('[data-delcat]');
      if (del) {
        const r = await api('categories.delete', { id: del.dataset.delcat });
        if (!r.ok) { toast(r.error, true); return; }
        await reloadData(); renderCategories(); toast('التصنيف اتحذف'); return;
      }
      const editCat = t.closest('[data-editcat]');
      if (editCat) { catPrompt('تعديل تصنيف', editCat.dataset.name, (name) => api('categories.save', { category: { id: Number(editCat.dataset.editcat), name } })); return; }
      const addSub = t.closest('[data-addsub]');
      if (addSub) { catPrompt('تصنيف فرعي جديد', '', (name) => api('categories.save', { category: { name, parent_id: Number(addSub.dataset.addsub) } })); return; }
      if (t.id === 'newCat' && t.tagName === 'BUTTON') { catPrompt('تصنيف رئيسي جديد', '', (name) => api('categories.save', { category: { name } })); return; }
      const edit = t.closest('[data-edit]');
      if (edit) { const p = state.products.find((x) => x.id === Number(edit.dataset.edit)); productForm(p); return; }
      const stockAdj = t.closest('[data-stockadj]');
      if (stockAdj) { stockAdjustForm(Number(stockAdj.dataset.stockadj)); return; }
      const mv = t.closest('[data-moves]');
      if (mv) { showMovements(Number(mv.dataset.moves)); return; }
      if (t.id === 'saveProduct') { saveProduct(); return; }
      if (t.id === 'toggleProduct') {
        const r = await api('products.setActive', { id: state._editing, active: false });
        if (r.ok) { closeModal(); await reloadData(); renderProducts(); toast('المنتج اتعطّل'); }
        return;
      }
      const pr = t.closest('[data-print]');
      if (pr) { const inv = await api('invoices.get', { id: Number(pr.dataset.print) }); showReceipt(inv); return; }
      const cn = t.closest('[data-cancel]');
      if (cn) { cancelPrompt(Number(cn.dataset.cancel)); return; }
    });

    document.addEventListener('change', (e) => {
      if (e.target && e.target.id === 'custTypeFilter') { state._custTypeFilter = e.target.value; renderCustomers(); }
    });
    document.addEventListener('click', async (e) => {
      const t = e.target;
      /* The category controls were only wired inside the modal layer's own listener, so clicking them
         on the page did nothing at all. They are handled here, where the click actually arrives. */
      const delCat = t.closest('[data-delcat]');
      if (delCat) {
        const r = await api('categories.delete', { id: delCat.dataset.delcat });
        if (!r.ok) { toast(r.error, true); return; }
        await reloadData(); renderCategories(); toast('التصنيف اتحذف'); return;
      }
      const editCatBtn = t.closest('[data-editcat]');
      if (editCatBtn) { catPrompt('تعديل تصنيف', editCatBtn.dataset.name, (name) => api('categories.save', { category: { id: Number(editCatBtn.dataset.editcat), name } })); return; }
      const addSubBtn = t.closest('[data-addsub]');
      if (addSubBtn) { catPrompt('تصنيف فرعي جديد', '', (name) => api('categories.save', { category: { name, parent_id: Number(addSubBtn.dataset.addsub) } })); return; }
      if (t.id === 'newCat') { catPrompt('تصنيف رئيسي جديد', '', (name) => api('categories.save', { category: { name } })); return; }
      if (t.id === 'newProduct') { productForm(null); return; }
      if (t.id === 'newCol' || t.id === 'colBtn') { collectModal(); return; }
      if (t.id === 'newCust') { openModal(`<div class="modal-head"><div><h3>عميل جديد</h3></div><button class="icon-btn" data-close>×</button></div>
        <label class="fld"><span>اسم العميل *</span><input class="input" id="cName" required></label>
        <label class="fld"><span>رقم التليفون *</span><input class="input" id="cPhone" required inputmode="numeric" maxlength="11" placeholder="01xxxxxxxxx"></label>
        <label class="fld"><span>العنوان *</span><input class="input" id="cAddr" required></label>
        <label class="fld"><span>نوع العميل *</span><select class="input" id="cType">
          <option value="">اختر النوع</option>
          <option value="craftsman">صاحب صنعة / فني</option>
          <option value="retail">عميل عادي</option>
          <option value="contractor">مقاول</option>
        </select></label>
        <label class="fld"><span>الحد الائتماني (ج.م)</span><input class="input" id="cLimit" inputmode="decimal" value="0"></label>
        <div class="pay-err" id="cErr"></div>
        <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="saveCust">حفظ</button></div>`);
        $('#saveCust').onclick = async () => {
          const payload = { name: $('#cName').value.trim(), phone: $('#cPhone').value.trim(), address: $('#cAddr').value.trim(), customer_type: $('#cType').value, credit_limit_cents: Math.round(Number($('#cLimit').value || 0) * 100) };
          if (!payload.name) { $('#cErr').textContent = 'اسم العميل مطلوب'; return; }
          if (!/^\d{11}$/.test(payload.phone)) { $('#cErr').textContent = 'رقم التليفون لازم يكون 11 رقم بالضبط'; return; }
          if (!payload.address) { $('#cErr').textContent = 'عنوان العميل مطلوب'; return; }
          if (!payload.customer_type) { $('#cErr').textContent = 'نوع العميل مطلوب'; return; }
          const r = await api('customers.save', { customer: payload });
          if (!r.ok) { $('#cErr').textContent = r.error; return; }
          closeModal(); state.customers = await api('customers.list'); renderCustomers(); toast('العميل اتحفظ');
        };
        return;
      }
      if (t.id === 'saveSettings') { saveSettings(); return; }
      if (t.id === 'impPurchase') { purchaseImport(); return; }
      if (t.id === 'newPurchase') { state._purForm = null; state._purLines = []; purchaseForm([], null); return; }
      if (t.id === 'newSupplier') {
        openModal(`<div class="modal-head"><div><h3>مورد جديد</h3></div><button class="icon-btn" data-close>×</button></div>
          <label class="fld"><span>الاسم *</span><input class="input" id="supName" required></label>
          <label class="fld"><span>رقم التليفون *</span><input class="input" id="supPhone" required inputmode="numeric" maxlength="11" placeholder="01xxxxxxxxx"></label>
          <label class="fld"><span>العنوان *</span><input class="input" id="supAddr" required></label>
          <div class="pay-err" id="supErr"></div>
          <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="saveSup">حفظ</button></div>`);
        $('#saveSup').onclick = async () => {
          const payload = { name: $('#supName').value.trim(), phone: $('#supPhone').value.trim(), address: $('#supAddr').value.trim() };
          if (!payload.name) { $('#supErr').textContent = 'اسم المورد مطلوب'; return; }
          if (!/^\d{11}$/.test(payload.phone)) { $('#supErr').textContent = 'رقم التليفون لازم يكون 11 رقم بالضبط'; return; }
          if (!payload.address) { $('#supErr').textContent = 'عنوان المورد مطلوب'; return; }
          const r = await api('suppliers.save', { supplier: payload });
          if (!r.ok) { $('#supErr').textContent = r.error; return; }
          closeModal(); state.suppliers = await api('suppliers.list'); renderSuppliers(); toast('المورد اتحفظ');
        };
        return;
      }
      if (t.id === 'saleReturnBtn') { openSaleReturnModal(); return; }
      if (t.id === 'newSaleReturn') {
        const invs = await api('invoices.list', {});
        openModal(`<div class="modal-head"><div><h3>مرتجع بيع</h3><p>مرتبط بالفاتورة الأصلية</p></div><button class="icon-btn" data-close>×</button></div>
          <label class="fld"><span>الفاتورة</span><select class="input" id="retInv">
            ${invs.map((i) => `<option value="${i.id}">${esc(i.number)} — ${money(i.total_cents)} ج.م</option>`).join('')}</select></label>
          <div id="retLines" class="stk-list"></div>
          <label class="fld" style="margin-top:8px"><span>طريقة الرد</span><select class="input" id="retMethod">
            <option value="cash">كاش</option><option value="credit">رصيد على حساب العميل</option></select></label>
          <label class="fld"><span>سبب المرتجع</span><input class="input" id="retReason" placeholder="مثال: مقاس غلط"></label>
          <div class="pay-err" id="retErr"></div>
          <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="saveSaleReturn">حفظ المرتجع</button></div>`, 'modal-wide');
        const loadLines = async () => {
          const inv = await api('invoices.get', { id: Number($('#retInv').value) });
          $('#retLines').innerHTML = (inv.lines || []).map((l) => `<div class="stk-row"><span>${esc(l.name)} · ${money(l.unit_price_cents)}</span><b>${qty(l.qty_milli)}</b>
            <input class="input" data-retline="${l.id}" inputmode="decimal" placeholder="المرتجع"></div>`).join('');
        };
        $('#retInv').onchange = loadLines;
        await loadLines();
        $('#saveSaleReturn').onclick = async () => {
          const lines = $$('[data-retline]').map((el) => ({ invoice_line_id: Number(el.dataset.retline), qty_milli: Math.round(Number(el.value || 0) * 1000), restock: true })).filter((l) => l.qty_milli > 0);
          const r = await api('returns.sale.create', { invoice_id: Number($('#retInv').value), lines, refund_method: $('#retMethod').value, reason: $('#retReason').value });
          if (!r.ok) { $('#retErr').textContent = r.error; return; }
          closeModal(); await reloadData(); renderReturns(); toast('المرتجع اتسجل');
        };
        return;
      }
      if (t.id === 'newExchange') { exchangeForm(); return; }
      if (t.id === 'prodTemplate') { excelTemplate(); return; }
      if (t.id === 'prodExport') { excelExportProducts(); return; }
      if (t.id === 'prodImport') { $('#prodFile').value = ''; $('#prodFile').click(); return; }
      if (t.id === 'custExport') { excelExportCustomers(); return; }
      if (t.id === 'invExport') { excelExportInvoices(); return; }
      if (t.id === 'newStocktake') { stocktakeForm(); return; }
      if (t.id === 'stkSave') {
        const items = $$('[data-stk]').map((el) => ({ product_id: Number(el.dataset.stk), counted_milli: Math.round(Number(el.value || 0) * 1000) })).filter((i) => i.counted_milli > 0);
        if (!items.length) { $('#stkErr').textContent = 'اكتب كمية فعلية لصنف واحد على الأقل'; return; }
        const r = await api('stocktakes.create', { items, reason: $('#stkReason').value, approver_password: $('#stkPin').value });
        if (!r.ok) { $('#stkErr').textContent = r.error; return; }
        closeModal(); await reloadData(); renderStocktaking(); toast('الجرد اتعتمد واتسجل');
        return;
      }
      if (t.id === 'purAdd') {
        const row = purPendingRow();
        if (!row) { $('#purErr').textContent = 'اختار الصنف واكتب الكمية'; return; }
        if (!row.qtyRaw) { $('#purErr').textContent = 'اكتب الكمية'; return; }
        if (!(row.qty_milli > 0)) { $('#purErr').textContent = 'كمية غير صحيحة'; return; }
        if (!row.costRaw) { $('#purErr').textContent = 'اكتب سعر الشراء للوحدة'; return; }
        const form = purCaptureForm();
        const lines = (state._purLines || []).concat([{ product_id: row.product.id, name: row.product.name, qty_milli: row.qty_milli, unit_cost_cents: row.unit_cost_cents }]);
        purchaseForm(lines, form); return;
      }
      const pdel = t.closest('[data-purdel]');
      if (pdel) { const form = purCaptureForm(); const lines = (state._purLines || []).slice(); lines.splice(Number(pdel.dataset.purdel), 1); purchaseForm(lines, form); return; }
      if (t.id === 'purSave') {
        if (t.dataset.busy) return;
        if (!state.suppliers.length) { $('#purErr').textContent = 'أضف مورد الأول'; return; }
        const form = purCaptureForm();
        const lines = (state._purLines || []).map((l) => ({ product_id: l.product_id, qty_milli: l.qty_milli, unit_cost_cents: l.unit_cost_cents }));
        /* The row the cashier typed in but did not press "إضافة صنف" on still counts:
           the product is visibly selected in the form, so it must reach the invoice. */
        const row = purPendingRow();
        if (row && row.qtyRaw) {
          if (!row.costRaw) { $('#purErr').textContent = 'اكتب سعر الشراء للوحدة'; return; }
          if (!(row.qty_milli > 0)) { $('#purErr').textContent = 'كمية غير صحيحة'; return; }
          lines.push({ product_id: row.product.id, qty_milli: row.qty_milli, unit_cost_cents: row.unit_cost_cents });
        }
        if (!lines.length) { $('#purErr').textContent = 'أضف صنف واحد على الأقل'; return; }
        const paidRaw = ($('#purPaid') ? $('#purPaid').value : '').trim();
        const paidCents = Math.round(Number(paidRaw || 0) * 100);
        if (form.pay_method === 'partial' && paidRaw === '') { $('#purErr').textContent = 'اكتب المبلغ المدفوع'; return; }
        t.dataset.busy = '1'; t.disabled = true;
        const r = await api('purchases.create', { supplier_id: Number($('#purSup').value), items: lines, pay_method: form.pay_method, paid_cents: paidCents, client_token: form.token });
        if (!r.ok) { delete t.dataset.busy; t.disabled = false; $('#purErr').textContent = r.error; return; }
        state._purForm = null; state._purLines = [];
        closeModal(); await reloadData(); renderPurchases(); toast('فاتورة المشتريات ' + r.purchase.number + ' اتسجلت');
        return;
      }
      const paysup = t.closest('[data-paysup]');
      if (paysup) {
        const sup = state.suppliers.find((s) => s.id === Number(paysup.dataset.paysup));
        openModal(`<div class="modal-head"><div><h3>سداد مورد</h3><p>${esc(sup.name)} — مستحق ${money(sup.balance_cents)} ج.م</p></div><button class="icon-btn" data-close>×</button></div>
          <label class="fld"><span>المبلغ (ج.م)</span><input class="input" id="payAmt" inputmode="decimal" value="${(sup.balance_cents / 100).toFixed(2)}"></label>
          <label class="fld"><span>ملاحظة</span><input class="input" id="payNote"></label>
          <div class="pay-err" id="paySupErr"></div>
          <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="saveSupPay">سداد</button></div>`);
        $('#saveSupPay').onclick = async () => {
          const r = await api('suppliers.pay', { supplier_id: sup.id, amount_cents: Math.round(Number($('#payAmt').value || 0) * 100), method: 'cash', note: $('#payNote').value });
          if (!r.ok) { $('#paySupErr').textContent = r.error; return; }
          closeModal(); state.suppliers = await api('suppliers.list'); renderSuppliers(); renderPurchases(); toast('السداد اتسجل');
        };
        return;
      }
      const editsup = t.closest('[data-editsup]');
      if (editsup) {
        const sup = state.suppliers.find((s) => s.id === Number(editsup.dataset.editsup));
        if (!sup) return;
        openModal(`<div class="modal-head"><div><h3>تعديل مورد</h3></div><button class="icon-btn" data-close>×</button></div>
          <label class="fld"><span>الاسم *</span><input class="input" id="supName" value="${esc(sup.name)}"></label>
          <label class="fld"><span>رقم التليفون *</span><input class="input" id="supPhone" value="${esc(sup.phone || '')}" inputmode="numeric" maxlength="11"></label>
          <label class="fld"><span>العنوان *</span><input class="input" id="supAddr" value="${esc(sup.address || '')}"></label>
          <div class="pay-err" id="supErr"></div>
          <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="saveSup">حفظ</button></div>`);
        $('#saveSup').onclick = async () => {
          const payload = { id: sup.id, name: $('#supName').value.trim(), phone: $('#supPhone').value.trim(), address: $('#supAddr').value.trim() };
          if (!payload.name) { $('#supErr').textContent = 'اسم المورد مطلوب'; return; }
          if (!/^\d{11}$/.test(payload.phone)) { $('#supErr').textContent = 'رقم التليفون لازم يكون 11 رقم بالضبط'; return; }
          if (!payload.address) { $('#supErr').textContent = 'عنوان المورد مطلوب'; return; }
          const r = await api('suppliers.save', { supplier: payload });
          if (!r.ok) { $('#supErr').textContent = r.error; return; }
          closeModal(); state.suppliers = await api('suppliers.list'); renderSuppliers(); toast('تم تعديل بيانات المورد');
        };
        return;
      }
      const delsup = t.closest('[data-delsup]');
      if (delsup) {
        const sup = state.suppliers.find((s) => s.id === Number(delsup.dataset.delsup));
        if (!sup) return;
        if (Number(sup.balance_cents || 0) > 0) { showErr('لا يمكن حذف المورد لوجود مستحقات مالية.'); return; }
        /* A supplier with history is archived, not deleted, and the user is asked that exact
           question before anything changes. */
        const archive = Number(sup.history_count || 0) > 0;
        const msg = archive
          ? 'تم سداد جميع مستحقات المورد، هل تريد تعطيل حسابه؟'
          : 'هل تريد حذف المورد نهائياً؟ مفيش معاملات سابقة عليه.';
        if (!confirm(msg)) return;
        const r = await api('suppliers.delete', { id: sup.id, confirm_deactivate: archive });
        if (!r.ok) { showErr(r.error); return; }
        state.suppliers = await api('suppliers.list'); renderSuppliers();
        toast(r.deactivated ? 'تم تعطيل حساب المورد' : 'تم حذف المورد');
        return;
      }
      const editcust = t.closest('[data-editcust]');
      if (editcust) {
        const c = state.customers.find((x) => x.id === Number(editcust.dataset.editcust));
        if (!c) return;
        const tval = c.customer_type || 'retail';
        openModal(`<div class="modal-head"><div><h3>تعديل عميل</h3></div><button class="icon-btn" data-close>×</button></div>
          <label class="fld"><span>اسم العميل *</span><input class="input" id="cName" value="${esc(c.name)}"></label>
          <label class="fld"><span>رقم التليفون *</span><input class="input" id="cPhone" value="${esc(c.phone || '')}" inputmode="numeric" maxlength="11"></label>
          <label class="fld"><span>العنوان *</span><input class="input" id="cAddr" value="${esc(c.address || '')}"></label>
          <label class="fld"><span>نوع العميل *</span><select class="input" id="cType">
            <option value="craftsman"${tval==='craftsman'?' selected':''}>صاحب صنعة / فني</option>
            <option value="retail"${tval==='retail'?' selected':''}>عميل عادي</option>
            <option value="contractor"${tval==='contractor'?' selected':''}>مقاول</option>
          </select></label>
          <label class="fld"><span>الحد الائتماني (ج.م)</span><input class="input" id="cLimit" inputmode="decimal" value="${((c.credit_limit_cents||0)/100).toFixed(2)}"></label>
          <div class="pay-err" id="cErr"></div>
          <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="saveCust">حفظ</button></div>`);
        $('#saveCust').onclick = async () => {
          const payload = { id: c.id, name: $('#cName').value.trim(), phone: $('#cPhone').value.trim(), address: $('#cAddr').value.trim(), customer_type: $('#cType').value, credit_limit_cents: Math.round(Number($('#cLimit').value || 0) * 100) };
          if (!payload.name) { $('#cErr').textContent = 'اسم العميل مطلوب'; return; }
          if (!/^\d{11}$/.test(payload.phone)) { $('#cErr').textContent = 'رقم التليفون لازم يكون 11 رقم بالضبط'; return; }
          if (!payload.address) { $('#cErr').textContent = 'عنوان العميل مطلوب'; return; }
          if (!payload.customer_type) { $('#cErr').textContent = 'نوع العميل مطلوب'; return; }
          const r = await api('customers.save', { customer: payload });
          if (!r.ok) { $('#cErr').textContent = r.error; return; }
          closeModal(); state.customers = await api('customers.list'); renderCustomers(); toast('تم تعديل بيانات العميل');
        };
        return;
      }
      const delcust = t.closest('[data-delcust]');
      if (delcust) {
        const c = state.customers.find((x) => x.id === Number(delcust.dataset.delcust));
        if (!c) return;
        if (Number(c.balance_cents || 0) > 0) { showErr('لا يمكن حذف العميل لوجود مديونية مستحقة.'); return; }
        const archive = Number(c.history_count || 0) > 0;
        const msg = archive
          ? 'تم سداد جميع مستحقات العميل، هل تريد تعطيل حسابه؟'
          : 'هل تريد حذف العميل نهائياً؟ مفيش معاملات سابقة عليه.';
        if (!confirm(msg)) return;
        const r = await api('customers.delete', { id: c.id, confirm_deactivate: archive });
        if (!r.ok) { showErr(r.error); return; }
        state.customers = await api('customers.list'); renderCustomers();
        toast(r.deactivated ? 'تم تعطيل حساب العميل' : 'تم حذف العميل');
        return;
      }
      const pret = t.closest('[data-preturn]');
      if (pret) {
        const pur = await api('purchases.get', { id: Number(pret.dataset.preturn) });
        openModal(`<div class="modal-head"><div><h3>مرتجع مشتريات</h3><p>${esc(pur.number)} — ${esc(pur.supplier_name)}</p></div><button class="icon-btn" data-close>×</button></div>
          <label class="fld"><span>الصنف</span><select class="input" id="prtProd">
            ${pur.lines.map((l) => `<option value="${l.product_id}">${esc(l.name)} — ${qty(l.qty_milli)} · ${money(l.unit_cost_cents)}</option>`).join('')}</select></label>
          <label class="fld"><span>الكمية المرتجعة</span><input class="input" id="prtQty" inputmode="decimal" placeholder="0"></label>
          <label class="fld"><span>ملاحظة</span><input class="input" id="prtNote" placeholder="سبب الإرجاع للمورد"></label>
          <div class="pay-err" id="prtErr"></div>
          <div class="modal-actions"><button class="ghost-btn" data-close>إلغاء</button><button class="pay-btn" id="savePurReturn">حفظ</button></div>`);
        $('#savePurReturn').onclick = async () => {
          const r = await api('purchases.return', { purchase_id: pur.id, product_id: Number($('#prtProd').value), qty_milli: Math.round(Number($('#prtQty').value || 0) * 1000), note: $('#prtNote').value });
          if (!r.ok) { $('#prtErr').textContent = r.error; return; }
          closeModal(); await reloadData(); renderReturns(); renderPurchases(); toast('مرتجع المشتريات اتسجل');
        };
        return;
      }
      if (t.id === 'printBtn') { if (state.lastReceipt) printReceiptRaster(state.lastReceipt); else window.print(); return; }
      if (t.id === 'backBtn') { setView('cashier'); return; }
      const go = t.closest('[data-goto]');
      if (go && !t.closest('#modalLayer')) { setView(go.dataset.goto); return; }
      const edit2 = t.closest('[data-edit]');
      if (edit2) { const p = state.products.find((x) => x.id === Number(edit2.dataset.edit)); productForm(p); return; }
      const stockAdj2 = t.closest('[data-stockadj]');
      if (stockAdj2) { stockAdjustForm(Number(stockAdj2.dataset.stockadj)); return; }
      const mv2 = t.closest('[data-moves]');
      if (mv2) { showMovements(Number(mv2.dataset.moves)); return; }
      const pr2 = t.closest('[data-print]');
      if (pr2) { const inv = await api('invoices.get', { id: Number(pr2.dataset.print) }); showReceipt(inv); return; }
      const cn2 = t.closest('[data-cancel]');
      if (cn2) { cancelPrompt(Number(cn2.dataset.cancel)); return; }
    });

    document.addEventListener('change', async (e) => {
      const t = e.target;
      if (t.id === 'pCat') { const v = t.value; await renderProducts; const subs = (state.cats.find((c) => c.id === Number(v)) || { subs: [] }).subs; $('#pSub').innerHTML = '<option value="">—</option>' + subs.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join(''); }
      if (['fcat', 'fstock', 'fstatus'].includes(t.id)) {
        prodFilters.category_id = $('#fcat').value; prodFilters.stock = $('#fstock').value; prodFilters.status = $('#fstatus').value;
        renderProducts();
      }
      if (t.id === 'payCustomer') { state.pay.customer_id = t.value; }
      if (t.id === 'payDisc') { state.discount = Math.round(Number(t.value || 0) * 100); renderCart(); renderPay(); }
    });
    document.addEventListener('input', (e) => {
      const t = e.target;
      if (t.id === 'fq') { prodFilters.q = t.value; clearTimeout(bind._t); bind._t = setTimeout(renderProducts, 250); }
      if (t.id === 'payCash') state.pay.cash = t.value;
      if (t.id === 'payPin') state.pay.pass = t.value;
      if (t.id === 'payDisc') {
        state.discount = Math.round(Number(t.value || 0) * 100);
        const tt = cartTotals();
        const big = document.querySelector('.pay-amount-big b');
        if (big) big.innerHTML = money(tt.total) + '<small>ج.م</small>';
        const note = document.querySelector('#payDiscNote');
        if (note) {
          note.hidden = !(tt.disc > tt.allowed);
          note.textContent = 'الخصم اللي طلبته ' + money(tt.disc) + ' ج.م، والمسموح ' + money(tt.allowed) + ' ج.م. الإجمالي فوق محسوب على المسموح بس، والفرق محتاج كلمة سر مدير المحل.';
        }
        const cash = document.querySelector('#payCash');
        if (cash) cash.setAttribute('placeholder', money(tt.total));
        renderCart();
      }
    });
  };

  /* ---------- clock & boot ---------- */
  const tick = () => {
    const n = new Date();
    $('#clockTime').textContent = n.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    $('#clockDate').textContent = n.toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' });
  };

  const boot = async () => {
    applyRole();
    try {
      if (window.api && window.api.paths) { const p = await window.api.paths(); IMAGE_BASE = p.imageBase || ''; }
      else { const r = await fetch('/api/paths'); const p = await r.json(); IMAGE_BASE = p.imageBase || '/images'; }
    } catch (e) { IMAGE_BASE = '/images'; }
    await reloadData();
    setView('cashier');
    tick();
    if (!boot._clock) { boot._clock = setInterval(tick, 20000); }
    /* any re-render that changes a head's height re-measures it, so the sticky table head never
       lands under the toolbar or floats above it */
    if (!boot._stickyBound) {
      boot._stickyBound = true;
      if (window.ResizeObserver) {
        const ro = new ResizeObserver(() => syncSticky());
        const views = document.querySelector('.views');
        if (views) ro.observe(views);
        /* a screen that renders after the view is shown (any async load) changes the pad's children,
           so watch the subtree too: the sticky offset must follow the head it was measured from */
        if (window.MutationObserver && views) {
          let t = null;
          new MutationObserver(() => { clearTimeout(t); t = setTimeout(syncSticky, 40); })
            .observe(views, { childList: true, subtree: true });
        }
      }
      window.addEventListener('resize', syncSticky);
      document.addEventListener('click', () => setTimeout(syncSticky, 60), true);
    }
  };

  const init = async () => {
    bind();
    tick();
    let me = await api('auth.me');
    if (!me || !me.ok) {
      const tk = storedToken();
      if (tk) {
        me = await api('auth.resume', { token: tk });
        if (!me || !me.ok) {
          try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
          await showLogin(me && me.reason === 'expired' ? 'الجلسة المحفوظة على الجهاز انتهت، سجّل الدخول من تاني' : 'الجلسة المحفوظة مش صالحة، سجّل الدخول من تاني', true);
          return;
        }
      }
    }
    if (me && me.ok) {
      state.user = me.user; $('#loginScreen').hidden = true;
      $('#ticketCashier').textContent = me.user.name;
      $('#railUser').textContent = (me.user.name || '').split(' ')[0];
      $('#railUser').title = me.user.name + ' — ' + (ROLE_LABEL[me.user.role] || me.user.role);
      await boot();
      startIdleWatch();
    } else {
      const st = await api('auth.status');
      if (st && st.ok && st.needsSetup) { showSetup(); return; }
      $('#loginScreen').hidden = false; await showLogin();
    }
  };

  init();
})();
