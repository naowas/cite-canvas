const test = require('node:test');
const assert = require('node:assert/strict');
const {
  answerCacheKey, embeddingCacheKey, parseVector, sourceSignature,
} = require('../src/cache');

const sources = [{
  id: 42,
  document_id: 'doc-1',
  page_number: 7,
  content: 'The tracker receives its location from GNSS satellites.',
  image_id: null,
}];

test('embedding cache keys are stable for the same model and normalized query', () => {
  assert.equal(
    embeddingCacheKey('text-embedding-3-small', 'reset tracker'),
    embeddingCacheKey('text-embedding-3-small', 'reset tracker'),
  );
  assert.notEqual(
    embeddingCacheKey('text-embedding-3-small', 'reset tracker'),
    embeddingCacheKey('another-model', 'reset tracker'),
  );
});

test('answer cache keys change when grounded source content changes', () => {
  const base = {
    normalizedQuestion: 'How do I reset the tracker?',
    language: 'english',
    model: 'gpt-test',
    visualIntent: false,
  };
  const first = answerCacheKey({ ...base, sources });
  const second = answerCacheKey({
    ...base,
    sources: [{ ...sources[0], content: 'Updated reset instructions.' }],
  });
  assert.notEqual(first, second);
});

test('source signatures preserve citation order and parse cached vectors', () => {
  assert.deepEqual(sourceSignature(sources)[0], {
    chunkId: 42,
    documentId: 'doc-1',
    page: 7,
    contentHash: sourceSignature(sources)[0].contentHash,
    imageId: null,
  });
  assert.deepEqual(parseVector('[0.1,-0.2,3]'), [0.1, -0.2, 3]);
  assert.equal(parseVector('invalid'), null);
});
