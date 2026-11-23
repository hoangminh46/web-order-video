import crypto from 'node:crypto';

const COOKIE = 'sid';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const FREE_ATTEMPTS = 5;
const MAX_LOCK_MS = 15 * 60_000;

const sha256 = (value) => crypto.createHash('sha256').update(value).digest();

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${crypto.scryptSync(password, salt, 32).toString('hex')}`;
}

function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  return crypto.timingSafeEqual(crypto.scryptSync(password, Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'));
}

// Checked when the name is unknown, so a wrong name takes as long as a wrong password.
const DUMMY_HASH = hashPassword('no-such-account');

function readCookie(req) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE) return rest.join('=');
  }
  return null;
}

export function createAuth(db, password) {
  const insert = db.prepare('INSERT INTO sessions (token_hash, expires_at, client_id) VALUES (?, ?, ?)');
  const find = db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ? AND client_id IS NULL');
  const findClient = db.prepare(`
    SELECT clients.* FROM sessions JOIN clients ON clients.id = sessions.client_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `);
  const clientByName = db.prepare('SELECT * FROM clients WHERE username = ?');
  const remove = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const purge = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');

  // Locked per account so that guessing at a client cannot lock the admin out. Client IPs are not usable behind a tunnel.
  const attempts = new Map();

  const hashToken = (token) => sha256(token).toString('hex');

  return {
    isAuthenticated(req) {
      const token = readCookie(req);
      return Boolean(token && find.get(hashToken(token), Date.now()));
    },

    client(req) {
      const token = readCookie(req);
      return token ? findClient.get(hashToken(token), Date.now()) : undefined;
    },

    login(req, res) {
      const now = Date.now();
      const username = String(req.body?.username ?? 'admin').trim().toLowerCase();
      const client = username === 'admin' ? undefined : clientByName.get(username);
      const key = username === 'admin' || client ? username : '?';
      const attempt = attempts.get(key) ?? { failures: 0, lockedUntil: 0 };
      if (now < attempt.lockedUntil) {
        res.set('Retry-After', String(Math.ceil((attempt.lockedUntil - now) / 1000)));
        return res.status(429).json({ error: 'Sai mật khẩu nhiều lần, hãy thử lại sau.' });
      }
      const given = String(req.body?.password ?? '');
      const valid = username === 'admin'
        ? crypto.timingSafeEqual(sha256(given), sha256(password))
        : checkPassword(given, client?.password_hash ?? DUMMY_HASH) && Boolean(client);
      if (!valid) {
        attempt.failures += 1;
        if (attempt.failures >= FREE_ATTEMPTS) {
          attempt.lockedUntil = now + Math.min(60_000 * 2 ** (attempt.failures - FREE_ATTEMPTS), MAX_LOCK_MS);
        }
        attempts.set(key, attempt);
        return res.status(401).json({ error: 'Sai tên đăng nhập hoặc mật khẩu.' });
      }
      attempts.delete(key);
      purge.run(now);
      const token = crypto.randomBytes(32).toString('base64url');
      insert.run(hashToken(token), now + SESSION_MS, client?.id ?? null);
      res.cookie(COOKIE, token, {
        httpOnly: true,
        sameSite: 'strict',
        secure: req.secure,
        maxAge: SESSION_MS,
        path: '/',
      });
      return res.json({ ok: true });
    },

    logout(req, res) {
      const token = readCookie(req);
      if (token) remove.run(hashToken(token));
      res.clearCookie(COOKIE, { path: '/' });
      res.json({ ok: true });
    },
  };
}
