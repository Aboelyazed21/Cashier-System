'use strict';
/* Wrong-password lockout: a shared counter on the account, a timed lock, and a way for the manager
   to clear it. Run with `npm test`. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const dbModule = require('../src/db');
const svc = require('../src/services');

const EMAIL = 'manager@hamada.app';
const PASS = 'Lockout-test-pass';

function freshDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-lockout-'));
  const db = dbModule.open(path.join(dir, 'pos.db'));
  db.prepare('UPDATE users SET password_hash=? WHERE lower(email)=?').run(bcrypt.hashSync(PASS, 10), EMAIL);
  t.after(() => { try { db.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}
const row = (db) => db.prepare('SELECT id, failed_logins, locked_until FROM users WHERE lower(email)=?').get(EMAIL);

test('a wrong password counts up and says how many tries are left', (t) => {
  const db = freshDb(t);
  const a = svc.login(db, { email: EMAIL, password: 'nope-1' });
  assert.strictEqual(a.ok, false);
  assert.strictEqual(a.attempts_left, 4);
  const b = svc.login(db, { email: EMAIL, password: 'nope-2' });
  assert.strictEqual(b.attempts_left, 3);
  assert.strictEqual(row(db).failed_logins, 2);
});

test('the fifth wrong password locks the account, and the right password is refused while locked', (t) => {
  const db = freshDb(t);
  for (let i = 0; i < 4; i++) assert.strictEqual(svc.login(db, { email: EMAIL, password: 'bad' + i }).ok, false);
  const fifth = svc.login(db, { email: EMAIL, password: 'bad5' });
  assert.strictEqual(fifth.ok, false);
  assert.strictEqual(fifth.code, 'locked');
  assert.match(fifth.error, /مقفول/);
  assert.ok(row(db).locked_until > new Date().toISOString(), 'the lock is in the future');
  const right = svc.login(db, { email: EMAIL, password: PASS });
  assert.strictEqual(right.ok, false, 'the correct password does not get in while locked');
  assert.strictEqual(right.code, 'locked');
});

test('the manager can clear the lock, and the right password works again', (t) => {
  const db = freshDb(t);
  for (let i = 0; i < 5; i++) svc.login(db, { email: EMAIL, password: 'bad' });
  const target = row(db);
  const admin = { id: 2, name: 'مدير', role: 'admin' };
  const u = svc.unlockUser(db, { id: target.id }, admin);
  assert.strictEqual(u.ok, true);
  assert.strictEqual(row(db).locked_until, null);
  assert.strictEqual(row(db).failed_logins, 0);
  const ok = svc.login(db, { email: EMAIL, password: PASS });
  assert.strictEqual(ok.ok, true, ok.error);
  const audit = db.prepare("SELECT * FROM audit_log WHERE action='user.unlock' ORDER BY id DESC LIMIT 1").get();
  assert.ok(audit, 'the unlock is written to the audit log');
});

test('a good login clears the counter', (t) => {
  const db = freshDb(t);
  svc.login(db, { email: EMAIL, password: 'bad' });
  svc.login(db, { email: EMAIL, password: 'bad' });
  assert.strictEqual(row(db).failed_logins, 2);
  const ok = svc.login(db, { email: EMAIL, password: PASS });
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(row(db).failed_logins, 0);
});

test('an email that does not exist gets the same answer and locks nothing', (t) => {
  const db = freshDb(t);
  const r = svc.login(db, { email: 'ghost@nowhere.test', password: 'bad' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'الإيميل أو كلمة السر غلط');
  assert.strictEqual(r.attempts_left, undefined, 'nothing is counted for an unknown account');
});

test('an expired lock lets the account back in', (t) => {
  const db = freshDb(t);
  for (let i = 0; i < 5; i++) svc.login(db, { email: EMAIL, password: 'bad' });
  db.prepare('UPDATE users SET locked_until=? WHERE lower(email)=?').run(new Date(Date.now() - 60000).toISOString(), EMAIL);
  const ok = svc.login(db, { email: EMAIL, password: PASS });
  assert.strictEqual(ok.ok, true, ok.error);
});
