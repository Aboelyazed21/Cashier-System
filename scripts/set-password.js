'use strict';
/*
 * Set the password of a local account.
 *
 *   node scripts/set-password.js manager@hamada.app "your password"
 *
 * The seed creates the two accounts with bcrypt hashes only, because the shop's real
 * passwords live in the owner's vault and are never stored in the repository. On a
 * fresh clone, run this once per account before signing in.
 */
const path = require('path');
const bcrypt = require('bcryptjs');
const { open } = require('../src/db');

const [email, password] = process.argv.slice(2);
if (!email || !password) {
  console.log('Usage: node scripts/set-password.js <email> "<new password>"');
  process.exit(1);
}
if (String(password).length < 6) {
  console.log('Use at least 6 characters.');
  process.exit(1);
}

const db = open(process.env.DB_FILE || path.join(__dirname, '..', 'data', 'pos.db'));
const result = db.prepare('UPDATE users SET password_hash = ? WHERE lower(email) = lower(?)')
  .run(bcrypt.hashSync(String(password), 12), String(email));
if (result.changes) {
  console.log('Password set for ' + email);
} else {
  console.log('No account with that email. Accounts in this database: ' +
    db.prepare('SELECT email FROM users').all().map((r) => r.email).join(', '));
}
db.close();
