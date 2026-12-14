'use strict';
/* FR-006 — importing a purchase invoice from a spreadsheet.
   The parser runs where the database is (Electron main process or the dev server), never in the
   browser, so the shop needs no network and no CDN: `xlsx` is already a local dependency of the app.
   Nothing here writes to the database. The screen shows the preview, and the invoice is created by
   the same commitPurchase() path the manual form uses. */
const XLSX = require('xlsx');

/* The template's column names are a contract: they are written into the .xlsx and documented in
   the dialog. Old files that used the English names are still accepted. */
const PURCHASE_COLUMNS = ['كود الصنف', 'الباركود', 'الكمية', 'سعر الشراء'];
const ALIASES = {
  sku: ['كود الصنف', 'الكود', 'sku', 'SKU', 'code'],
  barcode: ['الباركود', 'باركود', 'barcode', 'Barcode'],
  qty: ['الكمية', 'كمية', 'qty', 'quantity', 'Quantity'],
  price: ['سعر الشراء', 'سعر الشراء للوحدة', 'السعر', 'price', 'cost', 'unit_price'],
};
const MAX_BYTES = 5 * 1024 * 1024;

function pick(row, names) {
  for (const n of names) {
    if (row[n] !== undefined && row[n] !== null && String(row[n]).trim() !== '') return row[n];
  }
  return undefined;
}

function readRows(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) return [];
  return XLSX.utils.sheet_to_json(ws, { defval: '', raw: true });
}

/* quantity: a positive whole number of units. price: a positive number of pounds. */
function parseQty(value) {
  if (typeof value === 'number') return Number.isInteger(value) && value > 0 ? value : null;
  const s = String(value == null ? '' : value).trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isInteger(n) && n > 0 ? n : null;
}
function parsePriceCents(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.round(value * 100) : null;
  const s = String(value == null ? '' : value).trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? Math.round(n * 100) : null;
}

/* Every row is checked on its own and reported with its spreadsheet row number (the header is
   row 1, so the first data row is row 2). A row that cannot be matched to exactly one existing
   product is rejected — this importer never invents a product. */
function parsePurchaseRows(db, rows) {
  const valid = [];
  const rejected = [];
  const bySku = new Map();
  const byBarcode = new Map();
  for (const p of db.prepare('SELECT id, sku, barcode, custom_barcode, name, is_active FROM products').all()) {
    if (p.sku) bySku.set(String(p.sku).trim().toLowerCase(), p);
    for (const b of [p.barcode, p.custom_barcode]) if (b) byBarcode.set(String(b).trim(), p);
  }
  (rows || []).forEach((row, i) => {
    const rowNo = i + 2;
    const sku = pick(row, ALIASES.sku);
    const barcode = pick(row, ALIASES.barcode);
    const qtyRaw = pick(row, ALIASES.qty);
    const priceRaw = pick(row, ALIASES.price);
    if (sku === undefined && barcode === undefined && qtyRaw === undefined && priceRaw === undefined) return; // empty line
    const label = sku !== undefined ? String(sku).trim() : String(barcode || '').trim();
    if (sku === undefined && barcode === undefined) {
      rejected.push({ row: rowNo, reason: 'الصنف مش محدد: اكتب كود الصنف أو الباركود' });
      return;
    }
    let product = sku !== undefined ? bySku.get(String(sku).trim().toLowerCase()) : null;
    if (!product && barcode !== undefined) product = byBarcode.get(String(barcode).trim()) || null;
    if (!product) {
      rejected.push({ row: rowNo, reason: 'مفيش صنف بالكود أو الباركود: ' + label });
      return;
    }
    if (!product.is_active) {
      rejected.push({ row: rowNo, reason: 'الصنف متوقف: ' + product.name });
      return;
    }
    const qty = parseQty(qtyRaw);
    if (qty === null) {
      rejected.push({ row: rowNo, reason: 'الكمية لازم تكون رقم صحيح أكبر من صفر (' + product.name + ')' });
      return;
    }
    const price = parsePriceCents(priceRaw);
    if (price === null) {
      rejected.push({ row: rowNo, reason: 'سعر الشراء لازم يكون رقم أكبر من صفر (' + product.name + ')' });
      return;
    }
    valid.push({ row: rowNo, product_id: product.id, name: product.name, sku: product.sku, qty, qty_milli: qty * 1000, unit_cost_cents: price, line_total_cents: price * qty });
  });
  const total_cents = valid.reduce((s, r) => s + r.line_total_cents, 0);
  return { ok: true, valid, rejected, total_cents, valid_count: valid.length, rejected_count: rejected.length };
}

/* Parse an uploaded file end to end. `base64` is what the screen sends: the file never leaves the
   machine, it just crosses the IPC/HTTP boundary to the process that owns the database. */
function parsePurchaseFile(db, base64) {
  let buffer;
  try {
    buffer = Buffer.from(String(base64 || ''), 'base64');
  } catch (e) {
    return { ok: false, error: 'الملف مش مقروء' };
  }
  if (!buffer.length) return { ok: false, error: 'اختار ملف Excel الأول' };
  if (buffer.length > MAX_BYTES) return { ok: false, error: 'الملف أكبر من ٥ ميجا' };
  let rows;
  try {
    rows = readRows(buffer);
  } catch (e) {
    return { ok: false, error: 'الملف مش ملف Excel صالح (.xlsx)' };
  }
  if (!rows.length) return { ok: false, error: 'الملف فاضي' };
  return parsePurchaseRows(db, rows);
}

const TEMPLATE_NAME = 'نموذج-استيراد-فواتير-المشتريات.xlsx';
function templatePath(dir) { return require('path').join(dir, TEMPLATE_NAME); }

/* Writes the template next to the database so the shop can always find it. */
function writeTemplate(dir) {
  const fs = require('fs');
  const path = require('path');
  fs.mkdirSync(dir, { recursive: true });
  const file = templatePath(dir);
  const rows = [{ 'كود الصنف': 'SKU-1001', 'الباركود': '6221001000011', 'الكمية': 10, 'سعر الشراء': 210.5 }];
  const ws = XLSX.utils.json_to_sheet(rows, { header: PURCHASE_COLUMNS });
  ws['!cols'] = [{ wch: 16 }, { wch: 18 }, { wch: 10 }, { wch: 14 }];
  const wb = XLSX.utils.book_new();
  if (!wb.Workbook) wb.Workbook = {};
  wb.Workbook.Views = [{ RTL: true }];
  XLSX.utils.book_append_sheet(wb, ws, 'بنود الفاتورة');
  XLSX.writeFile(wb, file);
  return { ok: true, path: file, name: TEMPLATE_NAME, columns: PURCHASE_COLUMNS };
}

module.exports = { PURCHASE_COLUMNS, readRows, parsePurchaseRows, parsePurchaseFile, writeTemplate, templatePath, TEMPLATE_NAME };
