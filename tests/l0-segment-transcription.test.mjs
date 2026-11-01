import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function loadEntry(entryPoint) {
  const result = await build({
    entryPoints: [entryPoint],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    logLevel: 'silent'
  });
  const source = Buffer.from(result.outputFiles[0].contents).toString('base64');
  return import(`data:text/javascript;base64,${source}`);
}

const service = await loadEntry('src/features/segment-transcription/request.ts');

function createOptions(overrides = {}) {
  const row = { empty: true };
  const writes = [];
  return {
    row,
    writes,
    options: {
      taskId: 'canonical-task',
      rowIdentity: { annotationId: 'row-1' },
      rowId: 'row-1',
      speakerKey: 'recording-a',
      startSeconds: 2,
      endSeconds: 4,
      index: 3,
      request: async (request) =>
        request.operation === 'ping'
          ? { ok: true, capabilities: { transcribeSegmentL0: true } }
          : { ok: true, result: { text: 'привет, мир.' } },
      getCurrentTaskId: () => 'canonical-task',
      resolveCurrentRow: () => row,
      readRowRange: () => ({ startSeconds: 2, endSeconds: 4 }),
      isRowEmpty: (current) => current.empty,
      writeRowText: (current, text) => {
        writes.push({ current, text });
        return true;
      },
      ...overrides
    }
  };
}

test('free L0 segment transcription sends the canonical row request and writes once', async () => {
  const requests = [];
  const setup = createOptions({
    request: async (value) => {
      requests.push(value);
      return value.operation === 'ping'
        ? { ok: true, capabilities: { transcribeSegmentL0: true } }
        : { ok: true, provider: 'local-l0', result: { text: 'привет, мир.' } };
    }
  });
  const result = await service.transcribeEmptySegmentWithL0(setup.options);

  assert.deepEqual(requests, [
    { operation: 'ping' },
    {
      operation: 'transcribeSegmentL0',
      taskId: 'canonical-task',
      row: {
        rowId: 'row-1',
        speakerKey: 'recording-a',
        startSeconds: 2,
        endSeconds: 4,
        text: '',
        index: 3
      }
    }
  ]);
  assert.deepEqual(result, { ok: true, changed: true, textLength: 12 });
  assert.deepEqual(setup.writes, [{ current: setup.row, text: 'Привет, мир.' }]);
});

test('task, row, boundaries, and emptiness are revalidated after waiting for L0', async () => {
  for (const scenario of ['task', 'row', 'range', 'nonempty']) {
    let finish;
    const response = new Promise((resolve) => { finish = resolve; });
    const setup = createOptions({
      request: (request) =>
        request.operation === 'ping'
          ? Promise.resolve({ ok: true, capabilities: { transcribeSegmentL0: true } })
          : response
    });
    const pending = service.transcribeEmptySegmentWithL0(setup.options);
    if (scenario === 'task') setup.options.getCurrentTaskId = () => 'another-task';
    if (scenario === 'row') setup.options.resolveCurrentRow = () => null;
    // The same annotation, resized while its old interval was transcribed.
    if (scenario === 'range') setup.options.readRowRange = () => ({ startSeconds: 2, endSeconds: 8 });
    if (scenario === 'nonempty') setup.row.empty = false;
    finish({ ok: true, result: { text: 'late text.' } });
    const result = await pending;
    assert.equal(result.ok, false, scenario);
    assert.equal(setup.writes.length, 0, scenario);
  }
});

test('false L0 capability stops after ping and forbids legacy fallback', async () => {
  const requests = [];
  const setup = createOptions({
    request: async (request) => {
      requests.push(request);
      return { ok: true, capabilities: { transcribeSegmentL0: false } };
    }
  });

  const result = await service.transcribeEmptySegmentWithL0(setup.options);

  assert.deepEqual(requests, [{ operation: 'ping' }]);
  assert.deepEqual(result, {
    ok: false,
    reason: 'l0-provider-unavailable',
    fallbackAllowed: false,
    broker: { ok: true, capabilities: { transcribeSegmentL0: false } }
  });
  assert.equal(setup.writes.length, 0);
});


test('a superseded segment transcription neither updates, fails, nor dismisses the newer one’s progress', async () => {
  const stubs = {
    'segment-transcription/request': 'export const transcribeEmptySegmentWithL0 = o => globalThis.__segmentTranscribe(o);',
    'gold-drafting-ai-broker': 'export const requestGoldDraftingAiBroker = (r, o) => o.onEvent(r);',
    'l0-timing-listener': 'export const getCurrentL0TimingIndex = () => null;',
    'l0-timing-identity': 'export const buildCurrentL0TimingTaskId = () => "task"; export const resolveL0TimingTrack = () => null; export const getPreferredL0TimingLaneKey = a => a.stableId;'
  };
  const result = await build({
    entryPoints: ['src/features/segment-transcription.ts'], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent',
    plugins: [{ name: 'stubs', setup(b) {
      b.onResolve({ filter: new RegExp(Object.keys(stubs).join('|')) }, args => ({ path: Object.keys(stubs).find(key => args.path.endsWith(key)), namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
    } }]
  });
  const { registerSegmentTranscription } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
  const runs = [];
  globalThis.__segmentTranscribe = options => new Promise(resolve => runs.push({ options, resolve }));
  const progress = [];
  let target = { row: 'row-a' };
  const helper = {
    state: {},
    getRowEditor: () => ({ readOnly: false }),
    getRowTextValue: () => '',
    getRowIdentity: row => ({ annotationId: row }),
    getTranscriptRows: () => ['row-a', 'row-b']
  };
  registerSegmentTranscription(helper, {
    site: { findCurrentSegmentTarget: () => target, getRowTimeRange: () => ({ startSeconds: 1, endSeconds: 2 }) },
    segmentation: { getL0TimingLaneAliases: () => ({ stableId: 'lane' }) },
    progress: {
      updateL0SegmentTranscriptionProgress: (event, range) => progress.push(['event', event]),
      updateLongTaskProgress: detail => progress.push(['done', detail.detail]),
      showL0SegmentTranscriptionFailure: failure => progress.push(['failure', failure.reason]),
      dismissLongTaskProgress: () => progress.push(['dismiss'])
    }
  });
  try {
    const first = helper.transcribeCurrentSegmentWithL0();
    target = { row: 'row-b' };
    const second = helper.transcribeCurrentSegmentWithL0();
    progress.length = 0;
    runs[0].options.request({ event: 'backend-waiting' });
    runs[0].resolve({ ok: false, reason: 'row-changed' });
    await first;
    assert.deepEqual(progress, []);
    runs[1].options.request({ event: 'calling-backend' });
    runs[1].resolve({ ok: true });
    await second;
    assert.deepEqual(progress, [['event', { event: 'calling-backend' }], ['done', 'Done'], ['dismiss']]);
  } finally {
    delete globalThis.__segmentTranscribe;
  }
});
