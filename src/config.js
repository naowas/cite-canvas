const intFromEnv = (name, fallback) => {
  const value = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(value) ? value : fallback;
};

const floatFromEnv = (name, fallback) => {
  const value = Number.parseFloat(process.env[name] || '');
  return Number.isFinite(value) ? value : fallback;
};

const config = {
  port: intFromEnv('PORT', 3000),
  uploadLimitMb: intFromEnv('MAX_UPLOAD_MB', 100),
  chunkSize: intFromEnv('CHUNK_SIZE', 1600),
  chunkOverlap: intFromEnv('CHUNK_OVERLAP', 240),
  retrievalLimit: intFromEnv('RETRIEVAL_LIMIT', 8),
  minSimilarity: floatFromEnv('MIN_SIMILARITY', 0.25),
  chatModel: process.env.OPENAI_CHAT_MODEL || 'gpt-5.4-mini',
  embeddingModel: process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small',
  embeddingDimensions: 1536,
};

function databaseConfig() {
  if (process.env.DATABASE_URL) {
    return { connectionString: process.env.DATABASE_URL };
  }

  return {
    host: process.env.DB_HOST || '127.0.0.1',
    port: intFromEnv('DB_PORT', 5432),
    database: process.env.DB_DATABASE || 'lerd',
    user: process.env.DB_USERNAME || 'postgres',
    password: process.env.DB_PASSWORD || '',
  };
}

module.exports = { config, databaseConfig };

