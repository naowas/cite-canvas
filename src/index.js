require('dotenv').config();

const { createHash, randomUUID } = require('node:crypto');
const { readFile, unlink } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const { config } = require('./config');
const { pool, initDb, getDocuments } = require('./db');
const { enqueueIngestion } = require('./ingest');
const { prepareAnswer } = require('./query');
const {
  createConversation, getConversations, getConversation, getRecentHistory,
  addMessage, deleteConversation,
} = require('./conversations');
const { recordUsage, logEvent, getUsageSummary } = require('./observability');
const {
  removeDocumentFile, removeDocumentImages, saveDocumentFile,
} = require('./images');

const app = express();
const upload = multer({
  dest: tmpdir(),
  limits: { fileSize: config.uploadLimitMb * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    const isPdf = file.mimetype === 'application/pdf' || file.originalname.toLowerCase().endsWith('.pdf');
    callback(isPdf ? null : new Error('Only PDF files are supported.'), isPdf);
  },
});

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use('/vendor/mermaid', express.static(path.join(__dirname, '..', 'node_modules', 'mermaid', 'dist'), {
  fallthrough: false,
  immutable: true,
  maxAge: '1y',
}));
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, openaiConfigured: Boolean(process.env.OPENAI_API_KEY) });
  } catch (error) {
    res.status(503).json({ ok: false, error: error.message });
  }
});

app.get('/api/documents', async (_req, res, next) => {
  try {
    res.json({ documents: await getDocuments() });
  } catch (error) {
    next(error);
  }
});

app.get('/api/images/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT storage_path, mime_type FROM rag_images WHERE id = $1
    `, [req.params.id]);
    const image = rows[0];
    if (!image) return res.status(404).json({ error: 'Image not found.' });
    res.type(image.mime_type);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    return res.sendFile(image.storage_path);
  } catch (error) {
    return next(error);
  }
});

app.get('/api/conversations', async (_req, res, next) => {
  try {
    res.json({ conversations: await getConversations() });
  } catch (error) {
    next(error);
  }
});

app.get('/api/conversations/:id', async (req, res, next) => {
  try {
    const conversation = await getConversation(req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Conversation not found.' });
    return res.json({ conversation });
  } catch (error) {
    return next(error);
  }
});

app.delete('/api/conversations/:id', async (req, res, next) => {
  try {
    const { rowCount } = await deleteConversation(req.params.id);
    if (!rowCount) return res.status(404).json({ error: 'Conversation not found.' });
    await logEvent('info', 'conversation.deleted', 'Conversation history deleted.', { conversationId: req.params.id });
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.get('/api/usage', async (req, res, next) => {
  try {
    res.json(await getUsageSummary(req.query.days));
  } catch (error) {
    next(error);
  }
});

app.get('/api/logs', async (req, res, next) => {
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 80, 250));
  const level = ['info', 'warning', 'error'].includes(req.query.level) ? req.query.level : null;
  try {
    const { rows } = await pool.query(`
      SELECT id, level, event_type, message, metadata, created_at
      FROM rag_app_logs
      WHERE ($1::text IS NULL OR level = $1)
      ORDER BY created_at DESC LIMIT $2
    `, [level, limit]);
    res.json({ logs: rows });
  } catch (error) {
    next(error);
  }
});

app.post('/api/documents', upload.single('file'), async (req, res, next) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a PDF to upload.' });
  let savedDocumentId = null;
  try {
    const hash = createHash('sha256').update(await readFile(req.file.path)).digest('hex');
    const duplicate = await pool.query('SELECT * FROM rag_documents WHERE file_hash = $1', [hash]);
    if (duplicate.rows[0]) {
      const existing = duplicate.rows[0];
      const needsVisualUpgrade = config.pdfImageMode !== 'off' && !existing.visual_indexed;
      const needsIndexUpgrade = Number(existing.index_version || 1) < config.visualIndexVersion;
      if (existing.status === 'failed' || needsVisualUpgrade || needsIndexUpgrade) {
        const storagePath = await saveDocumentFile(existing.id, req.file.path);
        savedDocumentId = existing.id;
        await unlink(req.file.path).catch(() => {});
        await pool.query('DELETE FROM rag_chunks WHERE document_id = $1', [existing.id]);
        await pool.query('DELETE FROM rag_images WHERE document_id = $1', [existing.id]);
        await removeDocumentImages(existing.id).catch(() => {});
        const { rows } = await pool.query(`
          UPDATE rag_documents
          SET original_name = $2, file_size = $3, status = 'queued', error = NULL,
              page_count = 0, chunk_count = 0, image_count = 0, processed_chunks = 0,
              embedding_model = $4, visual_indexed = FALSE, storage_path = $5,
              updated_at = NOW()
          WHERE id = $1 RETURNING *
        `, [
          existing.id, path.basename(req.file.originalname), req.file.size,
          config.embeddingModel, storagePath,
        ]);
        enqueueIngestion(existing.id, storagePath);
        await logEvent('info', 'document.reindexed', 'Existing PDF queued for improved indexing.', {
          documentId: existing.id,
          visualUpgrade: needsVisualUpgrade,
          indexUpgrade: needsIndexUpgrade,
        });
        return res.status(202).json({ document: rows[0], reindexed: true });
      }
      await unlink(req.file.path).catch(() => {});
      await logEvent('warning', 'document.duplicate', 'Duplicate PDF upload skipped.', { documentId: existing.id });
      return res.json({ document: existing, duplicate: true });
    }

    const id = randomUUID();
    const storagePath = await saveDocumentFile(id, req.file.path);
    savedDocumentId = id;
    await unlink(req.file.path).catch(() => {});
    const { rows } = await pool.query(`
      INSERT INTO rag_documents
        (id, original_name, file_hash, file_size, status, embedding_model, storage_path)
      VALUES ($1, $2, $3, $4, 'queued', $5, $6)
      RETURNING *
    `, [
      id, path.basename(req.file.originalname), hash, req.file.size,
      config.embeddingModel, storagePath,
    ]);

    enqueueIngestion(id, storagePath);
    await logEvent('info', 'document.uploaded', 'PDF uploaded and queued for indexing.', {
      documentId: id, fileSize: req.file.size,
    });
    return res.status(202).json({ document: rows[0] });
  } catch (error) {
    await unlink(req.file.path).catch(() => {});
    if (savedDocumentId) {
      const exists = await pool.query(
        'SELECT EXISTS (SELECT 1 FROM rag_documents WHERE id = $1) AS exists',
        [savedDocumentId],
      ).catch(() => ({ rows: [{ exists: true }] }));
      if (!exists.rows[0].exists) await removeDocumentFile(savedDocumentId).catch(() => {});
    }
    return next(error);
  }
});

app.post('/api/documents/:id/reindex', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT * FROM rag_documents WHERE id = $1
    `, [req.params.id]);
    const document = rows[0];
    if (!document) return res.status(404).json({ error: 'Document not found.' });
    if (!document.storage_path) {
      return res.status(409).json({
        error: 'The original PDF was uploaded before source retention was enabled. Upload the same PDF again to rebuild its index.',
      });
    }
    if (document.status === 'processing' || document.status === 'queued') {
      return res.status(409).json({ error: 'Document indexing is already in progress.' });
    }

    await pool.query('DELETE FROM rag_chunks WHERE document_id = $1', [document.id]);
    await pool.query('DELETE FROM rag_images WHERE document_id = $1', [document.id]);
    await removeDocumentImages(document.id).catch(() => {});
    const updated = await pool.query(`
      UPDATE rag_documents
      SET status = 'queued', error = NULL, page_count = 0, chunk_count = 0,
          image_count = 0, processed_chunks = 0, visual_indexed = FALSE,
          updated_at = NOW()
      WHERE id = $1 RETURNING *
    `, [document.id]);
    enqueueIngestion(document.id, document.storage_path);
    await logEvent('info', 'document.reindexed', 'Document queued for manual reindexing.', {
      documentId: document.id,
    });
    return res.status(202).json({ document: updated.rows[0], reindexed: true });
  } catch (error) {
    return next(error);
  }
});

app.delete('/api/documents/:id', async (req, res, next) => {
  try {
    const { rowCount } = await pool.query('DELETE FROM rag_documents WHERE id = $1', [req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'Document not found.' });
    await removeDocumentImages(req.params.id).catch(async (error) => {
      await logEvent('warning', 'document.image_cleanup_failed', 'Document deleted but its image directory could not be removed.', {
        documentId: req.params.id, error: String(error.message || error).slice(0, 500),
      });
    });
    await removeDocumentFile(req.params.id).catch(async (error) => {
      await logEvent('warning', 'document.file_cleanup_failed', 'Document deleted but its source PDF could not be removed.', {
        documentId: req.params.id, error: String(error.message || error).slice(0, 500),
      });
    });
    await logEvent('info', 'document.deleted', 'Document and indexed chunks deleted.', { documentId: req.params.id });
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.post('/api/chat', async (req, res, next) => {
  const question = typeof req.body.question === 'string' ? req.body.question.trim() : '';
  const requestedConversationId = typeof req.body.conversationId === 'string' ? req.body.conversationId : null;
  if (!question) return res.status(400).json({ error: 'Enter a question.' });
  if (question.length > 4000) return res.status(400).json({ error: 'Question is too long.' });

  const startedAt = Date.now();
  let conversation;
  let createdConversation = false;
  try {
    if (requestedConversationId) {
      conversation = await getConversation(requestedConversationId);
      if (!conversation) return res.status(404).json({ error: 'Conversation not found.' });
    } else {
      conversation = await createConversation(question);
      createdConversation = true;
    }
    const history = await getRecentHistory(conversation.id);
    const result = await prepareAnswer(question, history, conversation.id);
    if (!result.stream) {
      if (createdConversation) await deleteConversation(conversation.id);
      return res.status(409).json({
        error: 'I could not find relevant information in the ready documents. Try another question or update the knowledge base.',
      });
    }

    await addMessage({ conversationId: conversation.id, role: 'user', content: question });
    await logEvent('info', 'chat.started', 'Grounded answer generation started.', { conversationId: conversation.id });

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const publicSources = result.sources.map((source, index) => ({
      number: index + 1,
      documentId: source.document_id,
      name: source.document_name,
      page: source.page_number,
      similarity: Number(source.similarity.toFixed(3)),
      excerpt: source.content.slice(0, 260),
      kind: source.source_kind,
      imageId: source.image_id,
      imageUrl: source.image_id ? `/api/images/${source.image_id}` : null,
    }));
    res.write(`event: conversation\ndata: ${JSON.stringify({ id: conversation.id, title: conversation.title })}\n\n`);
    res.write(`event: sources\ndata: ${JSON.stringify(publicSources)}\n\n`);

    let answer = '';
    let responseUsage = {};
    let responseModel = config.chatModel;
    for await (const event of result.stream) {
      if (event.type === 'response.output_text.delta') {
        answer += event.delta;
        res.write(`event: delta\ndata: ${JSON.stringify({ text: event.delta })}\n\n`);
      }
      if (event.type === 'response.completed') {
        responseUsage = event.response?.usage || {};
        responseModel = event.response?.model || config.chatModel;
      }
    }
    const latencyMs = Date.now() - startedAt;
    const usage = await recordUsage({
      kind: 'chat', model: responseModel, usage: responseUsage,
      conversationId: conversation.id, durationMs: latencyMs,
    });
    await addMessage({
      conversationId: conversation.id, role: 'assistant', content: answer,
      sources: publicSources, model: responseModel, usage, latencyMs,
    });
    await logEvent('info', 'chat.completed', 'Grounded answer generation completed.', {
      conversationId: conversation.id, totalTokens: usage.totalTokens, latencyMs,
    });
    res.write(`event: usage\ndata: ${JSON.stringify({ ...usage, latencyMs, model: responseModel })}\n\n`);
    res.write('event: done\ndata: {}\n\n');
    return res.end();
  } catch (error) {
    await logEvent('error', 'chat.failed', 'Answer generation failed.', {
      conversationId: conversation?.id || null, error: String(error.message || error).slice(0, 500),
    });
    if (!res.headersSent) return next(error);
    res.write(`event: error\ndata: ${JSON.stringify({ error: error.message })}\n\n`);
    return res.end();
  }
});

app.use((error, _req, res, _next) => {
  console.error(error);
  const status = error instanceof multer.MulterError || error.message?.includes('PDF') ? 400 : 500;
  logEvent(status === 500 ? 'error' : 'warning', 'request.failed', 'An API request failed.', {
    status, error: String(error.message || error).slice(0, 500),
  });
  res.status(status).json({ error: status === 500 ? 'Something went wrong.' : error.message, detail: error.message });
});

async function start() {
  await initDb();
  await logEvent('info', 'application.started', 'CiteCanvas application started.', { model: config.chatModel });
  app.listen(config.port, '0.0.0.0', () => {
    console.log(`CiteCanvas is listening on port ${config.port}`);
  });
}

start().catch((error) => {
  console.error('Unable to start CiteCanvas:', error);
  process.exitCode = 1;
});

module.exports = { app };
