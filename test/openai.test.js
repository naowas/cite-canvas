const test = require('node:test');
const assert = require('node:assert/strict');
const { promptCacheKey, selectAnswerImages } = require('../src/openai');

const sources = [{
  image_id: 'image-1',
  image_data_url: 'data:image/png;base64,first',
}, {
  image_id: 'image-2',
  image_data_url: 'data:image/png;base64,second',
}];

test('answer images require explicit visual intent', () => {
  assert.deepEqual(selectAnswerImages(sources, false), []);
  assert.deepEqual(selectAnswerImages(sources, true, 1), [sources[0]]);
});

test('prompt cache keys are stable, versioned, and compact', () => {
  assert.equal(promptCacheKey('gpt-test'), promptCacheKey('gpt-test'));
  assert.notEqual(promptCacheKey('gpt-test'), promptCacheKey('gpt-other'));
  assert.ok(promptCacheKey('gpt-test').length <= 64);
});
