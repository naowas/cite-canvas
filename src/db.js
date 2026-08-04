const { Pool } = require('pg');
const { databaseConfig } = require('./config');
const {
  databaseTarget, runtimeLog, sanitizeError,
} = require('./logger');

const pool = new Pool({
  ...databaseConfig(),
  max: 12,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 8_000,
});

pool.on('error', (error) => {
  const target = databaseTarget();
  runtimeLog('error', 'database.pool_error', 'An idle PostgreSQL connection failed.', {
    database: target,
    error: sanitizeError(error, target),
  });
});

async function initDb() {
  let phase = 'vector_extension';
  const startedAt = Date.now();
  runtimeLog('info', 'database.schema_start', 'Checking PostgreSQL extension, tables, and indexes.');
  try {
    await pool.query('CREATE EXTENSION IF NOT EXISTS vector');

    phase = 'documents_schema';
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_documents (
      id UUID PRIMARY KEY,
      original_name TEXT NOT NULL,
      file_hash TEXT NOT NULL UNIQUE,
      file_size BIGINT NOT NULL,
      page_count INTEGER NOT NULL DEFAULT 0,
      chunk_count INTEGER NOT NULL DEFAULT 0,
      image_count INTEGER NOT NULL DEFAULT 0,
      visual_indexed BOOLEAN NOT NULL DEFAULT FALSE,
      processed_chunks INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
      error TEXT,
      storage_path TEXT,
      index_version INTEGER NOT NULL DEFAULT 1,
      embedding_model TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`ALTER TABLE rag_documents ADD COLUMN IF NOT EXISTS image_count INTEGER NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE rag_documents ADD COLUMN IF NOT EXISTS visual_indexed BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`ALTER TABLE rag_documents ADD COLUMN IF NOT EXISTS storage_path TEXT`);
  await pool.query(`ALTER TABLE rag_documents ADD COLUMN IF NOT EXISTS index_version INTEGER NOT NULL DEFAULT 1`);

    phase = 'images_schema';
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_images (
      id UUID PRIMARY KEY,
      document_id UUID NOT NULL REFERENCES rag_documents(id) ON DELETE CASCADE,
      page_number INTEGER NOT NULL,
      storage_path TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'image/png',
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      description TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (document_id, page_number)
    )
  `);

    phase = 'chunks_schema';
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_chunks (
      id BIGSERIAL PRIMARY KEY,
      document_id UUID NOT NULL REFERENCES rag_documents(id) ON DELETE CASCADE,
      page_number INTEGER NOT NULL,
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL,
      embedding VECTOR(1536) NOT NULL,
      image_id UUID REFERENCES rag_images(id) ON DELETE CASCADE,
      search_vector TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (document_id, chunk_index)
    )
  `);

  await pool.query(`ALTER TABLE rag_chunks ADD COLUMN IF NOT EXISTS image_id UUID REFERENCES rag_images(id) ON DELETE CASCADE`);
  await pool.query(`
    ALTER TABLE rag_chunks ADD COLUMN IF NOT EXISTS search_vector TSVECTOR
    GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED
  `);

    phase = 'authentication_schema';
  await pool.query(`
    CREATE TABLE IF NOT EXISTS auth_users (
      id UUID PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
      active BOOLEAN NOT NULL DEFAULT TRUE,
      last_login_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash CHAR(64) PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

    phase = 'conversations_schema';
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_conversations (
      id UUID PRIMARY KEY,
      title TEXT NOT NULL,
      user_id UUID REFERENCES auth_users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    ALTER TABLE rag_conversations
    ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth_users(id) ON DELETE CASCADE
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_messages (
      id BIGSERIAL PRIMARY KEY,
      conversation_id UUID NOT NULL REFERENCES rag_conversations(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      sources JSONB NOT NULL DEFAULT '[]'::jsonb,
      model TEXT,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      cached_tokens INTEGER NOT NULL DEFAULT 0,
      reasoning_tokens INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

    phase = 'quality_schema';
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_answer_runs (
      id UUID PRIMARY KEY,
      assistant_message_id BIGINT NOT NULL UNIQUE
        REFERENCES rag_messages(id) ON DELETE CASCADE,
      user_message_id BIGINT REFERENCES rag_messages(id) ON DELETE SET NULL,
      conversation_id UUID NOT NULL REFERENCES rag_conversations(id) ON DELETE CASCADE,
      user_id UUID REFERENCES auth_users(id) ON DELETE SET NULL,
      question TEXT NOT NULL,
      normalized_question TEXT NOT NULL,
      answer TEXT NOT NULL,
      sources JSONB NOT NULL DEFAULT '[]'::jsonb,
      model TEXT,
      prompt_version TEXT NOT NULL,
      retrieval_version TEXT NOT NULL,
      latency_ms INTEGER,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_message_feedback (
      id BIGSERIAL PRIMARY KEY,
      assistant_message_id BIGINT NOT NULL UNIQUE
        REFERENCES rag_messages(id) ON DELETE CASCADE,
      user_id UUID REFERENCES auth_users(id) ON DELETE SET NULL,
      rating SMALLINT NOT NULL CHECK (rating IN (-1, 1)),
      reason TEXT NOT NULL,
      comment TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'reviewed', 'dismissed', 'incorporated')),
      reviewed_by UUID REFERENCES auth_users(id) ON DELETE SET NULL,
      reviewer_notes TEXT,
      reviewed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_eval_cases (
      id UUID PRIMARY KEY,
      feedback_id BIGINT UNIQUE REFERENCES rag_message_feedback(id) ON DELETE SET NULL,
      question TEXT NOT NULL,
      expected_answer TEXT NOT NULL,
      expected_sources JSONB NOT NULL DEFAULT '[]'::jsonb,
      language TEXT NOT NULL DEFAULT 'auto',
      notes TEXT,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by UUID REFERENCES auth_users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_eval_runs (
      id UUID PRIMARY KEY,
      mode TEXT NOT NULL CHECK (mode IN ('baseline', 'live')),
      case_count INTEGER NOT NULL,
      passed_count INTEGER NOT NULL,
      pass_rate DOUBLE PRECISION NOT NULL,
      overall_score DOUBLE PRECISION NOT NULL,
      source_score DOUBLE PRECISION NOT NULL,
      answer_score DOUBLE PRECISION NOT NULL,
      citation_score DOUBLE PRECISION NOT NULL,
      language_score DOUBLE PRECISION NOT NULL,
      prompt_version TEXT NOT NULL,
      retrieval_version TEXT NOT NULL,
      results JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

    phase = 'cache_schema';
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_embedding_cache (
      cache_key CHAR(64) PRIMARY KEY,
      model TEXT NOT NULL,
      query_text TEXT NOT NULL,
      embedding VECTOR(1536) NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      hit_count BIGINT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_answer_cache (
      cache_key CHAR(64) PRIMARY KEY,
      normalized_question TEXT NOT NULL,
      language TEXT NOT NULL,
      answer TEXT NOT NULL,
      source_signature JSONB NOT NULL,
      model TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      retrieval_version TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      hit_count BIGINT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_cache_events (
      id BIGSERIAL PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('embedding', 'answer')),
      hit BOOLEAN NOT NULL,
      model TEXT NOT NULL,
      saved_input_tokens INTEGER NOT NULL DEFAULT 0,
      saved_output_tokens INTEGER NOT NULL DEFAULT 0,
      conversation_id UUID REFERENCES rag_conversations(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

    phase = 'usage_and_logs_schema';
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_usage_events (
      id BIGSERIAL PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('chat', 'embedding', 'rerank', 'vision')),
      model TEXT NOT NULL,
      document_id UUID REFERENCES rag_documents(id) ON DELETE SET NULL,
      conversation_id UUID REFERENCES rag_conversations(id) ON DELETE SET NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      cached_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      reasoning_tokens INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`ALTER TABLE rag_usage_events ADD COLUMN IF NOT EXISTS cache_write_tokens INTEGER NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE rag_usage_events DROP CONSTRAINT IF EXISTS rag_usage_events_kind_check`);
  await pool.query(`
    ALTER TABLE rag_usage_events ADD CONSTRAINT rag_usage_events_kind_check
    CHECK (kind IN ('chat', 'embedding', 'rerank', 'vision'))
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_app_logs (
      id BIGSERIAL PRIMARY KEY,
      level TEXT NOT NULL CHECK (level IN ('info', 'warning', 'error')),
      event_type TEXT NOT NULL,
      message TEXT NOT NULL,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

    phase = 'indexes';
  await pool.query(`
    CREATE INDEX IF NOT EXISTS rag_chunks_embedding_hnsw
    ON rag_chunks USING hnsw (embedding vector_cosine_ops)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS rag_chunks_document_id_idx
    ON rag_chunks (document_id)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS rag_chunks_search_vector_gin
    ON rag_chunks USING gin (search_vector)
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_images_document_id_idx ON rag_images (document_id, page_number)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_messages_conversation_idx ON rag_messages (conversation_id, created_at)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_answer_runs_question_idx ON rag_answer_runs (normalized_question, created_at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_feedback_status_idx ON rag_message_feedback (status, created_at)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_eval_cases_active_idx ON rag_eval_cases (active, created_at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_eval_runs_created_idx ON rag_eval_runs (created_at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_embedding_cache_expiry_idx ON rag_embedding_cache (expires_at)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_answer_cache_expiry_idx ON rag_answer_cache (expires_at)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_cache_events_created_idx ON rag_cache_events (created_at DESC, kind)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions (user_id, expires_at)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_conversations_user_idx ON rag_conversations (user_id, updated_at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_usage_created_idx ON rag_usage_events (created_at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_logs_created_idx ON rag_app_logs (created_at DESC)`);

    phase = 'interrupted_ingestion_cleanup';
  await pool.query('DELETE FROM rag_embedding_cache WHERE expires_at <= NOW()');
  await pool.query('DELETE FROM rag_answer_cache WHERE expires_at <= NOW()');
  await pool.query(`
    UPDATE rag_documents
    SET status = 'failed',
        error = 'Ingestion was interrupted by an application restart. Upload the document again.',
        updated_at = NOW()
    WHERE status IN ('queued', 'processing')
  `);
    runtimeLog('info', 'database.schema_ready', 'PostgreSQL schema and pgvector indexes are ready.', {
      durationMs: Date.now() - startedAt,
    });
  } catch (error) {
    const target = databaseTarget();
    runtimeLog('error', 'database.schema_failed', 'PostgreSQL initialization failed.', {
      phase,
      durationMs: Date.now() - startedAt,
      database: target,
      error: sanitizeError(error, target),
    });
    throw error;
  }
}

async function getDocuments() {
  const { rows } = await pool.query(`
    SELECT id, original_name, file_size, page_count, chunk_count, image_count, visual_indexed,
           processed_chunks, status, error, index_version, created_at, updated_at
    FROM rag_documents
    ORDER BY created_at DESC
  `);
  return rows;
}

module.exports = { pool, initDb, getDocuments };
