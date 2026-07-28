const {
  createHash, randomBytes, randomUUID, scrypt, timingSafeEqual,
} = require('node:crypto');
const { promisify } = require('node:util');
const { pool } = require('./db');
const { runtimeLog } = require('./logger');

const scryptAsync = promisify(scrypt);
const COOKIE_NAME = 'citecanvas_session';
const SESSION_DAYS = Math.max(1, Math.min(Number(process.env.AUTH_SESSION_DAYS) || 7, 30));
const PASSWORD_MIN_LENGTH = 12;
const loginAttempts = new Map();

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function validateEmail(value) {
  const email = normalizeEmail(value);
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Enter a valid email address.');
  }
  return email;
}

function validatePassword(value) {
  const password = String(value || '');
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new Error(`Password must contain at least ${PASSWORD_MIN_LENGTH} characters.`);
  }
  if (password.length > 200) throw new Error('Password is too long.');
  return password;
}

async function hashPassword(value) {
  const password = validatePassword(value);
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, 64, {
    N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$16384$8$1$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

async function verifyPassword(value, encoded) {
  const parts = String(encoded || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltValue, hashValue] = parts;
  const expected = Buffer.from(hashValue, 'base64url');
  if (!expected.length) return false;
  const actual = await scryptAsync(String(value || ''), Buffer.from(saltValue, 'base64url'), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    active: user.active,
    createdAt: user.created_at,
    lastLoginAt: user.last_login_at,
  };
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function cookieValue(request) {
  const cookies = String(request.headers.cookie || '').split(';');
  for (const item of cookies) {
    const separator = item.indexOf('=');
    if (separator === -1) continue;
    if (item.slice(0, separator).trim() === COOKIE_NAME) {
      return decodeURIComponent(item.slice(separator + 1).trim());
    }
  }
  return null;
}

function sessionCookie(token, request, maxAgeSeconds = SESSION_DAYS * 86_400) {
  const forwardedProto = String(request.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const secure = process.env.NODE_ENV === 'production' || request.secure || forwardedProto === 'https';
  return [
    `${COOKIE_NAME}=${encodeURIComponent(token || '')}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    secure ? 'Secure' : null,
    `Max-Age=${Math.max(0, maxAgeSeconds)}`,
  ].filter(Boolean).join('; ');
}

async function bootstrapAdmin() {
  const existing = await pool.query(`
    SELECT id, email FROM auth_users
    WHERE role = 'admin' AND active = TRUE
    ORDER BY created_at LIMIT 1
  `);
  let admin = existing.rows[0];

  if (!admin) {
    const email = validateEmail(process.env.ADMIN_EMAIL);
    const passwordHash = await hashPassword(process.env.ADMIN_PASSWORD);
    const { rows } = await pool.query(`
      INSERT INTO auth_users (id, email, password_hash, role)
      VALUES ($1, $2, $3, 'admin')
      ON CONFLICT (email) DO UPDATE
      SET role = 'admin', active = TRUE
      RETURNING id, email
    `, [randomUUID(), email, passwordHash]);
    admin = rows[0];
    runtimeLog('warning', 'auth.admin_bootstrapped', 'The initial administrator account was created.', {
      adminEmail: admin.email,
      hint: 'Remove ADMIN_PASSWORD from the environment after confirming login.',
    });
  }

  const assigned = await pool.query(`
    UPDATE rag_conversations SET user_id = $1 WHERE user_id IS NULL
  `, [admin.id]);
  if (assigned.rowCount > 0) {
    runtimeLog('info', 'auth.legacy_conversations_assigned', 'Existing conversations were assigned to the administrator.', {
      conversationCount: assigned.rowCount,
    });
  }
  await pool.query('DELETE FROM auth_sessions WHERE expires_at <= NOW()');
  return admin;
}

function loginRateKey(request) {
  return String(request.ip || request.socket?.remoteAddress || 'unknown');
}

function assertLoginAllowed(request) {
  const key = loginRateKey(request);
  const now = Date.now();
  const current = loginAttempts.get(key);
  if (!current || current.resetAt <= now) {
    loginAttempts.set(key, { count: 0, resetAt: now + 15 * 60_000 });
    return;
  }
  if (current.count >= 8) {
    const error = new Error('Too many login attempts. Try again in 15 minutes.');
    error.status = 429;
    throw error;
  }
}

function recordLoginFailure(request) {
  const key = loginRateKey(request);
  const current = loginAttempts.get(key) || { count: 0, resetAt: Date.now() + 15 * 60_000 };
  current.count += 1;
  loginAttempts.set(key, current);
}

async function login(emailValue, password, request) {
  assertLoginAllowed(request);
  const email = normalizeEmail(emailValue);
  const { rows } = await pool.query(`
    SELECT * FROM auth_users WHERE email = $1 AND active = TRUE
  `, [email]);
  const user = rows[0];
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    recordLoginFailure(request);
    return null;
  }

  loginAttempts.delete(loginRateKey(request));
  const token = randomBytes(32).toString('base64url');
  await pool.query(`
    INSERT INTO auth_sessions (token_hash, user_id, expires_at)
    VALUES ($1, $2, NOW() + ($3 * INTERVAL '1 day'))
  `, [tokenHash(token), user.id, SESSION_DAYS]);
  await pool.query('UPDATE auth_users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1', [user.id]);
  return { token, user: publicUser(user) };
}

async function userFromRequest(request) {
  const token = cookieValue(request);
  if (!token) return null;
  const { rows } = await pool.query(`
    SELECT u.*
    FROM auth_sessions s
    JOIN auth_users u ON u.id = s.user_id
    WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.active = TRUE
  `, [tokenHash(token)]);
  return rows[0] ? publicUser(rows[0]) : null;
}

async function logout(request) {
  const token = cookieValue(request);
  if (token) await pool.query('DELETE FROM auth_sessions WHERE token_hash = $1', [tokenHash(token)]);
}

async function listUsers() {
  const { rows } = await pool.query(`
    SELECT id, email, role, active, created_at, updated_at, last_login_at
    FROM auth_users ORDER BY created_at
  `);
  return rows.map(publicUser);
}

async function createUser({ email: emailValue, password, role = 'user' }) {
  const email = validateEmail(emailValue);
  const safeRole = role === 'admin' ? 'admin' : 'user';
  const passwordHash = await hashPassword(password);
  const { rows } = await pool.query(`
    INSERT INTO auth_users (id, email, password_hash, role)
    VALUES ($1, $2, $3, $4)
    RETURNING *
  `, [randomUUID(), email, passwordHash, safeRole]);
  return publicUser(rows[0]);
}

async function updateUser(id, changes, actingUser) {
  const current = await pool.query('SELECT * FROM auth_users WHERE id = $1', [id]);
  if (!current.rows[0]) return null;
  const user = current.rows[0];
  const active = changes.active === undefined ? user.active : Boolean(changes.active);
  const role = changes.role === undefined ? user.role : changes.role === 'admin' ? 'admin' : 'user';
  if (actingUser.id === id && !active) throw new Error('You cannot deactivate your own account.');
  if (user.role === 'admin' && (role !== 'admin' || !active)) {
    const admins = await pool.query(`
      SELECT COUNT(*)::int AS count FROM auth_users WHERE role = 'admin' AND active = TRUE
    `);
    if (admins.rows[0].count <= 1) throw new Error('At least one active administrator is required.');
  }

  const passwordHash = changes.password ? await hashPassword(changes.password) : null;
  const { rows } = await pool.query(`
    UPDATE auth_users
    SET active = $2, role = $3,
        password_hash = COALESCE($4, password_hash), updated_at = NOW()
    WHERE id = $1 RETURNING *
  `, [id, active, role, passwordHash]);
  if (!active || passwordHash) await pool.query('DELETE FROM auth_sessions WHERE user_id = $1', [id]);
  return publicUser(rows[0]);
}

async function requireAuth(request, response, next) {
  try {
    const user = await userFromRequest(request);
    if (!user) {
      return response.status(401).json({
        requestId: request.requestId,
        error: 'Authentication required.',
      });
    }
    request.user = user;
    return next();
  } catch (error) {
    return next(error);
  }
}

function requireAdmin(request, response, next) {
  if (request.user?.role !== 'admin') {
    return response.status(403).json({
      requestId: request.requestId,
      error: 'Administrator access required.',
    });
  }
  return next();
}

function requireSameOrigin(request, response, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return next();
  const origin = request.get('origin');
  if (!origin) return next();
  try {
    if (new URL(origin).host === request.get('host')) return next();
  } catch {
    // Fall through to a forbidden response.
  }
  return response.status(403).json({
    requestId: request.requestId,
    error: 'Cross-origin request rejected.',
  });
}

module.exports = {
  PASSWORD_MIN_LENGTH,
  bootstrapAdmin,
  createUser,
  hashPassword,
  listUsers,
  login,
  logout,
  normalizeEmail,
  publicUser,
  requireAdmin,
  requireAuth,
  requireSameOrigin,
  sessionCookie,
  updateUser,
  userFromRequest,
  validateEmail,
  validatePassword,
  verifyPassword,
};
