const test = require('node:test');
const assert = require('node:assert/strict');
const {
  hashPassword, normalizeEmail, sessionCookie, validateEmail, validatePassword, verifyPassword,
} = require('../src/auth');

test('password hashes are salted and verifiable', async () => {
  const password = 'A secure test password 123!';
  const first = await hashPassword(password);
  const second = await hashPassword(password);

  assert.notEqual(first, second);
  assert.equal(await verifyPassword(password, first), true);
  assert.equal(await verifyPassword('incorrect password', first), false);
  assert.doesNotMatch(first, /secure test password/);
});

test('authentication input validation normalizes email and rejects weak passwords', () => {
  assert.equal(normalizeEmail('  Admin@Example.COM '), 'admin@example.com');
  assert.equal(validateEmail('Admin@Example.COM'), 'admin@example.com');
  assert.throws(() => validateEmail('not-an-email'), /valid email/);
  assert.throws(() => validatePassword('too-short'), /at least 12/);
});

test('production session cookies are secure and inaccessible to browser scripts', () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const cookie = sessionCookie('opaque-token', { headers: {} });
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /Max-Age=/);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});
