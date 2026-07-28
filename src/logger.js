const { databaseConfig } = require('./config');

const SECRET_KEY = /(password|passwd|secret|token|authorization|cookie|api[_-]?key|connectionstring|database_url)/i;

function redactString(value) {
  return String(value)
    .replace(/(postgres(?:ql)?:\/\/[^:\s/]+:)([^@\s/]+)@/gi, '$1[REDACTED]@')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_OPENAI_KEY]')
    .slice(0, 4000);
}

function redactMetadata(value, key = '', depth = 0) {
  if (SECRET_KEY.test(key)) return '[REDACTED]';
  if (value === null || value === undefined) return value;
  if (depth > 5) return '[TRUNCATED]';
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) return sanitizeError(value);
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactMetadata(item, key, depth + 1));
  }
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).slice(0, 100).map(([childKey, childValue]) => (
      [childKey, redactMetadata(childValue, childKey, depth + 1)]
    )));
  }
  return redactString(value);
}

function diagnosticHint(error, context = {}) {
  const code = String(error?.code || '');
  const status = Number(error?.status || error?.statusCode || 0);
  const message = String(error?.message || '').toLowerCase();
  const host = String(context.host || '');

  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    if (/^lerd-/i.test(host)) {
      return `The hostname "${host}" is a Lerd container-network name. Plesk cannot resolve it; use the database host or IP reachable from the Plesk server.`;
    }
    return `DNS could not resolve "${host || 'the configured service host'}". Check the hostname and the server's DNS/network configuration.`;
  }
  if (code === 'ECONNREFUSED') {
    return 'The target host actively refused the connection. Verify the service is running, the port is correct, and it accepts connections from the Plesk server.';
  }
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || message.includes('timeout')) {
    return 'The connection timed out. Check firewall rules, outbound access, routing, and whether the service permits the Plesk server IP.';
  }
  if (code === '28P01') {
    return 'PostgreSQL rejected the username or password. Verify DB_USERNAME/DB_PASSWORD or DATABASE_URL in Plesk.';
  }
  if (code === '3D000') {
    return 'The configured PostgreSQL database does not exist. Create it or correct DB_DATABASE.';
  }
  if (code === '42501') {
    return 'The PostgreSQL user lacks permission for this operation. Grant schema/table privileges and permission to enable the vector extension.';
  }
  if (code === '0A000' || message.includes('extension "vector" is not available')) {
    return 'The pgvector extension is not installed on this PostgreSQL server. Install pgvector through Plesk/server administration before starting the app.';
  }
  if (status === 401 || status === 403) {
    return 'The external API rejected authentication or authorization. Verify the API key and project permissions configured in Plesk.';
  }
  if (status === 429) {
    return 'The external API rate or quota limit was reached. Check project quota, billing, and retry after the limit resets.';
  }
  if (status >= 500) {
    return 'The external service returned a server error. Retry and check that provider’s status/logs if it continues.';
  }
  if (/certificate|self[- ]signed|unable to verify/i.test(message)) {
    return 'TLS certificate verification failed. Install the correct CA chain; do not disable TLS verification in production.';
  }
  return null;
}

function sanitizeError(error, context = {}) {
  if (!error) return null;
  const safe = {
    name: redactString(error.name || 'Error'),
    message: redactString(error.message || error),
  };
  [
    'code', 'errno', 'syscall', 'address', 'port', 'status', 'statusCode', 'type',
  ].forEach((field) => {
    if (error[field] !== undefined) safe[field] = redactMetadata(error[field], field);
  });
  const hint = diagnosticHint(error, context);
  if (hint) safe.hint = hint;
  if (error.stack) {
    safe.stack = redactString(String(error.stack).split('\n').slice(0, 10).join('\n'));
  }
  if (error.cause && error.cause !== error) {
    safe.cause = sanitizeError(error.cause, context);
  }
  return safe;
}

function runtimeLog(level, event, message, metadata = {}) {
  const normalizedLevel = ['debug', 'info', 'warning', 'error'].includes(level) ? level : 'info';
  const entry = {
    timestamp: new Date().toISOString(),
    level: normalizedLevel,
    event,
    message,
    ...redactMetadata(metadata),
  };
  const output = JSON.stringify(entry);
  if (normalizedLevel === 'error') console.error(output);
  else if (normalizedLevel === 'warning') console.warn(output);
  else console.log(output);
  return entry;
}

function databaseTarget() {
  const settings = databaseConfig();
  if (settings.connectionString) {
    try {
      const url = new URL(settings.connectionString);
      return {
        source: 'DATABASE_URL',
        host: url.hostname,
        port: Number(url.port || 5432),
        database: decodeURIComponent(url.pathname.replace(/^\//, '')),
        user: decodeURIComponent(url.username),
        tlsRequested: ['sslmode=require', 'sslmode=verify-full', 'ssl=true']
          .some((value) => url.search.toLowerCase().includes(value)),
      };
    } catch {
      return { source: 'DATABASE_URL', invalidUrl: true };
    }
  }
  return {
    source: 'DB_*',
    host: settings.host,
    port: settings.port,
    database: settings.database,
    user: settings.user,
    tlsRequested: Boolean(settings.ssl),
  };
}

module.exports = {
  databaseTarget,
  diagnosticHint,
  redactMetadata,
  runtimeLog,
  sanitizeError,
};
