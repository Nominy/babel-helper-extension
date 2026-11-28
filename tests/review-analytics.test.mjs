import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/core/review-analytics.ts'], bundle: true, format: 'esm', write: false });
const { feedbackRows, feedbackMetrics, feedbackTrend, loadAttribution, reviewerLabel, reviewerPerformance } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [l1, form, reviewId, worker, otherWorker, fieldId] = [1, 2, 3, 4, 5, 8].map(uuid);
const row = { actionId: l1, formId: form, submitted: 0, received: 3_600_000, ratings: new Map(), notes: [] };
const submittedForm = { reviewActionId: l1, formStepResponseId: form, workerId: worker, status: 'completed' };
const action = { id: reviewId, level: 2, workerId: worker, createdAt: '2026-11-25T00:00:00Z' };

function mockAttribution(t) {
  const fixture = { detail: submittedForm, history: [action], requested: [] };
  t.mock.method(globalThis, 'fetch', async href => {
    const procedures = new URL(href, 'https://dashboard.babel.audio').pathname.split('/').at(-1).split(',');
    fixture.requested.push(...procedures);
    return Response.json(procedures.map(procedure => {
      if (procedure === 'transcriptionFeedbackForm.getFeedbackReceived') return { result: { data: { json: fixture.detail } } };
      assert.equal(procedure, 'transcriptions.getReviewActionsForChunk');
      return { result: { data: { json: fixture.history } } };
    }));
  });
  return fixture;
}

test('contract C-REVIEW-ANALYTICS-1: attribution checks the form and author even when the matching L2 action is ambiguous', async t => {
  const fixture = mockAttribution(t);
  const read = async () => (await loadAttribution([row], new AbortController().signal)).get(form);
  fixture.detail = { ...submittedForm, formStepResponseId: uuid(9) };
  assert.equal((await read()).author, '');
  fixture.detail = { ...submittedForm, workerId: otherWorker };
  assert.equal((await read()).author, '');
  fixture.detail = { ...submittedForm, status: 'draft' };
  assert.equal((await read()).author, '');
  fixture.detail = submittedForm;
  fixture.history.push({ ...action, id: uuid(9) });
  const ambiguous = await read();
  assert.ok(ambiguous.author);
  assert.deepEqual(ambiguous.history.map(entry => entry.reviewer), [ambiguous.author, ambiguous.author]);
});

test('contract C-REVIEW-ANALYTICS-1: stable reviewer aliases do not disclose nicknames or worker IDs', async t => {
  const fixture = mockAttribution(t);
  fixture.detail = { ...submittedForm, discourseUsername: 'private-detail-name' };
  fixture.history = [
    { ...action, discourseUsername: 'private-history-name' },
    { ...action, id: uuid(9), workerId: otherWorker, discourseUsername: 'private-history-name' },
    { ...action, id: uuid(10), workerId: null },
    { ...action, id: uuid(11), level: 3, workerId: uuid(12) },
  ];
  const signal = new AbortController().signal;
  const attribution = (await loadAttribution([row], signal)).get(form);
  const [first, second, unknown] = attribution.history;
  assert.equal(attribution.history.length, 3);
  const label = reviewerLabel(attribution.author);
  assert.match(label, /^[A-Z][a-z]+ [A-Z][a-z]+$/);
  assert.equal(first.reviewer, attribution.author);
  assert.notEqual(second.reviewer, first.reviewer);
  assert.equal(unknown.reviewer, '');
  assert.equal(reviewerLabel(first.reviewer), label);
  const secondLabel = reviewerLabel(second.reviewer);
  assert.notEqual(secondLabel, label);
  assert.equal(reviewerLabel(unknown.reviewer), 'Unattributed');
  const output = JSON.stringify(attribution);
  for (const privateValue of ['private-detail-name', 'private-history-name', worker, otherWorker]) {
    assert.ok(!output.includes(privateValue));
  }
  const next = { ...row, actionId: uuid(13), formId: uuid(14) };
  fixture.detail = { ...submittedForm, reviewActionId: next.actionId, formStepResponseId: next.formId, workerId: otherWorker };
  fixture.history = [{ ...action, id: uuid(15), workerId: otherWorker, discourseUsername: 'renamed' }];
  const later = (await loadAttribution([next], signal)).get(next.formId);
  assert.equal(later.author, second.reviewer);
  assert.equal(reviewerLabel(later.author), secondLabel);
  assert.deepEqual(fixture.requested, [
    'transcriptionFeedbackForm.getFeedbackReceived', 'transcriptions.getReviewActionsForChunk',
    'transcriptionFeedbackForm.getFeedbackReceived', 'transcriptions.getReviewActionsForChunk',
  ]);
});

test('score averages exclude missing values and invalid turnaround without treating comments as scores', () => {
  const notes = uuid(9);
  const scores = [{ id: fieldId, label: 'Accuracy', values: new Map([['1', 1], ['3', 3]]) }];
  const fields = new Map([[notes, { label: 'Comment' }]]);
  const at = hours => new Date(hours * 3_600_000).toISOString();
  const base = { peerReviewActionId: l1, submissionDate: at(3) };
  const rows = feedbackRows([
    { ...base, formStepResponseId: form, feedbackDate: at(4), inputResponses: [{ formInputId: fieldId, value: '1' }] },
    { ...base, formStepResponseId: uuid(10), feedbackDate: at(6), inputResponses: [{ formInputId: fieldId, value: '3' }] },
    { ...base, formStepResponseId: uuid(11), feedbackDate: at(2), inputResponses: [{ formInputId: fieldId, value: '' }, { formInputId: notes, value: '3' }] },
  ], fields, scores);
  assert.deepEqual(feedbackMetrics(rows, 'turnaround'), { average: 2, median: 2, count: 2 });
  assert.deepEqual(feedbackMetrics(rows, fieldId), { average: 2, median: null, count: 2 });
  assert.deepEqual(rows.at(-1).notes, [{ label: 'Comment', value: '3' }]);
});

test('per-reviewer overall scores weight each feedback record equally, and omit unattributed scores', () => {
  const stamp = 3_600_000, secondField = uuid(12);
  const rows = [
    { ...row, received: stamp, ratings: new Map([[fieldId, 1], [secondField, 1]]) },
    { ...row, formId: uuid(20), received: 3 * stamp, ratings: new Map([[fieldId, 3]]) },
    { ...row, formId: uuid(21), received: 3 * stamp, ratings: new Map([[fieldId, 3]]) },
    { ...row, formId: uuid(22), received: 2 * stamp, ratings: new Map([[fieldId, 1]]) },
  ];
  const authors = new Map([[form, { author: 'alias-1' }], [uuid(20), { author: 'alias-1' }], [uuid(21), { author: 'alias-2' }]]);
  const result = reviewerPerformance(rows, authors, 'overall');
  assert.deepEqual(result.map(({ reviewer, average, count }) => [reviewer, average, count]), [['alias-1', 2, 2], ['alias-2', 3, 1]]);
  assert.deepEqual(reviewerPerformance(rows, authors, secondField).map(({ average, count }) => [average, count]), [[1, 1], [null, 0]]);
  const buckets = feedbackTrend(rows, 'overall', stamp, 6 * stamp, stamp);
  assert.deepEqual(buckets.map(({ average, count }) => [average, count]), [[1, 1], [1, 1], [3, 2], [null, 0], [null, 0]]);
});
