import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { importBundle } from './fixtures/bundle.mjs';

function loadAllocatorModule() {
  return importBundle({
    entryPoints: [fileURLToPath(new URL('../src/features/auto-segmentation/text-allocation.ts', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent'
  });
}

function joinedText(allocations) {
  return allocations.map((allocation) => allocation.text).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

test('auto-segment text allocator assigns sentence units by duration and preserves exact text', async () => {
  const { createAutoSegmentTextRedistributionDraft } = await loadAllocatorModule();
  const longSentence =
    'Да, конечно, я с удовольствием с тобой тему обсужу и надеюсь, что мы найдём спокойный способ начать откладывать деньги без резких движений.';
  const fullText = `Да. ${longSentence} Хорошо.`;
  const draft = createAutoSegmentTextRedistributionDraft({
    speakerKey: 'speaker-1',
    fullText,
    segments: [
      { id: 'short-yes', speakerKey: 'speaker-1', startSeconds: 10, endSeconds: 10.4 },
      { id: 'long-answer', speakerKey: 'speaker-1', startSeconds: 20, endSeconds: 29.8 },
      { id: 'short-ok', speakerKey: 'speaker-1', startSeconds: 35, endSeconds: 35.7 }
    ]
  });

  assert.equal(draft.ok, true);
  assert.deepEqual(draft.allocations.map((allocation) => allocation.text), ['Да.', longSentence, 'Хорошо.']);
  assert.equal(joinedText(draft.allocations), fullText);
});

test('auto-segment text allocator rejects mixed speaker groups', async () => {
  const { createAutoSegmentTextRedistributionDraft } = await loadAllocatorModule();
  const draft = createAutoSegmentTextRedistributionDraft({
    speakerKey: 'speaker-1',
    fullText: 'Да. Нет.',
    segments: [
      { id: 'one', speakerKey: 'speaker-1', startSeconds: 0, endSeconds: 1 },
      { id: 'two', speakerKey: 'speaker-2', startSeconds: 1, endSeconds: 2 }
    ]
  });

  assert.equal(draft.ok, false);
  assert.equal(draft.reason, 'mixed-speaker-group');
});

test('auto-segment text allocator keeps punctuation that cannot start a sentence unit', async () => {
  const { createAutoSegmentTextRedistributionDraft } = await loadAllocatorModule();
  const fullText = '...Да. Нет. {шум}. Хорошо.';
  const draft = createAutoSegmentTextRedistributionDraft({
    speakerKey: 'speaker-1',
    fullText,
    segments: [
      { id: 'one', speakerKey: 'speaker-1', startSeconds: 0, endSeconds: 1 },
      { id: 'two', speakerKey: 'speaker-1', startSeconds: 1, endSeconds: 2 }
    ]
  });

  assert.equal(draft.ok, true);
  assert.equal(joinedText(draft.allocations), fullText);
});

test('auto-segment text review applies only adjacent whole-sentence moves', async () => {
  const { applyAutoSegmentTextReview } = await loadAllocatorModule();
  const group = {
    speakerKey: 'speaker-1',
    fullText: 'Первое. Второе. Третье.',
    segments: [
      { id: 'one', speakerKey: 'speaker-1', startSeconds: 0, endSeconds: 2 },
      { id: 'two', speakerKey: 'speaker-1', startSeconds: 2, endSeconds: 4 }
    ]
  };
  const draftAllocations = [
    { id: 'one', text: 'Первое. Второе.' },
    { id: 'two', text: 'Третье.' }
  ];

  const result = applyAutoSegmentTextReview(group, draftAllocations, {
    acceptDraft: false,
    moves: [{ fromIndex: 1, toIndex: 2, sentenceCount: 1 }],
    notes: 'Move the trailing sentence.'
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.allocations.map((allocation) => allocation.text), ['Первое.', 'Второе. Третье.']);
  assert.equal(joinedText(result.allocations), group.fullText);
});

test('auto-segment text review rejects non-adjacent or text-losing moves', async () => {
  const { applyAutoSegmentTextReview } = await loadAllocatorModule();
  const group = {
    speakerKey: 'speaker-1',
    fullText: 'Первое. Второе. Третье.',
    segments: [
      { id: 'one', speakerKey: 'speaker-1', startSeconds: 0, endSeconds: 1 },
      { id: 'two', speakerKey: 'speaker-1', startSeconds: 1, endSeconds: 2 },
      { id: 'three', speakerKey: 'speaker-1', startSeconds: 2, endSeconds: 3 }
    ]
  };
  const draftAllocations = [
    { id: 'one', text: 'Первое.' },
    { id: 'two', text: 'Второе.' },
    { id: 'three', text: 'Третье.' }
  ];

  const nonAdjacent = applyAutoSegmentTextReview(group, draftAllocations, {
    acceptDraft: false,
    moves: [{ fromIndex: 1, toIndex: 3, sentenceCount: 1 }],
    notes: ''
  });
  const tooManySentences = applyAutoSegmentTextReview(group, draftAllocations, {
    acceptDraft: false,
    moves: [{ fromIndex: 1, toIndex: 2, sentenceCount: 2 }],
    notes: ''
  });

  assert.equal(nonAdjacent.ok, false);
  assert.equal(nonAdjacent.reason, 'invalid-review-move');
  assert.equal(tooManySentences.ok, false);
  assert.equal(tooManySentences.reason, 'invalid-review-move');
});

test('timed allocator places words into segments from L0 token anchors', async () => {
  const { createL0TimedAutoSegmentTextAllocations } = await loadAllocatorModule();
  const group = {
    speakerKey: 'speaker-1',
    fullText: 'one two three four',
    segments: [
      { id: 'first', speakerKey: 'speaker-1', startSeconds: 0, endSeconds: 5 },
      { id: 'second', speakerKey: 'speaker-1', startSeconds: 5, endSeconds: 10 }
    ]
  };
  const result = createL0TimedAutoSegmentTextAllocations(group, [
    { id: 'one', text: 'one', startSeconds: 0, endSeconds: 1 },
    { id: 'two', text: 'two', startSeconds: 2, endSeconds: 3 },
    { id: 'three', text: 'three', startSeconds: 7, endSeconds: 8 },
    { id: 'four', text: 'four', startSeconds: 9, endSeconds: 10 }
  ]);

  assert.equal(result.ok, true);
  assert.deepEqual(result.allocations.map((allocation) => allocation.text), [
    'one two',
    'three four'
  ]);
  assert.equal(joinedText(result.allocations), group.fullText);
});

test('timed allocator refuses to guess without matching word anchors', async () => {
  const { createL0TimedAutoSegmentTextAllocations } = await loadAllocatorModule();
  const result = createL0TimedAutoSegmentTextAllocations(
    {
      speakerKey: 'speaker-1',
      fullText: 'one two',
      segments: [
        { id: 'first', speakerKey: 'speaker-1', startSeconds: 0, endSeconds: 1 },
        { id: 'second', speakerKey: 'speaker-1', startSeconds: 1, endSeconds: 2 }
      ]
    },
    [{ id: 'other', text: 'different', startSeconds: 0, endSeconds: 2 }]
  );

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'missing-timing-anchors');
});

test('smart-split timing floors an in-progress word into the right segment', async () => {
  const { createL0TimedAutoSegmentTextAllocations } = await loadAllocatorModule();
  const result = createL0TimedAutoSegmentTextAllocations(
    {
      speakerKey: 'speaker-1',
      fullText: 'one longword end',
      segments: [
        { id: 'left', speakerKey: 'speaker-1', startSeconds: 0, endSeconds: 4 },
        { id: 'right', speakerKey: 'speaker-1', startSeconds: 4, endSeconds: 8 }
      ]
    },
    [
      { id: 'one', text: 'one', startSeconds: 0, endSeconds: 1 },
      { id: 'longword', text: 'longword', startSeconds: 2, endSeconds: 6 },
      { id: 'end', text: 'end', startSeconds: 7, endSeconds: 8 }
    ],
    { boundaryMode: 'floor' }
  );

  assert.equal(result.ok, true);
  assert.deepEqual(result.allocations.map((allocation) => allocation.text), [
    'one',
    'longword end'
  ]);
});

test('split offsets stay in raw text coordinates despite leading whitespace', async () => {
  const { splitAutoSegmentTextAtFloorOffset } = await loadAllocatorModule();
  const text = '                    one two three four five six seven eight nine ten';
  const parts = splitAutoSegmentTextAtFloorOffset(text, text.indexOf('three') + 'three'.length);
  assert.equal(parts.firstText, 'one two three');
  assert.equal(parts.secondText, 'four five six seven eight nine ten');
  assert.equal(parts.splitCount, 3);
  assert.equal(parts.wordCount, 10);
});

test('split trims only new edges and preserves tabs, line breaks and annotation spacing within each half', async () => {
  const { splitAutoSegmentTextAtFloorOffset } = await loadAllocatorModule();
  const text = ' \talpha\t\tbeta\n gamma {СКАЗ: два  слова}   delta  ';
  const parts = splitAutoSegmentTextAtFloorOffset(text, text.indexOf('gamma'));
  assert.equal(parts.firstText, 'alpha\t\tbeta');
  assert.equal(parts.secondText, 'gamma {СКАЗ: два  слова}   delta');
  assert.equal(splitAutoSegmentTextAtFloorOffset(text, 0).firstText, '');
  assert.equal(splitAutoSegmentTextAtFloorOffset(text, text.length).firstText, text.trim());
  assert.equal(splitAutoSegmentTextAtFloorOffset(' \n\t', 2).wordCount, 0);
});

test('estimated splits preserve raw spacing and treat tag payloads as indivisible units', async () => {
  const { splitAutoSegmentTextByWordRatio, splitAutoSegmentTextAtFloorOffset } = await loadAllocatorModule();
  const text = '   alpha\tbeta {СКАЗ: два  слова}\n gamma   delta   ';
  const parts = splitAutoSegmentTextByWordRatio(text, 0.6);
  assert.equal(parts.firstText, 'alpha\tbeta {СКАЗ: два  слова}');
  assert.equal(parts.secondText, 'gamma   delta');
  const insideTag = splitAutoSegmentTextAtFloorOffset(text, text.indexOf('слова'));
  assert.equal(insideTag.firstText, 'alpha\tbeta');
  assert.equal(insideTag.secondText, '{СКАЗ: два  слова}\n gamma   delta');
  for (const ratio of [0.1, 0.5, 0.9]) {
    const onlyTag = splitAutoSegmentTextByWordRatio('{СКАЗ: два  слова}', ratio);
    assert.equal([onlyTag.firstText, onlyTag.secondText].filter(Boolean).join(' '), '{СКАЗ: два  слова}');
  }
});
