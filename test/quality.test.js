const test = require('node:test');
const assert = require('node:assert/strict');
const { validateFeedback } = require('../src/quality');

test('helpful feedback is normalized without requiring a reason', () => {
  assert.deepEqual(validateFeedback({ rating: 1 }), {
    rating: 1,
    reason: 'helpful',
    comment: null,
  });
});

test('negative feedback accepts a controlled reason and optional detail', () => {
  assert.deepEqual(validateFeedback({
    rating: -1,
    reason: 'wrong_source',
    comment: 'The cited page describes a different model.',
  }), {
    rating: -1,
    reason: 'wrong_source',
    comment: 'The cited page describes a different model.',
  });
});

test('feedback validation rejects invalid ratings, reasons, and oversized comments', () => {
  assert.throws(() => validateFeedback({ rating: 0 }), /rating/i);
  assert.throws(() => validateFeedback({ rating: -1, reason: 'spam' }), /reason/i);
  assert.throws(() => validateFeedback({
    rating: -1,
    reason: 'other',
    comment: 'x'.repeat(1501),
  }), /too long/i);
});
