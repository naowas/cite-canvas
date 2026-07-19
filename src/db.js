const { Pool } = require('pg');
const { databaseConfig } = require('./config');

const pool = new Pool({
  ...databaseConfig(),
  max: 12,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 8_000,
});

async function initDb() {
  await pool.query('CREATE EXTENSION IF NOT EXISTS vector');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_documents (
      id UUID PRIMARY KEY,
      original_name TEXT NOT NULL,
      file_hash TEXT NOT NULL UNIQUE,
      file_size BIGINT NOT NULL,
      page_count INTEGER NOT NULL DEFAULT 0,
      chunk_count INTEGER NOT NULL DEFAULT 0,
      processed_chunks INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
      error TEXT,
      embedding_model TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_chunks (
      id BIGSERIAL PRIMARY KEY,
      document_id UUID NOT NULL REFERENCES rag_documents(id) ON DELETE CASCADE,
      page_number INTEGER NOT NULL,
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL,
      embedding VECTOR(1536) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (document_id, chunk_index)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_conversations (
      id UUID PRIMARY KEY,
      title TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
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

  await pool.query(`
    CREATE TABLE IF NOT EXISTS rag_usage_events (
      id BIGSERIAL PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('chat', 'embedding')),
      model TEXT NOT NULL,
      document_id UUID REFERENCES rag_documents(id) ON DELETE SET NULL,
      conversation_id UUID REFERENCES rag_conversations(id) ON DELETE SET NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      cached_tokens INTEGER NOT NULL DEFAULT 0,
      reasoning_tokens INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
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

  await pool.query(`
    CREATE INDEX IF NOT EXISTS rag_chunks_embedding_hnsw
    ON rag_chunks USING hnsw (embedding vector_cosine_ops)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS rag_chunks_document_id_idx
    ON rag_chunks (document_id)
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_messages_conversation_idx ON rag_messages (conversation_id, created_at)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_usage_created_idx ON rag_usage_events (created_at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS rag_logs_created_idx ON rag_app_logs (created_at DESC)`);

  await pool.query(`
    UPDATE rag_documents
    SET status = 'failed',
        error = 'Ingestion was interrupted by an application restart. Upload the document again.',
        updated_at = NOW()
    WHERE status IN ('queued', 'processing')
  `);
}

async function getDocuments() {
  const { rows } = await pool.query(`
    SELECT id, original_name, file_size, page_count, chunk_count,
           processed_chunks, status, error, created_at, updated_at
    FROM rag_documents
    ORDER BY created_at DESC
  `);
  return rows;
}

module.exports = { pool, initDb, getDocuments };
