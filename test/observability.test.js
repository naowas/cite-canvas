const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeUsage } = require('../src/observability');
const { conversationTitle } = require('../src/conversations');

test('normalizeUsage supports Responses API token details', () => {
  assert.deepEqual(normalizeUsage({
    input_tokens: 120,
    output_tokens: 30,
    total_tokens: 150,
    input_tokens_details: { cached_tokens: 20, cache_write_tokens: 15 },
    output_tokens_details: { reasoning_tokens: 10 },
  }), {
    inputTokens: 120,
    outputTokens: 30,
    totalTokens: 150,
    cachedTokens: 20,
    cacheWriteTokens: 15,
    reasoningTokens: 10,
  });
});

test('conversationTitle creates a compact, readable title', () => {
  assert.equal(conversationTitle('  How   do I update the policy?  '), 'How do I update the policy?');
  assert.ok(conversationTitle('A'.repeat(100)).endsWith('…'));
  assert.ok(conversationTitle('A'.repeat(100)).length <= 58);
});
