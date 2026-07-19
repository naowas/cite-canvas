const { pool } = require('./db');
const { config } = require('./config');
const { embedTexts, streamGroundedAnswer } = require('./openai');
const { recordUsage } = require('./observability');
const { imageDataUrl } = require('./images');

async function hydrateSourceImages(rows) {
  return Promise.all(rows.map(async (row) => {
    let image_data_url = null;
    if (row.image_storage_path) {
      image_data_url = await imageDataUrl(row.image_storage_path, row.image_mime_type).catch(() => null);
    }
    return { ...row, image_data_url, similarity: Number(row.similarity) };
  }));
}

function isVisualFollowup(question) {
  return /\b(show|display|open|view|see|image|picture|diagram|photo|visual|wiring|connection)\b/i.test(question)
    && question.length < 180;
}

function contextualizeQuestion(question, history = []) {
  if (!isVisualFollowup(question)) return question;
  const previous = history.slice(-3).map((message) => `${message.role}: ${String(message.content).slice(0, 1200)}`);
  return previous.length ? `${question}\n\nConversation context:\n${previous.join('\n')}` : question;
}

async function previousVisualSources(history = [], limit = 3) {
  const previousAssistant = [...history].reverse().find((message) => (
    message.role === 'assistant' && Array.isArray(message.sources) && message.sources.some((source) => source.imageUrl)
  ));
  if (!previousAssistant) return [];
  const imageIds = [...new Set(previousAssistant.sources
    .map((source) => source.imageId || String(source.imageUrl || '').match(/\/api\/images\/([a-f0-9-]+)/i)?.[1])
    .filter(Boolean))].slice(0, limit);
  if (!imageIds.length) return [];

  const { rows } = await pool.query(`
    SELECT c.id, c.content, c.page_number, d.id AS document_id,
           d.original_name AS document_name,
           i.id AS image_id, i.storage_path AS image_storage_path,
           i.mime_type AS image_mime_type, 'visual' AS source_kind,
           1::float AS similarity
    FROM rag_images i
    JOIN rag_documents d ON d.id = i.document_id
    JOIN LATERAL (
      SELECT id, content, page_number FROM rag_chunks
      WHERE image_id = i.id ORDER BY id LIMIT 1
    ) c ON TRUE
    WHERE i.id = ANY($1::uuid[]) AND d.status = 'ready'
    ORDER BY ARRAY_POSITION($1::uuid[], i.id)
  `, [imageIds]);
  return hydrateSourceImages(rows);
}

async function retrieveSources(question, conversationId = null, history = []) {
  const ready = await pool.query(`
    SELECT EXISTS (SELECT 1 FROM rag_documents WHERE status = 'ready') AS has_ready_documents
  `);
  if (!ready.rows[0].has_ready_documents) return [];

  const embeddingResult = await embedTexts([contextualizeQuestion(question, history)]);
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
           i.id AS image_id, i.storage_path AS image_storage_path,
           i.mime_type AS image_mime_type,
           CASE WHEN c.image_id IS NULL THEN 'text' ELSE 'visual' END AS source_kind,
           1 - (c.embedding <=> $1::vector) AS similarity
    FROM rag_chunks c
    JOIN rag_documents d ON d.id = c.document_id
    LEFT JOIN rag_images i ON i.document_id = c.document_id AND i.page_number = c.page_number
    WHERE d.status = 'ready'
      AND 1 - (c.embedding <=> $1::vector) >= $2
    ORDER BY c.embedding <=> $1::vector
    LIMIT $3
  `, [vector, config.minSimilarity, config.retrievalLimit]);

  return hydrateSourceImages(rows);
}

async function prepareAnswer(question, history, conversationId = null) {
  const retrieved = await retrieveSources(question, conversationId, history);
  const pinned = isVisualFollowup(question) ? await previousVisualSources(history, config.maxAnswerImages) : [];
  const sources = [...pinned, ...retrieved]
    .filter((source, index, all) => all.findIndex((item) => item.id === source.id) === index)
    .slice(0, config.retrievalLimit);
  if (sources.length === 0) return { sources, stream: null };
  return { sources, stream: await streamGroundedAnswer({ question, history, sources }) };
}

module.exports = { contextualizeQuestion, isVisualFollowup, retrieveSources, prepareAnswer };
