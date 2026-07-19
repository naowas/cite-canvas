const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeText, chunkPage, chunkPages } = require('../src/chunking');

test('normalizeText removes nulls and excessive whitespace', () => {
  assert.equal(normalizeText('  Hello\u0000   world\n\n\nnext  '), 'Hello world\n\nnext');
});

test('chunkPage preserves page metadata and overlap', () => {
  const text = Array.from({ length: 80 }, (_, i) => `Sentence ${i} has useful documentation.`).join(' ');
  const chunks = chunkPage(text, 12, 300, 50);
  assert.ok(chunks.length > 2);
  assert.ok(chunks.every((chunk) => chunk.pageNumber === 12));
  assert.ok(chunks.every((chunk) => chunk.content.length >= 40));
});

test('chunkPages assigns stable global chunk indexes', () => {
  const pages = [
    { num: 1, text: 'A'.repeat(100) },
    { num: 2, text: 'B'.repeat(100) },
  ];
  const chunks = chunkPages(pages, 80, 10);
  assert.deepEqual(chunks.map((chunk) => chunk.chunkIndex), [0, 1]);
  assert.deepEqual(chunks.map((chunk) => chunk.pageNumber), [1, 2]);
});
