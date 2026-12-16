'use strict';
/*
 * FR-009 guard: every print path is known, and every receipt document closes with the CORTX lines.
 * If someone adds a new window.print() call site, this test fails until that path is reviewed.
 * Run with `npm test`.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.css'), 'utf8');

/* the print paths in the renderer, reviewed one by one */
/* the print paths in the renderer, reviewed one by one.
   The two modal buttons used to carry an inline onclick="window.print()"; they now share
   id="printModalBtn" with a handler that adds the print-modal class, so they are told apart by
   their own label. Reviewed again when that change landed. */
const PRINT_PATHS = [
  /* the sales receipt prints as a bitmap at the printer's dot width, because a text-mode thermal
     printer turns every Arabic character into "?" (its code page has no Arabic) */
  { where: 'const printModelRaster = (model) => {', document: 'receipts: the bitmap printer itself', brand: true },
  { where: 'if (!RI) { window.print(); return; }', document: 'receipts: last resort when the bitmap module is missing', brand: true },
  { where: 'const printReceiptRaster = (inv) => {', document: 'sales receipt (fallback when the bitmap module is missing)', brand: true },
  { where: 'const printCollectRaster = (payment, balanceCents) => {', document: 'collection receipt (fallback when the bitmap module is missing)', brand: true },
  { where: "try { window.print(); } catch (e) { toast(", document: 'both receipts print as a bitmap, once it has decoded', brand: true },
  { where: "if (!shot) { window.print(); return { ok: false, error: window.__printError }; }", document: 'receipt bitmap could not be drawn at all: print the page itself', brand: true },
  { where: "if (t.id === 'printBtn') { if (state.lastReceipt) printReceiptRaster(state.lastReceipt); else window.print(); return; }", document: 'sales receipt screen button', brand: true },
  /* the shift report and the reports centre follow their filters, so they are drawn to a canvas in
     the renderer from their own markup and printed as that one bitmap: no text reaches the printer,
     and the path is the same in the browser build and in the desktop shell */
  { where: "printRegionRaster('#shiftPrintDoc')", document: 'shift report as a bitmap', brand: false },
  { where: "printRegionRaster('#repPrintDoc')", document: 'reports centre as a bitmap', brand: false },
  /* last resort only, if drawing the document to a canvas throws: the browser prints the page itself */
  { where: 'window.print();\n      return { ok: false, error: e && e.message ? e.message : String(e) };', document: 'captured document (fallback: the canvas could not be drawn)', brand: false },
];

test('the brand lines are defined once and used by every receipt renderer', () => {
  assert.strictEqual((APP.match(/CORTX للبرمجيات/g) || []).length, 1, 'the company name is written once');
  assert.strictEqual((APP.match(/01067815669/g) || []).length, 1, 'the phone number is written once');
  assert.match(APP, /const BRAND_LINES = \['CORTX للبرمجيات', '01067815669'\]/);
  assert.match(APP, /const receiptBrand = \(id\)/, 'one renderer for the block');
});

test('both receipt documents render the brand block', () => {
  const calls = (APP.match(/\$\{receiptBrand\(/g) || []).length;
  assert.strictEqual(calls, 2, 'two call sites: the sales receipt and the collection receipt');
  const sales = APP.slice(APP.indexOf('const showReceipt = (inv) =>'), APP.indexOf('const showReceipt = (inv) =>') + 2600);
  assert.match(sales, /receiptBrand\('receiptBrand'\)/, 'the sales receipt carries it');
  const collect = APP.slice(APP.indexOf('إيصال تحصيل ${esc(p.number)}'), APP.indexOf('إيصال تحصيل ${esc(p.number)}') + 2200);
  assert.match(collect, /receiptBrand\('collectBrand'\)/, 'the collection receipt carries it');
});

test('every print call site is on the reviewed list', () => {
  const sites = [];
  for (let i = APP.indexOf('window.print()'); i !== -1; i = APP.indexOf('window.print()', i + 1)) sites.push(i);
  assert.ok(sites.length > 0, 'the renderer still prints something');
  /* every window.print() has to sit inside one of the reviewed snippets above, so a new print path
     anywhere in the renderer fails this test until someone has looked at it */
  const spans = PRINT_PATHS.flatMap((p) => {
    const out = [];
    for (let i = APP.indexOf(p.where); i !== -1; i = APP.indexOf(p.where, i + 1)) out.push([i, i + p.where.length]);
    return out;
  });
  const unreviewed = sites.filter((at) => !spans.some(([a, b]) => at >= a && at < b));
  assert.deepStrictEqual(unreviewed.map((at) => APP.slice(Math.max(0, at - 70), at + 24)), [],
    'a print path was added or removed: review it and update this list');
});

test('a printed dialog is printed as the document, not as the page behind it', () => {
  assert.match(CSS, /body:has\(\.modal-layer:not\(\[hidden\]\)\):not\(\.print-raster\) #modalLayer\{display:block!important/,
    'the 80mm block hides the dialog layer; the document print has to win it back');
  assert.match(CSS, /body:has\(\.modal-layer:not\(\[hidden\]\)\):not\(\.print-raster\) \.modal-actions,\s*\n\s*body:has\(\.modal-layer:not\(\[hidden\]\)\):not\(\.print-raster\) \.pay-err\{display:none!important\}/,
    'buttons and error lines never print');
  assert.match(CSS, /\.rc-brand\{[^}]*break-inside:avoid/, 'the footer never splits across paper');
});
