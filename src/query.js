const { pool } = require('./db');
const { config } = require('./config');
const { embedTexts, streamGroundedAnswer } = require('./openai');
const { recordUsage } = require('./observability');

async function retrieveSources(question, conversationId = null) {
  const ready = await pool.query(`
    SELECT EXISTS (SELECT 1 FROM rag_documents WHERE status = 'ready') AS has_ready_documents
  `);
  if (!ready.rows[0].has_ready_documents) return [];

  const embeddingResult = await embedTexts([question]);
  const [embedding] = embeddingResult.embeddings;
  await recordUsage({
    kind: 'embedding',
    model: config.embeddingModel,
    usage: embeddingResult.usage,
    conversationId,
    durationMs: embeddingResult.durationMs,
  });
  const vector = `[${embedding.join(',')}]`;
  const { rows } = await pool.query(`
    SELECT c.id, c.content, c.page_number, d.id AS document_id,
           d.original_name AS document_name,
           1 - (c.embedding <=> $1::vector) AS similarity
    FROM rag_chunks c
    JOIN rag_documents d ON d.id = c.document_id
    WHERE d.status = 'ready'
      AND 1 - (c.embedding <=> $1::vector) >= $2
    ORDER BY c.embedding <=> $1::vector
    LIMIT $3
  `, [vector, config.minSimilarity, config.retrievalLimit]);

  return rows.map((row) => ({ ...row, similarity: Number(row.similarity) }));
}

async function prepareAnswer(question, history, conversationId = null) {
  const sources = await retrieveSources(question, conversationId);
  if (sources.length === 0) return { sources, stream: null };
  return { sources, stream: await streamGroundedAnswer({ question, history, sources }) };
}

module.exports = { retrieveSources, prepareAnswer };
