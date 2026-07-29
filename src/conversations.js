const { randomUUID } = require('node:crypto');
const { pool } = require('./db');

function conversationTitle(question) {
  const clean = String(question).replace(/\s+/g, ' ').trim();
  return clean.length > 58 ? `${clean.slice(0, 57).trim()}…` : clean || 'New conversation';
}

async function createConversation(question, userId) {
  const id = randomUUID();
  const { rows } = await pool.query(`
    INSERT INTO rag_conversations (id, title, user_id) VALUES ($1, $2, $3) RETURNING *
  `, [id, conversationTitle(question), userId]);
  return rows[0];
}

async function getConversations(userId) {
  const { rows } = await pool.query(`
    SELECT c.id, c.title, c.created_at, c.updated_at,
           COUNT(m.id)::int AS message_count,
           COALESCE(SUM(m.total_tokens), 0)::bigint AS total_tokens,
           (ARRAY_AGG(m.content ORDER BY m.created_at DESC) FILTER (WHERE m.content IS NOT NULL))[1] AS last_message
    FROM rag_conversations c
    LEFT JOIN rag_messages m ON m.conversation_id = c.id
    WHERE c.user_id = $1
    GROUP BY c.id
    ORDER BY c.updated_at DESC
    LIMIT 100
  `, [userId]);
  return rows;
}

async function getConversation(id, userId) {
  const conversation = await pool.query(
    'SELECT * FROM rag_conversations WHERE id = $1 AND user_id = $2',
    [id, userId],
  );
  if (!conversation.rows[0]) return null;
  const messages = await pool.query(`
    SELECT m.id, m.role, m.content, m.sources, m.model, m.input_tokens, m.output_tokens,
           m.total_tokens, m.cached_tokens, m.reasoning_tokens, m.latency_ms, m.created_at,
           f.rating AS feedback_rating, f.reason AS feedback_reason,
           f.comment AS feedback_comment, f.status AS feedback_status
    FROM rag_messages m
    LEFT JOIN rag_message_feedback f ON f.assistant_message_id = m.id
    WHERE m.conversation_id = $1 ORDER BY m.created_at, m.id
  `, [id]);
  return { ...conversation.rows[0], messages: messages.rows };
}

async function getRecentHistory(id, limit = 8) {
  const { rows } = await pool.query(`
    SELECT role, content, sources FROM (
      SELECT id, role, content, sources, created_at
      FROM rag_messages WHERE conversation_id = $1
      ORDER BY created_at DESC, id DESC LIMIT $2
    ) recent ORDER BY created_at, id
  `, [id, limit]);
  return rows;
}

async function addMessage({ conversationId, role, content, sources = [], model = null, usage = {}, latencyMs = null }) {
  const { rows } = await pool.query(`
    INSERT INTO rag_messages
      (conversation_id, role, content, sources, model, input_tokens, output_tokens,
       total_tokens, cached_tokens, reasoning_tokens, latency_ms)
    VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11)
    RETURNING *
  `, [
    conversationId, role, content, JSON.stringify(sources), model,
    usage.inputTokens || 0, usage.outputTokens || 0, usage.totalTokens || 0,
    usage.cachedTokens || 0, usage.reasoningTokens || 0, latencyMs,
  ]);
  await pool.query('UPDATE rag_conversations SET updated_at = NOW() WHERE id = $1', [conversationId]);
  return rows[0];
}

async function deleteConversation(id, userId) {
  return pool.query(
    'DELETE FROM rag_conversations WHERE id = $1 AND user_id = $2',
    [id, userId],
  );
}

module.exports = {
  conversationTitle, createConversation, getConversations, getConversation,
  getRecentHistory, addMessage, deleteConversation,
};
