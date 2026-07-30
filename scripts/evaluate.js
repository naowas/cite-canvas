require('dotenv').config();

const { randomUUID } = require('node:crypto');
const { pool } = require('../src/db');
const { scoreEvaluationCase, summarizeEvaluation } = require('../src/evaluation');
const { prepareAnswer } = require('../src/query');
const { PROMPT_VERSION, RETRIEVAL_VERSION } = require('../src/versions');

async function consumeStream(stream) {
  let answer = '';
  for await (const event of stream) {
    if (event.type === 'response.output_text.delta') answer += event.delta;
  }
  return answer;
}

function publicSources(sources = []) {
  return sources.map((source) => ({
    documentId: source.documentId || source.document_id,
    name: source.name || source.document_name,
    page: source.page || source.page_number,
  }));
}

async function main() {
  const live = process.argv.includes('--live');
  const { rows: cases } = await pool.query(`
    SELECT ec.*,
           ar.answer AS baseline_answer,
           ar.sources AS baseline_sources
    FROM rag_eval_cases ec
    LEFT JOIN rag_message_feedback f ON f.id = ec.feedback_id
    LEFT JOIN rag_answer_runs ar ON ar.assistant_message_id = f.assistant_message_id
    WHERE ec.active = TRUE
    ORDER BY ec.created_at
  `);

  if (!cases.length) {
    console.log('No active evaluation cases. Promote reviewed feedback from Activity first.');
    return;
  }

  const results = [];
  for (const testCase of cases) {
    let answer = testCase.baseline_answer || '';
    let sources = testCase.baseline_sources || [];
    if (live) {
      const result = await prepareAnswer(testCase.question, [], null);
      answer = result.cachedAnswer || (result.stream ? await consumeStream(result.stream) : '');
      sources = publicSources(result.sources);
    }
    const scores = scoreEvaluationCase(testCase, { answer, sources });
    results.push({
      caseId: testCase.id,
      question: testCase.question,
      scores,
    });
  }

  const summary = summarizeEvaluation(results);
  await pool.query(`
    INSERT INTO rag_eval_runs
      (id, mode, case_count, passed_count, pass_rate, overall_score,
       source_score, answer_score, citation_score, language_score,
       prompt_version, retrieval_version, results)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)
  `, [
    randomUUID(), live ? 'live' : 'baseline', summary.caseCount, summary.passedCount,
    summary.passRate, summary.overallScore, summary.sourceScore, summary.answerScore,
    summary.citationScore, summary.languageScore, PROMPT_VERSION, RETRIEVAL_VERSION,
    JSON.stringify(results),
  ]);

  console.log(JSON.stringify({
    mode: live ? 'live' : 'baseline',
    ...summary,
    results,
  }, null, 2));
}

main()
  .catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
