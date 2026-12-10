import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { importBundle } from './fixtures/bundle.mjs';
import { nativeFactoryOptions, nativeEditorModuleId, nativeFactorySource } from './fixtures/native-factory-source.mjs';
import { nativeCapture } from './fixtures/native-render-capture.mjs';

// Babel's editor fiber, transcript bindings and page are fakes; the resolvers under test
// (getNativeReviewHooks, the diff toolbar/query walks, Babel runtime's feedback-draft hook
// reader, the theme's and diff overlays' lane readers) are Helper's real code, bundled with
// only the runtime's fiber readers and the MAIN waveform lane query/resolver (tested in their
// own suites) replaced.
const FEEDBACK_DRAFT = fileURLToPath(new URL('../node_modules/@nominy/babel-babel-runtime/src/feedback-draft.mjs', import.meta.url));
const NATIVE_TEXT = fileURLToPath(new URL('../node_modules/@nominy/babel-babel-runtime/src/native-text.mjs', import.meta.url));
const runtime = { name: 'compat-review-runtime', setup(build) {
  build.onResolve({ filter: /^@nominy\/babel-babel-runtime$/ }, () => ({ path: 'runtime', namespace: 'compat-review' }));
  build.onResolve({ filter: /site\/waveform-(query|resolvers)$/ }, args => ({ path: args.path, namespace: 'compat-review-lanes' }));
  build.onLoad({ filter: /.*/, namespace: 'compat-review-lanes' }, args => ({ contents: args.path.endsWith('query')
    ? `export const MAGNIFIER_BRIDGE_READY_EVENT = 'babel-helper-magnifier-ready';
       export const queryWaveformLane = host => globalThis.reviewTask?.queriedLanes.get(host) ?? null;`
    : 'export const readWaveformLane = host => globalThis.reviewTask?.mainLanes.get(host) ?? null;' }));
  build.onResolve({ filter: /^\.\/index\.mjs$/ }, args => args.importer.endsWith('feedback-draft.mjs')
    ? { path: 'runtime', namespace: 'compat-review' } : undefined);
  build.onLoad({ filter: /.*/, namespace: 'compat-review' }, args => ({ resolveDir: process.cwd(), contents: args.importer?.endsWith('feedback-draft.mjs')
    ? 'export const findBabelEditorFiber = () => globalThis.reviewTask?.editor ?? null;'
    : `export const findBabelEditorFiber = () => globalThis.reviewTask?.editor ?? null;
       export const readBabelTranscriptBindings = () => globalThis.reviewTask?.transcript ?? null;
       export const subscribeBabelEditorCommits = () => () => {};
       export const readBabelPlaybackBindings = () => globalThis.reviewTask?.playback ?? null;
       export const readBabelTurnIdentity = id => globalThis.reviewTask?.turns[id] ?? null;
       export { isNativeText, nativeText } from ${JSON.stringify(NATIVE_TEXT)};
       export { readFeedbackDraftHooks, inspectFeedbackDraftCommit } from ${JSON.stringify(FEEDBACK_DRAFT)};` }));
} };
const bundle = entry => importBundle({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser',
  write: false, logLevel: 'silent', plugins: [runtime] }, { key: `${runtime.name}:${entry}` });
const { REVIEW_COMPAT_PROBES } = await bundle('src/content/compat/review-probes.ts');
const { REVIEW_COMPAT_CHECKS } = await importBundle({ entryPoints: ['src/core/compat/review.ts'], bundle: true, format: 'esm',
  platform: 'neutral', write: false, logLevel: 'silent' });

const RENDER_LEASE = Symbol.for('babel-helper/native-render-performance');
const EDITOR_SOURCE = nativeFactoryOptions.skip ? undefined : nativeFactorySource(nativeEditorModuleId);
const TASK = 'task-1';

const CURRENT_TOGGLE_SOURCE = nativeFactoryOptions.skip ? undefined : (() => {
  const capture = nativeCapture();
  return capture.one(node => ts.isArrowFunction(node) && node.parameters.length === 2 &&
    capture.hasProperties(node, 'assertedWarnings', 'assertedWarningInstances') &&
    capture.hasMembers(node, 'asserted', 'instances', 'includes', 'filter', 'find')).getText(capture.ast);
})();

function readLegacyWarningToggle() {
  try {
    return readFileSync(new URL('./fixtures/native-warning-toggle-2026-11-25.txt', import.meta.url), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}
const legacyToggle = nativeFactoryOptions.skip ? null : readLegacyWarningToggle();

function untouchable(name, calls) {
  return (...args) => { calls.push([name, ...args]); };
}

function hookChain(states) {
  const hooks = states.map(memoizedState => ({ memoizedState, next: null }));
  hooks.forEach((hook, index) => { hook.next = hooks[index + 1] ?? null; });
  return hooks;
}

/** Enough of HTMLElement for lane resolution: parents, inline style, shadow root, layout box. */
class HTMLElement {
  constructor({ parent = null, style = {} } = {}) {
    Object.assign(this, { parentElement: parent, styleValues: style, isConnected: true, shadowRoot: null, root: null });
  }
  get style() { return { ...this.styleValues, getPropertyValue: name => this.styleValues[name] ?? '' }; }
  getBoundingClientRect() { return { width: 320, height: 64 }; }
  contains(other) {
    for (let node = other; node; node = node.parentElement) if (node === this) return true;
    return false;
  }
  getRootNode() { return this.root ?? this; }
}
globalThis.HTMLElement = HTMLElement;
globalThis.window = { getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) };

/** One Babel lane: frame with inline border colours → row → WaveSurfer host with wrapper/scroll parts. */
function waveLane(trackId, calls) {
  const frame = new HTMLElement({ style: { 'border-left-color': 'rgb(49, 160, 252)' } });
  const host = new HTMLElement({ parent: new HTMLElement({ parent: frame }) });
  const wrapper = new HTMLElement(), scroll = new HTMLElement();
  wrapper.root = scroll.root = { host };
  const parts = { '[part="wrapper"]': wrapper, '[part="scroll"]': scroll, '[part="regions-container"]': new HTMLElement() };
  // Babel's timeline: a primary notch every second at 100 px/s.
  const notches = [0, 1, 2].map(second => Object.assign(new HTMLElement({ style: { left: `${second * 100}px` } }), { textContent: `${second}s` }));
  host.shadowRoot = { querySelector: selector => parts[selector] ?? null, contains: node => node === wrapper || node === scroll,
    querySelectorAll: selector => selector.includes('timeline-notch') ? notches : [] };
  const regions = [{ element: new HTMLElement() }];
  const plugin = { getRegions: () => regions, on: untouchable(`${trackId}.regions.on`, calls) };
  const wave = { container: host, options: { waveColor: '#999999' }, plugins: { regions: plugin }, getDuration: () => 10,
    setOptions: untouchable(`${trackId}.setOptions`, calls), getWrapper: () => wrapper, getMediaElement: () => null, getDecodedData: () => null };
  return { frame, host, parts, notches, wave, plugin, regions };
}

/** A native turn's speaker control: it names its turn, never a recording. */
const speakerCell = annotationId => ({ closest: () => ({ getAttribute: () => annotationId }) });

/** A compatible Babel task: editor hooks, transcript bindings, diff toolbar/query, feedback form, DOM and lease. */
function babelTask({ toolbar = true, diffSwitch = toolbar } = {}) {
  const calls = [];
  const annotations = [
    { id: 'row-1', type: 'transcription', content: 'Привет, это тестовая запись.', metadata: { assertedWarnings: [] },
      processedRecordingId: 'rec-1', startTimeInSeconds: 0, endTimeInSeconds: 2 },
    { id: 'row-2', type: 'transcription', content: '', metadata: {}, processedRecordingId: 'rec-2', startTimeInSeconds: 3, endTimeInSeconds: 4 }
  ];
  const issues = [{ annotationId: 'row-1', reason: 'Double spaces are not allowed.', severity: 'error' }];
  const diffQuery = { setData: untouchable('setData', calls), state: { data: null } };
  const diffObserver = {
    options: { queryKey: [['transcriptions', 'getTranscriptionDiff'], { input: { referenceReviewActionId: 'ref-1', currentReviewActionId: TASK } }] },
    getCurrentResult: () => ({ status: 'success', data: null }), getCurrentQuery: () => diffQuery, refetch: untouchable('refetch', calls)
  };
  const definitions = [{ id: 'input-a', label: 'Accuracy' }];
  // Babel's acknowledgement callback as deployed (module 72850, 2026-12-09); never called.
  const toggleWarningAssertion = (0, eval)(CURRENT_TOGGLE_SOURCE.replace('{', `{globalThis.reviewTask.calls.push(['toggleWarningAssertion',e,t]);`));
  // Its history-backed update command, a dependency of the compiled acknowledgement scope; never called.
  const update = (0, eval)(`(e,t)=>{globalThis.reviewTask.calls.push(['update',e]);globalThis.reviewTask.history.executeAndPush(t)}`);
  const hooks = hookChain([
    annotations, false, issues, 3, { current: annotations },
    diffObserver,
    { options: { mutationKey: [['transcriptionFeedbackForm', 'getOrCreateDraft']] } },
    { options: { queryKey: [['forms', 'getFormInputsByStepId'], { input: { stepId: 'step-1' } }] }, getCurrentResult: () => ({ data: definitions }) },
    { current: definitions.map(({ id, label }) => ({ id, label })) }
  ]);
  hooks[0].queue = { dispatch: untouchable('setAnnotations', calls) };
  hooks[1].queue = { dispatch: untouchable('setDirty', calls) };
  hooks[2].queue = { dispatch: untouchable('setIssues', calls) };
  const toolbarProps = {
    availableReviewActions: [{ id: 'ref-1', level: 1 }], isDiffMode: false, isLoading: false, selectedCompareActionId: null,
    onToggleDiffMode: untouchable('onToggleDiffMode', calls), onSelectCompareAction: untouchable('onSelectCompareAction', calls), diffResult: null
  };
  const root = { stateNode: null, child: null, memoizedProps: null };
  root.stateNode = { current: root };
  // The compiled acknowledgement scope: [warning reasons, annotations, update], then the callback.
  const warningCache = [() => ({}), annotations, update, toggleWarningAssertion];
  const editor = { return: root, memoizedState: hooks[0], child: null, memoizedProps: { reviewActionId: TASK, projectId: 'project-1',
    transcriptionChunkProcessedRecordings: [{ processedRecordingId: 'rec-1', speaker: 1 }, { processedRecordingId: 'rec-2', speaker: 2 }] },
    updateQueue: { memoCache: { index: 0, data: [warningCache] } } };
  root.child = editor;
  if (toolbar) editor.child = { return: editor, memoizedProps: toolbarProps, memoizedState: null };
  const transcript = {
    reviewActionId: TASK, readOnly: false, annotations, transcript: { lintIssues: issues },
    controller: { toggleWarningAssertion }
  };
  const elements = new Map([['section[data-annotation-id]', {}]]);
  if (diffSwitch) elements.set('#diff-mode[role="switch"], #show-answer[role="switch"]', {});
  const bridge = { dispose: untouchable('dispose', calls),
    debug: { feedbackDraftRestore: { enabled: true, effectiveEnabled: true, pendingHolds: 0, last: null, lastError: null } } };
  const lanes = ['rec-1', 'rec-2'].map(trackId => waveLane(trackId, calls));
  const playback = { waveTracks: lanes.map(({ wave }, index) => ({ wave, trackId: `rec-${index + 1}` })),
    recordingTracks: [{ id: 'rec-1', label: 'Speaker 1', speaker: 1 }, { id: 'rec-2', label: 'Speaker 2', speaker: 2 }] };
  // Babel's Library as its tRPC answers: one markdown style guide with numbered headings.
  const library = {
    'project.listProjectDocuments': [{ documentId: 'guide', name: 'RU Transcription Style Guide', label: 'Style guide', kind: 'markdown', latest: { version: 3 } }],
    'project.getProjectDocument': { body: { kind: 'markdown', content: '# **2. Точность слов**\n\n#### 2.7.7 Единицы измерения\n\nТекст пункта.' } }
  };
  const windowRef = Object.assign(new EventTarget(), {
    __babelHelperLinterBridge: bridge, [RENDER_LEASE]: { sources: () => ({ [nativeEditorModuleId]: EDITOR_SOURCE }) },
    __babelHelperWaveformThemeBridge: { getConfig: () => ({ enabled: true, lanes: null }), refresh: untouchable('refresh', calls) },
    __babelHelperMagnifierBridge: { dispose: untouchable('magnifier.dispose', calls) },
    fetch: async url => {
      const result = library[url.split('/api/trpc/')[1].split('?')[0]];
      return { ok: result !== undefined, status: result === undefined ? 404 : 200, json: async () => [{ result: { data: { json: result } } }] };
    }
  });
  const attributes = new Map([['data-babel-helper-appearance-theme', 'enabled']]);
  const lists = new Map([
    ['main, [role="main"]', [{ querySelector: selector => selector === '[data-transcript-scroll]' ? {} : null }]],
    ['section[data-annotation-id] button[id^="speaker-"]', [speakerCell('turn-2'), speakerCell('turn-1')]]
  ]);
  const documentRef = { querySelector: selector => elements.get(selector) ?? null, querySelectorAll: selector => lists.get(selector) ?? [],
    documentElement: { getAttribute: name => attributes.get(name) ?? null, setAttribute: (name, value) => attributes.set(name, value) } };
  globalThis.document = documentRef;
  // What the MAIN lane responder answers and what MAIN resolves: each host's recording at 100 px/s.
  const mainLanes = new Map(lanes.map(({ host }, index) => [host, { trackId: `rec-${index + 1}`, pixelsPerSecond: 100 }]));
  const queriedLanes = new Map(mainLanes);
  return globalThis.reviewTask = {
    calls, annotations, issues, hooks, warningCache, editor, toolbarProps, diffObserver, transcript, elements, windowRef, documentRef, bridge, definitions,
    lanes, playback, lists, attributes, mode: 'native', mainLanes, queriedLanes, library,
    turns: { 'turn-1': { processedRecordingId: 'rec-1' }, 'turn-2': { processedRecordingId: 'rec-2' } }
  };
}

/** Probe context whose waits resolve on `wake()` or at `deadline()`, like the runner's. */
function probeContext(task) {
  const pending = new Set();
  const context = {
    reviewActionId: TASK, readOnly: false, mode: task.mode, route: 'task',
    documentRef: task.documentRef, windowRef: task.windowRef, session: { reviewActionId: TASK, readOnly: false },
    playback: task.playback, waves: [], cancelled: false, progress() {},
    waitFor(evaluate, deadlineMs, onTimeout, attach) {
      assert.ok(deadlineMs > 0 && Number.isFinite(deadlineMs));
      const { promise, resolve } = Promise.withResolvers();
      const releases = [];
      const entry = {
        wake() { const value = evaluate(); if (value !== undefined) entry.finish(value); },
        timeout() { entry.finish(onTimeout()); },
        finish(value) { pending.delete(entry); releases.forEach(release => release()); resolve(value); }
      };
      pending.add(entry);
      releases.push(...(attach?.(() => entry.wake()) ?? []));
      entry.wake();
      return promise;
    }
  };
  return { context, wake: () => [...pending].forEach(entry => entry.wake()), deadline: () => [...pending].forEach(entry => entry.timeout()) };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

async function run(id, task, { beforeDeadline } = {}) {
  const { context, deadline, wake } = probeContext(task);
  const outcome = REVIEW_COMPAT_PROBES[id](context);
  for (let round = 0; round < 6; round += 1) {
    await tick();
    if (beforeDeadline) { beforeDeadline({ wake }); beforeDeadline = null; }
    deadline();
  }
  return outcome;
}

function assertUntouched(task) {
  assert.deepEqual(task.calls, []);
}

test('every review check has a probe', () => {
  assert.deepEqual(Object.keys(REVIEW_COMPAT_PROBES).sort(), Object.keys(REVIEW_COMPAT_CHECKS).sort());
});

test('a compatible Babel task passes every review check without touching it', nativeFactoryOptions, async () => {
  for (const toolbar of [true, false]) {
    const task = babelTask({ toolbar });
    for (const id of Object.keys(REVIEW_COMPAT_PROBES)) {
      const outcome = await run(id, task);
      assert.equal(outcome.status, 'pass', `${id} (toolbar ${toolbar}): ${outcome.detail} ${outcome.debug ?? ''}`);
    }
    assertUntouched(task);
  }
});

test('linter connection waits for the bridge and reports its published load or start-up failure', nativeFactoryOptions, async () => {
  const task = babelTask();
  const script = new EventTarget();
  task.elements.set('script[data-babel-helper-linter-bridge="true"]', script);
  delete task.windowRef.__babelHelperLinterBridge;
  const late = await run('linter-bridge', task, { beforeDeadline() {
    task.windowRef.__babelHelperLinterBridge = task.bridge;
    script.dispatchEvent(new Event('load'));
  } });
  assert.equal(late.status, 'pass');

  delete task.windowRef.__babelHelperLinterBridge;
  task.windowRef[Symbol.for('babel-helper/linter-bridge-init-error')] = 'TypeError: window.fetch is not a function';
  const threw = await run('linter-bridge', task);
  assert.equal(threw.status, 'fail');
  assert.equal(threw.debug, 'initLinterBridge threw: TypeError: window.fetch is not a function');

  delete task.windowRef[Symbol.for('babel-helper/linter-bridge-init-error')];
  task.elements.delete('script[data-babel-helper-linter-bridge="true"]');
  task.documentRef.documentElement.setAttribute('data-babel-helper-linter-bridge-load-failure', 'linter-bridge.js failed to load (blocked).');
  const blocked = await run('linter-bridge', task);
  assert.equal(blocked.detail, 'Helper’s linter didn’t load.');
  assert.match(blocked.debug, /blocked/);
  // Feedback drafts live in the same bridge.
  assert.equal((await run('feedback-draft', task)).debug, blocked.debug);

  const fresh = babelTask();
  delete fresh.windowRef.__babelHelperLinterBridge;
  const missing = await run('linter-bridge', fresh);
  assert.equal(missing.status, 'fail');
  assert.match(missing.debug, /never added to the page/);
});

test('linter state fails when Babel changes the lint hooks, issue shape, segment fields or dispatch', nativeFactoryOptions, async () => {
  let task = babelTask();
  task.hooks[3].memoizedState = 'v3';
  let outcome = await run('linter-state', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /annotations → dirty → issues → version/);

  // Babel writes its annotations ref in an effect: right after a commit it still holds the previous list.
  task = babelTask();
  task.hooks[4].memoizedState = { current: task.annotations.slice(0, 1) };
  assert.equal((await run('linter-state', task)).status, 'pass');

  task = babelTask();
  task.transcript.reviewActionId = 'other-task';
  outcome = await run('linter-state', task);
  assert.match(outcome.debug, /different tasks/);

  task = babelTask();
  task.issues.push({ annotationId: 'row-2', message: 'renamed', level: 'warning' });
  outcome = await run('linter-state', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /1 of 2 issues .* would drop them/);

  task = babelTask();
  for (const annotation of task.annotations) { annotation.body = annotation.content; delete annotation.content; }
  outcome = await run('linter-state', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /Annotation fields: .*\bbody\b/, 'the fields Babel has now are named');

  task = babelTask();
  Object.defineProperty(task.hooks[2].queue, 'dispatch', { value: () => {}, writable: false });
  outcome = await run('linter-state', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /queue\.dispatch is not assignable/);
});

test('contract C-TEXT-1: linter state reads Babel’s numeric segment content as text', nativeFactoryOptions, async () => {
  const task = babelTask();
  task.annotations[0].content = 11;
  const outcome = await run('linter-state', task);
  assert.equal(outcome.status, 'pass', `${outcome.detail} ${outcome.debug ?? ''}`);
  assert.notEqual(outcome.detail, 'Helper can’t read Babel’s segment text.');
  assertUntouched(task);
});

async function assertWarningVariants(variants) {
  for (const [callback, expected] of variants) {
    const task = babelTask();
    const toggleWarningAssertion = new Function(`return (${callback})`)();
    task.transcript.controller = { toggleWarningAssertion };
    task.warningCache[3] = toggleWarningAssertion;
    const outcome = await run('lint-warnings', task);
    assert.equal(outcome.status, expected, outcome.debug);
    assertUntouched(task);
  }
}

test('warning compatibility accepts Babel’s instance-aware callback only when it commits the updated reasons', nativeFactoryOptions, async () => {
  await assertWarningVariants([
    [CURRENT_TOGGLE_SOURCE, 'pass'],
    // Appending no longer adds the reason, or removing no longer drops it.
    [CURRENT_TOGGLE_SOURCE.replace('assertedWarnings:[...r.asserted,i]', 'assertedWarnings:r.asserted'), 'fail'],
    [CURRENT_TOGGLE_SOURCE.replace('r.asserted.filter(e=>e!==i)', 'r.asserted'), 'fail']
  ]);
});

test('warning compatibility also accepts the older instance-aware callback only when it commits the updated reasons', {
  skip: nativeFactoryOptions.skip || (!legacyToggle && 'Local-only native-warning-toggle-2026-11-25.txt is required in tests/fixtures/.')
}, async () => {
  await assertWarningVariants([
    [legacyToggle, 'pass'],
    [legacyToggle.replace('assertedWarnings:l', 'assertedWarnings:r.asserted'), 'fail']
  ]);
});

test('warning actions fail without Babel’s lint issues or accept callback', nativeFactoryOptions, async () => {
  let task = babelTask();
  delete task.transcript.transcript.lintIssues;
  let outcome = await run('lint-warnings', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /lintIssues is not an array/);

  task = babelTask();
  task.transcript.controller = null;
  outcome = await run('lint-warnings', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /toggleWarningAssertion/);

  // A callback that no longer writes the reason into metadata.assertedWarnings: Accept all would wait forever.
  task = babelTask();
  task.transcript.controller = { toggleWarningAssertion: (id, reason) => task.annotations.find(entry => entry.id === id && reason) };
  outcome = await run('lint-warnings', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /assertedWarnings write/);

  task = babelTask();
  for (const annotation of task.annotations) annotation.type = 'turn';
  outcome = await run('lint-warnings', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /type "transcription"/);
});

test('inline issues need Babel’s issue list in the editor source and native rows on the page', nativeFactoryOptions, async () => {
  let task = babelTask();
  task.windowRef[RENDER_LEASE] = { sources: () => ({ 1: EDITOR_SOURCE.replaceAll('"data-turn-issues":', '"data-turn-problems":') }) };
  let outcome = await run('inline-issues', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /data-turn-issues/);

  task = babelTask();
  task.elements.delete('section[data-annotation-id]');
  outcome = await run('inline-issues', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /No section\[data-annotation-id\] rows/);

  task = babelTask();
  task.windowRef[RENDER_LEASE] = { sources: () => ({}) };
  outcome = await run('inline-issues', task);
  assert.equal(outcome.status, 'fail');
  assert.equal(outcome.detail, 'Helper couldn’t read Babel’s editor code.');
});

test('comparison view accepts the deployed parameter-destructured toolbar before it mounts', nativeFactoryOptions, async () => {
  const task = babelTask({ toolbar: false });
  task.windowRef[RENDER_LEASE] = { sources: () => ({
    // Deployed workbench declares its toolbar props in the function signature.
    7791: 'function rD({isDiffMode:e,onToggleDiffMode:t,availableReviewActions:a,selectedCompareActionId:n,onSelectCompareAction:s,isLoading:i,disabled:o=!1,hasUnsavedChanges:l=!1,diffResult:c}){return jsx(Switch,{id:"diff-mode",checked:e,onCheckedChange:t})}function read(e){return e.speakerDiffs}'
  }) };
  const outcome = await run('extended-diff', task);
  assert.equal(outcome.status, 'pass', outcome.debug);
  assertUntouched(task);
});

test('comparison view waits for the new task and its toolbar commit after in-page navigation', nativeFactoryOptions, async () => {
  const task = babelTask({ toolbar: false, diffSwitch: true });
  task.editor.memoizedProps.reviewActionId = 'previous-task';
  const { context, wake, deadline } = probeContext(task);
  let settled = false;
  const result = REVIEW_COMPAT_PROBES['extended-diff'](context).then(outcome => { settled = true; return outcome; });
  await tick();
  assert.equal(settled, false, 'A retired task cannot satisfy the new task’s probe');
  task.editor.memoizedProps.reviewActionId = TASK;
  wake();
  await tick();
  assert.equal(settled, false, 'A switch without committed toolbar props is not a compatibility failure yet');
  task.editor.child = { return: task.editor, memoizedProps: task.toolbarProps, memoizedState: null };
  wake();
  await tick();
  const resolvedOnCommit = settled;
  deadline();
  assert.equal(resolvedOnCommit, true, 'The native commit completes the check without waiting out its deadline');
  assert.equal((await result).status, 'pass');
  assertUntouched(task);
});

test('comparison view fails on an unknown toolbar, a missing diff query or a changed toolbar contract', nativeFactoryOptions, async () => {
  // Babel's metrics toolbar (annotation projects) has the switch but no diffResult/labels.
  let task = babelTask();
  delete task.toolbarProps.diffResult;
  task.toolbarProps.metrics = {};
  let outcome = await run('extended-diff', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /diff switch is on the page/);

  task = babelTask();
  task.hooks[4].next = task.hooks[6];
  outcome = await run('extended-diff', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /No transcriptions\.getTranscriptionDiff query/);

  task = babelTask({ toolbar: false });
  task.windowRef[RENDER_LEASE] = { sources: () => ({ 1: EDITOR_SOURCE.replaceAll('onSelectCompareAction:', 'onPickCompareAction:') }) };
  outcome = await run('extended-diff', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /No editor component takes/);

  task = babelTask();
  Object.assign(task.toolbarProps, { isDiffMode: true, selectedCompareActionId: 'ref-9' });
  outcome = await run('extended-diff', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /compare action ref-9/);

  task = babelTask();
  task.diffObserver.options.queryKey = [['transcriptions', 'getTranscriptionDiff'], { input: { compareIds: ['ref-1', TASK] } }];
  outcome = await run('extended-diff', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /referenceReviewActionId\/currentReviewActionId input/);

  task = babelTask();
  task.windowRef[RENDER_LEASE] = { sources: () => ({ 1: EDITOR_SOURCE.replaceAll('.speakerDiffs', '.trackDiffs') }) };
  outcome = await run('extended-diff', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /speakerDiffs/);
  assertUntouched(task);
});

test('comparison marks need the MAIN lane responder, the same recording per lane and Babel’s timeline scale', nativeFactoryOptions, async () => {
  // The responder may announce itself after the check starts.
  let task = babelTask();
  const responder = task.windowRef.__babelHelperMagnifierBridge;
  delete task.windowRef.__babelHelperMagnifierBridge;
  let outcome = await run('extended-diff-lanes', task);
  assert.equal(outcome.detail, 'Helper’s comparison marks can’t tell the speakers apart.');
  assert.match(outcome.debug, /magnifier-bridge\.js/);
  outcome = await run('extended-diff-lanes', task, { beforeDeadline() {
    task.windowRef.__babelHelperMagnifierBridge = responder;
    task.windowRef.dispatchEvent(new Event('babel-helper-magnifier-ready'));
  } });
  assert.equal(outcome.status, 'pass');

  task = babelTask();
  task.queriedLanes.set(task.lanes[1].host, { trackId: 'rec-1', pixelsPerSecond: 100 });
  outcome = await run('extended-diff-lanes', task);
  assert.match(outcome.debug, /Lane query for rec-2 returned/);

  task = babelTask();
  task.lanes[0].notches.length = 0;
  outcome = await run('extended-diff-lanes', task);
  assert.match(outcome.debug, /Track rec-1: no readable timeline notches/);

  task = babelTask();
  task.mainLanes.set(task.lanes[0].host, { trackId: 'rec-1', pixelsPerSecond: 50 });
  outcome = await run('extended-diff-lanes', task);
  assert.match(outcome.debug, /notches give 100\.00 px\/s, the waveform 50\.00 px\/s/);

  // A zoom redraws the waveform before its timeline: a scale that agrees again by the deadline passes.
  task = babelTask();
  task.mainLanes.set(task.lanes[0].host, { trackId: 'rec-1', pixelsPerSecond: 10 });
  outcome = await run('extended-diff-lanes', task, { beforeDeadline({ wake }) {
    task.mainLanes.set(task.lanes[0].host, { trackId: 'rec-1', pixelsPerSecond: 100 });
    wake();
  } });
  assert.equal(outcome.status, 'pass');

  task = babelTask();
  task.editor.memoizedProps.transcriptionChunkProcessedRecordings[1].speaker = 'two';
  outcome = await run('extended-diff-lanes', task);
  assert.match(outcome.debug, /speaker number or null/);

  // Babel names comparison speakers by speaker number; one that names no recording cannot be placed.
  task = babelTask();
  task.toolbarProps.diffResult = { speakerDiffs: [{ processedRecordingId: 'speaker-2' }, { processedRecordingId: 'rec-1' }] };
  assert.equal((await run('extended-diff-lanes', task)).status, 'pass');
  task.toolbarProps.diffResult.speakerDiffs.push({ processedRecordingId: 'speaker-3' });
  outcome = await run('extended-diff-lanes', task);
  assert.match(outcome.debug, /Comparison speaker "speaker-3" names no current recording/);
  assertUntouched(task);
});

test('feedback drafts fail when Babel changes the draft hooks or the gate could not follow the form', nativeFactoryOptions, async () => {
  let task = babelTask();
  task.hooks[6].memoizedState.options.mutationKey = [['transcriptionFeedbackForm', 'saveDraft']];
  let outcome = await run('feedback-draft', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /getOrCreateDraft/);

  task = babelTask();
  task.hooks[8].memoizedState = { current: null };
  outcome = await run('feedback-draft', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /labels-unset/);

  // Labels written by Babel's effect after the definitions commit still pass.
  task = babelTask();
  const labels = task.hooks[8].memoizedState.current;
  task.hooks[8].memoizedState = { current: null };
  outcome = await run('feedback-draft', task, { beforeDeadline({ wake }) { task.hooks[8].memoizedState = { current: labels }; wake(); } });
  assert.equal(outcome.status, 'pass');

  task = babelTask();
  task.bridge.debug.feedbackDraftRestore.last = { stepId: 'step-1', reason: 'no-definitions-request', heldMs: 3, commit: { status: 'pending' }, releasedAt: 1 };
  outcome = await run('feedback-draft', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /released by no-definitions-request/);
});

test('shortcuts list needs Babel’s dialog text, not just its Hotkeys button', nativeFactoryOptions, async () => {
  const task = babelTask();
  task.windowRef[RENDER_LEASE] = { sources: () => ({ 1: EDITOR_SOURCE
    .replace('Keyboard Shortcuts', 'Shortcut reference')
    .replace('Use these shortcuts to navigate and control the transcription workbench', 'Every key at a glance') }) };
  const outcome = await run('hotkeys-dialog', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /shortcuts-dialog patterns/);
});

test('website appearance resolves Babel’s transcript area, waveform lanes, regions and speaker column without theming them', nativeFactoryOptions, async () => {
  let task = babelTask();
  task.lists.set('main, [role="main"]', [{ querySelector: () => null }]);
  let outcome = await run('website-appearance', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /No main, \[role="main"\] contains \[data-transcript-scroll\]/);

  // Text/gradient only: the stylesheet needs the transcript area, not the waveform bridge.
  task = babelTask();
  task.attributes.delete('data-babel-helper-appearance-theme');
  delete task.windowRef.__babelHelperWaveformThemeBridge;
  assert.equal((await run('website-appearance', task)).status, 'pass');

  task = babelTask();
  delete task.windowRef.__babelHelperWaveformThemeBridge;
  outcome = await run('website-appearance', task);
  assert.equal(outcome.detail, 'Helper’s waveform colours didn’t start.');

  task = babelTask();
  delete task.lanes[1].wave.setOptions;
  outcome = await run('website-appearance', task);
  assert.match(outcome.debug, /Track rec-2: no WaveSurfer instance/);

  task = babelTask();
  delete task.lanes[0].parts['[part="scroll"]'];
  outcome = await run('website-appearance', task);
  assert.match(outcome.debug, /Track rec-1: the waveform has no wrapper\/scroll shadow parts/);

  task = babelTask();
  task.lanes[0].frame.styleValues = { border: '2px solid red' };
  outcome = await run('website-appearance', task);
  assert.equal(outcome.detail, 'Helper can’t recolour Babel’s track frames.');

  task = babelTask();
  task.lanes[1].regions.push({ el: {} });
  outcome = await run('website-appearance', task);
  assert.match(outcome.debug, /Track rec-2: regions need an element/);

  task = babelTask();
  task.lists.set('section[data-annotation-id] button[id^="speaker-"]', [speakerCell('turn-babel-no-longer-has')]);
  outcome = await run('website-appearance', task);
  assert.equal(outcome.detail, 'Helper can’t colour the speaker column.');

  // Classic/Split rows map to lanes through Babel's turn identity.
  task = babelTask();
  task.mode = 'classic';
  task.lists.set('[data-babel-classic-row="true"][data-annotation-id]', [{ getAttribute: () => 'row-1' }]);
  outcome = await run('website-appearance', task);
  assert.match(outcome.debug, /No Classic row maps to a recording/);
  task.turns['row-1'] = { processedRecordingId: 'rec-2' };
  assert.equal((await run('website-appearance', task)).status, 'pass');
  assertUntouched(task);
});

test('appeal helper needs the task’s project, numbered rows, Babel’s WER and a readable style guide; no guide in the Library skips it', nativeFactoryOptions, async () => {
  let task = babelTask();
  delete task.editor.memoizedProps.projectId;
  let outcome = await run('appeal', task);
  assert.equal(outcome.status, 'fail');
  assert.equal(outcome.detail, 'Helper can’t tell which project this task belongs to.');

  task = babelTask();
  for (const annotation of task.annotations) delete annotation.processedRecordingId;
  outcome = await run('appeal', task);
  assert.equal(outcome.status, 'fail');
  assert.equal(outcome.detail, 'Helper can’t number this task’s segments.');

  task = babelTask();
  task.toolbarProps.diffResult = { speakerDiffs: [] };
  outcome = await run('appeal', task);
  assert.equal(outcome.status, 'fail');
  assert.equal(outcome.detail, 'Helper can’t read the review’s WER.');
  task.toolbarProps.diffResult.overallWordErrorRate = 0.031;
  assert.equal((await run('appeal', task)).status, 'pass');

  task = babelTask();
  task.library['project.listProjectDocuments'] = [{ documentId: 'numbers', name: 'Числительные', label: null, kind: 'markdown', latest: { version: 1 } }];
  outcome = await run('appeal', task);
  assert.equal(outcome.status, 'skip');

  task = babelTask();
  task.library['project.getProjectDocument'] = { body: { kind: 'file', content: null } };
  outcome = await run('appeal', task);
  assert.equal(outcome.status, 'fail');
  assert.equal(outcome.detail, 'Helper can’t read the project’s style guide.');
  assert.match(outcome.debug, /not markdown/);

  task = babelTask();
  delete task.library['project.listProjectDocuments'];
  outcome = await run('appeal', task);
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /answered 404/);
});
