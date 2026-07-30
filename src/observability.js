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
    cacheWriteTokens: usage.input_tokens_details?.cache_write_tokens ?? 0,
    reasoningTokens: usage.output_tokens_details?.reasoning_tokens ?? 0,
  };
}

async function recordUsage({ kind, model, usage, documentId = null, conversationId = null, durationMs = null }) {
  const normalized = normalizeUsage(usage);
  await pool.query(`
    INSERT INTO rag_usage_events
      (kind, model, document_id, conversation_id, input_tokens, output_tokens,
       total_tokens, cached_tokens, cache_write_tokens, reasoning_tokens, duration_ms)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
  `, [
    kind, model, documentId, conversationId, normalized.inputTokens,
    normalized.outputTokens, normalized.totalTokens, normalized.cachedTokens,
    normalized.cacheWriteTokens, normalized.reasoningTokens, durationMs,
  ]);
  return normalized;
}

async function recordCacheEvent({
  kind, hit, model, conversationId = null,
  savedInputTokens = 0, savedOutputTokens = 0,
}) {
  await pool.query(`
    INSERT INTO rag_cache_events
      (kind, hit, model, saved_input_tokens, saved_output_tokens, conversation_id)
    VALUES ($1, $2, $3, $4, $5, $6)
  `, [
    kind, Boolean(hit), model, Math.max(0, Number(savedInputTokens) || 0),
    Math.max(0, Number(savedOutputTokens) || 0), conversationId,
  ]);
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
  const [totals, byKind, daily, cacheEvents] = await Promise.all([
    pool.query(`
      SELECT COUNT(*)::int AS requests,
             COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
             COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
             COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
             COALESCE(SUM(cached_tokens), 0)::bigint AS cached_tokens,
             COALESCE(SUM(cache_write_tokens), 0)::bigint AS cache_write_tokens,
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
    pool.query(`
      SELECT kind,
             COUNT(*)::int AS requests,
             COUNT(*) FILTER (WHERE hit)::int AS hits,
             COALESCE(SUM(saved_input_tokens), 0)::bigint AS saved_input_tokens,
             COALESCE(SUM(saved_output_tokens), 0)::bigint AS saved_output_tokens
      FROM rag_cache_events
      WHERE created_at >= NOW() - ($1 * INTERVAL '1 day')
      GROUP BY kind
    `, [safeDays]),
  ]);
  const cache = Object.fromEntries(['embedding', 'answer'].map((kind) => {
    const row = cacheEvents.rows.find((item) => item.kind === kind) || {
      requests: 0,
      hits: 0,
      saved_input_tokens: 0,
      saved_output_tokens: 0,
    };
    const requests = Number(row.requests) || 0;
    const hits = Number(row.hits) || 0;
    return [kind, {
      requests,
      hits,
      hitRate: requests ? hits / requests : 0,
      savedInputTokens: Number(row.saved_input_tokens) || 0,
      savedOutputTokens: Number(row.saved_output_tokens) || 0,
    }];
  }));
  cache.savedTokens = cache.embedding.savedInputTokens
    + cache.answer.savedInputTokens + cache.answer.savedOutputTokens;
  return {
    days: safeDays,
    totals: totals.rows[0],
    byKind: byKind.rows,
    daily: daily.rows,
    cache,
  };
}

module.exports = {
  getUsageSummary, logEvent, normalizeUsage, recordCacheEvent, recordUsage,
};
