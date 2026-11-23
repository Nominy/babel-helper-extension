import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundleFile } from './fixtures/bundle.mjs';

const { onlyCommasDiffer, offsetAcrossCommas } = await importBundleFile({
  entryPoints: ['src/core/punctuation.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node20', logLevel: 'silent'
});

test('contract C-COMMA-1: an answer is accepted only when nothing but commas differs', () => {
  const text = 'Да конечно, я приду. [смех] {5,5 км}';
  assert.equal(onlyCommasDiffer(text, text), true);
  assert.equal(onlyCommasDiffer(text, 'Да, конечно, я приду. [смех] {5,5 км}'), true, 'a comma added');
  assert.equal(onlyCommasDiffer(text, 'Да конечно я приду. [смех] {5,5 км}'), true, 'a comma removed');
  assert.equal(onlyCommasDiffer('слово , слово', 'слово, слово'), true, 'the space a comma leaves behind');
  assert.equal(onlyCommasDiffer(text, 'Да конечна, я приду. [смех] {5,5 км}'), false, 'a changed letter');
  assert.equal(onlyCommasDiffer('Всё, что есть.', 'Все, что есть.'), false, 'ё is not е');
  assert.equal(onlyCommasDiffer(text, 'Да конечно, я приду [смех] {5,5 км}'), false, 'a removed period');
  assert.equal(onlyCommasDiffer(text, 'Да конечно, я приду. [Смех] {5,5 км}'), false, 'a changed tag');
  assert.equal(onlyCommasDiffer(text, 'Да конечно, я приду. {5,5 км}'), false, 'a removed tag');
  assert.equal(onlyCommasDiffer('воды,сока', 'воды сока'), true, 'a comma that stood for the space');
  assert.equal(onlyCommasDiffer(text, 'Да конечно, я приду. [смех] {5.5 км}'), false, 'a decimal comma made a period');
  assert.equal(onlyCommasDiffer(text, 'Да конечно, я приду. [смех] {55 км}'), false, 'a decimal comma removed');
  assert.equal(onlyCommasDiffer(text, 'Да конечно, я приду. [смех] {5, 5 км}'), false, 'a number split in two');
  assert.equal(onlyCommasDiffer(text, 'Да конечно, яприду. [смех] {5,5 км}'), false, 'two words joined');
});

test('the caret keeps its place among the letters when commas come and go', () => {
  const plain = 'Да конечно', comma = 'Да, конечно';
  // A comma added after «Да».
  assert.equal(offsetAcrossCommas(plain, comma, 0), 0);
  assert.equal(offsetAcrossCommas(plain, comma, 2), 2, 'before the new comma');
  assert.equal(offsetAcrossCommas(plain, comma, 3), 4, 'past the space: past the new comma too');
  assert.equal(offsetAcrossCommas(plain, comma, 5), 6, 'inside the next word');
  assert.equal(offsetAcrossCommas(plain, comma, plain.length), comma.length);
  // The same comma removed.
  assert.equal(offsetAcrossCommas(comma, plain, 0), 0);
  assert.equal(offsetAcrossCommas(comma, plain, 2), 2, 'before the comma');
  assert.equal(offsetAcrossCommas(comma, plain, 3), 2, 'between the comma and its space');
  assert.equal(offsetAcrossCommas(comma, plain, 4), 3, 'after the comma and the space');
  assert.equal(offsetAcrossCommas(comma, plain, comma.length), plain.length);
  // Unchanged text keeps every offset; nothing lands beyond the answer.
  for (let offset = 0; offset <= comma.length; offset++) assert.equal(offsetAcrossCommas(comma, comma, offset), offset);
  assert.equal(offsetAcrossCommas(comma, plain, 99), plain.length);
  assert.equal(offsetAcrossCommas('да,', 'да', 3), 2);
});
