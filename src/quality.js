const { randomUUID } = require('node:crypto');
const { pool } = require('./db');
const { detectCurrentLanguage } = require('./language');
const { normalizeQuestion } = require('./query');
const { PROMPT_VERSION, RETRIEVAL_VERSION } = require('./versions');

const FEEDBACK_REASONS = new Set([
  'helpful', 'incorrect', 'incomplete', 'wrong_source',
  'misunderstood', 'wrong_language', 'other',
]);
const REVIEW_STATUSES = new Set(['reviewed', 'dismissed']);

function validateFeedback({ rating, reason, comment }) {
  const safeRating = Number(rating);
  if (![1, -1].includes(safeRating)) throw new Error('Feedback rating must be helpful or not helpful.');
  const safeReason = safeRating === 1 ? 'helpful' : String(reason || 'other');
  if (!FEEDBACK_REASONS.has(safeReason) || (safeRating === 1 && safeReason !== 'helpful')) {
    throw new Error('Choose a valid feedback reason.');
  }
  const safeComment = String(comment || '').trim();
  if (safeComment.length > 1500) throw new Error('Feedback comment is too long.');
  return { rating: safeRating, reason: safeReason, comment: safeComment || null };
}

async function createAnswerRun({
  assistantMessageId, userMessageId, conversationId, userId, question,
  answer, sources, model, latencyMs, totalTokens,
}) {
  const { rows } = await pool.query(`
    INSERT INTO rag_answer_runs
      (id, assistant_message_id, user_message_id, conversation_id, user_id,
       question, normalized_question, answer, sources, model, prompt_version,
       retrieval_version, latency_ms, total_tokens)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14)
    ON CONFLICT (assistant_message_id) DO NOTHING
    RETURNING *
  `, [
    randomUUID(), assistantMessageId, userMessageId, conversationId, userId,
    question, normalizeQuestion(question), answer, JSON.stringify(sources || []),
    model, PROMPT_VERSION, RETRIEVAL_VERSION, latencyMs, totalTokens || 0,
  ]);
  return rows[0];
}

async function submitFeedback({ assistantMessageId, userId, rating, reason, comment }) {
  const safe = validateFeedback({ rating, reason, comment });
  const owned = await pool.query(`
    SELECT m.id
    FROM rag_messages m
    JOIN rag_conversations c ON c.id = m.conversation_id
    WHERE m.id = $1 AND m.role = 'assistant' AND c.user_id = $2
  `, [assistantMessageId, userId]);
  if (!owned.rows[0]) return null;

  const status = safe.rating === 1 ? 'reviewed' : 'pending';
  const { rows } = await pool.query(`
    INSERT INTO rag_message_feedback
      (assistant_message_id, user_id, rating, reason, comment, status)
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (assistant_message_id) DO UPDATE
    SET user_id = EXCLUDED.user_id, rating = EXCLUDED.rating,
        reason = EXCLUDED.reason, comment = EXCLUDED.comment,
        status = EXCLUDED.status, reviewed_by = NULL,
        reviewer_notes = NULL, reviewed_at = NULL, updated_at = NOW()
    RETURNING id, assistant_message_id, rating, reason, comment, status, created_at, updated_at
  `, [assistantMessageId, userId, safe.rating, safe.reason, safe.comment, status]);
  return rows[0];
}

async function getQualityDashboard(limit = 30) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 30, 100));
  const [summary, feedback, evalCases, evalRuns] = await Promise.all([
    pool.query(`
      SELECT COUNT(*)::int AS total_feedback,
             COUNT(*) FILTER (WHERE rating = 1)::int AS helpful,
             COUNT(*) FILTER (WHERE rating = -1)::int AS unhelpful,
             COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
             COALESCE(ROUND(
               100.0 * COUNT(*) FILTER (WHERE rating = 1) / NULLIF(COUNT(*), 0), 1
             ), 0)::float AS satisfaction_percent,
             (SELECT COUNT(*)::int FROM rag_eval_cases WHERE active = TRUE) AS eval_cases
      FROM rag_message_feedback
    `),
    pool.query(`
      SELECT f.id, f.assistant_message_id, f.rating, f.reason, f.comment, f.status,
             f.created_at, u.email AS user_email,
             COALESCE(ar.question, previous.content) AS question,
             m.content AS answer, m.sources,
             ar.prompt_version, ar.retrieval_version
      FROM rag_message_feedback f
      JOIN rag_messages m ON m.id = f.assistant_message_id
      LEFT JOIN rag_answer_runs ar ON ar.assistant_message_id = m.id
      LEFT JOIN auth_users u ON u.id = f.user_id
      LEFT JOIN LATERAL (
        SELECT content FROM rag_messages prior
        WHERE prior.conversation_id = m.conversation_id
          AND prior.role = 'user' AND prior.id < m.id
        ORDER BY prior.id DESC LIMIT 1
      ) previous ON TRUE
      WHERE f.status = 'pending'
      ORDER BY f.created_at
      LIMIT $1
    `, [safeLimit]),
    pool.query(`
      SELECT id, question, expected_answer, expected_sources, language,
             notes, active, created_at, updated_at
      FROM rag_eval_cases
      ORDER BY created_at DESC LIMIT $1
    `, [safeLimit]),
    pool.query(`
      SELECT id, mode, case_count, passed_count, pass_rate, overall_score,
             source_score, answer_score, citation_score, language_score,
             prompt_version, retrieval_version, created_at
      FROM rag_eval_runs ORDER BY created_at DESC LIMIT 10
    `),
  ]);
  return {
    summary: summary.rows[0],
    feedback: feedback.rows,
    evalCases: evalCases.rows,
    evalRuns: evalRuns.rows,
  };
}

async function reviewFeedback({
  id, action, reviewerId, correctedAnswer, reviewerNotes,
}) {
  if (action !== 'promote' && !REVIEW_STATUSES.has(action)) {
    throw new Error('Choose a valid feedback review action.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(`
      SELECT f.*, m.content AS answer, m.sources,
             COALESCE(ar.question, previous.content) AS question,
             ar.sources AS run_sources
      FROM rag_message_feedback f
      JOIN rag_messages m ON m.id = f.assistant_message_id
      LEFT JOIN rag_answer_runs ar ON ar.assistant_message_id = m.id
      LEFT JOIN LATERAL (
        SELECT content FROM rag_messages prior
        WHERE prior.conversation_id = m.conversation_id
          AND prior.role = 'user' AND prior.id < m.id
        ORDER BY prior.id DESC LIMIT 1
      ) previous ON TRUE
      WHERE f.id = $1 FOR UPDATE OF f
    `, [id]);
    const feedback = rows[0];
    if (!feedback) {
      await client.query('ROLLBACK');
      return null;
    }

    const notes = String(reviewerNotes || '').trim();
    if (notes.length > 2000) throw new Error('Reviewer notes are too long.');
    let status;
    let evalCase = null;
    if (action === 'promote') {
      const expectedAnswer = String(correctedAnswer || (
        feedback.rating === 1 ? feedback.answer : ''
      )).trim();
      if (expectedAnswer.length < 10) {
        throw new Error('Enter a corrected expected answer before adding this case to evaluations.');
      }
      if (expectedAnswer.length > 12000) throw new Error('Expected answer is too long.');
      const sources = feedback.run_sources || feedback.sources || [];
      const language = detectCurrentLanguage(feedback.question);
      const promoted = await client.query(`
        INSERT INTO rag_eval_cases
          (id, feedback_id, question, expected_answer, expected_sources,
           language, notes, created_by)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
        ON CONFLICT (feedback_id) DO UPDATE
        SET question = EXCLUDED.question, expected_answer = EXCLUDED.expected_answer,
            expected_sources = EXCLUDED.expected_sources, language = EXCLUDED.language,
            notes = EXCLUDED.notes, active = TRUE, updated_at = NOW()
        RETURNING *
      `, [
        randomUUID(), feedback.id, feedback.question, expectedAnswer,
        JSON.stringify(sources), language, notes || null, reviewerId,
      ]);
      evalCase = promoted.rows[0];
      status = 'incorporated';
    } else {
      status = REVIEW_STATUSES.has(action) ? action : 'reviewed';
    }

    const reviewed = await client.query(`
      UPDATE rag_message_feedback
      SET status = $2, reviewed_by = $3, reviewer_notes = $4,
          reviewed_at = NOW(), updated_at = NOW()
      WHERE id = $1 RETURNING *
    `, [id, status, reviewerId, notes || null]);
    await client.query('COMMIT');
    return { feedback: reviewed.rows[0], evalCase };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  FEEDBACK_REASONS,
  createAnswerRun,
  getQualityDashboard,
  reviewFeedback,
  submitFeedback,
  validateFeedback,
};
