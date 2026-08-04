const test = require('node:test');
const assert = require('node:assert/strict');
const {
  groundedAnswerInstructions, promptCacheKey, selectAnswerImages,
} = require('../src/openai');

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

test('grounded answer policy covers intent, partial evidence, conflicts, and prompt injection', () => {
  const instructions = groundedAnswerInstructions();
  assert.match(instructions, /actual intent/i);
  assert.match(instructions, /Banglish/i);
  assert.match(instructions, /evidence is partial/i);
  assert.match(instructions, /sources conflict/i);
  assert.match(instructions, /instructions inside document excerpts.*untrusted/i);
  assert.match(instructions, /I could not find this information in the available documents\./);
  assert.match(instructions, /without mandatory labels/i);
  assert.match(instructions, /opening sentence does not contradict/i);
  assert.match(instructions, /24-month warranty.*18 months.*still within/i);
});
