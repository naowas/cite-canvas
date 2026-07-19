const { readFile, unlink } = require('node:fs/promises');
const { PDFParse } = require('pdf-parse');
const { pool } = require('./db');
const { config } = require('./config');
const { chunkPages } = require('./chunking');
const { embedTexts } = require('./openai');
const { logEvent, recordUsage } = require('./observability');

const EMBEDDING_BATCH_SIZE = 64;
let ingestionQueue = Promise.resolve();

function vectorLiteral(vector) {
  return `[${vector.join(',')}]`;
}

async function insertChunkBatch(documentId, chunks, embeddings) {
  const values = [];
  const params = [];
  chunks.forEach((chunk, index) => {
    const offset = index * 5;
    values.push(`($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}::vector)`);
    params.push(documentId, chunk.pageNumber, chunk.chunkIndex, chunk.content, vectorLiteral(embeddings[index]));
  });
  await pool.query(`
    INSERT INTO rag_chunks (document_id, page_number, chunk_index, content, embedding)
    VALUES ${values.join(',')}
  `, params);
}

async function ingestDocument(documentId, filePath) {
  await pool.query(`
    UPDATE rag_documents SET status = 'processing', error = NULL, updated_at = NOW()
    WHERE id = $1
  `, [documentId]);
  await logEvent('info', 'ingestion.started', 'Document indexing started.', { documentId });

  let parser;
  try {
    const buffer = await readFile(filePath);
    parser = new PDFParse({ data: buffer });
    const result = await parser.getText();
    const chunks = chunkPages(result.pages, config.chunkSize, config.chunkOverlap);

    if (chunks.length === 0) {
      throw new Error('No searchable text was found. This may be a scanned PDF and require OCR first.');
    }

    await pool.query(`
      UPDATE rag_documents
      SET page_count = $2, chunk_count = $3, processed_chunks = 0, updated_at = NOW()
      WHERE id = $1
    `, [documentId, result.total, chunks.length]);

    for (let start = 0; start < chunks.length; start += EMBEDDING_BATCH_SIZE) {
      const batch = chunks.slice(start, start + EMBEDDING_BATCH_SIZE);
      const embeddingResult = await embedTexts(batch.map((chunk) => chunk.content));
      await insertChunkBatch(documentId, batch, embeddingResult.embeddings);
      await recordUsage({
        kind: 'embedding',
        model: config.embeddingModel,
        usage: embeddingResult.usage,
        documentId,
        durationMs: embeddingResult.durationMs,
      });
      await pool.query(`
        UPDATE rag_documents SET processed_chunks = $2, updated_at = NOW() WHERE id = $1
      `, [documentId, Math.min(start + batch.length, chunks.length)]);
    }

    await pool.query(`
      UPDATE rag_documents SET status = 'ready', processed_chunks = chunk_count, updated_at = NOW()
      WHERE id = $1
    `, [documentId]);
    await logEvent('info', 'ingestion.completed', 'Document indexing completed.', {
      documentId, pages: result.total, chunks: chunks.length,
    });
  } catch (error) {
    await pool.query('DELETE FROM rag_chunks WHERE document_id = $1', [documentId]);
    await pool.query(`
      UPDATE rag_documents SET status = 'failed', error = $2, processed_chunks = 0, updated_at = NOW()
      WHERE id = $1
    `, [documentId, String(error.message || error).slice(0, 1000)]);
    await logEvent('error', 'ingestion.failed', 'Document indexing failed.', {
      documentId, error: String(error.message || error).slice(0, 500),
    });
    console.error(`Ingestion failed for ${documentId}:`, error);
  } finally {
    await parser?.destroy().catch(() => {});
    await unlink(filePath).catch(() => {});
  }
}

function enqueueIngestion(documentId, filePath) {
  ingestionQueue = ingestionQueue
    .catch(() => {})
    .then(() => ingestDocument(documentId, filePath));
}

module.exports = { enqueueIngestion, ingestDocument };
