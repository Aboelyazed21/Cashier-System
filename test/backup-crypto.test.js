'use strict';
/* The passphrase-protected backup: AES-GCM under a PBKDF2 key, with the parameters carried in the
   file so it can still be opened later. Run with `npm test`. */
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/backup-crypto');
const B = require('../src/backup-json');

const DOC = JSON.stringify(B.buildDocument({
  users: [{ id: 1, name: 'حماده' }],
  products: [{ id: 2, name: 'صاروخ' }],
  invoices: [{ id: 3, total_cents: 179000 }],
  settings: [{ key: 'store_name', value: 'من الإبرة للصاروخ' }],
}, { appVersion: '1.0.0' }), null, 2);

test('a file written with a passphrase opens with it and carries the right parameters', async () => {
  const enc = await C.encryptText(DOC, 'correct horse battery');
  assert.strictEqual(enc.ok, true, enc.error);
  const env = enc.envelope;
  assert.strictEqual(env.format, 'minibra-pos-enc');
  assert.strictEqual(env.format_version, 1);
  assert.strictEqual(env.kdf.name, 'PBKDF2');
  assert.ok(env.kdf.iterations >= 100000);
  assert.ok(env.kdf.salt && env.cipher.iv && env.payload);
  const dec = await C.decryptText(env, 'correct horse battery');
  assert.strictEqual(dec.ok, true, dec.error);
  assert.strictEqual(dec.text, DOC);
});

test('the encrypted file does not contain the data or the passphrase', async () => {
  const enc = await C.encryptText(DOC, 'correct horse battery');
  const text = JSON.stringify(enc.envelope);
  assert.ok(!text.includes('صاروخ'), 'no product name in the file');
  assert.ok(!text.includes('من الإبرة للصاروخ'), 'no shop name in the file');
  assert.ok(!text.includes('correct horse battery'), 'no passphrase in the file');
});

test('a wrong passphrase is refused with a clear message', async () => {
  const enc = await C.encryptText(DOC, 'correct horse battery');
  const dec = await C.decryptText(enc.envelope, 'wrong passphrase');
  assert.strictEqual(dec.ok, false);
  assert.strictEqual(dec.code, 'bad_passphrase');
  assert.match(dec.error, /غلط/);
});

test('a tampered payload is refused instead of restoring half a shop', async () => {
  const enc = await C.encryptText(DOC, 'correct horse battery');
  const env = JSON.parse(JSON.stringify(enc.envelope));
  const raw = C.fromB64(env.payload);
  raw[raw.length - 1] ^= 0xff;
  env.payload = C.toB64(raw);
  const dec = await C.decryptText(env, 'correct horse battery');
  assert.strictEqual(dec.ok, false);
  assert.strictEqual(dec.code, 'bad_passphrase');
});

test('a weak passphrase is refused before anything is written', async () => {
  const enc = await C.encryptText(DOC, 'short');
  assert.strictEqual(enc.ok, false);
  assert.strictEqual(enc.code, 'weak_passphrase');
});

test('anything that is not this app’s encrypted backup is refused by name', async () => {
  for (const bad of [null, 'x', [], {}, { format: 'minibra-pos-backup' }]) {
    const v = C.validateEnvelope(bad);
    assert.strictEqual(v.ok, false, JSON.stringify(bad));
  }
  const newer = (await C.encryptText(DOC, 'correct horse battery')).envelope;
  newer.format_version = 9;
  assert.strictEqual(C.validateEnvelope(newer).code, 'newer');
  const badKdf = (await C.encryptText(DOC, 'correct horse battery')).envelope;
  badKdf.kdf.name = 'scrypt';
  assert.strictEqual(C.validateEnvelope(badKdf).code, 'bad_kdf');
});

test('what comes out of the file is the same JSON backup the plain export writes', async () => {
  const enc = await C.encryptText(DOC, 'correct horse battery');
  const dec = await C.decryptText(enc.envelope, 'correct horse battery');
  const v = B.parseJsonText(dec.text, { appVersion: '1.0.0' });
  assert.strictEqual(v.ok, true, v.error);
  assert.deepStrictEqual(v.counts, { users: 1, products: 1, invoices: 1, settings: 1 });
});
