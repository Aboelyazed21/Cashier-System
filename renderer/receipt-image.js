'use strict';
/*
 * The receipt as a bitmap.
 *
 * A thermal printer in text mode prints whatever glyphs its own code page has, and most of them have
 * no Arabic at all: the driver turns every Arabic character into "?" while digits and Latin survive.
 * No font installed on the PC can fix that, because the text never reaches a renderer. So the receipt
 * is drawn here, in the app, at the printer's own dot width, and printed as one image: what the
 * printer receives is pixels, and pixels cannot be defeated by a code page.
 *
 * buildReceiptModel() is pure and unit-tested; renderReceipt() needs a canvas (browser or Electron).
 */
(function (root) {
  const WIDTHS = { 80: 576, 58: 384 };

  const money = (cents) => (Math.round(Number(cents || 0)) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const qtyText = (milli) => {
    const n = Number(milli || 0) / 1000;
    return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
  };
  const stamp = (iso) => {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const two = (n) => String(n).padStart(2, '0');
    return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`;
  };

  /* Everything the receipt says, in the order it says it. No drawing, no fonts: this is the part a
     test can pin, so the printed receipt cannot quietly lose a line. */
  function buildReceiptModel(inv, settings, brandLines) {
    const shop = settings || {};
    const brand = brandLines || ['CORTX للبرمجيات', '01067815669'];
    const lines = (inv && inv.lines ? inv.lines : []).map((l) => ({
      name: String(l.name || ''),
      sub: `${qtyText(l.qty_milli)} ${l.unit_name || ''} × ${money(l.unit_price_cents)}`,
      amount: money(l.line_total_cents),
    }));
    const pay = [];
    if (inv && inv.paid_cash_cents) pay.push('كاش ' + money(inv.paid_cash_cents));
    if (inv && inv.paid_card_cents) pay.push('كارت ' + money(inv.paid_card_cents));
    if (inv && inv.credit_cents) pay.push('آجل ' + money(inv.credit_cents));
    return {
      shop: {
        name: String(shop.store_name || ''),
        address: String(shop.store_address || ''),
        phone: String(shop.store_phone || ''),
      },
      meta: [
        { label: 'فاتورة', value: String((inv && inv.number) || '') },
        { label: 'التاريخ', value: stamp(inv && inv.created_at) },
        { label: 'الكاشير', value: String((inv && inv.cashier_name) || '') },
      ].concat(inv && inv.customer_name ? [{ label: 'العميل', value: String(inv.customer_name) }] : [])
        .concat(inv && inv.status === 'cancelled' ? [{ label: 'الحالة', value: 'ملغية' }] : []),
      items: lines,
      totals: [
        { label: 'المجموع', value: money(inv && inv.subtotal_cents) },
        { label: 'الخصم', value: money(inv && inv.discount_cents) },
      ],
      grand: { label: 'الإجمالي', value: money(inv && inv.total_cents) + ' ج.م' },
      pay: { label: 'الدفع', value: pay.join(' · ') || '—' },
      foot: 'شكرًا لتعاملكم معانا',
      brand: [String(brand[0] || ''), String(brand[1] || '')],
      barcode: { value: String((inv && inv.number) || '') },
    };
  }

  /* The customer collection receipt (إيصال تحصيل) on the same paper. Its rows are label/value pairs,
     not sale lines, so it fills the same model shape with `title` and no items. */
  function buildCollectModel(payment, balanceCents, settings, brandLines) {
    const shop = settings || {};
    const brand = brandLines || ['CORTX للبرمجيات', '01067815669'];
    const p = payment || {};
    const methodLabel = p.method === 'cash' ? 'نقدي' : p.method === 'card' ? 'كارت' : p.method === 'wallet' ? 'محفظة' : String(p.method || '');
    const meta = [
      { label: 'رقم الإيصال', value: String(p.number || '') },
      { label: 'التاريخ', value: stamp(p.created_at) },
      { label: 'العميل', value: String(p.customer_name || '') },
      { label: 'طريقة الدفع', value: methodLabel },
      { label: 'الكاشير', value: String(p.user_name || '') },
    ];
    if (p.note) meta.push({ label: 'ملاحظة', value: String(p.note) });
    return {
      shop: {
        name: String(shop.store_name || ''),
        address: String(shop.store_address || ''),
        phone: String(shop.store_phone || ''),
      },
      title: 'إيصال تحصيل',
      meta,
      items: [],
      totals: [],
      grand: { label: 'المبلغ المحصل', value: money(p.amount_cents) + ' ج.م' },
      pay: { label: 'المتبقي على العميل', value: money(balanceCents) + ' ج.م' },
      foot: 'شكرًا لتعاملكم معانا',
      brand: [String(brand[0] || ''), String(brand[1] || '')],
      barcode: { value: String(p.number || '') },
    };
  }

  /* Code 128 set B, as the width of each bar/space in modules. Every symbol is six elements adding up
     to 11 modules, except the stop symbol which is seven adding up to 13. The barcode on the receipt is
     drawn from this table straight into the same bitmap the printer receives, so it cannot be lost by
     a font or a code page the way Arabic text would be. */
  const C128 = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
    '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
    '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
    '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
    '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
    '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
    '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
    '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
    '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
    '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
    '114131', '311141', '411131', '211412', '211214', '211232', '2331112'];
  const C128_START_B = 104, C128_STOP = 106;

  /* Code 128B: start, one symbol per character, a modulo-103 checksum, then stop. Returns the module
     bits (1 = bar) and how many modules wide the symbol is. */
  function code128b(text) {
    const chars = Array.from(String(text));
    const values = [C128_START_B];
    for (const ch of chars) {
      const code = ch.charCodeAt(0);
      if (code < 32 || code > 126) throw new Error('Code 128B cannot encode ' + JSON.stringify(ch));
      values.push(code - 32);
    }
    let sum = C128_START_B;
    values.slice(1).forEach((v, i) => { sum += v * (i + 1); });
    values.push(sum % 103);
    values.push(C128_STOP);
    let bits = '';
    for (const v of values) {
      const pat = C128[v];
      for (let i = 0; i < pat.length; i++) bits += (i % 2 === 0 ? '1' : '0').repeat(Number(pat[i]));
    }
    return { bits, modules: bits.length, values };
  }

  /* Draw the model at exactly `width` dots. Every measurement is a fraction of the width, so 384 and
     576 produce the same receipt at different resolution rather than two different layouts. */
  function renderReceipt(model, opts) {
    const o = opts || {};
    const W = Math.max(200, Math.round(o.width || WIDTHS[80]));
    const k = W / 576;                       // scale factor against the 80mm reference
    const pad = Math.round(14 * k);
    const font = (px, weight) => `${weight || 400} ${Math.max(7, Math.round(px * k))}px "Segoe UI", "Noto Naskh Arabic", "Tahoma", "Arial", sans-serif`;
    const canvas = o.canvas || (typeof document !== 'undefined' ? document.createElement('canvas') : null);
    if (!canvas || !canvas.getContext) throw new Error('renderReceipt needs a canvas');
    const ctx = canvas.getContext('2d');
    const maxW = W - pad * 2;

    /* measure pass: the height depends on how the Arabic names wrap */
    const plan = [];
    const push = (draw) => plan.push(draw);
    /* Text is drawn on an alphabetic baseline, so a first line based at `pad` put its ascenders
       above the top of the paper: the shop's own name came out with its top sliced off on every
       receipt. The first baseline starts one line below the padding instead. */
    let y = pad + Math.round(20 * k);

    const center = (text, px, weight, gapAfter) => push((c) => {
      c.font = font(px, weight);
      c.textAlign = 'center';
      c.direction = 'rtl';
      c.fillText(text, W / 2, y);
      y += Math.round(px * k * 1.35) + Math.round((gapAfter || 0) * k);
    });
    const row = (label, value, px, weight, gapAfter) => push((c) => {
      c.font = font(px, weight);
      c.textAlign = 'right';
      c.direction = 'rtl';
      c.fillText(label, W - pad, y);
      c.textAlign = 'left';
      c.direction = 'ltr';
      c.fillText(value, pad, y);
      y += Math.round(px * k * 1.4) + Math.round((gapAfter || 0) * k);
    });
    const rule = (gapAfter) => push((c) => {
      c.beginPath();
      c.moveTo(pad, y + 2);
      c.lineTo(W - pad, y + 2);
      c.stroke();
      y += 8 + Math.round((gapAfter || 0) * k);
    });
    const wrapped = (text, px, weight, align, gapAfter) => push((c) => {
      c.font = font(px, weight);
      c.textAlign = align || 'right';
      c.direction = 'rtl';
      const words = String(text).split(/\s+/);
      let line = '';
      const out = [];
      for (const w of words) {
        const t = line ? line + ' ' + w : w;
        if (c.measureText(t).width > maxW && line) { out.push(line); line = w; } else line = t;
      }
      if (line) out.push(line);
      for (const l of out) { c.fillText(l, align === 'center' ? W / 2 : W - pad, y); y += Math.round(px * k * 1.35); }
      y += Math.round((gapAfter || 0) * k);
    });

    if (model.shop.name) center(model.shop.name, 21, 700, 3);
    if (model.shop.address) wrapped(model.shop.address, 13, 400, 'center', 0);
    /* the phone number is Latin digits: draw it left-to-right so the groups keep their order */
    if (model.title) center(model.title, 15, 700, 6);
    if (model.shop.phone) push((c) => {
      c.font = font(13, 400);
      c.textAlign = 'center';
      c.direction = 'ltr';
      c.fillText('ت: ' + model.shop.phone, W / 2, y);
      y += Math.round(13 * k * 1.35) + Math.round(6 * k);
    });
    rule(6);
    for (const m of model.meta) row(m.label, m.value, 13, 400, 1);
    rule(6);
    if (model.items.length) {
      for (const it of model.items) {
        wrapped(it.name, 14, 600, 'right', 0);
        row(it.sub, it.amount, 12.5, 400, 2);
      }
      rule(6);
    }
    for (const t of model.totals) row(t.label, t.value, 13, 400, 1);
    row(model.grand.label, model.grand.value, 17, 700, 3);
    row(model.pay.label, model.pay.value, 12.5, 400, 8);
    center(model.foot, 12.5, 400, 8);
    /* The barcode sits above the brand line, with the number printed underneath it, both inside the
       same bitmap. Module width is computed from the paper: never below 2 dots, with 10 modules of
       quiet zone on each side, so it stays scannable on 80mm paper at 203dpi. */
    if (model.barcode && model.barcode.value) push((c) => {
      const value = String(model.barcode.value);
      const sym = code128b(value);
      const quiet = 10;
      const modules = sym.modules + quiet * 2;
      const module = Math.max(2, Math.min(6, Math.floor((W - pad * 2) / modules)));
      const barH = Math.round(46 * k);
      const startX = Math.round((W - (sym.modules + quiet * 2) * module) / 2) + quiet * module;
      let x = startX;
      for (const bit of sym.bits) {
        if (bit === '1') c.fillRect(x, Math.round(y), module, barH);
        x += module;
      }
      /* the digits sit clear of the bars: an alphabetic baseline 16 dots below them leaves room for
         the cap height, so nothing overlaps and the barcode keeps its own white space */
      y += barH + Math.round(16 * k);
      c.font = font(13, 400);
      c.textAlign = 'center';
      c.direction = 'ltr';
      c.fillText(value, W / 2, y);
      y += Math.round(13 * k * 1.35) + Math.round(8 * k);
    });
    rule(6);
    center(model.brand[0], 12, 700, 0);
    push((c) => {
      c.font = font(12, 400);
      c.textAlign = 'center';
      c.direction = 'ltr';
      c.fillText(model.brand[1], W / 2, y);
      y += Math.round(12 * k * 1.35);
    });
    /* the plan advances `y` as it draws, so the height is only known after a dry run: draw once on a
       scratch surface to measure, then size the real canvas and draw again */
    const run = (c) => { y = pad + Math.round(20 * k); for (const draw of plan) draw(c); return y; };
    const scratch = typeof document !== 'undefined' ? document.createElement('canvas') : canvas;
    scratch.width = W;
    scratch.height = 4000;
    const measured = Math.ceil(run(scratch.getContext('2d')) + pad);
    const height = Math.max(measured, Math.round(120 * k));

    canvas.width = W;
    canvas.height = height;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, height);
    ctx.fillStyle = '#000';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = Math.max(1, Math.round(k));
    ctx.textBaseline = 'alphabetic';
    run(ctx);
    return { canvas, width: W, height };
  }

  /* The sheet of paper a receipt bitmap is printed on. A 203dpi thermal head puts 8 dots in a
     millimetre, so a 576-dot bitmap is 72mm of paper and a 384-dot one is 48mm. The page is cut to
     that printable width, never to the 80mm outer width, so the driver has no reason to crop the
     right edge (which is where the amounts sit on an Arabic receipt). The page is exactly as tall as
     the bitmap, so one receipt is one page and the printer stops feeding at the end of it instead of
     pulling a full sheet through. */
  function printPageCss(dots, imgW, imgH) {
    const d = Math.max(200, Math.round(Number(dots) || WIDTHS[80]));
    const widthMM = Math.round((d / 8) * 10) / 10;
    const asWide = Number(imgW) === d && Number(imgH) > 0;
    const heightMM = asWide ? Math.round((Number(imgH) / 8 + 0.3) * 10) / 10 : 0;
    return '@page{size:' + widthMM + 'mm' + (heightMM ? ' ' + heightMM + 'mm' : '') + ';margin:0}';
  }

  const api = { buildReceiptModel, buildCollectModel, renderReceipt, code128b, C128, WIDTHS, money, stamp, printPageCss };
  root.ReceiptImage = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
