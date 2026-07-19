const OpenAI = require('openai');
const { config } = require('./config');

let client;

function getClient() {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is not configured. Add it to .env and restart the app.');
  }
  client ||= new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  return client;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withRetry(operation, attempts = 4) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      const retryable = error?.status === 429 || error?.status >= 500;
      if (!retryable || attempt === attempts - 1) throw error;
      await delay(750 * (2 ** attempt) + Math.floor(Math.random() * 250));
    }
  }
  throw lastError;
}

async function embedTexts(texts) {
  if (!Array.isArray(texts) || texts.length === 0) return { embeddings: [], usage: {} };
  const startedAt = Date.now();
  const response = await withRetry(() => getClient().embeddings.create({
    model: config.embeddingModel,
    input: texts,
    encoding_format: 'float',
  }));
  return {
    embeddings: response.data
      .sort((a, b) => a.index - b.index)
      .map((item) => item.embedding),
    usage: response.usage || {},
    durationMs: Date.now() - startedAt,
  };
}

async function streamGroundedAnswer({ question, history, sources }) {
  const context = sources.map((source, index) => (
    `[${index + 1}] ${source.document_name}, page ${source.page_number}\n${source.content}`
  )).join('\n\n---\n\n');

  const recentHistory = (history || []).slice(-6).map((message) => (
    `${message.role === 'assistant' ? 'Assistant' : 'User'}: ${String(message.content).slice(0, 2000)}`
  )).join('\n');

  return getClient().responses.create({
    model: config.chatModel,
    stream: true,
    instructions: [
      'You are Atlas, a precise knowledge-base assistant.',
      'Answer using only the supplied document excerpts.',
      'Cite factual statements with bracketed source numbers such as [1] or [2].',
      'Never invent a citation, page, policy, or fact.',
      'If the excerpts do not contain the answer, say that the knowledge base does not provide enough information.',
      'Use clear Markdown with short paragraphs and lists when helpful.',
    ].join(' '),
    input: `${recentHistory ? `Recent conversation:\n${recentHistory}\n\n` : ''}Document excerpts:\n${context}\n\nQuestion: ${question}`,
  });
}

module.exports = { embedTexts, streamGroundedAnswer };
