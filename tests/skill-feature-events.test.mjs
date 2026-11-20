import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';

const bundle = entryPoint => importBundle({
  entryPoints: [entryPoint], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'silent'
});
const { createSkillEventBus } = await bundle('src/core/skill-events.ts');
const { createEditorHooks } = await bundle('src/core/editor-hooks.ts');
const { getBabelRowActionLabel } = await bundle('src/core/babel-editor-contract.ts');
const { registerPlaybackSpeedInput } = await bundle('src/features/playback-speed-hotkeys.ts');
const { registerPlaybackRewindInput } = await bundle('src/features/playback-rewind.ts');
const { registerRowActions, registerRowActionInput } = await bundle('src/features/row-actions-feature.ts');
const { registerLinterInput } = await bundle('src/features/custom-linter/feature.ts');
const { registerTimelineSelection } = await bundle('src/features/timeline-selection-feature.ts');
const { createEditorInput } = await bundle('src/features/editor-input.ts');

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const input = { isFeatureEnabled: () => true, isTypingInTextControl: () => false,
  situation: () => ({ contexts: ['session', 'task', 'page'], typing: false }) };

/** A listening guide (the bus reports `listening` only while someone subscribes). */
function recorder() {
  const bus = createSkillEventBus();
  const seen = [];
  bus.subscribe((name, data) => seen.push([name, data]));
  return { bus, seen };
}

function key(overrides = {}) {
  return {
    key: '', code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, isComposing: false,
    defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {},
    stopImmediatePropagation() {}, ...overrides
  };
}

/** Installs browser globals for one test and restores the previous values afterwards. */
function installGlobals(t, values) {
  const saved = Object.fromEntries(Object.keys(values).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  t.after(() => {
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
}

test('the bus listens only while a guide subscribes and survives a failing listener', () => {
  const bus = createSkillEventBus();
  assert.equal(bus.listening, false);
  const seen = [];
  const errors = console.error;
  console.error = () => {};
  try {
    bus.subscribe(() => { throw new Error('guide failed'); });
    const off = bus.subscribe((name, data) => seen.push([name, data]));
    assert.equal(bus.listening, true);
    bus.emit('speaker:reset', {});
    off();
    bus.emit('speaker:switched', { speaker: 'Speaker 1' });
  } finally {
    console.error = errors;
  }
  assert.deepEqual(seen, [['speaker:reset', {}]]);
});

test('playback speed reports a change, a speed limit, and a key left to a text field', async () => {
  const { bus, seen } = recorder();
  const results = [{ ok: true, changed: true, nextSpeed: 0.9 }, { ok: true, changed: false, nextSpeed: 0.5 }, { ok: false }];
  let calls = 0;
  let typing = false;
  const hooks = createEditorHooks();
  registerPlaybackSpeedInput({ skillEvents: bus, adjustPlaybackSpeed: async () => { calls++; return results.shift(); } }, hooks,
    { ...input, isTypingInTextControl: () => typing });
  for (let index = 0; index < 3; index += 1) hooks.dispatch('keydown', key({ code: 'Digit2', shiftKey: true }));
  await flush();
  assert.deepEqual(seen, [
    ['playback:speed-changed', { direction: -1, speed: 0.9 }],
    ['skill:noop', { action: 'speed', reason: 'limit' }]
  ]);
  typing = true;
  const typed = key({ code: 'Digit2', shiftKey: true });
  hooks.dispatch('keydown', typed);
  assert.equal(typed.defaultPrevented, false, 'the text field keeps its key');
  assert.equal(calls, 3);
  assert.deepEqual(seen.at(-1), ['skill:noop', { action: 'speed', reason: 'in-text' }]);
});

test('rewind reports the native clock before and after the seek, or that it was at the start', async () => {
  const { bus, seen } = recorder();
  const seeks = [];
  const hooks = createEditorHooks();
  registerPlaybackRewindInput({ skillEvents: bus, seekPlayback(delta) {
    assert.equal(delta, -1);
    const seek = Promise.withResolvers();
    seeks.push(seek);
    return seek.promise;
  } }, hooks, input);
  for (let index = 0; index < 3; index += 1) hooks.dispatch('keydown', key({ code: 'KeyX', altKey: true }));
  await flush();
  assert.deepEqual(seen, [], 'nothing before the native seek answers');
  seeks[0].resolve({ ok: false, from: null, to: null });
  seeks[1].resolve({ ok: true, from: 5.25, to: 4.25 });
  seeks[2].resolve({ ok: true, from: 0.02, to: 0 });
  await flush();
  assert.deepEqual(seen, [
    ['playback:rewound', { from: 5.25, to: 4.25 }],
    ['skill:noop', { action: 'rewind', reason: 'at-start' }]
  ]);
});

test('rewind jumps back by the configured milliseconds', () => {
  const deltas = [];
  const hooks = createEditorHooks();
  registerPlaybackRewindInput({ config: { playbackRewindMs: 250 }, seekPlayback(delta) { deltas.push(delta); return Promise.resolve({ ok: true }); } },
    hooks, input);
  hooks.dispatch('keydown', key({ code: 'KeyX', altKey: true }));
  assert.deepEqual(deltas, [-0.25]);
});

test('segment navigation reports the rows it moved between, and the edge', () => {
  const { bus, seen } = recorder();
  const hooks = createEditorHooks();
  const rows = [{ id: 'first' }, { id: 'second' }];
  let current = rows[0];
  const helper = {
    skillEvents: bus, state: { rightShiftPressed: true }, config: {},
    getCurrentRow: () => current,
    getRowIdentity: row => row ? { annotationId: row.id } : null,
    moveFocus(offset) {
      const next = rows[rows.indexOf(current) + offset];
      if (!next) return { moved: false, edge: true };
      current = next;
      return { moved: true, edge: false };
    }
  };
  registerRowActionInput(helper, hooks, input);
  hooks.dispatch('capture', key({ key: 'ArrowRight', code: 'ArrowRight', shiftKey: true }));
  hooks.dispatch('capture', key({ key: 'ArrowRight', code: 'ArrowRight', shiftKey: true }));
  assert.deepEqual(seen, [
    ['row:navigated', { direction: 'next', fromId: 'first', toId: 'second' }],
    ['skill:noop', { action: 'row-nav', reason: 'edge' }]
  ]);
});

/** One row action surface: `merge` answers the bridge request; the DOM menu is the fallback. */
function mergeHarness(t, { bus, merge, snapshot }) {
  class FakeElement {
    getAttribute() { return null; }
  }
  installGlobals(t, { HTMLElement: FakeElement, window: { setTimeout: () => 0 } });
  const label = getBabelRowActionLabel('mergeNext');
  const menuItem = Object.assign(new FakeElement(), { label });
  installGlobals(t, { document: { querySelectorAll: () => [], body: { querySelectorAll: () => [menuItem] } } });
  const row = Object.assign(new FakeElement(), { id: 'a', isConnected: true, querySelector: () => new FakeElement() });
  const calls = { native: 0, clicked: [] };
  const helper = {
    skillEvents: bus, state: { sessionLifecycleRevision: 1 }, config: { actionTriggerSelector: 'button' },
    refreshEditorSnapshot: async () => snapshot,
    getEditorSnapshot: () => snapshot,
    getCurrentRow: () => row,
    // Only this row is mounted, so no DOM-adjacent restore runs.
    getTranscriptRows: () => [row],
    getRowIdentity: item => ({ annotationId: item.id }),
    getRowTextValue: () => 'A',
    joinSegmentText: (left, right) => `${left} ${right}`,
    setCurrentRow() {},
    waitFor: async predicate => predicate(),
    isVisible: () => true,
    normalizeText: node => node.label ?? '',
    dispatchClick: node => calls.clicked.push(node),
    mergeSegmentWithNativeAction: async () => { calls.native++; return merge; }
  };
  registerRowActions(helper, { time: { getRowTimeRange: () => null, getRowSpeakerKeySafe: () => '' } });
  return { helper, calls, menuItem };
}

const SNAPSHOT = { rows: [
  { annotationId: 'a', processedRecordingId: 'lane-1', text: 'A', startSeconds: 1, endSeconds: 2 },
  { annotationId: 'x', processedRecordingId: 'lane-2', text: 'X', startSeconds: 1.5, endSeconds: 2.5 },
  { annotationId: 'b', processedRecordingId: 'lane-1', text: 'B', startSeconds: 3, endSeconds: 4 }
] };

test('a bridge merge reports the pair MAIN merged, as it was before', async t => {
  const { bus, seen } = recorder();
  const rowsBefore = [{ id: 'a', text: 'A', start: 1, end: 2 }, { id: 'b', text: 'B', start: 3, end: 4 }];
  const h = mergeHarness(t, { bus, snapshot: SNAPSHOT, merge: { ok: true, rowsBefore } });
  assert.equal(await h.helper.runRowAction('mergeNext'), true);
  assert.deepEqual(seen, [['row:merged', { direction: 'next', change: { before: rowsBefore, created: [] } }]]);
});

test('the menu fallback reports the same-lane pair from the snapshot read before merging', async t => {
  const { bus, seen } = recorder();
  const h = mergeHarness(t, { bus, snapshot: SNAPSHOT, merge: { ok: false, reason: 'bridge-unavailable', commandInvoked: false } });
  assert.equal(await h.helper.runRowAction('mergeNext'), true);
  assert.ok(h.calls.clicked.includes(h.menuItem), 'Babel\'s own menu item merged');
  assert.deepEqual(seen, [['row:merged', { direction: 'next', change: { before: [
    { id: 'a', text: 'A', start: 1, end: 2 },
    { id: 'b', text: 'B', start: 3, end: 4 }
  ], created: [] } }]], 'the other lane\'s row between them is not the neighbour');
});

test('the menu fallback without snapshot facts merges but reports nothing', async t => {
  const { bus, seen } = recorder();
  const h = mergeHarness(t, { bus, snapshot: null, merge: { ok: false, reason: 'bridge-unavailable', commandInvoked: false } });
  assert.equal(await h.helper.runRowAction('mergeNext'), true);
  assert.ok(h.calls.clicked.includes(h.menuItem));
  assert.deepEqual(seen, []);
});

test('a merge without a neighbour says why; without a guide nothing is gathered', async t => {
  const { bus, seen } = recorder();
  const h = mergeHarness(t, { bus, snapshot: SNAPSHOT, merge: { ok: false, reason: 'merge-disabled' } });
  assert.equal(await h.helper.runRowAction('mergeNext'), false);
  assert.deepEqual(seen, [['skill:noop', { action: 'merge', reason: 'no-neighbour' }]]);

  let snapshotReads = 0;
  const quiet = mergeHarness(t, { bus: createSkillEventBus(), snapshot: SNAPSHOT, merge: { ok: true } });
  quiet.helper.getEditorSnapshot = () => { snapshotReads++; return SNAPSHOT; };
  assert.equal(await quiet.helper.runRowAction('mergeNext'), true);
  assert.equal(snapshotReads, 0);
  assert.equal(quiet.calls.native, 1);
});

test('lint auto-fix reports the fixed rows\' text before the fix, or that nothing needed fixing', async () => {
  const { bus, seen } = recorder();
  const hooks = createEditorHooks();
  const recorded = [];
  const answers = [
    { ok: true, fixed: false, reason: 'no-changes' },
    { ok: true, fixed: true, rowsBefore: [{ id: 'a', text: 'teh cat' }] },
    { ok: true, fixedCount: 2, totalCount: 3, rowsBefore: [{ id: 'a', text: 'teh' }, { id: 'b', text: 'adn' }] },
    { ok: true, fixedCount: 0, totalCount: 3, rowsBefore: [] }
  ];
  registerLinterInput({ skillEvents: bus, requestAutoFix: async () => answers.shift(),
    analytics: { record: (name, data) => recorded.push(data) } }, hooks, input);
  hooks.dispatch('keydown', key({ code: 'KeyF', altKey: true }));
  hooks.dispatch('keydown', key({ code: 'KeyF', altKey: true }));
  hooks.dispatch('keydown', key({ code: 'KeyF', altKey: true, shiftKey: true }));
  hooks.dispatch('keydown', key({ code: 'KeyF', altKey: true, shiftKey: true }));
  await flush();
  assert.deepEqual(seen, [
    ['skill:noop', { action: 'lint', reason: 'nothing-to-fix' }],
    ['lint:fixed', { scope: 'current', change: { before: [{ id: 'a', text: 'teh cat' }], created: [] } }],
    ['lint:fixed', { scope: 'all', change: { before: [{ id: 'a', text: 'teh' }, { id: 'b', text: 'adn' }], created: [] } }],
    ['skill:noop', { action: 'lint', reason: 'nothing-to-fix' }]
  ]);
  assert.ok(recorded.every(data => !('rowsBefore' in data)), 'row text stays out of analytics');
});

test('trim reports each moved row\'s range before its first move, or that nothing moved', async () => {
  const { bus, seen } = recorder();
  const helper = { state: {}, config: {}, runtime: { isSessionInteractive: () => true }, skillEvents: bus };
  registerTimelineSelection(helper, { site: { isFeatureEnabled: () => true }, loop: {}, split: {} });
  const runs = [
    async options => {
      // Two edges of one row, then another row: each result names its row as it was right before.
      options.onBoundaryMoved({ ok: true, rowsBefore: [{ id: 'a', text: 'A', start: 1, end: 5 }] });
      options.onBoundaryMoved({ ok: true, rowsBefore: [{ id: 'a', text: 'A', start: 1, end: 4.5 }] });
      options.onBoundaryMoved({ ok: true, rowsBefore: [{ id: 'b', text: 'B', start: 6, end: 9 }] });
      return { ok: true, changedCount: 2 };
    },
    async () => ({ ok: true, changedCount: 0 })
  ];
  helper.trimAllSegmentsToAudio = options => runs.shift()(options);
  helper.handleCutPreviewKeydown(key({ code: 'KeyR', altKey: true, shiftKey: true }));
  helper.handleCutPreviewKeydown(key({ code: 'KeyR', altKey: true, shiftKey: true }));
  await flush();
  assert.deepEqual(seen, [
    ['timeline:trimmed', { scope: 'all', change: { before: [
      { id: 'a', start: 1, end: 5 }, { id: 'b', start: 6, end: 9 }
    ], created: [] } }],
    ['skill:noop', { action: 'trim', reason: 'unchanged' }]
  ]);
});

test('trim without a guide runs exactly as before', async () => {
  const helper = { state: {}, config: {}, runtime: { isSessionInteractive: () => true }, skillEvents: createSkillEventBus() };
  registerTimelineSelection(helper, { site: { isFeatureEnabled: () => true }, loop: {}, split: {} });
  const received = [];
  helper.trimCurrentSegmentToAudio = (...args) => { received.push(args); return Promise.resolve({ ok: true, changed: true }); };
  helper.handleCutPreviewKeydown(key({ code: 'KeyR', altKey: true }));
  await flush();
  assert.deepEqual(received, [[]]);
});

test('Ctrl+Z reaching Helper\'s editor input is not a skill event', t => {
  // The other editor hooks ask whether a text control owns the key; nothing is focused here.
  class Fake {}
  installGlobals(t, { Element: Fake, HTMLElement: Fake, HTMLInputElement: Fake, HTMLTextAreaElement: Fake,
    document: { activeElement: null } });
  const { bus, seen } = recorder();
  const editorInput = createEditorInput({
    skillEvents: bus, state: {}, config: {}, runtime: { isSessionInteractive: () => true }, isFeatureEnabled: () => false
  });
  editorInput.hooks.dispatch('keydown', key({ key: 'z', code: 'KeyZ', ctrlKey: true }));
  assert.deepEqual(seen, []);
});
