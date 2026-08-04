require('dotenv').config();

const { createHash, randomUUID } = require('node:crypto');
const { constants } = require('node:fs');
const {
  access, mkdir, readFile, unlink,
} = require('node:fs/promises');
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
const {
  databaseTarget, runtimeLog, sanitizeError,
} = require('./logger');
const {
  bootstrapAdmin, createUser, listUsers, login, logout, requireAdmin, requireAuth,
  requireSameOrigin, sessionCookie, updateUser,
} = require('./auth');
const {
  createAnswerRun, getQualityDashboard, reviewFeedback, submitFeedback,
} = require('./quality');
const { invalidateAnswerCacheForDocument, setCachedAnswer } = require('./cache');

const app = express();
app.set('trust proxy', 1);
const DATA_ROOT = path.join(__dirname, '..', 'data');
const startupState = {
  status: 'starting',
  phase: 'configuration',
  startedAt: Date.now(),
  error: null,
};
let httpServer;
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
app.use('/api', (req, res, next) => {
  const requestId = randomUUID();
  const startedAt = Date.now();
  req.requestId = requestId;
  res.setHeader('X-Request-ID', requestId);
  res.on('finish', () => {
    if (!config.requestLogging) return;
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warning' : 'info';
    runtimeLog(level, 'http.request_completed', 'API request completed.', {
      requestId,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs: Date.now() - startedAt,
    });
  });
  next();
});
app.use('/vendor/mermaid', express.static(path.join(__dirname, '..', 'node_modules', 'mermaid', 'dist'), {
  fallthrough: false,
  immutable: true,
  maxAge: '1y',
}));
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/api/health', async (req, res) => {
  const startedAt = Date.now();
  const openaiStatus = process.env.OPENAI_API_KEY ? 'configured' : 'missing_key';
  if (startupState.status !== 'ready') {
    runtimeLog('error', 'health.degraded', 'Health check requested while application dependencies are unavailable.', {
      requestId: req.requestId,
      status: startupState.status,
      phase: startupState.phase,
      error: startupState.error,
    });
    return res.status(503).json({
      ok: false,
      requestId: req.requestId,
      status: startupState.status,
      phase: startupState.phase,
      services: {
        database: startupState.status === 'degraded' ? 'unavailable' : 'initializing',
        openai: openaiStatus,
      },
      uptimeMs: Date.now() - startupState.startedAt,
      error: 'Application dependencies are not ready. Check the Plesk application logs using this request ID.',
    });
  }

  try {
    await pool.query('SELECT 1');
    return res.json({
      ok: true,
      requestId: req.requestId,
      openaiConfigured: Boolean(process.env.OPENAI_API_KEY),
      status: startupState.status,
      phase: startupState.phase,
      services: {
        database: 'connected',
        openai: openaiStatus,
        authentication: 'ready',
      },
      uptimeMs: Date.now() - startupState.startedAt,
      durationMs: Date.now() - startedAt,
    });
  } catch (error) {
    const target = databaseTarget();
    runtimeLog('error', 'health.database_failed', 'The health check could not reach PostgreSQL.', {
      requestId: req.requestId,
      database: target,
      error: sanitizeError(error, target),
    });
    return res.status(503).json({
      ok: false,
      requestId: req.requestId,
      status: 'degraded',
      phase: 'runtime_database_check',
      services: { database: 'unavailable' },
      error: 'Database unavailable. Check the Plesk application logs with this request ID.',
    });
  }
});

app.use('/api', (req, res, next) => {
  if (startupState.status === 'ready') return next();
  return res.status(503).json({
    ok: false,
    requestId: req.requestId,
    status: startupState.status,
    phase: startupState.phase,
    error: 'Application dependencies are not ready. Check /api/health and the Plesk application logs.',
  });
});

app.use('/api', requireSameOrigin);

app.post('/api/auth/login', async (req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const result = await login(req.body.email, req.body.password, req);
    if (!result) {
      await logEvent('warning', 'auth.login_failed', 'An authentication attempt failed.', {
        requestId: req.requestId,
      });
      return res.status(401).json({
        requestId: req.requestId,
        error: 'Invalid email or password.',
      });
    }
    res.setHeader('Set-Cookie', sessionCookie(result.token, req));
    await logEvent('info', 'auth.login_succeeded', 'A user signed in.', {
      requestId: req.requestId,
      userId: result.user.id,
      role: result.user.role,
    });
    return res.json({ user: result.user });
  } catch (error) {
    if (error.status === 429) {
      return res.status(429).json({ requestId: req.requestId, error: error.message });
    }
    return next(error);
  }
});

app.post('/api/auth/logout', async (req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    await logout(req);
    res.setHeader('Set-Cookie', sessionCookie('', req, 0));
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ user: req.user });
});

app.use('/api', requireAuth);

app.get('/api/admin/users', requireAdmin, async (_req, res, next) => {
  try {
    return res.json({ users: await listUsers() });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/admin/users', requireAdmin, async (req, res, next) => {
  try {
    const user = await createUser(req.body);
    await logEvent('info', 'auth.user_created', 'An administrator created a user.', {
      actorUserId: req.user.id,
      userId: user.id,
      role: user.role,
    });
    return res.status(201).json({ user });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'That email address already exists.' });
    if (/email|password/i.test(error.message)) return res.status(400).json({ error: error.message });
    return next(error);
  }
});

app.patch('/api/admin/users/:id', requireAdmin, async (req, res, next) => {
  try {
    const user = await updateUser(req.params.id, req.body, req.user);
    if (!user) return res.status(404).json({ error: 'User not found.' });
    await logEvent('info', 'auth.user_updated', 'An administrator updated a user.', {
      actorUserId: req.user.id,
      userId: user.id,
      role: user.role,
      active: user.active,
    });
    return res.json({ user });
  } catch (error) {
    if (/password|administrator|deactivate/i.test(error.message)) {
      return res.status(400).json({ error: error.message });
    }
    return next(error);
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

app.get('/api/conversations', async (req, res, next) => {
  try {
    res.json({ conversations: await getConversations(req.user.id) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/conversations/:id', async (req, res, next) => {
  try {
    const conversation = await getConversation(req.params.id, req.user.id);
    if (!conversation) return res.status(404).json({ error: 'Conversation not found.' });
    return res.json({ conversation });
  } catch (error) {
    return next(error);
  }
});

app.delete('/api/conversations/:id', async (req, res, next) => {
  try {
    const { rowCount } = await deleteConversation(req.params.id, req.user.id);
    if (!rowCount) return res.status(404).json({ error: 'Conversation not found.' });
    await logEvent('info', 'conversation.deleted', 'Conversation history deleted.', { conversationId: req.params.id });
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.put('/api/messages/:id/feedback', async (req, res, next) => {
  try {
    const assistantMessageId = Number(req.params.id);
    if (!Number.isSafeInteger(assistantMessageId) || assistantMessageId < 1) {
      return res.status(400).json({ error: 'Invalid assistant message.' });
    }
    const feedback = await submitFeedback({
      assistantMessageId,
      userId: req.user.id,
      rating: req.body.rating,
      reason: req.body.reason,
      comment: req.body.comment,
    });
    if (!feedback) return res.status(404).json({ error: 'Assistant message not found.' });
    await logEvent('info', 'quality.feedback_submitted', 'Answer feedback was submitted.', {
      assistantMessageId,
      userId: req.user.id,
      rating: feedback.rating,
      reason: feedback.reason,
    });
    return res.json({ feedback });
  } catch (error) {
    if (/feedback|reason|comment/i.test(error.message)) {
      return res.status(400).json({ error: error.message });
    }
    return next(error);
  }
});

app.get('/api/usage', requireAdmin, async (req, res, next) => {
  try {
    res.json(await getUsageSummary(req.query.days));
  } catch (error) {
    next(error);
  }
});

app.get('/api/admin/quality', requireAdmin, async (req, res, next) => {
  try {
    return res.json(await getQualityDashboard(req.query.limit));
  } catch (error) {
    return next(error);
  }
});

app.patch('/api/admin/feedback/:id', requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Invalid feedback item.' });
    }
    const result = await reviewFeedback({
      id,
      action: req.body.action,
      reviewerId: req.user.id,
      correctedAnswer: req.body.correctedAnswer,
      reviewerNotes: req.body.reviewerNotes,
    });
    if (!result) return res.status(404).json({ error: 'Feedback item not found.' });
    await logEvent('info', 'quality.feedback_reviewed', 'An administrator reviewed answer feedback.', {
      feedbackId: id,
      actorUserId: req.user.id,
      status: result.feedback.status,
      evalCaseId: result.evalCase?.id || null,
    });
    return res.json(result);
  } catch (error) {
    if (/answer|notes|feedback/i.test(error.message)) {
      return res.status(400).json({ error: error.message });
    }
    return next(error);
  }
});

app.get('/api/logs', requireAdmin, async (req, res, next) => {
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

app.post('/api/documents', requireAdmin, upload.single('file'), async (req, res, next) => {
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
        await invalidateAnswerCacheForDocument(existing.id);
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

app.post('/api/documents/:id/reindex', requireAdmin, async (req, res, next) => {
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

    await invalidateAnswerCacheForDocument(document.id);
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

app.delete('/api/documents/:id', requireAdmin, async (req, res, next) => {
  try {
    await invalidateAnswerCacheForDocument(req.params.id);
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
      conversation = await getConversation(requestedConversationId, req.user.id);
      if (!conversation) return res.status(404).json({ error: 'Conversation not found.' });
    } else {
      conversation = await createConversation(question, req.user.id);
      createdConversation = true;
    }
    const history = await getRecentHistory(conversation.id);
    const result = await prepareAnswer(question, history, conversation.id);
    if (!result.stream && !result.cachedAnswer) {
      if (createdConversation) await deleteConversation(conversation.id, req.user.id);
      return res.status(409).json({
        error: 'I could not find relevant information in the ready documents. Try another question or update the knowledge base.',
      });
    }

    const userMessage = await addMessage({
      conversationId: conversation.id, role: 'user', content: question,
    });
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

    const answerCacheHit = Boolean(result.cachedAnswer);
    let answer = result.cachedAnswer || '';
    let responseUsage = {};
    let responseModel = result.answerModel || config.chatModel;
    if (answerCacheHit) {
      res.write(`event: delta\ndata: ${JSON.stringify({ text: answer })}\n\n`);
      await logEvent('info', 'chat.answer_cache_hit', 'A grounded answer was served from the answer cache.', {
        conversationId: conversation.id,
        model: responseModel,
      });
    } else {
      for await (const event of result.stream) {
        if (event.type === 'response.output_text.delta') {
          answer += event.delta;
          res.write(`event: delta\ndata: ${JSON.stringify({ text: event.delta })}\n\n`);
        }
        if (event.type === 'response.completed') {
          responseUsage = event.response?.usage || {};
          responseModel = event.response?.model || result.answerModel || config.chatModel;
        }
      }
    }
    const latencyMs = Date.now() - startedAt;
    const usage = answerCacheHit
      ? {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        cachedTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        cacheHit: true,
      }
      : await recordUsage({
        kind: 'chat', model: responseModel, usage: responseUsage,
        conversationId: conversation.id, durationMs: latencyMs,
      });
    const assistantMessage = await addMessage({
      conversationId: conversation.id, role: 'assistant', content: answer,
      sources: publicSources, model: responseModel, usage, latencyMs,
    });
    if (!answerCacheHit && result.cacheKey) {
      await setCachedAnswer({
        cacheKey: result.cacheKey,
        normalizedQuestion: result.cacheQuestion,
        language: result.cacheLanguage,
        answer,
        sources: result.sources,
        model: responseModel,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      }).catch(async (error) => {
        await logEvent('warning', 'cache.answer_write_failed', 'The answer completed but could not be cached.', {
          conversationId: conversation.id,
          error: sanitizeError(error),
        });
      });
    }
    await createAnswerRun({
      assistantMessageId: assistantMessage.id,
      userMessageId: userMessage.id,
      conversationId: conversation.id,
      userId: req.user.id,
      question,
      answer,
      sources: publicSources,
      model: responseModel,
      latencyMs,
      totalTokens: usage.totalTokens,
    }).catch(async (error) => {
      await logEvent('error', 'quality.answer_run_failed', 'The answer completed but its quality snapshot could not be saved.', {
        assistantMessageId: assistantMessage.id,
        conversationId: conversation.id,
        error: sanitizeError(error),
      });
    });
    await logEvent('info', 'chat.completed', 'Grounded answer generation completed.', {
      conversationId: conversation.id, totalTokens: usage.totalTokens, latencyMs, answerCacheHit,
    });
    res.write(`event: usage\ndata: ${JSON.stringify({ ...usage, latencyMs, model: responseModel })}\n\n`);
    res.write(`event: done\ndata: ${JSON.stringify({ messageId: assistantMessage.id })}\n\n`);
    return res.end();
  } catch (error) {
    await logEvent('error', 'chat.failed', 'Answer generation failed.', {
      requestId: req.requestId,
      conversationId: conversation?.id || null,
      error: sanitizeError(error),
    });
    if (!res.headersSent) return next(error);
    res.write(`event: error\ndata: ${JSON.stringify({
      error: 'Answer generation failed. Check the application logs using the request ID.',
      requestId: req.requestId,
    })}\n\n`);
    return res.end();
  }
});

app.use((error, req, res, _next) => {
  const status = error instanceof multer.MulterError || error.message?.includes('PDF') ? 400 : 500;
  logEvent(status === 500 ? 'error' : 'warning', 'request.failed', 'An API request failed.', {
    requestId: req.requestId,
    method: req.method,
    path: req.path,
    status,
    error: sanitizeError(error),
  });
  res.status(status).json({
    requestId: req.requestId,
    error: status === 500 ? 'Something went wrong. Check the application logs using the request ID.' : error.message,
  });
});

async function verifyStorage() {
  const startedAt = Date.now();
  await mkdir(DATA_ROOT, { recursive: true });
  await access(DATA_ROOT, constants.R_OK | constants.W_OK);
  runtimeLog('info', 'storage.ready', 'Persistent data directory is readable and writable.', {
    path: DATA_ROOT,
    durationMs: Date.now() - startedAt,
  });
}

async function verifyDatabaseConnection() {
  const target = databaseTarget();
  const startedAt = Date.now();
  runtimeLog('info', 'database.connecting', 'Connecting to PostgreSQL.', { database: target });
  try {
    const { rows } = await pool.query(`
      SELECT current_database() AS database,
             current_user AS user,
             current_setting('server_version') AS server_version
    `);
    runtimeLog('info', 'database.connected', 'PostgreSQL connection established.', {
      database: {
        ...target,
        connectedDatabase: rows[0].database,
        connectedUser: rows[0].user,
        serverVersion: rows[0].server_version,
      },
      durationMs: Date.now() - startedAt,
    });
  } catch (error) {
    runtimeLog('error', 'database.connection_failed', 'Could not connect to PostgreSQL.', {
      database: target,
      durationMs: Date.now() - startedAt,
      error: sanitizeError(error, target),
    });
    throw error;
  }
}

async function start() {
  const target = databaseTarget();
  runtimeLog('info', 'startup.begin', 'Starting CiteCanvas.', {
    runtime: {
      node: process.version,
      nodeEnv: process.env.NODE_ENV || 'development',
      platform: process.platform,
      pid: process.pid,
      cwd: process.cwd(),
      port: config.port,
    },
    database: target,
    openai: {
      configured: Boolean(process.env.OPENAI_API_KEY),
      chatModel: config.chatModel,
      visionModel: config.visionModel,
      embeddingModel: config.embeddingModel,
      rerankModel: config.rerankModel,
      rerankEnabled: config.rerankEnabled,
    },
  });
  if (/^lerd-/i.test(String(target.host || ''))) {
    runtimeLog('warning', 'deployment.container_hostname', 'The configured database hostname is intended for the local Lerd container network.', {
      database: target,
      hint: `Plesk usually cannot resolve "${target.host}". Set DB_HOST or DATABASE_URL to a PostgreSQL address reachable from the Plesk server.`,
    });
  }
  if (!process.env.OPENAI_API_KEY) {
    runtimeLog('warning', 'openai.missing_key', 'OPENAI_API_KEY is not configured; ingestion and chat requests will fail.');
  }

  startupState.phase = 'http_listener';
  try {
    await new Promise((resolve, reject) => {
      httpServer = app.listen(config.port, '0.0.0.0', resolve);
      httpServer.once('error', reject);
    });
    runtimeLog('info', 'startup.listening', 'HTTP listener opened; dependency checks are starting.', {
      address: '0.0.0.0',
      port: config.port,
    });
  } catch (error) {
    startupState.status = 'failed';
    startupState.error = sanitizeError(error, target);
    runtimeLog('error', 'startup.failed', 'CiteCanvas could not open its HTTP listener.', {
      phase: startupState.phase,
      error: startupState.error,
    });
    throw error;
  }

  try {
    startupState.phase = 'storage';
    await verifyStorage();
    startupState.phase = 'database_connection';
    await verifyDatabaseConnection();
    startupState.phase = 'database_schema';
    await initDb();
    startupState.phase = 'authentication_bootstrap';
    await bootstrapAdmin();
    startupState.phase = 'application_log';
    await logEvent('info', 'application.started', 'CiteCanvas application started.', {
      chatModel: config.chatModel,
      visionModel: config.visionModel,
      rerankModel: config.rerankModel,
      rerankEnabled: config.rerankEnabled,
    });
    startupState.status = 'ready';
    startupState.phase = 'ready';
    startupState.error = null;
    runtimeLog('info', 'startup.ready', 'CiteCanvas and its dependencies are ready.', {
      address: '0.0.0.0',
      port: config.port,
      durationMs: Date.now() - startupState.startedAt,
    });
  } catch (error) {
    startupState.status = 'degraded';
    startupState.error = sanitizeError(error, target);
    runtimeLog('error', 'startup.degraded', 'HTTP remains available, but a required dependency failed.', {
      phase: startupState.phase,
      error: startupState.error,
      hint: 'Use /api/health for fast status checks, correct the deployment configuration, then restart the Plesk Node.js application.',
    });
  }
}

start().catch(() => {
  process.exitCode = 1;
});

module.exports = { app, startupState };
