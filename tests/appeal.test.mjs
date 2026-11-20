import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function load(entry) {
  const bundle = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
  return import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
}
const { babelAppealRows, buildAppealChanges, formatAppealComment, appealFormUrl } = await load('src/core/appeal.ts');
const { parseGuidePoints } = await load('src/core/guide-points.ts');
const { findGuideDocument, readGuideDocument } = await load('src/core/guide-library.ts');
const { requestAppealSuggestions, appealSuggestBody } = await load('src/core/appeal-suggest.ts');

const annotation = (id, start, end, extra = {}) =>
  ({ id, type: 'transcription', processedRecordingId: 'rec-1', startTimeInSeconds: start, endTimeInSeconds: end, ...extra });
const segment = (annotationId, start, end) => ({ annotationId, startTimeInSeconds: start, endTimeInSeconds: end });

test('rows are numbered as Babel’s ID column: transcription rows with a recording and both bounds, by start time', () => {
  const rows = babelAppealRows([
    annotation('late', 9, 10), annotation('early', 1, 2), annotation('other-speaker', 4, 5, { processedRecordingId: 'rec-2' }),
    annotation('no-end', 3, null), annotation('no-recording', 3, 4, { processedRecordingId: null }),
    { ...annotation('label', 0, 1), type: 'annotation' }
  ]);
  assert.deepEqual(rows.map(row => row.id), ['early', 'other-speaker', 'late']);
  assert.deepEqual(rows[1], { id: 'other-speaker', trackId: 'rec-2', start: 4, end: 5 });
});

// The transcriber (L1) is Babel's reference, the reviewer (L2) is current, and the page shows the reviewer's version.
const rows = babelAppealRows([annotation('r1', 0, 2), annotation('r2', 3, 5), annotation('r3', 6, 8), annotation('r4', 9, 12)]);
const payload = {
  referenceReviewActionId: 'l1', currentReviewActionId: 'l2', referenceLevel: 1, currentLevel: 2,
  speakerDiffs: [{ processedRecordingId: 'speaker-1', segmentMappings: [
    { relationship: 'unchanged', referenceText: 'same', hypothesisText: 'same', segmentsA: [segment('a1', 0, 2)], segmentsB: [segment('r1', 0.01, 2)] },
    { relationship: 'modified', referenceText: 'двадцать   процентов', hypothesisText: '20 %',
      segmentsA: [segment('a2', 3, 5)], segmentsB: [segment('r2', 3.3, 4.9)] },
    { relationship: 'deleted', referenceText: 'угу', hypothesisText: '', segmentsA: [segment('a-gone', 5.2, 5.6)], segmentsB: [] },
    { relationship: 'merged', referenceText: 'раз два', hypothesisText: 'раз два',
      segmentsA: [segment('a3', 6, 7), segment('a4', 7, 8)], segmentsB: [segment('r3', 6, 8)] },
    { relationship: 'unchanged', referenceText: 'три', hypothesisText: 'три', segmentsA: [segment('a5', 9, 12)], segmentsB: [segment('r4', 9, 11.5)] }
  ] }]
};

test('each of the reviewer’s changes is one disputable item with Babel’s IDs of the page’s rows', () => {
  const changes = buildAppealChanges(payload, rows, 'l2');
  assert.deepEqual(changes.map(change => [change.key, change.kind, change.ids]), [
    ['text:0:1', 'text', [2]],
    ['timestamp:0:1:0', 'timestamp', [2]],
    ['segmentation:0:3', 'segmentation', [3]],
    ['timestamp:0:4:0', 'timestamp', [4]],
    ['segmentation:0:2', 'segmentation', []]
  ]);
  const [text, shift, merged, , deleted] = changes;
  assert.deepEqual([text.before, text.after, text.rowIds, text.speaker], ['двадцать процентов', '20 %', ['r2'], 'speaker-1']);
  assert.equal(shift.detail, 'начало +300 мс, конец −100 мс');
  assert.equal(merged.detail, 'проверяющий объединил сегменты: 2 → 1');
  assert.equal(deleted.detail, 'проверяющий удалил сегмент');
  assert.equal(deleted.startSeconds, 5.2, 'a segment the page lacks is located by the version that has it');
  assert.ok(!changes.some(change => change.key.endsWith(':0:0')), 'a 10 ms shift is not listed');
});

test('the transcriber’s version is the lower level, whichever side Babel calls the reference', () => {
  const swapped = { ...payload, referenceReviewActionId: 'l2', currentReviewActionId: 'l1', referenceLevel: 2, currentLevel: 1,
    speakerDiffs: [{ processedRecordingId: 'speaker-1', segmentMappings: [
      { relationship: 'modified', referenceText: '20 %', hypothesisText: 'двадцать процентов', segmentsA: [segment('r2', 3, 5)], segmentsB: [segment('a2', 3, 5)] }
    ] }] };
  const [change] = buildAppealChanges(swapped, rows, 'l2');
  assert.deepEqual([change.before, change.after, change.ids], ['двадцать процентов', '20 %', [2]]);
  assert.deepEqual(buildAppealChanges(swapped, rows, 'someone-else')[0].ids, [], 'IDs exist only for the version the page shows');
});

test('the comment is the form’s own shape: IDs grouped by point and wording, in ID order', () => {
  const comment = formatAppealComment([
    { ids: [78], startSeconds: 40, point: '6.3.1', note: 'добавлен тег протяжной речи.' },
    { ids: [12], startSeconds: 9, point: '2.7.7', note: ' удалено наращивание   числительного ' },
    { ids: [34, 105], startSeconds: 20, point: '6.3.1', note: 'добавлен тег протяжной речи' },
    { ids: [3], startSeconds: 2, point: null, note: 'изменена буква е на ё' },
    { ids: [], startSeconds: 65, point: '4.3', note: 'удалён сегмент' }
  ]);
  assert.equal(comment, [
    'ID 3 — изменена буква е на ё.',
    'ID 12 — п. 2.7.7: удалено наращивание числительного.',
    'ID 34, 78, 105 — п. 6.3.1: добавлен тег протяжной речи.',
    'сегмент на 01:05 — п. 4.3: удалён сегмент.'
  ].join('\n'));
});

test('the link opens "Разбор проверки L2" with the WER answer, the task, the comment and the e-mail filled in', () => {
  const url = new URL(appealFormUrl({ taskId: 'task-1', comment: 'ID 1 — п. 2.9: е → ё.\nID 2 — …', email: 'me@example.com' }));
  assert.equal(url.origin + url.pathname, 'https://docs.google.com/forms/d/e/1FAIpQLSc5jKE5FqHt7xpUa2majhTsaFuyOTOOyZsGPZoQ489I-aWu8A/viewform');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    usp: 'pp_url', 'entry.429012551': 'Да', 'entry.276418039': 'task-1',
    'entry.499255013': 'ID 1 — п. 2.9: е → ё.\nID 2 — …', 'entry.211820237': 'me@example.com'
  });
});

const GUIDE = [
  '# **Руководство по транскрипции разговоров с двумя участниками** ', 'Вступление.', '# **Содержание**', '[1. Введение](#x)',
  '# **2. Точность слов**', 'Общие слова.', '### **2.7 Нормализация**', '#### 2.7.7 Единицы измерения', '',
  'Используйте **цифровую** запись и `символ`.', '', '| **Аудио** | ✅ **Транскрипция** |', '| --- | --- |', '| пять процентов | 5 % |',
  '### **2.9 Обязательное употребление буквы “ё” и исключения**', 'Пишите «ё».', '### **2.1 Обязательные исправления:**', 'Исправляйте.'
].join('\n');

test('guide points are the numbered headings of Babel’s markdown, with their own text as plain words', () => {
  const points = parseGuidePoints(GUIDE);
  assert.deepEqual(points.map(point => [point.id, point.title]), [
    ['2', 'Точность слов'], ['2.7', 'Нормализация'], ['2.7.7', 'Единицы измерения'],
    ['2.9', 'Обязательное употребление буквы “ё” и исключения'], ['2.1', 'Обязательные исправления']
  ]);
  assert.equal(points[2].text, 'Используйте цифровую запись и символ.\nАудио | ✅ Транскрипция\nпять процентов | 5 %');
  assert.equal(points[1].text, '', 'a point’s text stops at its first sub-point');
});

function trpc(results) {
  const calls = [];
  const fetchFn = async url => {
    const path = url.split('/api/trpc/')[1].split('?')[0];
    calls.push([path, JSON.parse(new URL(url, 'https://x').searchParams.get('input'))[0].json]);
    const result = results[path];
    return { ok: result !== undefined, status: result === undefined ? 500 : 200, json: async () => [{ result: { data: { json: result } } }] };
  };
  return { fetchFn, calls };
}
const guideEntry = { documentId: 'guide', name: 'Гайд проекта по транскрипции - RU Transcription Style Guide', label: null, kind: 'markdown', latest: { version: 3 } };

test('the style guide is the one markdown Library document Babel names so; none is a project without a guide, two are refused', async () => {
  const other = { documentId: 'numbers', name: 'Числительные', label: 'Руководство по оформлению числительных', kind: 'markdown', latest: { version: 2 } };
  const file = { ...guideEntry, documentId: 'pdf', kind: 'file' };
  const { fetchFn, calls } = trpc({ 'project.listProjectDocuments': [other, file, guideEntry], 'project.getProjectDocument': { body: { kind: 'markdown', content: GUIDE } } });
  const ref = await findGuideDocument(fetchFn, 'project-1');
  assert.deepEqual(ref, { documentId: 'guide', version: 3, name: guideEntry.name });
  const guide = await readGuideDocument(fetchFn, 'project-1', ref);
  assert.equal(guide.points.length, 5);
  assert.deepEqual(calls, [['project.listProjectDocuments', { projectId: 'project-1' }], ['project.getProjectDocument', { projectId: 'project-1', documentId: 'guide' }]]);

  assert.equal(await findGuideDocument(trpc({ 'project.listProjectDocuments': [other] }).fetchFn, 'p'), null);
  const labelled = { ...other, documentId: 'second', label: 'Style guide' };
  await assert.rejects(findGuideDocument(trpc({ 'project.listProjectDocuments': [guideEntry, labelled] }).fetchFn, 'p'), /2 Library documents/);
  await assert.rejects(findGuideDocument(trpc({}).fetchFn, 'p'), /answered 500/);
  await assert.rejects(readGuideDocument(trpc({ 'project.getProjectDocument': { body: { kind: 'markdown', content: 'no headings' } } }).fetchFn, 'p', ref), /no numbered headings/);
});

const request = {
  install: 'install-12345678', points: [{ id: '2.7.7', title: 'Единицы измерения' }, { id: '2.9', title: 'Буква ё' }],
  items: [{ key: 'a', kind: 'text', before: 'двадцать процентов', after: '20 %' }, { key: 'b', kind: 'text', before: 'все', after: 'всё', point: '2.9', excerpt: 'Пишите «ё».' }]
};
const answer = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('a suggested point is shown only when the guide has it; the backend’s refusals are told apart', async () => {
  const sent = [];
  const ok = await requestAppealSuggestions(async (url, init) => {
    sent.push([url, init.method, init.credentials, JSON.parse(init.body)]);
    return answer(200, { items: [{ key: 'a', point: '9.9.9', note: 'числительное записано цифрами' }, { key: 'b', point: '2.9', note: 'е заменена на ё' }], remaining: 58 })();
  }, request);
  assert.deepEqual(ok, { ok: true, remaining: 58, items: [
    { key: 'a', point: null, note: 'числительное записано цифрами' }, { key: 'b', point: '2.9', note: 'е заменена на ё' }] });
  assert.deepEqual(sent[0].slice(0, 3), ['https://reviewgen.ovh/api/helper/appeal/suggest', 'POST', 'omit']);
  assert.deepEqual(sent[0][3], request);

  assert.deepEqual(await requestAppealSuggestions(answer(429, { error: 'limit', retryAfterSeconds: 120 }), request), { ok: false, reason: 'limit', retryAfterSeconds: 120 });
  assert.deepEqual(await requestAppealSuggestions(answer(503, { error: 'unconfigured' }), request), { ok: false, reason: 'unconfigured' });
  assert.deepEqual(await requestAppealSuggestions(answer(400, { error: 'invalid' }), request), { ok: false, reason: 'invalid' });
  assert.deepEqual(await requestAppealSuggestions(answer(502, { error: 'upstream' }), request), { ok: false, reason: 'upstream' });
  assert.deepEqual(await requestAppealSuggestions(answer(200, { items: [{ key: 'a' }] }), request), { ok: false, reason: 'upstream' });
  assert.deepEqual(await requestAppealSuggestions(async () => { throw new TypeError('offline'); }, request), { ok: false, reason: 'network' });
});

test('a request stays within the endpoint’s limits by cutting text, and an excerpt goes only with a chosen point', () => {
  const body = appealSuggestBody({
    install: 'i', points: Array.from({ length: 450 }, (_, index) => ({ id: `1.${index}`, title: 'т'.repeat(200) })),
    items: Array.from({ length: 25 }, (_, index) => ({ key: `k${index}`, kind: 'text', before: 'а'.repeat(1500), after: '', detail: '', excerpt: 'лишний' }))
  });
  assert.equal(body.points.length, 400);
  assert.equal(body.points[0].title.length, 160);
  assert.equal(body.items.length, 20);
  assert.deepEqual(Object.keys(body.items[0]), ['key', 'kind', 'before', 'after']);
  assert.equal(body.items[0].before.length, 1200);
});
