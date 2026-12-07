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
  // Every account has the same rights; client_id only says who is signed in (NULL is the built-in admin).
  const find = db.prepare(`
    SELECT sessions.client_id AS id, clients.name, clients.username FROM sessions LEFT JOIN clients ON clients.id = sessions.client_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND (sessions.client_id IS NULL OR clients.id IS NOT NULL)
  `);
  const clientByName = db.prepare('SELECT * FROM clients WHERE username = ?');
  const remove = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const purge = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  const getSetting = db.prepare('SELECT value FROM app_settings WHERE key = ?');
  const setSetting = db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

  // Locked per account so that guessing at one account cannot lock the others out. Client IPs are not usable behind a tunnel.
  const attempts = new Map();

  const hashToken = (token) => sha256(token).toString('hex');
  const adminHash = () => getSetting.get('admin_password_hash')?.value ?? null;
  const verifyAdminPassword = (given) => {
    const stored = adminHash();
    return stored ? checkPassword(given, stored) : crypto.timingSafeEqual(sha256(given), sha256(password));
  };

  return {
    // The signed-in account as { id, name }, or undefined when signed out.
    user(req) {
      const token = readCookie(req);
      const row = token ? find.get(hashToken(token), Date.now()) : undefined;
      return row && { id: row.id, name: row.id === null ? 'Admin' : row.name || row.username };
    },

    verifyAdminPassword,

    hasCustomAdminPassword() {
      return Boolean(adminHash());
    },

    setAdminPassword(newPassword) {
      setSetting.run('admin_password_hash', hashPassword(newPassword));
      attempts.delete('admin');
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
        ? verifyAdminPassword(given)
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
