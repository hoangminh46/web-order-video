import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { openDb } from '../src/db.js';

// Every account (the built-in admin and the ones made with create-client.mjs) has the same rights.

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');

let dataDir;
let base;
let server;
let close;
let adminCookie;

const cookieOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

async function call(url, { method = 'GET', body, cookie = '' } = {}) {
  const headers = { 'x-app-request': '1', cookie };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const type = res.headers.get('content-type') || '';
  return { res, status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
}

function addAccount(username) {
  const db = openDb(dataDir);
  db.prepare('INSERT INTO clients (username, name, password_hash) VALUES (?, ?, ?)').run(username, `Tên ${username}`, hashPassword(`pass-${username}`));
  db.close();
}

async function signIn(username) {
  addAccount(username);
  const login = await call('/api/login', { method: 'POST', body: { username, password: `pass-${username}` } });
  assert.equal(login.status, 200);
  return cookieOf(login.res);
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-accounts-'));
  const created = createApp({ password: 'admin-pass', dataDir, claudeBin: FAKE, allowedTools: 'Read,Write', orderTimeoutMs: 60_000, maxUploadBytes: 1024 * 1024 });
  close = created.close;
  await new Promise((resolve) => { server = created.app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await call('/api/login', { method: 'POST', body: { username: 'admin', password: 'admin-pass' } });
  adminCookie = cookieOf(login.res);
});

after(async () => {
  close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('each account signs in with its own password', async () => {
  assert.deepEqual((await call('/api/me', { cookie: adminCookie })).data, { authenticated: true, name: 'Admin' });
  const cookie = await signIn('u0');
  assert.deepEqual((await call('/api/me', { cookie })).data, { authenticated: true, name: 'Tên u0' });
  assert.deepEqual((await call('/api/me')).data, { authenticated: false });
  for (const body of [{ username: 'u0', password: 'sai' }, { username: 'u0', password: 'admin-pass' }, { username: 'admin', password: 'pass-u0' }, { username: 'khong-co', password: 'x' }]) {
    assert.equal((await call('/api/login', { method: 'POST', body })).status, 401, JSON.stringify(body));
  }
});

test('wrong guesses at one account lock that account, not the admin', async () => {
  addAccount('u-lock');
  for (let i = 0; i < 5; i += 1) await call('/api/login', { method: 'POST', body: { username: 'u-lock', password: 'sai' } });
  assert.equal((await call('/api/login', { method: 'POST', body: { username: 'u-lock', password: 'pass-u-lock' } })).status, 429);
  assert.equal((await call('/api/login', { method: 'POST', body: { username: 'admin', password: 'admin-pass' } })).status, 200);
});

test('every account uses the same API and sees every order, labelled with who made it', async () => {
  const cookie = await signIn('u1');
  const other = await signIn('u2');
  for (const url of ['/api/orders', '/api/sessions', '/api/skills', '/api/runners']) {
    assert.equal((await call(url, { cookie })).status, 200, url);
  }
  const { data: order, status } = await call('/api/orders', { method: 'POST', body: { title: 'Video' }, cookie });
  assert.equal(status, 201);
  assert.equal(order.client_name, 'Tên u1');
  assert.equal((await call('/api/orders', { method: 'POST', body: { title: 'Của admin' }, cookie: adminCookie })).data.client_name, null);

  const seen = (await call(`/api/orders/${order.id}`, { cookie: other })).data;
  assert.equal(seen.title, 'Video');
  assert.ok('result_text' in seen && 'log' in seen);
  assert.equal((await call(`/api/orders/${order.id}`, { method: 'PATCH', body: { title: 'Đổi tên' }, cookie: other })).data.title, 'Đổi tên');
  assert.equal((await call('/api/client/orders', { cookie })).status, 404, 'the old client API is gone');
});

test('a signed-out request and a session of a deleted account get nothing', async () => {
  const cookie = await signIn('u-gone');
  const db = openDb(dataDir);
  db.prepare('DELETE FROM clients WHERE username = ?').run('u-gone');
  db.close();
  assert.equal((await call('/api/orders', { cookie })).status, 401);
  assert.equal((await call('/api/orders')).status, 401);
});
