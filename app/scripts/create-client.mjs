// Creates a client login and prints its generated password: node scripts/create-client.mjs <username> [name]
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../src/auth.js';
import { openDb } from '../src/db.js';

const [username, name = ''] = process.argv.slice(2);
if (!/^[a-z0-9._-]{3,40}$/.test(username ?? '') || username === 'admin') {
  console.error('Cần tên đăng nhập 3-40 ký tự thường, số, dấu . _ - và khác "admin".');
  process.exit(1);
}

const db = openDb(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'));
if (db.prepare('SELECT 1 FROM clients WHERE username = ?').get(username)) {
  console.error(`Tài khoản ${username} đã có.`);
  process.exit(1);
}
const password = crypto.randomBytes(9).toString('base64url');
db.prepare('INSERT INTO clients (username, name, password_hash) VALUES (?, ?, ?)').run(username, name, hashPassword(password));
db.close();
console.log(`${username}\t${password}`);
