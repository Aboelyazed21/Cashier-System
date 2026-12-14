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
  /* the sales receipt now prints as a bitmap at the printer's dot width, because a text-mode thermal
     printer turns every Arabic character into "?" (its code page has no Arabic). Reviewed when that
     landed: the fallback when the bitmap module is missing, and the print of the bitmap itself. */
  /* each printer function falls back to the plain print path if the bitmap module is missing */
  { where: 'const printModelRaster = (model) => {', document: 'receipts: the bitmap printer itself', brand: true },
  { where: 'const printReceiptRaster = (inv) => {', document: 'sales receipt (fallback when the bitmap module is missing)', brand: true },
  { where: 'const printCollectRaster = (payment, balanceCents) => {', document: 'collection receipt (fallback when the bitmap module is missing)', brand: true },
  { where: 'setTimeout(() => { window.print(); setTimeout(done, 1200); }, 60);', document: 'both receipts print as a bitmap', brand: true },
  { where: "t.id === 'printBtn'", document: 'sales receipt screen button', brand: true },
  /* the shift report and the reports centre follow their filters, so they are captured from the
     window and printed as a bitmap: text never reaches the printer there either */
  { where: "printRegionRaster('#shiftPrintDoc')", document: 'shift report as a bitmap', brand: false },
  { where: "printRegionRaster('#repPrintDoc')", document: 'reports centre as a bitmap', brand: false },
  /* the capture path falls back to the plain print when there is no capture bridge (web build) or
     the capture comes back empty */
  { where: "if (!bridge) { window.print(); return { ok: false, error: 'no capture in this build' }; }", document: 'captured document (fallback: no capture bridge)', brand: false },
  { where: "if (!target) { window.print(); return { ok: false, error: 'nothing to print' }; }", document: 'captured document (fallback: nothing to print)', brand: false },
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
  const sites = APP.split('window.print()').length - 1;
  assert.strictEqual(sites, PRINT_PATHS.length, 'a print path was added or removed: review it and update this list');
  for (const p of PRINT_PATHS) {
    assert.ok(APP.includes(p.where), 'missing reviewed print path: ' + p.document + ' (' + p.where + ')');
  }
});

test('a printed dialog is printed as the document, not as the page behind it', () => {
  assert.match(CSS, /body:has\(\.modal-layer:not\(\[hidden\]\)\) #modalLayer\{display:block!important/,
    'the 80mm block hides the dialog layer; the document print has to win it back');
  assert.match(CSS, /body:has\(\.modal-layer:not\(\[hidden\]\)\) \.modal-actions,\s*\n\s*body:has\(\.modal-layer:not\(\[hidden\]\)\) \.pay-err\{display:none!important\}/,
    'buttons and error lines never print');
  assert.match(CSS, /\.rc-brand\{[^}]*break-inside:avoid/, 'the footer never splits across paper');
});
