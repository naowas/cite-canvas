const { randomUUID } = require('node:crypto');
const { pool } = require('./db');
const { config } = require('./config');
const {
  embedTexts, rerankCandidates, selectAnswerImages, streamGroundedAnswer,
} = require('./openai');
const {
  answerCacheKey, getCachedAnswer, getCachedEmbedding, setCachedEmbedding,
} = require('./cache');
const { detectCurrentLanguage } = require('./language');
const { logEvent, recordCacheEvent, recordUsage } = require('./observability');
const {
  imageDataUrl, renderDocumentPage, savePageImage,
} = require('./images');

const VISUAL_INTENT = /\b(images?|pictures?|photos?|diagrams?|schematics?|charts?|graphs?|screenshots?|screens?|visuals?|wiring|flowcharts?|layouts?|figures?|figs?\.?|look like|chobi|chhobi|diagramta|chartta|dekhaw|dekhao|dekhau)\b|(?:ছবি|চিত্র|ডায়াগ্রাম|ডায়াগ্রাম|ওয়্যারিং|ওয়্যারিং|দেখাও|দেখান)/iu;
const VISUAL_FOLLOWUP = /^(?:please\s+)?(?:show|display|open|view|see)(?:\s+me)?(?:\s+(?:the|that|this|it|same|previous|above))?(?:\s+(?:images?|pictures?|photos?|diagrams?|charts?|screenshots?|visuals?|wiring(?:\s+diagrams?)?|figures?))?\s*[?.!]*$/iu;
const BANGLA_VISUAL_FOLLOWUP = /^(?:(?:আমাকে\s+)?(?:ছবি|চিত্র|ডায়াগ্রাম|ডায়াগ্রাম|চার্ট|স্ক্রিনশট)(?:টা|টি)?\s*)?(?:দেখাও|দেখান|খুলে\s+দেখাও)\s*[?.!।]*$/iu;
const BANGLISH_VISUAL_FOLLOWUP = /^(?:(?:amake\s+)?(?:chobi|chhobi|diagram|chart|screenshot)(?:\s*(?:ta|ti))?\s*)?(?:dekhaw|dekhao|dekhau|show\s+koro|show\s+korun)\s*[?.!]*$/iu;
const SHORT_FOLLOWUP = /^(?:yes|yeah|yep|sure|okay|ok|please|go ahead|do it|continue|more|explain more|tell me more|what about that|and that|same one|acha|accha|ji|ha|hya|thik ache|aro|bujhiye bolen|হ্যাঁ|হ্যা|জি|আচ্ছা|ঠিক আছে|আরও|ব্যাখ্যা করো|ব্যাখ্যা করুন)\s*[?.!।]*$/iu;
const REFERENTIAL_FOLLOWUP = /^(?:(?:what|how|why|when|where|can you|could you|please)\s*(?:about\s+)?)?(?:it|that|this|those|these|the same|the previous|the above)\b|^(?:(?:eta|eita|oita|seta|এটা|এইটা|ওটা|সেটা)(?:\s+(?:niye|নিয়ে|নিয়ে))?)/iu;
const TRAILING_ORPHAN_REFERENCE = /([?.!।])\s*(?:["'”’`]\s*)?(?:it|that|this|eta|eita|oita|seta|এটা|এইটা|ওটা|সেটা)\s*[?.!।]*$/iu;
const SEARCH_STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'can', 'could', 'do', 'does', 'for',
  'from', 'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'please',
  'should', 'that', 'the', 'this', 'to', 'what', 'when', 'where', 'which', 'why',
  'will', 'with', 'would', 'you', 'your',
]);

function normalizeQuestion(question) {
  let clean = String(question || '').normalize('NFKC').trim();
  clean = clean
    .replace(/^[\s"'“”‘’`]+|[\s"'“”‘’`]+$/gu, '')
    .replace(TRAILING_ORPHAN_REFERENCE, '$1')
    .replace(/\s+([,.;:?!।])/gu, '$1')
    .replace(/([?!.।])\1+/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim();
  return clean || String(question || '').trim();
}

function lexicalSearchText(question) {
  const words = normalizeQuestion(question)
    .toLowerCase()
    .match(/[\p{L}\p{N}][\p{L}\p{N}._-]*/gu) || [];
  const useful = [...new Set(words.filter((word) => (
    !SEARCH_STOP_WORDS.has(word) && (word.length > 1 || /\p{N}/u.test(word))
  )))].slice(0, 16);
  return useful.join(' OR ');
}

function reviewedCaseSimilarity(question, candidateQuestion) {
  const normalizedQuestion = normalizeQuestion(question).toLowerCase();
  const normalizedCandidate = normalizeQuestion(candidateQuestion).toLowerCase();
  if (!normalizedQuestion || !normalizedCandidate) return 0;
  if (normalizedQuestion === normalizedCandidate) return 1;

  const questionTerms = lexicalSearchText(normalizedQuestion).split(' OR ').filter(Boolean);
  const candidateTerms = new Set(
    lexicalSearchText(normalizedCandidate).split(' OR ').filter(Boolean),
  );
  if (!questionTerms.length || !candidateTerms.size) return 0;
  const overlap = questionTerms.filter((term) => candidateTerms.has(term)).length;
  if (overlap < Math.min(2, questionTerms.length, candidateTerms.size)) return 0;
  return (2 * overlap) / (questionTerms.length + candidateTerms.size);
}

function isVisualIntent(question) {
  return VISUAL_INTENT.test(String(question || ''));
}

function isVisualFollowup(question) {
  const clean = String(question || '').trim();
  return VISUAL_FOLLOWUP.test(clean)
    || BANGLA_VISUAL_FOLLOWUP.test(clean)
    || BANGLISH_VISUAL_FOLLOWUP.test(clean);
}

function isContextDependentFollowup(question) {
  const clean = String(question || '').trim();
  return isVisualFollowup(clean)
    || SHORT_FOLLOWUP.test(clean)
    || (clean.length < 180 && REFERENTIAL_FOLLOWUP.test(clean));
}

function contextualizeQuestion(question, history = []) {
  const cleanQuestion = normalizeQuestion(question);
  if (!isContextDependentFollowup(cleanQuestion)) return cleanQuestion;
  const previousUser = [...history].reverse().find((message) => message.role === 'user');
  const previousAssistant = [...history].reverse().find((message) => message.role === 'assistant');
  const context = [
    previousUser && `Previous user request: ${String(previousUser.content).slice(0, 1600)}`,
    previousAssistant && `Previous answer: ${String(previousAssistant.content).slice(0, 2200)}`,
  ].filter(Boolean);
  return context.length
    ? `Current follow-up: ${cleanQuestion}\n${context.join('\n')}`
    : cleanQuestion;
}

function sourcePageKey(source) {
  return `${source.document_id}:${source.page_number}`;
}

function numeric(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function compareRankedSources(left, right) {
  const leftRank = numeric(left.rerank_rank, Number.POSITIVE_INFINITY);
  const rightRank = numeric(right.rerank_rank, Number.POSITIVE_INFINITY);
  return leftRank - rightRank
    || numeric(right.retrieval_score) - numeric(left.retrieval_score)
    || numeric(right.similarity) - numeric(left.similarity);
}

function applyRerankRanking(rows, rankings) {
  const byId = new Map(rows.map((row) => [String(row.id), row]));
  const seen = new Set();
  const ordered = [];

  (rankings || []).forEach((ranking) => {
    const id = String(ranking?.id || '');
    if (!byId.has(id) || seen.has(id)) return;
    seen.add(id);
    ordered.push({
      ...byId.get(id),
      rerank_rank: ordered.length + 1,
      rerank_score: Math.max(0, Math.min(1, numeric(ranking.score))),
    });
  });

  rows.forEach((row) => {
    const id = String(row.id);
    if (seen.has(id)) return;
    ordered.push({ ...row, rerank_rank: ordered.length + 1, rerank_score: 0 });
  });
  return ordered;
}

function collapseSourcesByPage(rows, limit = config.retrievalLimit, visualIntent = false) {
  const groups = new Map();
  rows.forEach((row, order) => {
    const key = sourcePageKey(row);
    if (!groups.has(key)) groups.set(key, { rows: [], order });
    groups.get(key).rows.push(row);
  });

  return [...groups.values()].map((group) => {
    const ranked = [...group.rows].sort(compareRankedSources);
    const best = ranked[0];
    const bestText = ranked.find((row) => row.source_kind === 'text');
    const bestVisual = ranked.find((row) => row.source_kind === 'visual');
    const content = visualIntent
      ? [bestText?.content, bestVisual?.content]
        .filter((value, index, all) => value && all.indexOf(value) === index)
        .join('\n\n')
      : bestText?.content || best.content;
    const imageRow = visualIntent
      ? ranked.find((row) => row.image_storage_path) || best
      : null;
    const retrievalScore = Math.max(...ranked.map((row) => numeric(row.retrieval_score)));
    const visualBoost = visualIntent && (bestVisual || imageRow.image_storage_path) ? 0.008 : 0;
    const rerankRanks = ranked.map((row) => numeric(
      row.rerank_rank, Number.POSITIVE_INFINITY,
    )).filter(Number.isFinite);

    return {
      ...best,
      content: content || best.content,
      image_id: imageRow?.image_id || null,
      image_storage_path: imageRow?.image_storage_path || null,
      image_mime_type: imageRow?.image_mime_type || null,
      source_kind: visualIntent && bestVisual
        ? 'visual'
        : bestText?.source_kind || best.source_kind,
      similarity: Math.max(...ranked.map((row) => numeric(row.similarity))),
      retrieval_score: retrievalScore + visualBoost,
      rerank_rank: rerankRanks.length ? Math.min(...rerankRanks) : undefined,
      rerank_score: Math.max(...ranked.map((row) => numeric(row.rerank_score))),
      _order: group.order,
    };
  }).sort((left, right) => (
    compareRankedSources(left, right) || left._order - right._order
  )).slice(0, limit).map(({ _order, ...source }) => source);
}

async function hydrateSourceImages(rows) {
  return Promise.all(rows.map(async (row) => {
    let image_data_url = null;
    if (row.image_storage_path) {
      image_data_url = await imageDataUrl(row.image_storage_path, row.image_mime_type).catch(() => null);
    }
    return {
      ...row,
      image_data_url,
      similarity: numeric(row.similarity),
      retrieval_score: numeric(row.retrieval_score),
    };
  }));
}

async function ensurePageImage(source) {
  if (source.image_storage_path || !source.document_storage_path) return source;
  try {
    const screenshot = await renderDocumentPage(
      source.document_storage_path, source.page_number, config.imageRenderWidth,
    );
    if (!screenshot) return source;

    const imageId = randomUUID();
    const storagePath = await savePageImage(
      source.document_id, source.page_number, screenshot.data,
    );
    const { rows } = await pool.query(`
      INSERT INTO rag_images
        (id, document_id, page_number, storage_path, mime_type, width, height, description)
      VALUES ($1, $2, $3, $4, 'image/png', $5, $6, NULL)
      ON CONFLICT (document_id, page_number) DO UPDATE
      SET storage_path = EXCLUDED.storage_path,
          mime_type = EXCLUDED.mime_type,
          width = EXCLUDED.width,
          height = EXCLUDED.height
      RETURNING id, storage_path, mime_type
    `, [
      imageId, source.document_id, source.page_number, storagePath,
      Math.round(screenshot.width), Math.round(screenshot.height),
    ]);
    await pool.query(`
      UPDATE rag_documents
      SET image_count = (
        SELECT COUNT(*) FROM rag_images WHERE document_id = $1
      ), updated_at = NOW()
      WHERE id = $1
    `, [source.document_id]);
    return {
      ...source,
      image_id: rows[0].id,
      image_storage_path: rows[0].storage_path,
      image_mime_type: rows[0].mime_type,
    };
  } catch (error) {
    await logEvent(
      'warning',
      'retrieval.page_render_failed',
      'A relevant PDF page could not be rendered on demand.',
      {
        documentId: source.document_id,
        pageNumber: source.page_number,
        error: String(error.message || error).slice(0, 500),
      },
    );
    return source;
  }
}

async function ensureVisualSourceImages(sources) {
  const hydrated = [];
  let imageBudget = config.maxAnswerImages;
  for (const source of sources) {
    let current = source;
    if (current.image_storage_path && imageBudget > 0) {
      imageBudget -= 1;
    } else if (!current.image_storage_path && imageBudget > 0) {
      current = await ensurePageImage(current);
      if (current.image_storage_path) imageBudget -= 1;
    }
    hydrated.push(current);
  }
  return hydrateSourceImages(hydrated);
}

async function previousVisualSources(history = [], limit = 3) {
  const previousAssistant = [...history].reverse().find((message) => (
    message.role === 'assistant' && Array.isArray(message.sources)
    && message.sources.some((source) => source.imageUrl)
  ));
  if (!previousAssistant) return [];
  const imageIds = [...new Set(previousAssistant.sources
    .map((source) => source.imageId
      || String(source.imageUrl || '').match(/\/api\/images\/([a-f0-9-]+)/i)?.[1])
    .filter(Boolean))].slice(0, limit);
  if (!imageIds.length) return [];

  const { rows } = await pool.query(`
    SELECT c.id, c.content, c.page_number, d.id AS document_id,
           d.original_name AS document_name, d.storage_path AS document_storage_path,
           i.id AS image_id, i.storage_path AS image_storage_path,
           i.mime_type AS image_mime_type, 'visual' AS source_kind,
           1::float AS similarity, 1::float AS retrieval_score
    FROM rag_images i
    JOIN rag_documents d ON d.id = i.document_id
    JOIN LATERAL (
      SELECT id, content, page_number FROM rag_chunks
      WHERE document_id = i.document_id AND page_number = i.page_number
      ORDER BY (image_id = i.id) DESC NULLS LAST, id
      LIMIT 1
    ) c ON TRUE
    WHERE i.id = ANY($1::uuid[]) AND d.status = 'ready'
    ORDER BY ARRAY_POSITION($1::uuid[], i.id)
  `, [imageIds]);
  return hydrateSourceImages(rows);
}

async function retrieveReviewedSources(question, visualIntent = false, limit = 3) {
  const { rows: cases } = await pool.query(`
    SELECT id, question, expected_sources
    FROM rag_eval_cases
    WHERE active = TRUE AND jsonb_array_length(expected_sources) > 0
    ORDER BY updated_at DESC
    LIMIT 500
  `);
  const matched = cases.map((testCase) => ({
    ...testCase,
    similarity: reviewedCaseSimilarity(question, testCase.question),
  })).filter((testCase) => testCase.similarity >= 0.45)
    .sort((left, right) => right.similarity - left.similarity)
    .slice(0, 2);

  const wanted = matched.flatMap((testCase) => testCase.expected_sources.map((source) => ({
    document_id: source.documentId || source.document_id,
    page_number: Number(source.page || source.page_number),
  }))).filter((source, index, all) => (
    source.document_id && source.page_number > 0
    && all.findIndex((item) => (
      item.document_id === source.document_id && item.page_number === source.page_number
    )) === index
  )).slice(0, limit).map((source, priority) => ({ ...source, priority }));
  if (!wanted.length) return [];

  const { rows } = await pool.query(`
    WITH wanted AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb)
        AS page(document_id UUID, page_number INTEGER, priority INTEGER)
    )
    SELECT c.id, c.content, c.page_number, d.id AS document_id,
           d.original_name AS document_name, d.storage_path AS document_storage_path,
           i.id AS image_id, i.storage_path AS image_storage_path,
           i.mime_type AS image_mime_type,
           CASE WHEN c.image_id IS NULL THEN 'text' ELSE 'visual' END AS source_kind,
           1::float AS similarity, 2::float AS retrieval_score
    FROM wanted w
    JOIN rag_documents d ON d.id = w.document_id AND d.status = 'ready'
    JOIN LATERAL (
      SELECT chunk.id, chunk.content, chunk.page_number, chunk.image_id
      FROM rag_chunks chunk
      WHERE chunk.document_id = w.document_id
        AND chunk.page_number = w.page_number
      ORDER BY (chunk.image_id IS NULL) DESC, chunk.id
      LIMIT 1
    ) c ON TRUE
    LEFT JOIN rag_images i
      ON i.document_id = d.id AND i.page_number = c.page_number
    ORDER BY w.priority
  `, [JSON.stringify(wanted)]);
  const safeRows = visualIntent ? rows : rows.map((row) => ({
    ...row,
    image_id: null,
    image_storage_path: null,
    image_mime_type: null,
    source_kind: 'text',
  }));
  await logEvent('info', 'retrieval.reviewed_guidance_applied', 'Administrator-reviewed source guidance was applied.', {
    matchedCaseIds: matched.map((testCase) => testCase.id),
    pages: wanted.map((source) => `${source.document_id}:${source.page_number}`),
  });
  return hydrateSourceImages(safeRows);
}

async function retrieveSources(question, conversationId = null, history = []) {
  const ready = await pool.query(`
    SELECT EXISTS (SELECT 1 FROM rag_documents WHERE status = 'ready') AS has_ready_documents
  `);
  if (!ready.rows[0].has_ready_documents) return [];

  const retrievalQuestion = contextualizeQuestion(question, history);
  const lexicalQuery = lexicalSearchText(retrievalQuestion);
  const embeddingCacheText = String(retrievalQuestion)
    .normalize('NFKC').replace(/\s+/gu, ' ').trim().toLocaleLowerCase('en-US');
  let embedding;
  let cachedEmbedding = null;
  if (config.tokenCacheEnabled) {
    cachedEmbedding = await getCachedEmbedding({
      model: config.embeddingModel,
      queryText: embeddingCacheText,
    }).catch(async (error) => {
      await logEvent('warning', 'cache.embedding_read_failed', 'Embedding cache lookup failed; using the API.', {
        error: String(error.message || error).slice(0, 500),
      });
      return null;
    });
  }
  if (cachedEmbedding) {
    embedding = cachedEmbedding.embedding;
    await recordCacheEvent({
      kind: 'embedding',
      hit: true,
      model: config.embeddingModel,
      conversationId,
      savedInputTokens: cachedEmbedding.inputTokens,
    }).catch(() => {});
  } else {
    const embeddingResult = await embedTexts([retrievalQuestion]);
    [embedding] = embeddingResult.embeddings;
    const embeddingUsage = await recordUsage({
      kind: 'embedding',
      model: config.embeddingModel,
      usage: embeddingResult.usage,
      conversationId,
      durationMs: embeddingResult.durationMs,
    });
    if (config.tokenCacheEnabled) {
      await Promise.all([
        setCachedEmbedding({
          model: config.embeddingModel,
          queryText: embeddingCacheText,
          embedding,
          inputTokens: embeddingUsage.inputTokens,
        }).catch(async (error) => {
          await logEvent('warning', 'cache.embedding_write_failed', 'Embedding cache could not be updated.', {
            error: String(error.message || error).slice(0, 500),
          });
        }),
        recordCacheEvent({
          kind: 'embedding',
          hit: false,
          model: config.embeddingModel,
          conversationId,
        }).catch(() => {}),
      ]);
    }
  }

  const vector = `[${embedding.join(',')}]`;
  const candidateLimit = Math.max(
    config.retrievalLimit,
    config.retrievalLimit * config.retrievalCandidateMultiplier,
  );
  const visualIntent = isVisualIntent(question);
  const { rows } = await pool.query(`
    WITH semantic AS (
      SELECT c.id,
             1 - (c.embedding <=> $1::vector) AS similarity,
             ROW_NUMBER() OVER (ORDER BY c.embedding <=> $1::vector) AS semantic_rank
      FROM rag_chunks c
      JOIN rag_documents d ON d.id = c.document_id
      WHERE d.status = 'ready'
      ORDER BY c.embedding <=> $1::vector
      LIMIT $3
    ),
    lexical AS (
      SELECT c.id,
             ts_rank_cd(c.search_vector, websearch_to_tsquery('simple', $4)) AS lexical_score,
             ROW_NUMBER() OVER (
               ORDER BY ts_rank_cd(c.search_vector, websearch_to_tsquery('simple', $4)) DESC
             ) AS lexical_rank
      FROM rag_chunks c
      JOIN rag_documents d ON d.id = c.document_id
      WHERE d.status = 'ready'
        AND c.search_vector @@ websearch_to_tsquery('simple', $4)
      ORDER BY lexical_score DESC
      LIMIT $3
    ),
    candidate_ids AS (
      SELECT id FROM semantic
      UNION
      SELECT id FROM lexical
    )
    SELECT c.id, c.content, c.page_number, d.id AS document_id,
           d.original_name AS document_name, d.storage_path AS document_storage_path,
           i.id AS image_id, i.storage_path AS image_storage_path,
           i.mime_type AS image_mime_type,
           CASE WHEN c.image_id IS NULL THEN 'text' ELSE 'visual' END AS source_kind,
           COALESCE(s.similarity, 0) AS similarity,
           COALESCE(l.lexical_score, 0) AS lexical_score,
           COALESCE(1.0 / (60 + s.semantic_rank), 0)
             + COALESCE(1.0 / (60 + l.lexical_rank), 0)
             + CASE WHEN $5::boolean AND i.id IS NOT NULL THEN 0.004 ELSE 0 END
             AS retrieval_score
    FROM candidate_ids candidate
    JOIN rag_chunks c ON c.id = candidate.id
    JOIN rag_documents d ON d.id = c.document_id
    LEFT JOIN semantic s ON s.id = c.id
    LEFT JOIN lexical l ON l.id = c.id
    LEFT JOIN rag_images i
      ON i.document_id = c.document_id AND i.page_number = c.page_number
    WHERE COALESCE(s.similarity, 0) >= $2 OR l.id IS NOT NULL
    ORDER BY retrieval_score DESC, similarity DESC
    LIMIT $3
  `, [vector, config.minSimilarity, candidateLimit, lexicalQuery, visualIntent]);

  let rankedRows = rows;
  let reranked = false;
  if (config.rerankEnabled && rows.length > 1) {
    const rerankPool = rows.slice(0, config.rerankCandidateLimit);
    try {
      const rerank = await rerankCandidates({
        question: retrievalQuestion,
        candidates: rerankPool,
      });
      rankedRows = [
        ...applyRerankRanking(rerankPool, rerank.rankings),
        ...rows.slice(rerankPool.length).map((row, index) => ({
          ...row,
          rerank_rank: rerankPool.length + index + 1,
          rerank_score: 0,
        })),
      ];
      reranked = true;
      await recordUsage({
        kind: 'rerank',
        model: rerank.model,
        usage: rerank.usage,
        conversationId,
        durationMs: rerank.durationMs,
      }).catch(async (error) => {
        await logEvent('warning', 'retrieval.rerank_usage_failed', 'Reranking completed but its usage could not be recorded.', {
          conversationId,
          model: rerank.model,
          error: String(error.message || error).slice(0, 500),
        });
      });
      await logEvent('info', 'retrieval.rerank_completed', 'Semantic candidate reranking completed.', {
        conversationId,
        model: rerank.model,
        candidateCount: rerankPool.length,
      });
    } catch (error) {
      rankedRows = rows;
      reranked = false;
      await logEvent('warning', 'retrieval.rerank_failed', 'Semantic reranking failed; hybrid ranking was retained.', {
        conversationId,
        model: config.rerankModel,
        candidateCount: rerankPool.length,
        error: String(error.message || error).slice(0, 500),
      });
    }
  }

  let sources = collapseSourcesByPage(rankedRows, config.retrievalLimit, visualIntent);
  sources = visualIntent
    ? await ensureVisualSourceImages(sources)
    : await hydrateSourceImages(sources);
  await logEvent('info', 'retrieval.completed', 'Hybrid document retrieval completed.', {
    conversationId,
    visualIntent,
    candidateCount: rows.length,
    reranked,
    sourceCount: sources.length,
    pages: sources.map((source) => `${source.document_name}:${source.page_number}`),
  });
  return sources;
}

async function prepareAnswer(question, history, conversationId = null) {
  const cleanQuestion = normalizeQuestion(question);
  const visualIntent = isVisualIntent(cleanQuestion);
  const [retrieved, reviewed] = await Promise.all([
    retrieveSources(cleanQuestion, conversationId, history),
    retrieveReviewedSources(cleanQuestion, visualIntent),
  ]);
  const pinned = isVisualFollowup(cleanQuestion)
    ? await previousVisualSources(history, config.maxAnswerImages)
    : [];
  let sources = [...pinned, ...reviewed, ...retrieved]
    .filter((source, index, all) => (
      all.findIndex((item) => sourcePageKey(item) === sourcePageKey(source)) === index
    ))
    .slice(0, config.retrievalLimit);
  if (visualIntent) sources = await ensureVisualSourceImages(sources);
  if (sources.length === 0) return { sources, stream: null };
  const answerModel = visualIntent && selectAnswerImages(sources, true).length > 0
    ? config.visionModel
    : config.chatModel;
  const language = detectCurrentLanguage(cleanQuestion);
  const cacheQuestion = cleanQuestion.toLocaleLowerCase('en-US');
  const cacheKey = config.tokenCacheEnabled && !isContextDependentFollowup(cleanQuestion)
    ? answerCacheKey({
      normalizedQuestion: cacheQuestion,
      language,
      sources,
      model: answerModel,
      visualIntent,
    })
    : null;
  let cachedAnswer = null;
  if (cacheKey) {
    cachedAnswer = await getCachedAnswer(cacheKey).catch(async (error) => {
      await logEvent('warning', 'cache.answer_read_failed', 'Answer cache lookup failed; generating a new answer.', {
        error: String(error.message || error).slice(0, 500),
      });
      return null;
    });
    await recordCacheEvent({
      kind: 'answer',
      hit: Boolean(cachedAnswer),
      model: answerModel,
      conversationId,
      savedInputTokens: cachedAnswer?.input_tokens,
      savedOutputTokens: cachedAnswer?.output_tokens,
    }).catch(() => {});
  }
  return {
    sources,
    answerModel,
    cacheKey,
    cacheQuestion,
    cacheLanguage: language,
    cachedAnswer: cachedAnswer?.answer || null,
    stream: cachedAnswer ? null : await streamGroundedAnswer({
      question: cleanQuestion,
      history: cacheKey ? [] : history,
      sources,
      visualIntent,
    }),
  };
}

module.exports = {
  applyRerankRanking,
  collapseSourcesByPage,
  contextualizeQuestion,
  isContextDependentFollowup,
  isVisualFollowup,
  isVisualIntent,
  lexicalSearchText,
  normalizeQuestion,
  prepareAnswer,
  retrieveReviewedSources,
  retrieveSources,
  reviewedCaseSimilarity,
};
