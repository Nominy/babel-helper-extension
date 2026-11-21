import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';

const { diffWordOffsets } = await importBundle({
  entryPoints: ['src/core/diff-text-offsets.ts'], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'silent'
});

const word = (value, status = 'unchanged', extra = {}) => ({ value, status, ...extra });

test('a Diff View word maps to its place in this version’s text; the other version’s words sit where the last word ended', () => {
  // This version: "я пошёл домой", the other one had "я ушёл домой".
  const words = [word('я'), word('ушёл', 'removed'), word('пошёл', 'added'), word('домой')];
  assert.deepEqual(diffWordOffsets(words, 'removed', 'я пошёл домой'), [0, 1, 2, 8]);
  // Seen from the other side, the same comparison: "пошёл" is the other version's word now.
  assert.deepEqual(diffWordOffsets(words, 'added', 'я ушёл домой'), [0, 2, 6, 7]);
});

test('a repeated word is the next one, and a word inside another word does not count', () => {
  const words = [word('да'), word('да'), word('нет')];
  assert.deepEqual(diffWordOffsets(words, 'removed', 'да, да нет'), [0, 4, 7]);
  assert.deepEqual(diffWordOffsets([word('он'), word('дома')], 'removed', 'сон дома он'), [9, 11],
    '"он" inside "сон" is skipped; nothing after the second "он" matches "дома"');
});

test('positions are in the raw text when the comparison sees it in NFKC form, and tags starting with * search back', () => {
  // "ﬁ" (one character) is "fi" in NFKC: words after it keep their raw positions.
  assert.deepEqual(diffWordOffsets([word('ﬁx'), word('it')], 'removed', 'ﬁx it'), [0, 3]);
  const words = [word('слово'), word('*шум', 'unchanged', { kind: 'tag' })];
  assert.deepEqual(diffWordOffsets(words, 'removed', '[*шум] слово'), [7, 1], 'a * tag may stand before the word it was compared after');
  assert.deepEqual(diffWordOffsets([word('нигде', 'unchanged', { referenceValue: 'тут' })], 'removed', 'вот тут'), [4],
    'the reference value is tried when the value is not in the text');
});
