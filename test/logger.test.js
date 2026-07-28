const test = require('node:test');
const assert = require('node:assert/strict');
const {
  diagnosticHint, redactMetadata, sanitizeError,
} = require('../src/logger');

test('runtime metadata redacts credentials and API keys', () => {
  const redacted = redactMetadata({
    password: 'database-password',
    nested: {
      authorization: 'Bearer secret',
      message: 'postgresql://user:pass@example.com/db using sk-exampleSecret123',
    },
  });

  assert.equal(redacted.password, '[REDACTED]');
  assert.equal(redacted.nested.authorization, '[REDACTED]');
  assert.doesNotMatch(redacted.nested.message, /pass|sk-exampleSecret123/);
});

test('database errors include actionable Plesk deployment hints', () => {
  const error = Object.assign(new Error('getaddrinfo ENOTFOUND lerd-postgres-pgvector'), {
    code: 'ENOTFOUND',
    syscall: 'getaddrinfo',
  });
  const safe = sanitizeError(error, { host: 'lerd-postgres-pgvector' });

  assert.equal(safe.code, 'ENOTFOUND');
  assert.match(safe.hint, /Lerd container-network name/);
  assert.match(safe.hint, /Plesk cannot resolve/);
});

test('diagnostic hints cover PostgreSQL auth and pgvector failures', () => {
  assert.match(diagnosticHint({ code: '28P01' }), /username or password/);
  assert.match(
    diagnosticHint({ code: '0A000', message: 'extension "vector" is not available' }),
    /pgvector extension is not installed/,
  );
});
