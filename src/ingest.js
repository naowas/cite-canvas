const { readFile } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { PDFParse } = require('pdf-parse');
const { pool } = require('./db');
const { config } = require('./config');
const { chunkPages, normalizeText } = require('./chunking');
const { describePageImage, embedTexts } = require('./openai');
const { logEvent, recordUsage } = require('./observability');
const {
  removeDocumentImages, savePageImage, selectVisualPageNumbers,
} = require('./images');

const EMBEDDING_BATCH_SIZE = 64;
let ingestionQueue = Promise.resolve();

function vectorLiteral(vector) {
  return `[${vector.join(',')}]`;
}

async function insertChunkBatch(documentId, chunks, embeddings) {
  const values = [];
  const params = [];
  chunks.forEach((chunk, index) => {
    const offset = index * 6;
    values.push(`($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}::vector, $${offset + 6})`);
    params.push(
      documentId, chunk.pageNumber, chunk.chunkIndex, chunk.content,
      vectorLiteral(embeddings[index]), chunk.imageId || null,
    );
  });
  await pool.query(`
    INSERT INTO rag_chunks (document_id, page_number, chunk_index, content, embedding, image_id)
    VALUES ${values.join(',')}
  `, params);
}

async function embedAndInsertChunks(documentId, chunks, processedOffset = 0) {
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
    `, [documentId, processedOffset + start + batch.length]);
  }
}

async function discoverEmbeddedImagePages(parser) {
  try {
    const result = await parser.getImage({
      imageThreshold: config.imageThreshold,
      imageDataUrl: false,
      imageBuffer: false,
    });
    return result.pages
      .filter((page) => page.images.length > 0)
      .map((page) => page.pageNumber);
  } catch (error) {
    await logEvent('warning', 'ingestion.image_detection_failed', 'Embedded image detection failed; continuing with text signals.', {
      error: String(error.message || error).slice(0, 500),
    });
    return [];
  }
}

async function analyzeVisualPages(documentId, parser, textResult, pageNumbers, chunkIndexOffset) {
  if (pageNumbers.length === 0) return [];
  const screenshots = await parser.getScreenshot({
    partial: pageNumbers,
    desiredWidth: config.imageRenderWidth,
    imageDataUrl: true,
    imageBuffer: true,
  });
  const pageText = new Map(textResult.pages.map((page) => [page.num, page.text || '']));
  const visualChunks = [];

  for (const screenshot of screenshots.pages) {
    const imageId = randomUUID();
    const storagePath = await savePageImage(documentId, screenshot.pageNumber, screenshot.data);
    let description = '';
    try {
      const vision = await describePageImage({
        dataUrl: screenshot.dataUrl,
        pageNumber: screenshot.pageNumber,
        pageText: pageText.get(screenshot.pageNumber),
      });
      description = normalizeText(vision.description);
      await recordUsage({
        kind: 'vision', model: vision.model, usage: vision.usage,
        documentId, durationMs: vision.durationMs,
      });
    } catch (error) {
      await logEvent('warning', 'ingestion.image_analysis_failed', 'A PDF page image was saved but vision analysis failed.', {
        documentId, pageNumber: screenshot.pageNumber,
        error: String(error.message || error).slice(0, 500),
      });
    }

    await pool.query(`
      INSERT INTO rag_images
        (id, document_id, page_number, storage_path, mime_type, width, height, description)
      VALUES ($1, $2, $3, $4, 'image/png', $5, $6, $7)
    `, [
      imageId, documentId, screenshot.pageNumber, storagePath,
      Math.round(screenshot.width), Math.round(screenshot.height), description || null,
    ]);
    await pool.query(`
      UPDATE rag_documents SET image_count = image_count + 1, updated_at = NOW() WHERE id = $1
    `, [documentId]);

    if (description) {
      visualChunks.push({
        pageNumber: screenshot.pageNumber,
        chunkIndex: chunkIndexOffset + visualChunks.length,
        content: `Visual content on PDF page ${screenshot.pageNumber}:\n${description}`,
        imageId,
      });
    }
  }
  return visualChunks;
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
    const textChunks = chunkPages(result.pages, config.chunkSize, config.chunkOverlap);
    const embeddedImagePages = config.pdfImageMode === 'off' ? [] : await discoverEmbeddedImagePages(parser);
    const visualPageNumbers = selectVisualPageNumbers(result.pages, embeddedImagePages, {
      mode: config.pdfImageMode,
      scannedTextThreshold: config.scannedTextThreshold,
      maxPages: config.maxImagePages,
      neighborPages: config.imageNeighborPages,
    });

    await pool.query(`
      UPDATE rag_documents
      SET page_count = $2, chunk_count = $3, image_count = 0,
          visual_indexed = FALSE, processed_chunks = 0, updated_at = NOW()
      WHERE id = $1
    `, [documentId, result.total, textChunks.length]);

    await embedAndInsertChunks(documentId, textChunks);
    const visualChunks = await analyzeVisualPages(
      documentId, parser, result, visualPageNumbers, textChunks.length,
    );
    if (textChunks.length === 0 && visualChunks.length === 0) {
      throw new Error('No searchable text or analyzable visual content was found in this PDF.');
    }
    await pool.query(`
      UPDATE rag_documents SET chunk_count = $2, updated_at = NOW() WHERE id = $1
    `, [documentId, textChunks.length + visualChunks.length]);
    await embedAndInsertChunks(documentId, visualChunks, textChunks.length);

    await pool.query(`
      UPDATE rag_documents
      SET status = 'ready', processed_chunks = chunk_count, visual_indexed = $2,
          index_version = $3, updated_at = NOW()
      WHERE id = $1
    `, [documentId, config.pdfImageMode !== 'off', config.visualIndexVersion]);
    await logEvent('info', 'ingestion.completed', 'Document indexing completed.', {
      documentId, pages: result.total,
      chunks: textChunks.length + visualChunks.length,
      images: visualPageNumbers.length,
    });
  } catch (error) {
    await pool.query('DELETE FROM rag_chunks WHERE document_id = $1', [documentId]);
    await pool.query('DELETE FROM rag_images WHERE document_id = $1', [documentId]);
    await removeDocumentImages(documentId).catch(() => {});
    await pool.query(`
      UPDATE rag_documents
      SET status = 'failed', error = $2, processed_chunks = 0, image_count = 0,
          visual_indexed = FALSE, updated_at = NOW()
      WHERE id = $1
    `, [documentId, String(error.message || error).slice(0, 1000)]);
    await logEvent('error', 'ingestion.failed', 'Document indexing failed.', {
      documentId, error: String(error.message || error).slice(0, 500),
    });
    console.error(`Ingestion failed for ${documentId}:`, error);
  } finally {
    await parser?.destroy().catch(() => {});
  }
}

function enqueueIngestion(documentId, filePath) {
  ingestionQueue = ingestionQueue
    .catch(() => {})
    .then(() => ingestDocument(documentId, filePath));
}

module.exports = { enqueueIngestion, ingestDocument };
