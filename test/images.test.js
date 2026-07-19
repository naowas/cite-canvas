const test = require('node:test');
const assert = require('node:assert/strict');
const { selectVisualPageNumbers } = require('../src/images');

const pages = [
  { num: 1, text: 'A normal page with enough searchable text to remain text-only.'.repeat(3) },
  { num: 2, text: 'Figure 2 shows the request flow.' },
  { num: 3, text: '' },
  { num: 4, text: 'Another ordinary text page with substantial explanatory prose.'.repeat(3) },
];

test('auto image selection combines embedded, scan-like, and visual-cue pages', () => {
  assert.deepEqual(selectVisualPageNumbers(pages, [4], {
    mode: 'auto', scannedTextThreshold: 20, maxPages: 100,
  }), [2, 3, 4]);
});

test('image selection supports all, off, and unlimited modes', () => {
  assert.deepEqual(selectVisualPageNumbers(pages, [], { mode: 'all', maxPages: 2 }), [1, 2]);
  assert.deepEqual(selectVisualPageNumbers(pages, [], { mode: 'all', maxPages: 0 }), [1, 2, 3, 4]);
  assert.deepEqual(selectVisualPageNumbers(pages, [2], { mode: 'off' }), []);
});
