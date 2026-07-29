const test = require('node:test');
const assert = require('node:assert/strict');
const {
  answerCoverage,
  expectedSourceMatch,
  scoreEvaluationCase,
  summarizeEvaluation,
} = require('../src/evaluation');

test('evaluation scoring rewards expected pages, grounded citations, and answer coverage', () => {
  const testCase = {
    question: 'How do I reset the tracker?',
    expected_answer: 'Hold the reset button for ten seconds.',
    expected_sources: [{ documentId: 'doc-1', page: 12 }],
    language: 'auto',
  };
  const result = {
    answer: 'Hold the reset button for ten seconds [1].',
    sources: [{ documentId: 'doc-1', page: 12 }],
  };
  const scores = scoreEvaluationCase(testCase, result);
  assert.equal(scores.sourceScore, 1);
  assert.equal(scores.answerScore, 1);
  assert.equal(scores.citationScore, 1);
  assert.equal(scores.passed, true);
});

test('evaluation scoring detects wrong sources and missing expected content', () => {
  assert.equal(
    expectedSourceMatch(
      [{ documentId: 'doc-1', page: 12 }],
      [{ documentId: 'doc-2', page: 4 }],
    ),
    0,
  );
  assert.ok(answerCoverage('reset button ten seconds', 'contact support') < 0.5);
});

test('evaluation summaries aggregate pass rate and component scores', () => {
  const summary = summarizeEvaluation([
    { scores: { passed: true, sourceScore: 1, answerScore: 1, citationScore: 1, languageScore: 1, overallScore: 1 } },
    { scores: { passed: false, sourceScore: 0, answerScore: 0, citationScore: 0, languageScore: 1, overallScore: 0.1 } },
  ]);
  assert.equal(summary.caseCount, 2);
  assert.equal(summary.passedCount, 1);
  assert.equal(summary.passRate, 0.5);
  assert.equal(summary.overallScore, 0.55);
});
