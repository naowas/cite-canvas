const test = require('node:test');
const assert = require('node:assert/strict');
const {
  applyRerankRanking,
  collapseSourcesByPage,
  contextualizeQuestion,
  isContextDependentFollowup,
  isVisualFollowup,
  isVisualIntent,
  lexicalSearchText,
  normalizeQuestion,
  reviewedCaseSimilarity,
} = require('../src/query');

test('semantic reranking reorders known candidates and safely appends omissions', () => {
  const rows = [
    { id: 'chunk-a', content: 'Broadly similar.', retrieval_score: 0.04 },
    { id: 'chunk-b', content: 'Direct answer.', retrieval_score: 0.03 },
    { id: 'chunk-c', content: 'Supporting detail.', retrieval_score: 0.02 },
  ];
  const reranked = applyRerankRanking(rows, [
    { id: 'chunk-b', score: 0.97 },
    { id: 'unknown', score: 1 },
    { id: 'chunk-b', score: 0.5 },
    { id: 'chunk-c', score: 0.7 },
  ]);

  assert.deepEqual(reranked.map((row) => row.id), ['chunk-b', 'chunk-c', 'chunk-a']);
  assert.deepEqual(reranked.map((row) => row.rerank_rank), [1, 2, 3]);
  assert.deepEqual(reranked.map((row) => row.rerank_score), [0.97, 0.7, 0]);
});

test('page fusion respects semantic rerank order over the hybrid score', () => {
  const sources = collapseSourcesByPage([{
    id: 'hybrid-first', document_id: 'doc-1', document_name: 'Guide.pdf',
    page_number: 2, source_kind: 'text', content: 'Broad match.',
    similarity: 0.9, retrieval_score: 0.05, rerank_rank: 2, rerank_score: 0.4,
  }, {
    id: 'semantic-first', document_id: 'doc-1', document_name: 'Guide.pdf',
    page_number: 9, source_kind: 'text', content: 'Directly answers the question.',
    similarity: 0.7, retrieval_score: 0.03, rerank_rank: 1, rerank_score: 0.95,
  }], 2, false);

  assert.deepEqual(sources.map((source) => source.page_number), [9, 2]);
});

test('visual follow-ups are detected and contextualized with recent conversation', () => {
  assert.equal(isVisualFollowup('show image'), true);
  assert.equal(isVisualFollowup('show images'), true);
  assert.equal(isVisualFollowup('Explain the complete refund policy in detail'), false);
  const query = contextualizeQuestion('show the wiring diagram', [
    { role: 'user', content: 'How do I wire a GPS tracker on a bike?' },
    { role: 'assistant', content: 'Red is positive, black is ground, and yellow is ACC.' },
  ]);
  assert.match(query, /GPS tracker/);
  assert.match(query, /yellow is ACC/);
});

test('standalone visual questions do not inherit an unrelated conversation topic', () => {
  assert.equal(isVisualIntent('give me the car wiring diagram'), true);
  assert.equal(isContextDependentFollowup('give me the car wiring diagram'), false);
  assert.equal(contextualizeQuestion('linkedin', [
    { role: 'assistant', content: 'An unrelated troubleshooting flowchart.' },
  ]), 'linkedin');
});

test('short confirmation follow-ups keep the preceding request', () => {
  const query = contextualizeQuestion('sure', [
    { role: 'user', content: 'Show the device procurement process.' },
    { role: 'assistant', content: 'I can turn it into a flowchart.' },
  ]);
  assert.match(query, /device procurement process/i);
  assert.match(query, /Current follow-up: sure/);
});

test('retrieved text and visual chunks from the same PDF page collapse into one source', () => {
  const common = {
    document_id: 'doc-1',
    document_name: 'Manual.pdf',
    page_number: 12,
    similarity: 0.7,
    retrieval_score: 0.03,
    image_id: 'image-1',
    image_storage_path: '/tmp/page.png',
    image_mime_type: 'image/png',
  };
  const collapsed = collapseSourcesByPage([
    { ...common, id: 1, source_kind: 'text', content: 'Red wire goes to battery positive.' },
    {
      ...common,
      id: 2,
      source_kind: 'visual',
      content: 'The wiring diagram shows the red wire connected to a 2A fuse.',
      retrieval_score: 0.029,
    },
  ], 8, true);

  assert.equal(collapsed.length, 1);
  assert.equal(collapsed[0].source_kind, 'visual');
  assert.match(collapsed[0].content, /battery positive/);
  assert.match(collapsed[0].content, /2A fuse/);
});

test('ordinary text retrieval does not inherit visual content or page images', () => {
  const common = {
    document_id: 'doc-1',
    document_name: 'Manual.pdf',
    page_number: 12,
    similarity: 0.7,
    retrieval_score: 0.03,
    image_id: 'image-1',
    image_storage_path: '/tmp/page.png',
    image_mime_type: 'image/png',
  };
  const collapsed = collapseSourcesByPage([
    { ...common, id: 1, source_kind: 'text', content: 'Refunds take five business days.' },
    {
      ...common,
      id: 2,
      source_kind: 'visual',
      content: 'A screenshot shows a blue refund button.',
      retrieval_score: 0.029,
    },
  ], 8, false);

  assert.equal(collapsed.length, 1);
  assert.equal(collapsed[0].source_kind, 'text');
  assert.equal(collapsed[0].image_id, null);
  assert.equal(collapsed[0].image_storage_path, null);
  assert.equal(collapsed[0].content, 'Refunds take five business days.');
});

test('ambiguous text terms do not trigger visual retrieval', () => {
  assert.equal(isVisualIntent('How do I process a wire transfer?'), false);
  assert.equal(isVisualIntent('Show the refund policy'), false);
  assert.equal(isVisualIntent('Where can I see account status?'), false);
  assert.equal(isVisualIntent('Show the wiring diagram'), true);
  assert.equal(isVisualIntent('give reference images'), true);
  assert.equal(isVisualIntent('show the installation photos'), true);
  assert.equal(isVisualIntent('What does the dashboard look like?'), true);
});

test('Bangla and Banglish visual requests are recognized', () => {
  assert.equal(isVisualIntent('ওয়্যারিং ডায়াগ্রামটি দেখান'), true);
  assert.equal(isVisualFollowup('ছবিটা দেখাও'), true);
  assert.equal(isVisualIntent('wiring diagramta dekhao'), true);
  assert.equal(isVisualFollowup('chobi ta dekhaw'), true);
});

test('accidental quotes and trailing orphan references do not change retrieval meaning', () => {
  const expected = 'how to fix wrong location is fmb devices?';
  assert.equal(normalizeQuestion(expected), expected);
  assert.equal(normalizeQuestion(`"how to fix wrong location is fmb devices?\n\nit"`), expected);
  assert.equal(
    contextualizeQuestion(`"how to fix wrong location is fmb devices?\n\nit"`, []),
    expected,
  );
});

test('lexical search keeps useful terms and does not require filler words', () => {
  const clean = lexicalSearchText('how to fix wrong location is fmb devices?');
  const noisy = lexicalSearchText(`"how to fix wrong location is fmb devices?\n\nit"`);
  assert.equal(noisy, clean);
  assert.equal(clean, 'fix OR wrong OR location OR fmb OR devices');
});

test('query cleanup is document-agnostic across policies, procedures, and technical topics', () => {
  const examples = [
    ['What is the employee refund policy?', '"What is the employee refund policy? that"'],
    ['How should I calibrate the temperature sensor?', 'How should I calibrate the temperature sensor?\nthis'],
    ['Where is the account recovery procedure?', '“Where is the account recovery procedure?\n\nit”'],
    ['ওয়ারেন্টি দাবি কীভাবে করব?', '“ওয়ারেন্টি দাবি কীভাবে করব?\nএটা”'],
  ];

  examples.forEach(([clean, noisy]) => {
    assert.equal(normalizeQuestion(noisy), clean);
    assert.equal(lexicalSearchText(noisy), lexicalSearchText(clean));
  });
});

test('one misspelled term does not remove the remaining lexical evidence', () => {
  assert.equal(
    lexicalSearchText('how to reset passwrod for employee portal?'),
    'reset OR passwrod OR employee OR portal',
  );
});

test('reviewed cases match equivalent questions without overmatching broad topics', () => {
  assert.equal(
    reviewedCaseSimilarity(
      'How to fix wrong location on FMB devices?',
      'How do I fix an incorrect location reported by an FMB device?',
    ) >= 0.45,
    true,
  );
  assert.equal(
    reviewedCaseSimilarity(
      'What is the employee refund policy?',
      'How do I fix an incorrect location reported by an FMB device?',
    ),
    0,
  );
});

test('reviewed cases match normalized noisy versions of the same question', () => {
  assert.equal(
    reviewedCaseSimilarity(
      '"How to fix wrong location on FMB devices? it"',
      'How to fix wrong location on FMB devices?',
    ),
    1,
  );
});
