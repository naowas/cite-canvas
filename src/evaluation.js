const { detectCurrentLanguage } = require('./language');

function normalizedTokens(value) {
  return [...new Set(String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) || [])]
    .filter((token) => token.length > 2 || /\p{N}/u.test(token));
}

function expectedSourceMatch(expected = [], actual = []) {
  if (!expected.length) return actual.length ? 1 : 0;
  const actualKeys = new Set(actual.map((source) => (
    `${source.documentId || source.document_id || ''}:${Number(source.page || source.page_number || 0)}`
  )));
  const matched = expected.filter((source) => actualKeys.has(
    `${source.documentId || source.document_id || ''}:${Number(source.page || source.page_number || 0)}`,
  )).length;
  return matched / expected.length;
}

function answerCoverage(expectedAnswer, actualAnswer) {
  const expected = normalizedTokens(expectedAnswer);
  if (!expected.length) return 1;
  const actual = new Set(normalizedTokens(actualAnswer));
  return expected.filter((token) => actual.has(token)).length / expected.length;
}

function scoreEvaluationCase(testCase, result) {
  const expectedSources = Array.isArray(testCase.expected_sources)
    ? testCase.expected_sources
    : testCase.expectedSources || [];
  const actualSources = Array.isArray(result.sources) ? result.sources : [];
  const sourceScore = expectedSourceMatch(expectedSources, actualSources);
  const answerScore = answerCoverage(testCase.expected_answer || testCase.expectedAnswer, result.answer);
  const citationScore = actualSources.length === 0
    ? 0
    : /\[[1-9]\d*\]/u.test(String(result.answer || '')) ? 1 : 0;
  const expectedLanguage = testCase.language || detectCurrentLanguage(testCase.question);
  const actualLanguage = detectCurrentLanguage(result.answer);
  const languageScore = expectedLanguage === 'auto' || expectedLanguage === actualLanguage ? 1 : 0;
  const overall = sourceScore * 0.45 + answerScore * 0.35
    + citationScore * 0.1 + languageScore * 0.1;

  return {
    sourceScore: Number(sourceScore.toFixed(4)),
    answerScore: Number(answerScore.toFixed(4)),
    citationScore,
    languageScore,
    overallScore: Number(overall.toFixed(4)),
    passed: overall >= 0.65,
  };
}

function summarizeEvaluation(results) {
  const count = results.length;
  const average = (key) => count
    ? results.reduce((sum, item) => sum + Number(item.scores[key] || 0), 0) / count
    : 0;
  return {
    caseCount: count,
    passedCount: results.filter((item) => item.scores.passed).length,
    passRate: count ? results.filter((item) => item.scores.passed).length / count : 0,
    sourceScore: average('sourceScore'),
    answerScore: average('answerScore'),
    citationScore: average('citationScore'),
    languageScore: average('languageScore'),
    overallScore: average('overallScore'),
  };
}

module.exports = {
  answerCoverage,
  expectedSourceMatch,
  normalizedTokens,
  scoreEvaluationCase,
  summarizeEvaluation,
};
