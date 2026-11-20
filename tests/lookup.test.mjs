import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/core/lookup.ts'], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { lookupQuery, lookupRange, lookupSuggestions, wordAt, sentenceAround, parseLookupEvent, applyLookupEvent, emptyLookup, runLookup, LOOKUP_URL } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

test('a selection is looked up when it is one to six words with a letter, without the punctuation and tag brackets around it', () => {
  assert.equal(lookupQuery('  прецендент, '), 'прецендент');
  assert.equal(lookupQuery('«Нью\n Йорк»…'), 'Нью Йорк');
  assert.equal(lookupQuery('[смех]'), 'смех');
  assert.equal(lookupQuery('всё-таки'), 'всё-таки', 'a hyphen inside a word stays');
  for (const selection of ['', 'я', '2026', '— …', 'раз два три четыре пять шесть семь', 'а'.repeat(81)]) {
    assert.equal(lookupQuery(selection), '', JSON.stringify(selection));
  }
});

test('events build the answer up source by source; unknown shapes are ignored', () => {
  let state = emptyLookup('шварцнегер');
  const feed = value => { const event = parseLookupEvent(value); if (event) state = applyLookupEvent(state, event); return event; };
  feed({ type: 'names', suggestion: 'шварценеггер', titles: [{ title: 'Шварценеггер, Арнольд', url: 'https://ru.wikipedia.org/wiki/X' }, { url: 'no title' }] });
  feed({ type: 'answer', delta: 'Пишите ' });
  feed({ type: 'spelling', suggestions: ['Шварценеггер', 7] });
  feed({ type: 'answer', delta: '«Шварценеггер».' });
  feed({ type: 'error', source: 'rules', reason: 'timeout' });
  feed({ type: 'error', source: 'rules', reason: 'timeout' });
  assert.equal(feed({ type: 'error', source: 'gramota', reason: 'x' }), null);
  assert.equal(feed({ type: 'answer' }), null);
  assert.equal(feed({ type: 'mystery' }), null);
  assert.equal(state.done, false);
  feed({ type: 'done', remaining: 299 });
  assert.deepEqual(state, {
    text: 'шварцнегер', spelling: ['Шварценеггер'],
    names: { suggestion: 'шварценеггер', titles: [{ title: 'Шварценеггер, Арнольд', url: 'https://ru.wikipedia.org/wiki/X' }] },
    rules: null, replacement: null, answer: 'Пишите «Шварценеггер».', failed: ['rules'], failure: '', done: true
  });
  assert.equal(feed({ type: 'replacement', text: '' }), null);
  feed({ type: 'replacement', text: 'Шварценеггер' });
  assert.equal(state.replacement, 'Шварценеггер');
});

test('what is replaced is the selection without the punctuation and spaces at its edges, or the word at the caret', () => {
  const value = 'Был «прецендент», да.';
  assert.deepEqual(lookupRange(value, 3, 17), [5, 15], 'the quotes, the comma and the space stay in the text');
  assert.equal(value.slice(5, 15), 'прецендент');
  assert.deepEqual(lookupRange(value, 5, 15), [5, 15]);
  assert.equal(lookupRange(value, 15, 18), null, 'only punctuation');
  assert.equal(lookupRange(value, 0, 1), null, 'one letter');
  assert.deepEqual(wordAt(value, 9), [5, 15]);
  assert.deepEqual(wordAt(value, 5), [5, 15], 'the caret before the first letter');
  assert.deepEqual(wordAt(value, 15), [5, 15], 'the caret after the last letter');
  assert.deepEqual(wordAt('всё-таки да', 2), [0, 8], 'a hyphenated word is one word');
  assert.deepEqual(wordAt(value, 4), [4, 4], 'no word at a space');
  assert.equal(sentenceAround('Раз. Был прецендент уже. Два.', 9, 19), 'Был прецендент уже.');
});

test('the model’s text is the first choice and keeps its place while it is on the way; Speller’s different corrections follow', () => {
  const texts = state => lookupSuggestions(state).map(entry => [entry.text, entry.source]);
  let state = { ...emptyLookup('скурпулезно'), spelling: ['скрупулезно', 'скрупулёзно'] };
  assert.deepEqual(texts(state), [[null, 'model'], ['скрупулезно', 'speller'], ['скрупулёзно', 'speller']]);
  state = { ...state, replacement: 'скрупулезно' };
  assert.deepEqual(texts(state), [['скрупулезно', 'model'], ['скрупулёзно', 'speller']], 'no duplicate of the model’s text');
  // The model failed or the stream ended without its text: Speller's first correction leads.
  for (const lost of [{ failed: ['model'] }, { done: true }, { failure: 'network' }]) {
    assert.deepEqual(texts({ ...state, replacement: null, ...lost })[0], ['скрупулезно', 'speller'], JSON.stringify(lost));
  }
  assert.deepEqual(texts({ ...emptyLookup('да'), done: true }), []);
});

/** A response whose body arrives in the given chunks, cut wherever the network cut them. */
function streamed(chunks) {
  const encoder = new TextEncoder();
  return { ok: true, status: 200, body: new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(encoder.encode(chunk)); controller.close(); } }) };
}
const request = { install: 'install-1234', text: 'прецендент', context: 'Был прецендент уже у меня.' };

test('the stream is read event by event even when a chunk ends mid-event or mid-character', async () => {
  const body = 'data: {"type":"spelling","suggestions":["прецедент"]}\n\ndata: {"type":"answer","delta":"Пишите «прецедент»."}\n\n: keep-alive\n\ndata: {"type":"done","remaining":5}\n\n';
  const bytes = new TextEncoder().encode(body);
  const cut = [bytes.slice(0, 41), bytes.slice(41, 97), bytes.slice(97)];
  const sent = [];
  const states = [];
  const final = await runLookup(async (url, init) => {
    sent.push([url, init.method, init.credentials, JSON.parse(init.body)]);
    return { ok: true, status: 200, body: new ReadableStream({ start(controller) { for (const chunk of cut) controller.enqueue(chunk); controller.close(); } }) };
  }, request, state => states.push(state), new AbortController().signal);
  assert.deepEqual(sent, [[LOOKUP_URL, 'POST', 'omit', request]]);
  assert.deepEqual(states.map(state => [state.spelling, state.answer, state.done]),
    [[['прецедент'], '', false], [['прецедент'], 'Пишите «прецедент».', false], [['прецедент'], 'Пишите «прецедент».', true]]);
  assert.equal(final, states.at(-1));
});

test('a refused request, a lost connection and a stream cut before its end are told apart from an answer', async () => {
  const signal = new AbortController().signal;
  const failure = async respond => (await runLookup(respond, request, () => {}, signal)).failure;
  assert.equal(await failure(async () => ({ ok: false, status: 429 })), 'limit');
  assert.equal(await failure(async () => ({ ok: false, status: 503 })), 'unconfigured');
  assert.equal(await failure(async () => ({ ok: false, status: 400 })), 'invalid');
  assert.equal(await failure(async () => ({ ok: false, status: 502 })), 'network');
  assert.equal(await failure(async () => { throw new TypeError('offline'); }), 'network');
  assert.equal(await failure(async () => streamed(['data: {"type":"spelling","suggestions":[]}\n\n'])), 'network', 'no `done` event');
});

test('a lookup replaced by the next selection ends quietly', async () => {
  const controller = new AbortController();
  const states = [];
  const pending = runLookup((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  }), request, state => states.push(state), controller.signal);
  controller.abort();
  const final = await pending;
  assert.deepEqual([final.failure, final.done, states.length], ['', false, 0]);
});
