'use strict';
const test = require('node:test');
const assert = require('node:assert');
const B = require('../src/backup-json');

const good = () => B.buildDocument({
  users: [{ id: 1, name: 'حماده', role: 'admin' }],
  products: [{ id: 1, name: 'شاكوش', qty_milli: 4000 }],
  invoices: [{ id: 1, total_cents: 13000 }],
  settings: [{ key: 'store_name', value: 'من الإبرة للصاروخ' }],
  invoice_lines: [{ id: 1, invoice_id: 1 }],
}, { appVersion: '1.0.0', exportedAt: '2026-12-15T08:00:00.000Z' });

test('the document carries a format marker, a version and an export time', () => {
  const d = good();
  assert.equal(d.format, B.FORMAT);
  assert.equal(d.format_version, B.FORMAT_VERSION);
  assert.equal(d.exported_at, '2026-12-15T08:00:00.000Z');
  assert.equal(d.app_version, '1.0.0');
  assert.deepEqual(d.counts, { users: 1, products: 1, invoices: 1, settings: 1, invoice_lines: 1 });
  assert.equal(d.tables.users.length, 1);
});

test('buildDocument keeps every table it is given and invents none', () => {
  const d = B.buildDocument({ a: [{ x: 1 }], b: [] });
  assert.deepEqual(Object.keys(d.tables), ['a', 'b']);
  assert.deepEqual(d.counts, { a: 1, b: 0 });
});

test('a file this app wrote is accepted and reports its counts', () => {
  const v = B.parseJsonText(JSON.stringify(good()), { appVersion: '1.0.0' });
  assert.equal(v.ok, true, v.error);
  assert.deepEqual(v.counts, { users: 1, products: 1, invoices: 1, settings: 1, invoice_lines: 1 });
  assert.equal(v.exportedAt, '2026-12-15T08:00:00.000Z');
  assert.equal(v.warning, null);
});

test('a file from a newer format version is refused by name, not half-imported', () => {
  const d = good(); d.format_version = 2;
  const v = B.validateDocument(d);
  assert.equal(v.ok, false);
  assert.equal(v.code, 'newer');
  assert.match(v.error, /أحدث/);
});

test('a newer app version imports with a warning, an older one without', () => {
  const newer = good(); newer.app_version = '2.0.0';
  const v1 = B.validateDocument(newer, { appVersion: '1.10.0' });
  assert.equal(v1.ok, true);
  assert.match(v1.warning, /أحدث/);
  const older = good(); older.app_version = '0.9.0';
  const v2 = B.validateDocument(older, { appVersion: '1.0.0' });
  assert.equal(v2.ok, true);
  assert.equal(v2.warning, null);
});

test('versions compare as numbers, so 1.10 is after 1.9', () => {
  assert.equal(B.cmpVersions('1.10.0', '1.9.0'), 1);
  assert.equal(B.cmpVersions('1.9.0', '1.10.0'), -1);
  assert.equal(B.cmpVersions('1.0.0', '1.0.0'), 0);
});

test('anything that is not this app’s backup is refused', () => {
  for (const bad of [null, 42, 'x', [], {}, { format: 'other' }, { format: B.FORMAT }]) {
    const v = B.validateDocument(bad);
    assert.equal(v.ok, false, JSON.stringify(bad));
    assert.ok(v.error && v.error.length > 5);
  }
});

test('a missing required table is named', () => {
  const d = good(); delete d.tables.settings;
  const v = B.validateDocument(d);
  assert.equal(v.ok, false);
  assert.equal(v.code, 'missing_tables');
  assert.match(v.error, /settings/);
});

test('a file with no users or no settings is refused', () => {
  const noUsers = good(); noUsers.tables.users = [];
  assert.equal(B.validateDocument(noUsers).code, 'no_users');
  const noSettings = good(); noSettings.tables.settings = [];
  assert.equal(B.validateDocument(noSettings).code, 'no_settings');
});

test('a table that is not a list of objects is refused', () => {
  const a = good(); a.tables.invoice_lines = 'nope';
  assert.equal(B.validateDocument(a).code, 'bad_table');
  const b = good(); b.tables.products = [1, 2];
  assert.equal(B.validateDocument(b).code, 'bad_row');
  const c = good(); c.tables.products = 'nope';
  assert.equal(B.validateDocument(c).code, 'missing_tables');
});

test('broken JSON, an empty file and an oversized file each say what is wrong', () => {
  assert.equal(B.parseJsonText('{oops').code, 'bad_json');
  assert.equal(B.parseJsonText('').code, 'empty');
  const big = JSON.stringify(good());
  const v = B.parseJsonText(big, { maxBytes: 10 });
  assert.equal(v.ok, false);
  assert.equal(v.code, 'too_big');
});

test('a real round trip keeps every row and every value', () => {
  const rows = {
    users: [{ id: 7, name: 'حماده', email: 'm@x', role: 'cashier', is_active: 1 }],
    products: [{ id: 3, name: 'صاروخ ٦٠ وات', image: 'data:image/png;base64,AAA', qty_milli: 1500 }],
    invoices: [{ id: 9, number: 'INV-9', total_cents: 179000, note: null }],
    settings: [{ key: 'currency', value: 'EGP' }],
  };
  const back = JSON.parse(JSON.stringify(B.buildDocument(rows)));
  const v = B.validateDocument(back);
  assert.equal(v.ok, true);
  assert.deepEqual(back.tables, rows);
  assert.deepEqual(v.counts, { users: 1, products: 1, invoices: 1, settings: 1 });
});
