'use strict';
/*
 * Remembered device login: a random token with an expiry, never the password. Covers valid login,
 * a wrong password, an empty form, resuming, an expired token, logout, and a second account
 * replacing the session on the device.
 * Run with `npm test`.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const dbModule = require('../src/db');
const svc = require('../src/services');

const EMAIL = 'manager@hamada.app';
const PASS = 'Batch3-test-pass';

function freshDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-session-'));
  const file = path.join(dir, 'pos.db');
  const db = dbModule.open(file);
  db.prepare('UPDATE users SET password_hash=? WHERE lower(email)=?').run(bcrypt.hashSync(PASS, 10), EMAIL);
  t.after(() => { try { db.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  return { db, file };
}

test('a valid login returns a token, and the token is not the password', (t) => {
  const { db } = freshDb(t);
  const r = svc.login(db, { email: EMAIL, password: PASS });
  assert.strictEqual(r.ok, true, r.error);
  const token = svc.createSession(db, r.user.id);
  assert.ok(token && token.length >= 40, 'the token is long and random');
  assert.notStrictEqual(token, PASS);
  assert.ok(!token.includes(PASS));
  const row = db.prepare('SELECT * FROM web_sessions WHERE token=?').get(token);
  assert.ok(row, 'the session row exists');
  assert.ok(!JSON.stringify(row).includes(PASS), 'the password is nowhere in the session row');
  assert.ok(row.expires_at > new Date().toISOString(), 'the session has a future expiry');
});

test('a wrong password and an empty form are refused and create no session', (t) => {
  const { db } = freshDb(t);
  const before = db.prepare('SELECT COUNT(*) n FROM web_sessions').get().n;
  const wrong = svc.login(db, { email: EMAIL, password: 'nope-nope' });
  assert.strictEqual(wrong.ok, false);
  const empty = svc.login(db, { email: '', password: '' });
  assert.strictEqual(empty.ok, false);
  const noUser = svc.login(db, { email: 'ghost@hamada.app', password: PASS });
  assert.strictEqual(noUser.ok, false);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM web_sessions').get().n, before);
});

test('a remembered session resumes, and resumes again after a restart of the process', (t) => {
  const { db, file } = freshDb(t);
  const r = svc.login(db, { email: EMAIL, password: PASS });
  const token = svc.createSession(db, r.user.id);
  const resumed = svc.resumeSession(db, token);
  assert.strictEqual(resumed.ok, true);
  assert.strictEqual(resumed.user.email, EMAIL);
  assert.strictEqual(resumed.user.password_hash, undefined, 'the resume payload carries no hash');
  db.close();

  const reopened = dbModule.open(file);
  t.after(() => { try { reopened.close(); } catch (e) {} });
  const afterRestart = svc.resumeSession(reopened, token);
  assert.strictEqual(afterRestart.ok, true, 'the same token still works on a fresh process');
  assert.strictEqual(afterRestart.user.email, EMAIL);
});

test('an expired session falls back to login with the expired reason, and is deleted', (t) => {
  const { db } = freshDb(t);
  const r = svc.login(db, { email: EMAIL, password: PASS });
  const token = svc.createSession(db, r.user.id);
  db.prepare('UPDATE web_sessions SET expires_at=? WHERE token=?').run('2020-01-01T00:00:00.000Z', token);
  const resumed = svc.resumeSession(db, token);
  assert.strictEqual(resumed.ok, false);
  assert.strictEqual(resumed.reason, 'expired');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM web_sessions WHERE token=?').get(token).n, 0, 'the dead row is gone');
});

test('an unknown or empty token is refused as invalid, never crashes', (t) => {
  const { db } = freshDb(t);
  assert.strictEqual(svc.resumeSession(db, 'not-a-real-token').reason, 'invalid');
  assert.strictEqual(svc.resumeSession(db, '').reason, 'missing');
  assert.strictEqual(svc.resumeSession(db, null).reason, 'missing');
});

test('logging out clears the remembered session on that device', (t) => {
  const { db } = freshDb(t);
  const r = svc.login(db, { email: EMAIL, password: PASS });
  const token = svc.createSession(db, r.user.id);
  assert.strictEqual(svc.resumeSession(db, token).ok, true);
  svc.dropSession(db, token);
  assert.strictEqual(svc.resumeSession(db, token).ok, false, 'the token is dead after logout');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM web_sessions WHERE token=?').get(token).n, 0);
});

test('signing in as a second account replaces the session on the device', (t) => {
  const { db } = freshDb(t);
  db.prepare('UPDATE users SET password_hash=? WHERE lower(email)=?').run(bcrypt.hashSync('Cashier-pass-1', 10), 'cashier@hamada.app');
  const first = svc.login(db, { email: EMAIL, password: PASS });
  const firstToken = svc.createSession(db, first.user.id);

  const second = svc.login(db, { email: 'cashier@hamada.app', password: 'Cashier-pass-1' });
  assert.strictEqual(second.ok, true, second.error);
  const secondToken = svc.replaceSession(db, firstToken, second.user.id);
  assert.notStrictEqual(secondToken, firstToken);

  assert.strictEqual(svc.resumeSession(db, firstToken).ok, false, 'the old device token no longer works');
  const resumed = svc.resumeSession(db, secondToken);
  assert.strictEqual(resumed.ok, true);
  assert.strictEqual(resumed.user.email, 'cashier@hamada.app');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM web_sessions').get().n, 1, 'one remembered session per device');
});

test('a deactivated account cannot be resumed into the app', (t) => {
  const { db } = freshDb(t);
  const r = svc.login(db, { email: EMAIL, password: PASS });
  const token = svc.createSession(db, r.user.id);
  db.prepare('UPDATE users SET is_active=0 WHERE id=?').run(r.user.id);
  const resumed = svc.resumeSession(db, token);
  assert.strictEqual(resumed.ok, false);
  assert.strictEqual(resumed.reason, 'inactive');
});
