const intFromEnv = (name, fallback) => {
  const value = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(value) ? value : fallback;
};

const floatFromEnv = (name, fallback) => {
  const value = Number.parseFloat(process.env[name] || '');
  return Number.isFinite(value) ? value : fallback;
};

const enumFromEnv = (name, allowed, fallback) => {
  const value = String(process.env[name] || '').toLowerCase();
  return allowed.includes(value) ? value : fallback;
};

const boolFromEnv = (name, fallback) => {
  const value = String(process.env[name] || '').trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  return fallback;
};

const chatModel = process.env.OPENAI_CHAT_MODEL || 'gpt-5.4-mini';
const visionModel = process.env.OPENAI_VISION_MODEL || chatModel;
const rerankModel = process.env.OPENAI_RERANK_MODEL || chatModel;

const config = {
  port: intFromEnv('PORT', 3000),
  uploadLimitMb: intFromEnv('MAX_UPLOAD_MB', 100),
  chunkSize: intFromEnv('CHUNK_SIZE', 1600),
  chunkOverlap: intFromEnv('CHUNK_OVERLAP', 240),
  retrievalLimit: intFromEnv('RETRIEVAL_LIMIT', 8),
  retrievalCandidateMultiplier: intFromEnv('RETRIEVAL_CANDIDATE_MULTIPLIER', 5),
  rerankEnabled: boolFromEnv('RERANK_ENABLED', true),
  rerankModel,
  rerankCandidateLimit: Math.max(2, intFromEnv('RERANK_CANDIDATE_LIMIT', 24)),
  rerankExcerptChars: Math.max(200, intFromEnv('RERANK_EXCERPT_CHARS', 2400)),
  minSimilarity: floatFromEnv('MIN_SIMILARITY', 0.25),
  chatModel,
  visionModel,
  embeddingModel: process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small',
  embeddingDimensions: 1536,
  pdfImageMode: enumFromEnv('PDF_IMAGE_MODE', ['off', 'auto', 'all'], 'auto'),
  imageDetail: enumFromEnv('OPENAI_IMAGE_DETAIL', ['low', 'high', 'original', 'auto'], 'high'),
  visionImageDetail: enumFromEnv(
    'OPENAI_VISION_IMAGE_DETAIL', ['low', 'high', 'original', 'auto'], 'high',
  ),
  imageRenderWidth: intFromEnv('PDF_IMAGE_WIDTH', 1400),
  imageThreshold: intFromEnv('PDF_IMAGE_THRESHOLD', 100),
  scannedTextThreshold: intFromEnv('PDF_SCANNED_TEXT_THRESHOLD', 80),
  maxImagePages: intFromEnv('PDF_MAX_IMAGE_PAGES', 100),
  imageNeighborPages: intFromEnv('PDF_IMAGE_NEIGHBOR_PAGES', 1),
  maxAnswerImages: intFromEnv('MAX_ANSWER_IMAGES', 3),
  visualIndexVersion: intFromEnv('VISUAL_INDEX_VERSION', 2),
  tokenCacheEnabled: boolFromEnv('TOKEN_CACHE_ENABLED', true),
  embeddingCacheDays: Math.max(1, intFromEnv('EMBEDDING_CACHE_DAYS', 30)),
  answerCacheHours: Math.max(1, intFromEnv('ANSWER_CACHE_HOURS', 168)),
  requestLogging: boolFromEnv('REQUEST_LOGGING', true),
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
