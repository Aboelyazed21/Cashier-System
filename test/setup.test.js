'use strict';
/* First run: a fresh install has no usable password, so the shop creates the manager account once.
   Run with `npm test`. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbModule = require('../src/db');
const svc = require('../src/services');

function fresh(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-setup-'));
  const db = dbModule.open(path.join(dir, 'pos.db'));
  t.after(() => { try { db.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}

test('a fresh install asks for setup and nobody can log in before it', (t) => {
  const db = fresh(t);
  assert.strictEqual(svc.needsSetup(db), true);
  for (const pw of ['admin', '12345678', 'password', 'hamada']) {
    assert.strictEqual(svc.login(db, { email: 'manager@hamada.app', password: pw }).ok, false, pw + ' must not work');
  }
});

test('two fresh installs do not share a password hash', (t) => {
  const a = fresh(t);
  const b = fresh(t);
  const ha = a.prepare('SELECT password_hash h FROM users ORDER BY id LIMIT 1').get().h;
  const hb = b.prepare('SELECT password_hash h FROM users ORDER BY id LIMIT 1').get().h;
  assert.notStrictEqual(ha, hb, 'the shipped rows carry a random password, not a fixed one');
});

test('setup creates the manager, then signs in with it and closes the door behind', (t) => {
  const db = fresh(t);
  const r = svc.createFirstAdmin(db, { name: 'أبو اليزيد', email: 'shop@example.com', password: 'Strong-pass-1', confirm: 'Strong-pass-1' });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.user.role, 'admin');
  assert.strictEqual(svc.needsSetup(db), false);
  const login = svc.login(db, { email: 'shop@example.com', password: 'Strong-pass-1' });
  assert.strictEqual(login.ok, true, login.error);
  const again = svc.createFirstAdmin(db, { name: 'x', email: 'x@y.com', password: '12345678' });
  assert.strictEqual(again.ok, false);
  assert.strictEqual(again.code, 'already_setup');
});

test('setup refuses a short password, a bad email and a mismatched confirmation', (t) => {
  const db = fresh(t);
  assert.strictEqual(svc.createFirstAdmin(db, { name: 'a', email: 'a@b.com', password: 'short' }).field, 'password');
  assert.strictEqual(svc.createFirstAdmin(db, { name: 'a', email: 'not-an-email', password: '12345678' }).field, 'email');
  assert.strictEqual(svc.createFirstAdmin(db, { name: '', email: 'a@b.com', password: '12345678' }).field, 'name');
  assert.strictEqual(svc.createFirstAdmin(db, { name: 'a', email: 'a@b.com', password: '12345678', confirm: '87654321' }).field, 'confirm');
  assert.strictEqual(svc.needsSetup(db), true, 'a refused setup leaves the door open');
});

test('a database that already has a working account is never asked for setup', (t) => {
  const db = fresh(t);
  svc.createFirstAdmin(db, { name: 'مدير', email: 'm@example.com', password: '12345678' });
  db.prepare("UPDATE settings SET value='0' WHERE key='setup_needed'").run();
  assert.strictEqual(svc.needsSetup(db), false);
  assert.strictEqual(svc.login(db, { email: 'm@example.com', password: '12345678' }).ok, true);
});
