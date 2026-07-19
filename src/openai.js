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

async function describePageImage({ dataUrl, pageNumber, pageText = '' }) {
  const startedAt = Date.now();
  const response = await withRetry(() => getClient().responses.create({
    model: config.chatModel,
    instructions: [
      'Analyze this PDF page for a retrieval system.',
      'Describe all meaningful visual information: diagrams, charts, tables, screenshots, labels, legends, relationships, and visible text.',
      'Be factual and detailed enough that a semantic search can find this page later.',
      'Do not infer facts that are not visible. Ignore decorative logos, borders, and backgrounds.',
      'Return plain text only.',
    ].join(' '),
    input: [{
      role: 'user',
      content: [
        {
          type: 'input_text',
          text: `PDF page ${pageNumber}. Extracted text for context:\n${String(pageText).slice(0, 6000) || '(No text layer found.)'}`,
        },
        { type: 'input_image', image_url: dataUrl, detail: config.imageDetail },
      ],
    }],
  }));
  return {
    description: String(response.output_text || '').trim(),
    usage: response.usage || {},
    model: response.model || config.chatModel,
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

  const inputContent = [{
    type: 'input_text',
    text: `${recentHistory ? `Recent conversation:\n${recentHistory}\n\n` : ''}Document excerpts:\n${context}\n\nQuestion: ${question}`,
  }];
  const seenImages = new Set();
  const visualSources = sources.filter((source) => {
    if (!source.image_data_url || seenImages.has(source.image_id)) return false;
    seenImages.add(source.image_id);
    return true;
  }).slice(0, config.maxAnswerImages);
  visualSources.forEach((source) => {
    const sourceNumber = sources.indexOf(source) + 1;
    inputContent.push({
      type: 'input_text',
      text: `Original PDF page image for source [${sourceNumber}] (${source.document_name}, page ${source.page_number}):`,
    });
    inputContent.push({
      type: 'input_image', image_url: source.image_data_url, detail: config.imageDetail,
    });
  });

  return getClient().responses.create({
    model: config.chatModel,
    stream: true,
    instructions: [
      'You are CiteCanvas, a precise multimodal knowledge-base assistant.',
      'Answer using only the supplied document excerpts.',
      'Treat supplied PDF page images as source evidence and inspect them when the question concerns visual content.',
      'When the user asks to show an image, briefly introduce the relevant supplied image; do not claim that the UI cannot display it.',
      'Cite factual statements with bracketed source numbers such as [1] or [2].',
      'Never invent a citation, page, policy, or fact.',
      'If the excerpts do not contain the answer, say that the knowledge base does not provide enough information.',
      'Use clear Markdown with short paragraphs and lists when helpful.',
      'When the user asks for a flowchart, process diagram, sequence diagram, or other diagram, include a valid Mermaid definition in a fenced mermaid code block.',
      'Keep Mermaid node labels concise, quote labels containing punctuation, and base every relationship on the supplied evidence.',
      'Put source citations in the explanatory prose outside the Mermaid block so diagram syntax stays valid.',
    ].join(' '),
    input: [{ role: 'user', content: inputContent }],
  });
}

module.exports = { describePageImage, embedTexts, streamGroundedAnswer };
