const test = require('node:test');
const assert = require('node:assert/strict');
const { contextualizeQuestion, isVisualFollowup } = require('../src/query');

test('visual follow-ups are detected and contextualized with recent conversation', () => {
  assert.equal(isVisualFollowup('show image'), true);
  assert.equal(isVisualFollowup('Explain the complete refund policy in detail'), false);
  const query = contextualizeQuestion('show the wiring diagram', [
    { role: 'user', content: 'How do I wire a GPS tracker on a bike?' },
    { role: 'assistant', content: 'Red is positive, black is ground, and yellow is ACC.' },
  ]);
  assert.match(query, /GPS tracker/);
  assert.match(query, /yellow is ACC/);
});
