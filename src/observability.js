const { pool } = require('./db');
const {
  redactMetadata, runtimeLog, sanitizeError,
} = require('./logger');

function normalizeUsage(usage = {}) {
  const inputTokens = usage.input_tokens ?? usage.prompt_tokens ?? 0;
  const outputTokens = usage.output_tokens ?? usage.completion_tokens ?? 0;
  return {
    inputTokens,
    outputTokens,
    totalTokens: usage.total_tokens ?? inputTokens + outputTokens,
    cachedTokens: usage.input_tokens_details?.cached_tokens ?? 0,
    reasoningTokens: usage.output_tokens_details?.reasoning_tokens ?? 0,
  };
}

async function recordUsage({ kind, model, usage, documentId = null, conversationId = null, durationMs = null }) {
  const normalized = normalizeUsage(usage);
  await pool.query(`
    INSERT INTO rag_usage_events
      (kind, model, document_id, conversation_id, input_tokens, output_tokens,
       total_tokens, cached_tokens, reasoning_tokens, duration_ms)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
  `, [
    kind, model, documentId, conversationId, normalized.inputTokens,
    normalized.outputTokens, normalized.totalTokens, normalized.cachedTokens,
    normalized.reasoningTokens, durationMs,
  ]);
  return normalized;
}

async function logEvent(level, eventType, message, metadata = {}) {
  const safeMetadata = redactMetadata(metadata);
  runtimeLog(level, eventType, message, safeMetadata);
  try {
    await pool.query(`
      INSERT INTO rag_app_logs (level, event_type, message, metadata)
      VALUES ($1, $2, $3, $4::jsonb)
    `, [level, eventType, message, JSON.stringify(safeMetadata)]);
  } catch (error) {
    runtimeLog('error', 'logging.persistence_failed', 'Unable to persist an application log to PostgreSQL.', {
      failedEvent: eventType,
      error: sanitizeError(error),
    });
  }
}

async function getUsageSummary(days = 30) {
  const safeDays = Math.max(1, Math.min(Number(days) || 30, 365));
  const [totals, byKind, daily] = await Promise.all([
    pool.query(`
      SELECT COUNT(*)::int AS requests,
             COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
             COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
             COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
             COALESCE(SUM(cached_tokens), 0)::bigint AS cached_tokens,
             COALESCE(SUM(reasoning_tokens), 0)::bigint AS reasoning_tokens,
             COALESCE(ROUND(AVG(duration_ms)), 0)::int AS average_duration_ms
      FROM rag_usage_events
      WHERE created_at >= NOW() - ($1 * INTERVAL '1 day')
    `, [safeDays]),
    pool.query(`
      SELECT kind, model, COUNT(*)::int AS requests,
             COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens
      FROM rag_usage_events
      WHERE created_at >= NOW() - ($1 * INTERVAL '1 day')
      GROUP BY kind, model ORDER BY total_tokens DESC
    `, [safeDays]),
    pool.query(`
      SELECT TO_CHAR(DATE_TRUNC('day', created_at), 'YYYY-MM-DD') AS day,
             COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens
      FROM rag_usage_events
      WHERE created_at >= NOW() - ($1 * INTERVAL '1 day')
      GROUP BY DATE_TRUNC('day', created_at) ORDER BY DATE_TRUNC('day', created_at)
    `, [safeDays]),
  ]);
  return { days: safeDays, totals: totals.rows[0], byKind: byKind.rows, daily: daily.rows };
}

module.exports = { normalizeUsage, recordUsage, logEvent, getUsageSummary };
