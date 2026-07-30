const { createHash } = require('node:crypto');
const { pool } = require('./db');
const { config } = require('./config');
const { PROMPT_VERSION, RETRIEVAL_VERSION } = require('./versions');

function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function embeddingCacheKey(model, queryText) {
  return sha256(JSON.stringify({ model, queryText }));
}

function sourceSignature(sources = []) {
  return sources.map((source) => ({
    chunkId: source.id,
    documentId: source.document_id,
    page: Number(source.page_number),
    contentHash: sha256(source.content || ''),
    imageId: source.image_id || null,
  }));
}

function answerCacheKey({
  normalizedQuestion, language, sources, model, visualIntent,
}) {
  return sha256(JSON.stringify({
    normalizedQuestion,
    language,
    model,
    visualIntent: Boolean(visualIntent),
    promptVersion: PROMPT_VERSION,
    retrievalVersion: RETRIEVAL_VERSION,
    sources: sourceSignature(sources),
  }));
}

function parseVector(value) {
  if (Array.isArray(value)) return value.map(Number);
  const text = String(value || '').trim();
  if (!text.startsWith('[') || !text.endsWith(']')) return null;
  const values = text.slice(1, -1).split(',').map(Number);
  return values.every(Number.isFinite) ? values : null;
}

async function getCachedEmbedding({ model, queryText }) {
  if (!config.tokenCacheEnabled) return null;
  const cacheKey = embeddingCacheKey(model, queryText);
  const { rows } = await pool.query(`
    UPDATE rag_embedding_cache
    SET hit_count = hit_count + 1, last_used_at = NOW(),
        expires_at = NOW() + ($2 * INTERVAL '1 day')
    WHERE cache_key = $1 AND expires_at > NOW()
    RETURNING embedding::text AS embedding, input_tokens
  `, [cacheKey, config.embeddingCacheDays]);
  const row = rows[0];
  if (!row) return null;
  const embedding = parseVector(row.embedding);
  return embedding ? {
    cacheKey,
    embedding,
    inputTokens: Number(row.input_tokens) || 0,
  } : null;
}

async function setCachedEmbedding({
  model, queryText, embedding, inputTokens = 0,
}) {
  if (!config.tokenCacheEnabled) return;
  const cacheKey = embeddingCacheKey(model, queryText);
  await pool.query(`
    INSERT INTO rag_embedding_cache
      (cache_key, model, query_text, embedding, input_tokens, expires_at)
    VALUES ($1, $2, $3, $4::vector, $5, NOW() + ($6 * INTERVAL '1 day'))
    ON CONFLICT (cache_key) DO UPDATE
    SET query_text = EXCLUDED.query_text, embedding = EXCLUDED.embedding,
        input_tokens = EXCLUDED.input_tokens, updated_at = NOW(),
        last_used_at = NOW(), expires_at = EXCLUDED.expires_at
  `, [
    cacheKey, model, queryText, `[${embedding.join(',')}]`,
    inputTokens, config.embeddingCacheDays,
  ]);
}

async function getCachedAnswer(cacheKey) {
  if (!config.tokenCacheEnabled || !cacheKey) return null;
  const { rows } = await pool.query(`
    UPDATE rag_answer_cache
    SET hit_count = hit_count + 1, last_used_at = NOW(),
        expires_at = NOW() + ($2 * INTERVAL '1 hour')
    WHERE cache_key = $1 AND expires_at > NOW()
    RETURNING answer, model, input_tokens, output_tokens
  `, [cacheKey, config.answerCacheHours]);
  return rows[0] || null;
}

async function setCachedAnswer({
  cacheKey, normalizedQuestion, language, answer, sources, model,
  inputTokens = 0, outputTokens = 0,
}) {
  if (!config.tokenCacheEnabled || !cacheKey || !answer) return;
  await pool.query(`
    INSERT INTO rag_answer_cache
      (cache_key, normalized_question, language, answer, source_signature,
       model, prompt_version, retrieval_version, input_tokens, output_tokens, expires_at)
    VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10,
            NOW() + ($11 * INTERVAL '1 hour'))
    ON CONFLICT (cache_key) DO UPDATE
    SET answer = EXCLUDED.answer, source_signature = EXCLUDED.source_signature,
        model = EXCLUDED.model, prompt_version = EXCLUDED.prompt_version,
        retrieval_version = EXCLUDED.retrieval_version,
        input_tokens = EXCLUDED.input_tokens, output_tokens = EXCLUDED.output_tokens,
        updated_at = NOW(), last_used_at = NOW(), expires_at = EXCLUDED.expires_at
  `, [
    cacheKey, normalizedQuestion, language, answer, JSON.stringify(sourceSignature(sources)),
    model, PROMPT_VERSION, RETRIEVAL_VERSION, inputTokens, outputTokens,
    config.answerCacheHours,
  ]);
}

async function invalidateAnswerCacheForDocument(documentId) {
  if (!documentId) return 0;
  const result = await pool.query(`
    DELETE FROM rag_answer_cache cached
    WHERE EXISTS (
      SELECT 1
      FROM jsonb_array_elements(cached.source_signature) source
      WHERE source->>'documentId' = $1
    )
  `, [documentId]);
  return result.rowCount;
}

module.exports = {
  answerCacheKey,
  embeddingCacheKey,
  getCachedAnswer,
  getCachedEmbedding,
  invalidateAnswerCacheForDocument,
  parseVector,
  setCachedAnswer,
  setCachedEmbedding,
  sourceSignature,
};
