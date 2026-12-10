import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { nativeCapture } from './fixtures/native-render-capture.mjs';
import { nativeFactoryOptions, nativeCjkModuleId, nativeFactoryExports } from './fixtures/native-factory-source.mjs';
import { nativeCommandScope } from './fixtures/native-compiled-scopes.mjs';

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'babel-native-merge-'));
await build({ entryPoints: {
    'native-merge-policy': fileURLToPath(new URL('../src/content/native-merge-policy.ts', import.meta.url)),
    'native-merge-helper-copy': fileURLToPath(new URL('../src/content/native-merge-policy.ts', import.meta.url)),
    'native-annotation-transaction': fileURLToPath(new URL('../src/content/native-annotation-transaction.ts', import.meta.url))
  },
  outdir: directory, outExtension: { '.js': '.mjs' }, bundle: true, format: 'esm', platform: 'browser', target: 'es2022' });
const policy = await import(pathToFileURL(path.join(directory, 'native-merge-policy.mjs')).href);
const transaction = await import(pathToFileURL(path.join(directory, 'native-annotation-transaction.mjs')).href);
const independent = await import(pathToFileURL(path.join(directory, 'native-merge-helper-copy.mjs')).href);
await fs.rm(directory, { recursive: true, force: true });

function fixture() {
  const turn = (id, lane, start, end, content) => ({ id, type: 'transcription',
    processedRecordingId: lane, startTimeInSeconds: start, endTimeInSeconds: end, content });
  const annotations = [turn('previous', 'a', 0.682875, 58.063125, 'Earlier [laugh]'),
    turn('other', 'b', 59.529341, 110.976875, 'Other speaker'),
    turn('segment05', 'a', 64.962875, 65.317, 'Now'),
    turn('next', 'a', 73.046, 73.565875, 'Later')];
  const binding = { reviewActionId: 'task', annotations, pendingTextById: {},
    panel: { mode: 'transcription' }, transcript: {}, readOnly: false };
  const undo = [], redo = [];
  let regionWrites = 0;
  const capability = {
    writeAnnotations(update) { binding.annotations = update(binding.annotations); regionWrites++; },
    execute(command) { command.do(); undo.push(command); }
  };
  return { binding, capability, undo, redo, annotations, get regionWrites() { return regionWrites; } };
}

for (const direction of ['above', 'below']) {
  test(`live-shaped same-lane ${direction} merge uses one undo and native region writer`, () => {
    const f = fixture();
    const pair = policy.readSameLaneMerge(f.binding, 'segment05', direction);
    assert.ok(pair.gap > 2);
    policy.executeSameLaneMerge(f.binding, pair, f.capability);
    assert.equal(f.undo.length, 1);
    assert.equal(f.regionWrites, 1);
    assert.equal(f.binding.annotations.length, 3);
    assert.equal(f.binding.annotations.find(turn => turn.id === 'other'), f.annotations[1]);
    const merged = f.binding.annotations.find(turn => turn.id === 'segment05');
    assert.equal(merged.content, direction === 'above' ? 'Earlier [laugh] Now' : 'Now Later');
    assert.equal(merged.startTimeInSeconds, direction === 'above' ? 0.682875 : 64.962875);
    assert.equal(merged.endTimeInSeconds, direction === 'above' ? 65.317 : 73.565875);
    f.undo[0].undo();
    assert.deepEqual(f.binding.annotations, f.annotations);
    assert.equal(f.regionWrites, 2);
    f.undo[0].do();
    assert.equal(f.binding.annotations.find(turn => turn.id === 'segment05'), merged);
  });
}

const nativeMergeCapture = nativeFactoryOptions.skip ? undefined : nativeCapture();
const nativeDirectionalMerge = nativeFactoryOptions.skip ? undefined : nativeMergeCapture.one(node => ts.isArrowFunction(node) && node.parameters.length === 2 &&
  nativeMergeCapture.hasMembers(node, 'min', 'max') && nativeMergeCapture.hasProperties(node, 'do', 'undo'));
// The join is inlined into the merge (2026-12-08) and reads Babel's CJK ranges through the
// editor's import of their own factory. Run the whole native merge on one pair of rows.
const nativeCjkImport = nativeFactoryOptions.skip ? undefined : nativeMergeCapture.one(node => ts.isVariableDeclaration(node) && node.initializer &&
  ts.isCallExpression(node.initializer) && node.initializer.arguments.length === 1 &&
  ts.isNumericLiteral(node.initializer.arguments[0]) && Number(node.initializer.arguments[0].text) === nativeCjkModuleId);
const mergeCalls = nativeFactoryOptions.skip ? undefined : nativeMergeCapture.nodes(node => ts.isCallExpression(node), nativeDirectionalMerge);
const mergeAnnotations = nativeFactoryOptions.skip ? undefined : mergeCalls.find(call => ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'find').expression.expression;
const mergeNeighbor = nativeFactoryOptions.skip ? undefined : mergeCalls.find(call => ts.isIdentifier(call.expression) && call.arguments.length === 3 &&
  ts.isIdentifier(call.arguments[0]) && call.arguments[0].text === mergeAnnotations.text).expression;
const mergeExecute = nativeFactoryOptions.skip ? undefined : mergeCalls.find(call => call.arguments.length === 1 && ts.isObjectLiteralExpression(call.arguments[0]) &&
  nativeMergeCapture.hasProperties(call.arguments[0], 'do', 'undo'));
const mergeWrite = nativeFactoryOptions.skip ? undefined : nativeMergeCapture.property(mergeExecute.arguments[0], 'do').body.statements[0].expression.expression;
const mergeRows = [];
let mergeWritten = null;
const nativeMerge = nativeFactoryOptions.skip ? undefined : nativeMergeCapture.evaluate(nativeDirectionalMerge, nativeMergeCapture.bindings([
  [nativeCjkImport.name, nativeFactoryExports(nativeCjkModuleId)],
  [mergeAnnotations, mergeRows],
  [mergeNeighbor, rows => rows.find(row => row.id === 'neighbor')],
  [mergeExecute.expression, command => command.do()],
  [mergeWrite, update => { mergeWritten = update(mergeRows); }]
]));
function nativeJoin(left, right) {
  mergeRows.splice(0, mergeRows.length,
    { id: 'neighbor', processedRecordingId: 'a', startTimeInSeconds: 0, endTimeInSeconds: 1, content: left },
    { id: 'turn', processedRecordingId: 'a', startTimeInSeconds: 2, endTimeInSeconds: 3, content: right });
  nativeMerge('turn', 'above');
  return mergeWritten.find(row => row.id === 'turn').content;
}
for (const direction of ['above', 'below']) {
  for (const [left, right, expected] of [
    ['你', '好', '你好'], ['𠀀', '界', '𠀀界'], ['foo', '你', 'foo 你'], ['你', 'foo', '你 foo'],
    ['  first  ', '  second  ', 'first second'], ['你。', '好', '你。好'],
    ['[laugh]', '你', '[laugh] 你'], ['<style>你</style>', '好', '<style>你</style> 好']
  ]) test(`${direction} gap merge matches current native joining at ${JSON.stringify([left, right])}`, nativeFactoryOptions, () => {
    const f = fixture();
    const pair = policy.readSameLaneMerge(f.binding, 'segment05', direction);
    (direction === 'above' ? pair.neighbor : pair.turn).content = left;
    (direction === 'above' ? pair.turn : pair.neighbor).content = right;
    assert.equal(nativeJoin(left, right), expected);
    policy.executeSameLaneMerge(f.binding, pair, f.capability);
    assert.equal(f.binding.annotations.find(annotation => annotation.id === pair.turn.id).content, expected);
    f.undo[0].undo();
    assert.equal(f.binding.annotations.find(annotation => annotation.id === pair.turn.id), pair.turn);
    assert.equal(f.binding.annotations.find(annotation => annotation.id === pair.neighbor.id), pair.neighbor);
  });
}

for (const direction of ['above', 'below']) {
  test(`${direction} merge keeps the target metadata and leaves both source rows unchanged`, () => {
    const f = fixture();
    const pair = policy.readSameLaneMerge(f.binding, 'segment05', direction);
    pair.turn.metadata = { preserved: 'target' };
    pair.neighbor.metadata = { preserved: 'neighbor' };
    const originals = f.annotations.map(row => structuredClone(row));
    policy.executeSameLaneMerge(f.binding, pair, f.capability);
    const merged = f.binding.annotations.find(row => row.id === 'segment05');
    assert.deepEqual(merged.metadata, { preserved: 'target' });
    assert.deepEqual(f.annotations, originals, 'merge must not change either source row');
    f.undo[0].undo();
    for (let index = 0; index < f.annotations.length; index++) {
      assert.equal(f.binding.annotations[index], f.annotations[index]);
    }
    f.undo[0].do();
    assert.equal(f.binding.annotations.find(row => row.id === 'segment05'), merged);
  });
}

test('true lane edges, readOnly, locks and unsupported modes remain ineligible', () => {
  const { binding } = fixture();
  assert.equal(policy.readSameLaneMerge(binding, 'previous', 'above').reason, 'merge-disabled');
  assert.equal(policy.readSameLaneMerge(binding, 'next', 'below').reason, 'merge-disabled');
  binding.transcript.lockSegments = true;
  assert.equal(policy.readSameLaneMerge(binding, 'segment05', 'above').reason, 'segments-locked');
  binding.transcript.lockSegments = false;
  binding.readOnly = true;
  assert.equal(policy.readSameLaneMerge(binding, 'segment05', 'above').reason, 'read-only');
  binding.readOnly = false;
  binding.panel.mode = 'annotation';
  assert.equal(policy.readSameLaneMerge(binding, 'segment05', 'above').reason, 'unsupported-mode');
});

test('pending native text is never overwritten by a stale merge command', () => {
  const f = fixture();
  f.binding.pendingTextById.segment05 = 'Uncommitted [noise]';
  assert.throws(() => policy.executeSameLaneMerge(f.binding,
    policy.readSameLaneMerge(f.binding, 'segment05', 'above'), f.capability), /pending-text/);
  assert.equal(f.undo.length, 0);
  assert.equal(f.regionWrites, 0);
});

test('within-two-second merges keep the original native callback', () => {
  const { binding } = fixture();
  binding.annotations[2] = { ...binding.annotations[2], startTimeInSeconds: 59 };
  const calls = [];
  binding.panel.onMergeAnnotations = (...args) => calls.push(args);
  policy.invokeNativeSameLaneMerge(binding, 'segment05', 'above');
  assert.deepEqual(calls, [['segment05', 'above']]);
});

test('a retained command refuses changed task, route or editor root before resolving capabilities', () => {
  const f = fixture();
  const originalLocation = globalThis.location;
  globalThis.location = { pathname: '/task/one', search: '' };
  let editor = {};
  const initialEditor = editor;
  f.binding.readOnly = true;
  const installed = policy.installNativeMergePolicy({ onFailure(error) { throw error; },
    readBindings: () => f.binding, findEditor: () => editor });
  f.binding.readOnly = false;
  try {
    f.binding.reviewActionId = 'replacement-task';
    assert.throws(() => installed.merge('segment05', 'above', 'task', initialEditor, '/task/one'), /stale-task/);
    f.binding.reviewActionId = 'task';
    editor = {};
    assert.throws(() => installed.merge('segment05', 'above', 'task', initialEditor, '/task/one'), /stale-task/);
    editor = initialEditor;
    globalThis.location.pathname = '/task/two';
    assert.throws(() => installed.merge('segment05', 'above', 'task', initialEditor, '/task/one'), /stale-task/);
    assert.equal(f.undo.length, 0);
  } finally {
    installed.dispose();
    globalThis.location = originalLocation;
  }
});

test('unknown native callback identity fails before any annotation or history write', () => {
  const f = fixture();
  f.binding.panel.onMergeAnnotations = () => assert.fail('must not invoke an unowned callback');
  assert.throws(() => transaction.resolveNativeAnnotationTransaction({ memoizedState: null }, f.binding));
  assert.equal(f.undo.length, 0);
});

function nativeFixture() {
  const f = fixture();
  const history = { executeAndPush: f.capability.execute, undoStack: [] };
  const state = { isSyncingAnnotationsToWaveSurferRef: { current: false } };
  const writer = update => {
    if (!state.isSyncingAnnotationsToWaveSurferRef.current && "function" == typeof update) {
      f.capability.writeAnnotations(update);
    }
  };
  // Babel's compiled command scope; its memo cache keeps the history right before `execute`.
  const { commands: { executeCustomCommand: execute }, memoCache } = nativeCommandScope(history, writer);
  const nativeMerge = (id, direction) => ({ content: direction === "above" ? 'previous current' : 'current next',
    start: Math.min(1, 2), end: Math.max(3, 4), do: () => {}, undo: () => {} });
  f.binding.panel.onMergeAnnotations = nativeMerge;
  f.binding.history = history;
  // The compiled controller: the workbench keeps it after its dependencies.
  const nativeController = mergeUp => ({ editTurn() {}, leaveTurn() {}, selectTurn() {}, seekTurn() {},
    updateTime() {}, updateText() {}, split() {}, remove() {}, toggleWarningAssertion() {}, mergeUp });
  // Babel's compiled workbench (2026-12-09): the annotation hook's cache keeps the merge after its
  // dependencies [execute, annotations, writer]; the workbench cache keeps `mergeUp` over
  // [annotationsRef, merge] and the controller after its own dependencies.
  const annotationCache = [execute, f.binding.annotations, writer, nativeMerge];
  const workbenchCache = [];
  const useController = controller => {
    f.binding.controller = controller;
    workbenchCache.splice(0, workbenchCache.length, { current: f.binding.annotations }, nativeMerge,
      controller.mergeUp, controller.split, controller);
  };
  useController(nativeController(function mergeUp(id) { nativeMerge(id, 'above'); }));
  memoCache.data.push(annotationCache, workbenchCache);
  const editor = { memoizedState: null, updateQueue: { memoCache } };
  const items = ['Above', 'Below'].map(suffix => ({ props: { disabled: true,
    onClick() { assert.fail('gap-limited native command must not be called'); },
    children: `Merge With ${suffix}` } }));
  const menuProps = { annotationId: 'segment05', canMergeAbove: false, canMergeBelow: false,
    mergeAboveHint: "This speaker's previous turn is more than 2s away",
    mergeBelowHint: "This speaker's next turn is more than 2s away",
    onMergeAbove() {}, onMergeBelow() {}, onDelete() {} };
  const menu = { memoizedProps: menuProps, child: { memoizedProps: { children: items } } };
  const eligibility = Object.fromEntries(f.binding.annotations.map(turn => [turn.id, {
    canMergeAbove: false, canMergeBelow: false,
    mergeAboveHint: "This speaker's previous turn is more than 2s away",
    mergeBelowHint: "This speaker's next turn is more than 2s away"
  }]));
  // The panel's compiled eligibility scope: `eM[20]=lockSegments, eM[21]=turns, eM[22]=records`.
  editor.child = { memoizedProps: f.binding.panel, child: menu,
    updateQueue: { memoCache: { data: [[Symbol.for('react.memo_cache_sentinel'), false, f.binding.annotations, eligibility]], index: 0 } } };
  return { ...f, editor, items, menuProps, annotationCache, workbenchCache, useController, nativeController, eligibility, nativeMerge };
}

test('owned native menu JSX enables only gap-restricted items and restores its leases', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const originalLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  const originalClicks = f.items.map(item => item.props.onClick);
  const failures = [];
  const installed = policy.installNativeMergePolicy({ onFailure: error => failures.push(error),
    readBindings: () => f.binding, findEditor: () => f.editor });
  try {
    assert.equal(f.menuProps.canMergeAbove, true);
    assert.equal(f.menuProps.canMergeBelow, true);
    assert.deepEqual(f.items.map(item => item.props.disabled), [false, false]);
    f.items[0].props.onClick();
    assert.equal(f.undo.length, 1);
    assert.equal(f.binding.annotations.find(turn => turn.id === 'segment05').content, 'Earlier [laugh] Now');
    assert.deepEqual(failures, []);
  } finally {
    installed.dispose();
    globalThis.location = originalLocation;
  }
  assert.equal(f.menuProps.canMergeAbove, false);
  assert.deepEqual(f.items.map(item => item.props.disabled), [true, true]);
  assert.deepEqual(f.items.map(item => item.props.onClick), originalClicks);
});

test('native keyboard handler uses its proven controller dependency and restores on disable', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const originalLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  let enabled = true;
  const nativeCalls = [];
  const callback = id => { nativeCalls.push({ id, direction: "above", hint: "There's no earlier turn within " }); };
  const controller = f.nativeController(callback);
  const handlers = { onMergeUp: callback };
  f.binding.transcript.handlers = handlers;
  f.binding.controller = controller;
  f.useController(controller);
  const failures = [];
  const installed = policy.installNativeMergePolicy({ isEnabled: () => enabled,
    onFailure: error => failures.push(error), readBindings: () => f.binding, findEditor: () => f.editor });
  try {
    handlers.onMergeUp('segment05');
    assert.equal(f.undo.length, 1);
    assert.deepEqual(nativeCalls, []);
    assert.deepEqual(failures, []);
    enabled = false;
    installed.reconcile();
    assert.equal(handlers.onMergeUp, callback);
    assert.equal(f.menuProps.canMergeAbove, false);
    installed.merge('next', 'above', 'task');
    assert.equal(f.undo.length, 1, 'disabled override leaves the native callback in charge');
  } finally {
    installed.dispose();
    globalThis.location = originalLocation;
  }
});

test('menu merge waits on native text commits without changing raw tags or selection', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const originalLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  f.binding.pendingTextById.segment05 = '[noise] Pending';
  let listener = null;
  const failures = [];
  const installed = policy.installNativeMergePolicy({ onFailure: error => failures.push(error),
    readBindings: () => f.binding, findEditor: () => f.editor,
    subscribe(callback) { listener = callback; return () => { listener = null; }; } });
  try {
    f.items[0].props.onClick();
    assert.equal(f.undo.length, 0);
    assert.equal(typeof listener, 'function');
    f.binding.annotations = f.binding.annotations.map(turn => turn.id === 'segment05'
      ? { ...turn, content: '[noise] Pending' } : turn);
    f.annotationCache[1] = f.binding.annotations;
    f.editor.child.updateQueue.memoCache.data[0][2] = f.binding.annotations;
    f.binding.pendingTextById = {};
    listener();
    assert.equal(f.undo.length, 1);
    assert.equal(listener, null);
    assert.equal(f.binding.annotations.find(turn => turn.id === 'segment05').content, 'Earlier [laugh] [noise] Pending');
    f.undo[0].undo();
    assert.equal(f.binding.annotations.find(turn => turn.id === 'segment05').content, '[noise] Pending');
    assert.deepEqual(failures, []);
  } finally {
    installed.dispose();
    globalThis.location = originalLocation;
  }
});

test('an already-open disabled menu closes through native Radix state, never DOM attributes', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const originalLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  const closes = [];
  const dropdown = f.editor.child.child.child;
  Object.assign(dropdown.memoizedProps, { open: true, triggerId: 'native-trigger', triggerRef: { current: {} },
    onOpenChange: value => closes.push(value) });
  const mounted = { memoizedProps: { role: 'menuitem', 'aria-disabled': true },
    stateNode: { textContent: 'Merge With Above' } };
  dropdown.child = mounted;
  const installed = policy.installNativeMergePolicy({ onFailure(error) { throw error; },
    readBindings: () => f.binding, findEditor: () => f.editor });
  try {
    assert.deepEqual(closes, [false]);
    assert.equal(mounted.memoizedProps['aria-disabled'], true, 'do not fake mounted native disabled semantics');
    assert.equal(f.items[0].props.disabled, false, 'the next native mount receives enabled JSX');
  } finally {
    installed.dispose();
    globalThis.location = originalLocation;
  }
});

test('frozen native menu elements fail visibly instead of leaving a partial patch', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const originalLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  Object.freeze(f.items[1].props);
  try {
    assert.throws(() => policy.installNativeMergePolicy({ onFailure(error) { throw error; },
      readBindings: () => f.binding, findEditor: () => f.editor }), /props-unsupported/);
    assert.equal(f.items[0].props.disabled, true);
    assert.equal(f.menuProps.canMergeAbove, false);
    assert.equal(f.undo.length, 0);
  } finally { globalThis.location = originalLocation; }
});

test('the transaction capability is available independently of the gap-policy setting', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const originalLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  const installed = policy.installNativeMergePolicy({ isEnabled: () => false,
    onFailure(error) { throw error; }, readBindings: () => f.binding, findEditor: () => f.editor });
  try {
    const capability = transaction.resolveNativeAnnotationTransaction(f.editor, f.binding);
    assert.equal(typeof capability.execute, 'function');
    assert.equal(typeof capability.writeAnnotations, 'function');
    assert.equal(f.menuProps.canMergeAbove, false);
    installed.merge('segment05', 'above', 'task');
    assert.equal(f.undo.length, 0);
  } finally {
    installed.dispose();
    globalThis.location = originalLocation;
  }
});

test('playback-only native renders retain eligibility without reconciliation and route a fresh menu click once', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const originalLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  let reads = 0;
  const closes = [], failures = [], nativeCalls = [];
  const installed = policy.installNativeMergePolicy({ onFailure: error => failures.push(error),
    readBindings() { reads++; return f.binding; }, findEditor: () => f.editor });
  try {
    const readsAfterInstall = reads;
    let item = null;
    for (let frame = 0; frame < 100; frame++) {
      // aJ renders fresh aF props from the same owned useMemo map. No extension
      // commit callback or transcript/Fiber preparation runs on these renders.
      const eligibility = f.eligibility.segment05;
      assert.equal(eligibility.canMergeAbove, true);
      assert.equal(eligibility.canMergeBelow, true);
      const menu = { memoizedProps: { ...f.menuProps, ...eligibility,
        onMergeAbove() { nativeCalls.push('blocked-native-command'); } } };
      item = { nodeType: 1, textContent: 'Merge With Above',
        closest(selector) { return selector === '[role="menuitem"]' ? this : null; } };
      const host = { stateNode: item, memoizedProps: { role: 'menuitem', 'aria-disabled': false } };
      const dropdown = { memoizedProps: { open: true, triggerId: 'native-trigger',
        triggerRef: { current: {} }, onOpenChange: value => closes.push(value) }, child: host, return: menu };
      menu.child = dropdown;
      host.return = dropdown;
      item.__reactFiber$test = host;
      f.editor.child.child = menu;
      f.binding.panel = { ...f.binding.panel, playingState: { a: Boolean(frame % 2) } };
      f.editor.child.memoizedProps = f.binding.panel;
      assert.deepEqual(closes, [], 'playback must not close the open native menu');
    }
    assert.equal(reads, readsAfterInstall, 'no transcript snapshots on playback-only renders');
    const event = { type: 'click', target: item, defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopImmediatePropagation() { this.stopped = true; } };
    installed.handleInteraction(event);
    assert.equal(event.stopped, true);
    assert.equal(f.undo.length, 1);
    assert.deepEqual(closes, [false], 'the selected action uses the native close/focus path once');
    assert.deepEqual(nativeCalls, []);
    assert.deepEqual(failures, []);
    assert.equal(f.binding.annotations.find(turn => turn.id === 'segment05').content, 'Earlier [laugh] Now');
  } finally {
    installed.dispose();
    globalThis.location = originalLocation;
  }
});

test('unknown native eligibility memo fails before enabling a gap menu', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const originalLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  f.editor.child.updateQueue = null;
  try {
    assert.throws(() => policy.installNativeMergePolicy({ onFailure(error) { throw error; },
      readBindings: () => f.binding, findEditor: () => f.editor }), /eligibility-unsupported/);
    assert.equal(f.menuProps.canMergeAbove, false);
    assert.equal(f.items[0].props.disabled, true);
  } finally { globalThis.location = originalLocation; }
});

test('obsolete unrestricted keyboard contracts fail before any native mutation', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const originalLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  const nativeCalls = [];
  f.editor.child.updateQueue = null;
  delete f.menuProps.mergeAboveHint;
  delete f.menuProps.mergeBelowHint;
  f.menuProps.canMergeAbove = f.menuProps.canMergeBelow = true;
  for (const item of f.items) item.props.disabled = false;
  const originalClick = f.items[0].props.onClick;
  const oldKeyboard = id => nativeCalls.push(id);
  f.binding.transcript.handlers = { onMergeUp: oldKeyboard };
  try {
    assert.throws(() => policy.installNativeMergePolicy({
      onFailure(error) { throw error; }, readBindings: () => f.binding, findEditor: () => f.editor
    }), /native-merge-keyboard-unsupported/);
    assert.equal(f.binding.transcript.handlers.onMergeUp, oldKeyboard);
    assert.equal(f.items[0].props.onClick, originalClick);
    assert.deepEqual(nativeCalls, []);
    assert.equal(f.undo.length, 0);
  } finally {
    globalThis.location = originalLocation;
  }
});

test('independently bundled Helper commands share the owned MAIN policy lease', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const originalLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  assert.notEqual(independent.invokeNativeSameLaneMerge, policy.invokeNativeSameLaneMerge);
  const installed = policy.installNativeMergePolicy({ onFailure(error) { throw error; },
    readBindings: () => f.binding, findEditor: () => f.editor });
  try {
    independent.invokeNativeSameLaneMerge(f.binding, 'segment05', 'above');
    assert.equal(f.undo.length, 1);
    assert.equal(f.binding.annotations.find(turn => turn.id === 'segment05').content, 'Earlier [laugh] Now');
  } finally {
    installed.dispose();
    globalThis.location = originalLocation;
  }
  assert.throws(() => independent.invokeNativeSameLaneMerge(f.binding, 'segment05', 'below'), /policy-unavailable/);
});

test('replaced bundle owners cannot dispose a newer shared MAIN policy lease', nativeFactoryOptions, () => {
  const firstFixture = nativeFixture(), secondFixture = nativeFixture();
  const originalLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  const first = policy.installNativeMergePolicy({ onFailure(error) { throw error; },
    readBindings: () => firstFixture.binding, findEditor: () => firstFixture.editor });
  const second = independent.installNativeMergePolicy({ onFailure(error) { throw error; },
    readBindings: () => secondFixture.binding, findEditor: () => secondFixture.editor });
  try {
    first.dispose();
    policy.invokeNativeSameLaneMerge(secondFixture.binding, 'segment05', 'above');
    assert.equal(secondFixture.undo.length, 1);
    assert.equal(firstFixture.undo.length, 0);
    assert.equal(firstFixture.menuProps.canMergeAbove, false, 'replacement restored the previous owner');
  } finally {
    second.dispose();
    globalThis.location = originalLocation;
  }
});

test('direct-controller gap merge avoids native-annotation-command-unsupported and restores exact source rows on Undo', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const previousLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  f.binding.panel.onMergeAnnotations = () => assert.fail('retired panel closure must not execute');
  f.editor.alternate = { memoizedState: null };
  const installed = policy.installNativeMergePolicy({ onFailure(error) { throw error; },
    readBindings: () => f.binding, findEditor: () => f.editor });
  try {
    f.items[0].props.onClick();
    assert.equal(f.binding.annotations.find(turn => turn.id === 'segment05').content, 'Earlier [laugh] Now');
    const merged = f.binding.annotations.find(turn => turn.id === 'segment05');
    assert.equal(merged.startTimeInSeconds, 0.682875);
    assert.equal(merged.endTimeInSeconds, 65.317);
    assert.equal(f.binding.annotations.some(turn => turn.id === 'previous'), false);
    assert.equal(f.binding.annotations.find(turn => turn.id === 'other'), f.annotations[1]);
    assert.equal(f.undo.length, 1);
    f.undo[0].undo();
    assert.deepEqual(f.binding.annotations, f.annotations);
    for (let index = 0; index < f.annotations.length; index++) assert.equal(f.binding.annotations[index], f.annotations[index]);
  } finally { installed.dispose(); globalThis.location = previousLocation; }
});

test('retained keyboard entrypoints dispatch through the current controller without old hook ownership', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const previousLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  const oldCalls = [], currentCalls = [];
  const createMergeUp = calls => id => { calls.push({ id, direction: "above", hint: "There's no earlier turn within " }); };
  const handlers = { onMergeUp: createMergeUp(oldCalls) };
  const controller = f.nativeController(createMergeUp(currentCalls));
  f.binding.transcript.handlers = handlers;
  f.binding.controller = controller;
  f.useController(controller);
  f.binding.panel.onMergeAnnotations = () => assert.fail('retired panel closure must not execute');
  const installed = policy.installNativeMergePolicy({ onFailure(error) { throw error; },
    readBindings: () => f.binding, findEditor: () => f.editor });
  try {
    handlers.onMergeUp('previous');
    assert.deepEqual(currentCalls.map(call => call.id), ['previous']);
    assert.deepEqual(oldCalls, []);
    handlers.onMergeUp('segment05');
    assert.equal(f.binding.annotations.find(turn => turn.id === 'segment05').content, 'Earlier [laugh] Now');
    assert.equal(f.undo.length, 1);
    assert.deepEqual(oldCalls, []);
  } finally { installed.dispose(); globalThis.location = previousLocation; }
});

test('retained keyboard callbacks cannot mutate a replacement root on the same task and route', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const previousLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  const calls = [], failures = [];
  const mergeUp = id => { calls.push({ id, direction: "above", hint: "There's no earlier turn within " }); };
  const controller = f.nativeController(mergeUp);
  const handlers = { onMergeUp: mergeUp };
  f.binding.controller = controller;
  f.binding.transcript.handlers = handlers;
  f.useController(controller);
  let currentRoot = f.editor;
  const installed = policy.installNativeMergePolicy({ onFailure: error => failures.push(error.message),
    readBindings: () => f.binding, findEditor: () => currentRoot });
  try {
    currentRoot = { ...f.editor };
    handlers.onMergeUp('previous');
    assert.deepEqual(calls, []);
    assert.deepEqual(failures, ['native-merge-stale-task']);
    assert.equal(f.undo.length, 0);
  } finally { installed.dispose(); globalThis.location = previousLocation; }
});

for (const direction of ['above', 'below']) {
  test(`${direction} merge reads numeric content 11 as text 11`, () => {
    const f = fixture();
    const pair = policy.readSameLaneMerge(f.binding, 'segment05', direction);
    pair.turn.content = 11;
    pair.neighbor.content = 'abc';
    policy.executeSameLaneMerge(f.binding, pair, f.capability);
    assert.equal(f.binding.annotations.find(turn => turn.id === 'segment05').content,
      direction === 'above' ? 'abc 11' : '11 abc');
    f.undo[0].undo();
    assert.equal(f.binding.annotations.find(turn => turn.id === 'segment05').content, 11);
  });
}

test('contract C-TEXT-1: menu merge request treats numeric content 11 as unchanged text 11', nativeFactoryOptions, () => {
  const f = nativeFixture();
  const originalLocation = globalThis.location;
  globalThis.location = { pathname: '/task', search: '' };
  f.annotations[2].content = 11;
  f.annotations[0].content = 'abc';
  const failures = [];
  const installed = policy.installNativeMergePolicy({ onFailure: error => failures.push(error),
    readBindings: () => f.binding, findEditor: () => f.editor });
  try {
    f.items[0].props.onClick();
    assert.deepEqual(failures, []);
    assert.equal(f.undo.length, 1);
    assert.equal(f.binding.annotations.find(turn => turn.id === 'segment05').content, 'abc 11');
  } finally {
    installed.dispose();
    globalThis.location = originalLocation;
  }
});
