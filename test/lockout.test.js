'use strict';
/* Wrong-password lockout: off by default, and when the shop turns it on, a shared counter on the
   account, a timed lock, and a way for the manager to clear it. Run with `npm test`. */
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
const setSetting = (db, k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
const withLockout = (db) => { setSetting(db, 'lockout_enabled', '1'); return db; };

test('the shipped default is off: a run of wrong passwords never locks the account', (t) => {
  const db = freshDb(t);
  for (let i = 0; i < 12; i++) {
    const r = svc.login(db, { email: EMAIL, password: 'bad' + i });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'wrong', 'no lock, whatever the run length');
    assert.strictEqual(r.attempts_left, undefined, 'no counter is kept');
  }
  const r2 = row(db);
  assert.strictEqual(r2.failed_logins, 0);
  assert.strictEqual(r2.locked_until, null);
  const ok = svc.login(db, { email: EMAIL, password: PASS });
  assert.strictEqual(ok.ok, true, 'the right password still gets in after a run of wrong ones');
});

test('an account left locked from an earlier version is opened, not stuck', (t) => {
  const db = freshDb(t);
  db.prepare('UPDATE users SET failed_logins=4, locked_until=? WHERE lower(email)=?')
    .run(new Date(Date.now() + 3600000).toISOString(), EMAIL);
  const ok = svc.login(db, { email: EMAIL, password: PASS });
  assert.strictEqual(ok.ok, true, 'a stale lock does not keep the manager out while the lockout is off');
  assert.strictEqual(row(db).locked_until, null);
});

test('opening the database clears a stale lock once, and leaves a later choice alone', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-lockout-mig-'));
  const file = path.join(dir, 'pos.db');
  const db1 = dbModule.open(file);
  db1.prepare('UPDATE users SET password_hash=? WHERE lower(email)=?').run(bcrypt.hashSync(PASS, 10), EMAIL);
  db1.prepare('UPDATE users SET failed_logins=3, locked_until=? WHERE lower(email)=?').run(new Date(Date.now() + 3600000).toISOString(), EMAIL);
  setSetting(db1, 'idle_logout_minutes', '15');
  setSetting(db1, 'lockout_enabled', '1');
  setSetting(db1, 'security_defaults_v2', '0');
  db1.close();
  const db2 = dbModule.open(file);
  t.after(() => { try { db2.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  assert.strictEqual(row(db2).locked_until, null, 'the lock is gone after the migration');
  const get = (k) => db2.prepare('SELECT value FROM settings WHERE key=?').get(k).value;
  assert.strictEqual(get('idle_logout_minutes'), '0');
  assert.strictEqual(get('lockout_enabled'), '0');
  // the shop turns the lockout back on: reopening the database must not turn it off again
  setSetting(db2, 'lockout_enabled', '1');
  db2.close();
  const db3 = dbModule.open(file);
  t.after(() => { try { db3.close(); } catch (e) {} });
  assert.strictEqual(db3.prepare('SELECT value FROM settings WHERE key=?').get('lockout_enabled').value, '1');
});

test('with the lockout on, a wrong password counts up and says how many tries are left', (t) => {
  const db = withLockout(freshDb(t));
  const a = svc.login(db, { email: EMAIL, password: 'nope-1' });
  assert.strictEqual(a.ok, false);
  assert.strictEqual(a.attempts_left, 4);
  const b = svc.login(db, { email: EMAIL, password: 'nope-2' });
  assert.strictEqual(b.attempts_left, 3);
  assert.strictEqual(row(db).failed_logins, 2);
});

test('with the lockout on, the fifth wrong password locks the account, and the right password is refused while locked', (t) => {
  const db = withLockout(freshDb(t));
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
  const db = withLockout(freshDb(t));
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
  const db = withLockout(freshDb(t));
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
  const db = withLockout(freshDb(t));
  for (let i = 0; i < 5; i++) svc.login(db, { email: EMAIL, password: 'bad' });
  db.prepare('UPDATE users SET locked_until=? WHERE lower(email)=?').run(new Date(Date.now() - 60000).toISOString(), EMAIL);
  const ok = svc.login(db, { email: EMAIL, password: PASS });
  assert.strictEqual(ok.ok, true, ok.error);
});

test('a database from before this batch still opens: the columns and the quiet defaults are added', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-lockout-old-'));
  const file = path.join(dir, 'pos.db');
  // the schema as it shipped before the lockout existed: no failed_logins, no locked_until
  const old = fs.readFileSync(path.join(__dirname, '..', 'src', 'schema.sql'), 'utf8')
    .replace(/^\s*failed_logins[^\n]*\n/m, '').replace(/^\s*locked_until[^\n]*\n/m, ');\n')
    .replace(/,\n\);\n/, '\n);\n');
  const Database = require('better-sqlite3');
  const raw = new Database(file); raw.exec(old);
  raw.prepare("INSERT INTO settings (key, value) VALUES ('idle_logout_minutes','15')").run();
  raw.prepare("INSERT INTO settings (key, value) VALUES ('store_name','من الإبرة للصاروخ')").run();
  raw.close();
  const db = dbModule.open(file);
  t.after(() => { try { db.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  db.prepare('UPDATE users SET password_hash=? WHERE lower(email)=?').run(bcrypt.hashSync(PASS, 10), EMAIL);
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  assert.ok(cols.includes('failed_logins') && cols.includes('locked_until'), 'the columns are there');
  assert.strictEqual(db.prepare("SELECT value FROM settings WHERE key='idle_logout_minutes'").get().value, '0');
  const ok = svc.login(db, { email: EMAIL, password: PASS });
  assert.strictEqual(ok.ok, true, ok.error);
});
