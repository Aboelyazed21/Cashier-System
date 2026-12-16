'use strict';
/*
 * The paper a receipt bitmap is printed on, and what happens when the barcode cannot be drawn.
 *
 * Two defects are pinned here. The page used to be asked for as "80mm auto": a browser drops that as
 * invalid, so the receipt fell back to the printer's own sheet (a full A4-height page for the sale
 * receipt, a Letter page with the bitmap stretched across 216mm for the collection receipt). And a
 * document number that Code 128B cannot encode (an Arabic invoice prefix, which is a setting the shop
 * owner can type) threw inside the print handler, so the print button did nothing at all.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const RI = require('../renderer/receipt-image.js');

const APP = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');

test('80mm paper gets a 72mm page: 576 dots at 8 dots per millimetre', () => {
  assert.strictEqual(RI.printPageCss(576, 576, 480), '@page{size:72mm 60.3mm;margin:0}');
});

test('58mm paper gets a 48mm page: 384 dots at 8 dots per millimetre', () => {
  assert.strictEqual(RI.printPageCss(384, 384, 400), '@page{size:48mm 50.3mm;margin:0}');
});

test('the page is as tall as the receipt, so one receipt is one page', () => {
  const tall = RI.printPageCss(576, 576, 1600);
  assert.match(tall, /size:72mm 200\.3mm/, 'a long receipt asks for exactly its own height');
  const short = RI.printPageCss(576, 576, 320);
  assert.match(short, /size:72mm 40\.3mm/);
});

test('a drawing that is not the receipt bitmap gets the width only', () => {
  assert.strictEqual(RI.printPageCss(576, 1200, 900), '@page{size:72mm;margin:0}');
  assert.strictEqual(RI.printPageCss(576), '@page{size:72mm;margin:0}');
});

test('no setting falls back to 80mm paper rather than to a broken page', () => {
  assert.match(RI.printPageCss(0), /^@page\{size:72mm/);
  assert.match(RI.printPageCss(undefined, 576, 480), /^@page\{size:72mm/);
});

test('a page size is never zero or negative', () => {
  assert.match(RI.printPageCss(200, 200, 1), /size:25mm 0\.4mm/);
});

test('Code 128B refuses an Arabic document number, which is what broke the print', () => {
  assert.throws(() => RI.code128b('ف-00172'), /Code 128B/);
  assert.doesNotThrow(() => RI.code128b('INV-00172'));
});

test('the print path retries the same receipt without a barcode instead of dying', () => {
  const start = APP.indexOf('const printModelRaster = (model) => {');
  const body = APP.slice(start, start + 1400);
  assert.match(body, /catch \(e\)/, 'the drawing is guarded');
  assert.match(body, /\{ \.\.\.model, barcode: null \}/, 'the receipt is drawn again without the barcode');
  assert.match(body, /toast\('الإيصال اتطبع من غير باركود/, 'and he is told the barcode is missing');
  assert.match(body, /if \(!shot\) \{ window\.print\(\);/, 'a total failure still falls back to the page itself');
});

test('the receipt screen\'s own page rule steps aside while the bitmap prints', () => {
  const start = APP.indexOf('const printImageRaster = (dataUrl, dots, imgW, imgH) => {');
  const body = APP.slice(start, start + 2200);
  assert.match(body, /const screenPage = document\.getElementById\('rcPage'\)/, 'the screen rule is found');
  assert.match(body, /screenPage\.textContent = ''/, 'and cleared, so it cannot outrank the bitmap page');
  assert.match(body, /screenPage\.textContent = screenPageCss/, 'then put back');
});

test('the bitmap is never taken away on a short timer', () => {
  const start = APP.indexOf('const printImageRaster = (dataUrl, dots, imgW, imgH) => {');
  const body = APP.slice(start, start + 2200);
  assert.doesNotMatch(body, /setTimeout\(done, 1200\)/, 'the old 1.2s cleanup is gone');
  assert.match(body, /window\.addEventListener\('afterprint', done\)/, 'the end of the print is what cleans up');
  assert.match(body, /setTimeout\(done, 5 \* 60 \* 1000\)/, 'with a long safety net only');
});

test('the first line of a receipt is not sliced off the top of the paper', () => {
  const SRC = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'receipt-image.js'), 'utf8');
  assert.match(SRC, /const run = \(c\) => \{ y = pad \+ Math\.round\(20 \* k\)/, 'the drawing starts a line below the padding');
});
