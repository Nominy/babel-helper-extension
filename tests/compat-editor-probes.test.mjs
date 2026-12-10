import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { importBundle } from './fixtures/bundle.mjs';
import { nativeFactoryOptions, nativeEditorModuleId, nativeFactorySource, nativeKeydownHookModuleId } from './fixtures/native-factory-source.mjs';
import ts from 'typescript';
import { nativeCapture } from './fixtures/native-render-capture.mjs';
import { compiledCallback, nativeCommandScope, nativeRegionScope } from './fixtures/native-compiled-scopes.mjs';

const RENDER_LEASE = Symbol.for('babel-helper/native-render-performance');
const MERGE_LEASE = Symbol.for('babel-helper.native-merge-policy/v1');
const EDITOR_MODE = '__babelHelperEditorMode';
const editorSource = nativeFactoryOptions.skip ? undefined : nativeFactorySource(nativeEditorModuleId);

// The real runtime, with the editor readers pointed at the current fake task.
const realRuntime = fileURLToPath(new URL('../node_modules/@nominy/babel-babel-runtime/src/index.mjs', import.meta.url));
const runtime = { name: 'compat-editor-runtime', setup(build) {
  build.onResolve({ filter: /^@nominy\/babel-babel-runtime$/ }, () => ({ path: 'runtime', namespace: 'compat-editor' }));
  build.onLoad({ filter: /.*/, namespace: 'compat-editor' }, () => ({ resolveDir: process.cwd(), contents: `
    export * from ${JSON.stringify(realRuntime)};
    const task = () => globalThis.compatTask;
    export const findBabelEditorFiber = () => task()?.editor ?? null;
    export const readBabelTranscriptBindings = () => task()?.binding ?? null;
    export const readBabelClassicInput = id => task()?.classicInputs?.get(id) ?? null;
    export const subscribeBabelEditorCommits = () => {
      if (task().commitError) throw new Error(task().commitError);
      task().subscriptions++;
      return () => { task().subscriptions--; };
    };
  ` }));
} };
const bundle = entry => importBundle({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser',
  write: false, logLevel: 'silent', plugins: [runtime] }, { key: `${runtime.name}:${entry}` });

/** Minimal element: attributes, explicit query results, and a React fiber link. */
class Element extends EventTarget {
  constructor(attributes = {}, queries = {}) {
    super();
    this.attributes = new Map(Object.entries(attributes));
    this.queries = queries;
    this.isConnected = true;
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  hasAttribute(name) { return this.attributes.has(name); }
  get dataset() { return { annotationId: this.getAttribute('data-annotation-id') }; }
  matches(selector) { return selector.includes('section[data-annotation-id]') && this.attributes.has('data-annotation-id'); }
  querySelectorAll(selector) { return this.queries[selector] ?? []; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

const location = { href: 'https://dashboard.babel.audio/transcription?reviewActionId=task-a', pathname: '/transcription', search: '?reviewActionId=task-a' };
const documentElement = new Element();
const pageDocument = Object.assign(new Element(), { documentElement, location });
documentElement.ownerDocument = pageDocument;
const pageWindow = Object.assign(new EventTarget(), { location, getSelection: () => null });
Object.assign(globalThis, { window: pageWindow, document: pageDocument, location, HTMLElement: Element, Element });

const { EDITOR_COMPAT_PROBES } = await bundle('src/content/compat/editor-probes.ts');
const { installNativeRenderPerformance } = await bundle('src/content/native-render-performance.ts');
const { missingNativeWarningAssertionContract } = await bundle('src/content/native-warning-actions.ts');

/** A task whose transcript, controller, history and Undo command look like Babel's current workbench. */
function nativeTask({ mode = 'native', readOnly = false } = {}) {
  const annotations = [
    { id: 'turn-1', type: 'transcription', processedRecordingId: 'rec-a', startTimeInSeconds: 0, endTimeInSeconds: 2, content: 'one' },
    { id: 'turn-2', type: 'transcription', processedRecordingId: 'rec-a', startTimeInSeconds: 5, endTimeInSeconds: 6, content: 'two' }
  ];
  const history = { undoStack: [], redoStack: [], undo() {}, redo() {}, executeAndPush() {} };
  const state = { isSyncingAnnotationsToWaveSurferRef: { current: false } };
  const writer = update => { if (!state.isSyncingAnnotationsToWaveSurferRef.current && "function" == typeof update) update(annotations); };
  // Babel's compiled command scope; its memo cache keeps the history right before `execute`.
  const { commands: { executeCustomCommand: execute, update }, memoCache } = nativeCommandScope(history, writer);
  const nativeMerge = (id, direction) => ({ content: direction === "above" ? 'a' : 'b',
    start: Math.min(1, 2), end: Math.max(3, 4), lowConfidenceResolved: true, do: () => {}, undo: () => {} });
  const onMergeUp = id => { nativeMerge(id, "above"); return "There's no earlier turn within "; };
  const controller = { split() {}, mergeUp: onMergeUp, toggleWarningAssertion(_id, _reason) {} };
  const handlers = { onChangeText() {}, onActivate() {}, onSelect() {}, onMergeUp };
  const panel = { annotations, tracks: [{ id: 'rec-a', label: 'Speaker 1' }], mode: 'transcription', lockSegments: false,
    onCreateAnnotation() {}, onDeleteAnnotation() {}, onMergeAnnotations() {}, onChangeAnnotationTime() {} };
  const binding = { reviewActionId: 'task-a', readOnly, annotations, panel, controller, history, tracks: panel.tracks,
    pendingTextById: {}, transcript: { handlers, lintIssues: [], lowConfidence: { getLowConfidenceIndices: () => [] },
      vocabulary: { bracketTypes: [{ open: '[', close: ']' }] }, tagOptions: { bracket: [{ name: 'noise' }], style: [], curly: [] } } };
  // Row menus: Radix provider (closed), trigger button, and the declared items. As in Babel, the
  // merge items sit in title wrappers with `disabled`; Delete is a direct item without it.
  const icon = { props: { className: 'size-3' } };
  const merge = label => ({ props: { title: '', children: { props: { disabled: false, onClick() {}, children: [icon, label] } } } });
  const items = [merge('Merge With Above'), merge('Merge With Below'), { props: { onClick() {}, children: [icon, 'Delete'] } }];
  const triggers = [];
  const menus = annotations.map(turn => {
    const trigger = new Element({ 'aria-haspopup': 'menu' });
    triggers.push(trigger);
    const menu = { memoizedProps: { annotationId: turn.id, canMergeAbove: true, canMergeBelow: true, onMergeAbove() {}, onMergeBelow() {}, onDelete() {} } };
    const root = { return: menu, memoizedProps: { open: false, triggerId: `trigger-${turn.id}`, triggerRef: { current: null }, onOpenChange() {}, children: items } };
    const button = { return: root, stateNode: trigger, memoizedProps: {} };
    root.child = button;
    menu.child = root;
    Object.defineProperty(trigger, '__reactFiber$test', { value: button });
    return menu;
  });
  for (let index = 0; index < menus.length - 1; index++) menus[index].sibling = menus[index + 1];
  const turns = annotations.map((turn, index) => ({ memoizedProps: { turn, handlers },
    child: { memoizedProps: { onStartEdit() {} }, child: menus[index] } }));
  turns[0].sibling = turns[1];
  const eligibility = Object.fromEntries(annotations.map(turn => [turn.id, { canMergeAbove: false, canMergeBelow: false }]));
  // The panel's compiled eligibility scope: `eM[20]=lockSegments, eM[21]=turns, eM[22]=records`.
  const panelFiber = { memoizedProps: panel, child: turns[0],
    updateQueue: { memoCache: { data: [[Symbol.for('react.memo_cache_sentinel'), false, annotations, eligibility]], index: 0 } } };
  // The compiled workbench (2026-12-09): the inlined annotation hook's cache keeps each callback after
  // its dependencies (merge over [execute, annotations, writer], acknowledgement over [reasons,
  // annotations, update]); the workbench's own cache holds `mergeUp` over [annotationsRef, merge]
  // and the controller after its dependencies.
  const annotationCache = [execute, annotations, writer, nativeMerge, () => '', annotations, update, controller.toggleWarningAssertion];
  const workbenchCache = [{ current: annotations }, nativeMerge, onMergeUp, controller.split, onMergeUp, controller];
  memoCache.data.push(annotationCache, workbenchCache);
  const editor = { memoizedProps: { reviewActionId: 'task-a', projectCategory: 'transcription' }, child: panelFiber,
    memoizedState: null, updateQueue: { memoCache } };
  const rows = annotations.map((turn, index) => new Element({ 'data-annotation-id': turn.id },
    { 'button[aria-haspopup="menu"]': [triggers[index]], '[data-offset]': [new Element()] }));
  for (const row of rows) row.ownerDocument = pageDocument;
  return { binding, editor, writer, annotationCache, workbenchCache, rows, items, menus, panelFiber, handlers, mode,
    subscriptions: 0, classicInputs: new Map() };
}

function lease({ states = {}, sources = { [nativeEditorModuleId]: editorSource },
  modules = { [nativeKeydownHookModuleId]: nativeFactorySource(nativeKeydownHookModuleId) } } = {}) {
  const release = () => {};
  release.status = () => Object.fromEntries(Object.entries(states).map(([boundary, status]) => [`${nativeEditorModuleId}:${boundary}`, status]));
  release.sources = () => sources;
  release.importSource = id => modules[id] ?? null;
  return release;
}
const HEALTHY = { 'editor-imports': { state: 'installed' }, 'slate-history-import': { state: 'installed', reason: '59154/$k' },
  'turn-memo': { state: 'installed' }, 'turn-playhead': { state: 'fallback' } };

/** Installs the task and page state; waitFor evaluates once, then (as at the deadline) its timeout. */
function context(task, { mode = task.mode, renderLease = lease({ states: HEALTHY }), activeMode = mode, playback = null } = {}) {
  globalThis.compatTask = task;
  for (const key of [RENDER_LEASE, EDITOR_MODE]) delete pageWindow[key];
  if (renderLease) pageWindow[RENDER_LEASE] = renderLease;
  if (activeMode) Object.defineProperty(pageWindow, EDITOR_MODE, { value: activeMode, configurable: true });
  pageDocument.queries = { 'section[data-annotation-id], [data-babel-classic-row="true"][data-annotation-id]': task.rows,
    '[aria-label="Play all tracks"], [aria-label="Pause all tracks"]': [new Element()] };
  return { reviewActionId: 'task-a', readOnly: task.binding.readOnly, mode, route: 'task', documentRef: pageDocument,
    windowRef: pageWindow, session: { reviewActionId: 'task-a', readOnly: task.binding.readOnly }, playback, waves: null,
    async waitFor(evaluate, _deadline, onTimeout) { return evaluate() ?? onTimeout(); },
    progress() {}, cancelled: false };
}
const probe = (id, ctx) => EDITOR_COMPAT_PROBES[id](ctx);

test('editor: a healthy page passes; fallback rendering counts as working', nativeFactoryOptions, async () => {
  const result = await probe('native-editor', context(nativeTask()));
  assert.equal(result.status, 'pass');
  assert.match(result.debug, /turn-playhead/);
});

test('editor: Classic and Tiling do not require unmounted native row boundaries', nativeFactoryOptions, async () => {
  const states = { 'editor-imports': HEALTHY['editor-imports'], 'slate-history-import': HEALTHY['slate-history-import'] };
  for (const mode of ['classic', 'tiling']) {
    const task = nativeTask({ mode });
    assert.equal((await probe('native-editor', context(task, { renderLease: lease({ states }) }))).status, 'pass');
    task.editor.memoizedProps.projectCategory = 'error-categorization';
    const result = await probe('native-editor', context(task, { renderLease: lease({ states }) }));
    assert.equal(result.status, 'fail', 'Error categorization still renders native rows in every mode');
    assert.match(result.debug, /turn-memo, turn-playhead/);
  }
});

test('editor: a page opened before Helper loaded asks for a reload', nativeFactoryOptions, async () => {
  const result = await probe('native-editor', context(nativeTask(), { renderLease: null }));
  assert.deepEqual([result.status, result.detail], ['fail', 'Helper isn’t connected to this page. Reload the page.']);
});

test('editor: a required boundary that never reported fails instead of reading as healthy', nativeFactoryOptions, async () => {
  const { 'turn-playhead': _missing, ...states } = HEALTHY;
  const result = await probe('native-editor', context(nativeTask(), { renderLease: lease({ states }) }));
  assert.equal(result.status, 'fail');
  assert.match(result.debug, /turn-playhead/);
});

test('editor: an unsupported boundary fails with its cause; wave boundaries belong to the audio check', nativeFactoryOptions, async () => {
  const states = { ...HEALTHY, 'wave-scroll': { state: 'unsupported', reason: 'wave' } };
  assert.equal((await probe('native-editor', context(nativeTask(), { renderLease: lease({ states }) }))).status, 'pass');
  states['slate-history'] = { state: 'unsupported', reason: 'Native withHistory did not return a history editor' };
  const result = await probe('native-editor', context(nativeTask(), { renderLease: lease({ states }) }));
  assert.equal(result.detail, 'Helper couldn’t connect to Babel’s editor.');
  assert.match(result.debug, /withHistory/);
});

test('editor: every Slate editor must get the wrapped history, in source and when mounted', nativeFactoryOptions, async () => {
  const historyAlias = editorSource.match(/(?:^|[,;{\s])([\w$]+)=[\w$]+\(59154\)/)?.[1];
  assert.ok(historyAlias, 'The captured editor imports the native history module');
  const wrap = new RegExp(`\\(0,${historyAlias}\\.\\$k\\)\\((\\(0,[\\w$]+\\.[\\w$]+\\)\\(\\(0,[\\w$]+\\.[\\w$]+\\)\\(\\)\\))\\)`);
  assert.ok(wrap.test(editorSource), 'The captured editor creates Slate through withHistory');
  const unwrapped = editorSource.replace(wrap, '$1');
  let result = await probe('native-editor', context(nativeTask(), { renderLease: lease({ states: HEALTHY, sources: { 1: unwrapped } }) }));
  assert.equal(result.status, 'fail');
  assert.match(result.debug, /slate history/);
  const task = nativeTask();
  task.editor.child.child.child = { memoizedProps: { editor: { children: [], insertData() {}, apply() {} } } };
  result = await probe('native-editor', context(task));
  assert.match(result.debug, /without history/);
});

test('editor: the lease remembers an unsupported boundary even after another row reports installed', () => {
  const windowRef = { webpackChunk_N_E: [] };
  const statuses = [];
  installNativeRenderPerformance({ windowRef, onStatus: status => { if (status.boundary === 'turn-playhead') statuses.push(status.state); },
    adapterFactory: report => {
      report({ boundary: 'turn-playhead', state: 'installed' });
      report({ boundary: 'turn-playhead', state: 'unsupported', reason: 'row 2' });
      report({ boundary: 'turn-playhead', state: 'installed' });
      report({ boundary: 'turn-playhead', state: 'fallback' });
      return { adaptImport: value => value, release() {} };
    } });
  const factory = function editor() { return 'data-turn-issues data-annotation-id onDraftTag'; };
  const modules = { 7: factory };
  windowRef.webpackChunk_N_E.push([[7], modules]);
  modules[7]({}, {}, () => ({}));
  const release = windowRef[RENDER_LEASE];
  assert.deepEqual(release.status()['7:turn-playhead'], { state: 'unsupported', reason: 'row 2' });
  assert.deepEqual(statuses, ['installed', 'unsupported']);
  assert.match(release.sources()[7], /onDraftTag/);
  release();
});

test('editor: a page still running another editor mode asks for a reload', nativeFactoryOptions, async () => {
  const result = await probe('native-editor', context(nativeTask(), { activeMode: 'classic' }));
  assert.match(result.detail, /Classic editor\. Reload the page/);
});

test('editor updates: a commit hook that cannot attach fails', nativeFactoryOptions, () => {
  const task = nativeTask();
  assert.equal(probe('editor-commits', context(task)).status, 'pass');
  assert.equal(task.subscriptions, 0);
  task.commitError = 'Native editor commit hook ownership was replaced.';
  const result = probe('editor-commits', context(task));
  assert.deepEqual([result.status, result.debug], ['fail', task.commitError]);
});

test('undoable segment changes resolve Babel’s current merge command, history and region writer', nativeFactoryOptions, () => {
  const task = nativeTask();
  assert.equal(probe('annotation-transaction', context(task)).status, 'pass');
  task.workbenchCache.length = 0;
  const result = probe('annotation-transaction', context(task));
  assert.deepEqual([result.status, result.debug], ['fail', 'native-annotation-controller-unsupported']);
});

test('segment actions require every panel callback the timestamp bridge calls', nativeFactoryOptions, () => {
  const task = nativeTask();
  assert.equal(probe('segment-edits', context(task)).status, 'pass');
  delete task.binding.panel.onChangeAnnotationTime;
  delete task.binding.controller.split;
  assert.match(probe('segment-edits', context(task)).debug, /panel\.onChangeAnnotationTime, controller\.split/);
});

test('segment menu: the menu button and its Delete/Merge items are found without opening it', nativeFactoryOptions, async () => {
  const task = nativeTask();
  assert.equal((await probe('segment-menu', context(task))).status, 'pass');
  task.items.pop();
  const result = await probe('segment-menu', context(task));
  assert.equal(result.status, 'fail');
  assert.match(result.debug, /Delete/);
});

test('merge across gaps: closed menus prove item, dropdown and trigger shapes; a missing piece names its cause', nativeFactoryOptions, async () => {
  const task = nativeTask();
  const healthy = await probe('merge-across-gaps', context(task));
  // Babel's contract holds; only the page's own policy is missing.
  assert.deepEqual([healthy.status, healthy.debug], ['fail', 'The page has no merge policy.']);
  for (const menu of task.menus) menu.child.memoizedProps.triggerId = undefined;
  const result = await probe('merge-across-gaps', context(task));
  assert.deepEqual([result.detail, result.debug], ['Helper can’t merge segments across gaps.', 'native-merge-open-menu-unsupported']);
});

test('merge across gaps: the page’s installed policy is asked to inspect beneath its own patches', nativeFactoryOptions, async () => {
  const task = nativeTask();
  const calls = [];
  const policy = { merge() {}, reconcile() {}, handleInteraction() {}, dispose() {},
    inspect() { calls.push('inspect'); return { turns: 2, menus: 2, keyboard: true }; } };
  Object.defineProperty(globalThis, MERGE_LEASE, { configurable: true, value: { version: 1, owner: Symbol('owner'), policy } });
  try {
    assert.equal((await probe('merge-across-gaps', context(task))).status, 'pass');
    assert.deepEqual(calls, ['inspect']);
    policy.inspect = () => { throw new Error('native-merge-keyboard-unsupported'); };
    assert.equal((await probe('merge-across-gaps', context(task))).debug, 'native-merge-keyboard-unsupported');
  } finally { delete globalThis[MERGE_LEASE]; }
});

test('find and replace: reads every segment and answers the popup’s status request', nativeFactoryOptions, async () => {
  const task = nativeTask();
  const ctx = context(task);
  let request = null;
  const respond = event => {
    request = event.detail;
    pageWindow.dispatchEvent(new CustomEvent('babel-helper-recovered-editor-response', { detail: { id: event.detail.id,
      result: { ok: true, sessionId: 'session', segmentCount: 2, canRecover: false } } }));
  };
  documentElement.setAttribute('data-babel-helper-native-find-replace', 'true');
  // Node's EventTarget does not remove boolean-capture listeners; the bridge's phase is irrelevant here.
  pageWindow.addEventListener('babel-helper-recovered-editor-request', respond);
  try {
    assert.equal((await probe('find-replace', ctx)).status, 'pass');
    assert.equal(request.operation, 'native-replacement-status');
    pageWindow.removeEventListener('babel-helper-recovered-editor-request', respond);
    assert.equal((await probe('find-replace', ctx)).detail, 'Find and replace isn’t connected. Reload the page.');
    task.workbenchCache.length = 0;
    assert.equal((await probe('find-replace', ctx)).debug, 'native-annotation-controller-unsupported');
  } finally {
    pageWindow.removeEventListener('babel-helper-recovered-editor-request', respond);
    documentElement.removeAttribute('data-babel-helper-native-find-replace');
  }
});

test('contract C-TEXT-1: find and replace: a segment whose content is the number 11 reads as text', nativeFactoryOptions, async () => {
  const task = nativeTask();
  task.binding.annotations[0].content = 11;
  const ctx = context(task);
  const respond = event => pageWindow.dispatchEvent(new CustomEvent('babel-helper-recovered-editor-response', { detail: { id: event.detail.id,
    result: { ok: true, sessionId: 'session', segmentCount: 2, canRecover: false } } }));
  documentElement.setAttribute('data-babel-helper-native-find-replace', 'true');
  pageWindow.addEventListener('babel-helper-recovered-editor-request', respond);
  try {
    const outcome = await probe('find-replace', ctx);
    assert.notEqual(outcome.debug, 'native-find-replace-text-unavailable');
    assert.equal(outcome.status, 'pass', `${outcome.detail} ${outcome.debug ?? ''}`);
  } finally {
    pageWindow.removeEventListener('babel-helper-recovered-editor-request', respond);
    documentElement.removeAttribute('data-babel-helper-native-find-replace');
  }
});

test('tag menu keys: Babel’s picker contract is proven from its editor source while no turn is edited', nativeFactoryOptions, () => {
  const task = nativeTask();
  assert.equal(probe('tag-dropdown-keyboard', context(task)).status, 'pass');
  const changed = editorSource.replaceAll('byKeyboard', 'viaKeys');
  const result = probe('tag-dropdown-keyboard', context(task, { renderLease: lease({ states: HEALTHY, sources: { 1: changed } }) }));
  assert.deepEqual([result.status, result.debug], ['fail', 'Changed: wrap state']);
});

test('arrow keys: Babel’s bubbling window seek listener is required', nativeFactoryOptions, () => {
  const task = nativeTask();
  assert.equal(probe('arrow-seek', context(task)).status, 'pass');
  // The editor passes its seek handler to an imported hook that owns the window listener.
  const hook = nativeFactorySource(nativeKeydownHookModuleId);
  const capture = hook.replace(/window\.addEventListener\("keydown",([\w$]+)\)/g, 'window.addEventListener("keydown",$1,!0)');
  assert.notEqual(capture, hook, 'The captured bubbling listener was changed');
  const withHook = source => lease({ states: HEALTHY, modules: { [nativeKeydownHookModuleId]: source } });
  assert.equal(probe('arrow-seek', context(task, { renderLease: withHook(capture) })).status, 'fail');
  assert.equal(probe('arrow-seek', context(task, { renderLease: withHook(undefined) })).status, 'fail');
  const unseeking = editorSource.replace(/"ArrowLeft"===/g, '"KeyQ"===');
  assert.equal(probe('arrow-seek', context(task, { renderLease: lease({ states: HEALTHY, sources: { 1: unseeking } }) })).status, 'fail');
});

test('quick region tags: vocabulary and the region text box are found', nativeFactoryOptions, () => {
  const task = nativeTask();
  assert.equal(probe('quick-region-autocomplete', context(task)).status, 'pass');
  delete task.binding.transcript.tagOptions;
  assert.equal(probe('quick-region-autocomplete', context(task)).detail, 'Helper can’t read Babel’s tag list.');
});

test('click without seeking: frozen handlers or players fail', nativeFactoryOptions, () => {
  const task = nativeTask();
  const playback = { waves: [{ seekTo() {} }] };
  assert.equal(probe('segment-click-seek', context(task, { playback })).status, 'pass');
  Object.freeze(playback.waves[0]);
  assert.match(probe('segment-click-seek', context(task, { playback })).debug, /seekTo/);
  Object.defineProperty(task.handlers, 'onSelect', { value() {}, writable: false });
  assert.match(probe('segment-click-seek', context(task, { playback })).debug, /onSelect/);
});

test('click without seeking: a player whose seekTo is an inherited read-only method fails', nativeFactoryOptions, () => {
  const task = nativeTask();
  const prototype = Object.defineProperty({}, 'seekTo', { value() {}, writable: false });
  const playback = { waves: [Object.create(prototype)] };
  assert.match(probe('segment-click-seek', context(task, { playback })).debug, /seekTo/);
});

test('text editing: the editor-control protocol answers and a static row can start editing', nativeFactoryOptions, async () => {
  const task = nativeTask();
  const ctx = context(task);
  const answer = (target, request) => {
    const base = { id: request.id, ok: true, reviewActionId: 'task-a', readOnly: false };
    const result = request.operation === 'session' ? { ...base, routeKey: '/transcription?reviewActionId=task-a' }
      : request.operation === 'identities' ? { ...base, href: location.href, identities: [] }
        : { ...base, annotationId: request.annotationId, text: 'one', start: 0, end: 0, direction: 'none' };
    target.setAttribute('data-babel-helper-editor-result', JSON.stringify(result));
  };
  for (const element of [documentElement, ...task.rows]) element.dispatchEvent = event => { answer(element, JSON.parse(event.detail)); return true; };
  documentElement.matches = () => false;
  assert.equal((await probe('text-editing', ctx)).status, 'pass');
  task.editor.child.child.child.memoizedProps = {};
  const result = await probe('text-editing', ctx);
  assert.deepEqual([result.status, result.debug], ['fail', 'onStartEdit']);
  documentElement.dispatchEvent = () => true;
  assert.equal((await probe('text-editing', ctx)).detail, 'Helper can’t read the task from Babel’s editor.');
});

test('helper connection: Helper’s session error is reported plainly', nativeFactoryOptions, async () => {
  const task = nativeTask();
  pageWindow.__babelHelperRecoveredEditorBridge = { getEditorSnapshot() {} };
  pageWindow.__babelHelperPlaybackBridge = {};
  try {
    documentElement.setAttribute('data-babel-helper-native-session',
      JSON.stringify({ href: location.href, status: 'ready', reviewActionId: 'task-a', readOnly: false, error: '' }));
    assert.equal((await probe('helper-bridges', context(task))).status, 'pass');
    documentElement.setAttribute('data-babel-helper-native-session',
      JSON.stringify({ href: location.href, status: 'error', reviewActionId: '', readOnly: null, error: 'Native editor commit root is unavailable.' }));
    const result = await probe('helper-bridges', context(task));
    assert.deepEqual([result.detail, result.debug], ['Helper lost track of Babel’s editor. Reload the page.', 'Native editor commit root is unavailable.']);
  } finally {
    delete pageWindow.__babelHelperRecoveredEditorBridge;
    delete pageWindow.__babelHelperPlaybackBridge;
    documentElement.removeAttribute('data-babel-helper-native-session');
  }
});

test('error focus: only error tasks are checked', nativeFactoryOptions, async () => {
  assert.equal((await probe('error-focus', context(nativeTask()))).status, 'skip');
});

test('accept all warnings: Babel’s acknowledgement callback writes the given reason over the current list', nativeFactoryOptions, () => {
  const capture = nativeCapture();
  // The annotation hook's returned acknowledgement callback, a compiled scope since 2026-12-09.
  const reference = capture.one(node => ts.isPropertyAssignment(node) && node.name.text === 'toggleWarningAssertion' &&
    capture.hasProperties(node.parent, 'localAnnotations')).initializer;
  const { callback } = compiledCallback(capture, reference);
  const toggle = new Function(`return (${callback.getText(capture.ast)})`)();
  const task = nativeTask();
  task.binding.controller.toggleWarningAssertion = toggle;
  task.annotationCache[task.annotationCache.length - 1] = toggle;
  assert.equal(missingNativeWarningAssertionContract(task.editor, task.binding), '');
  task.annotationCache[task.annotationCache.length - 3] = [...task.binding.annotations];
  assert.equal(missingNativeWarningAssertionContract(task.editor, task.binding), 'current annotation list');
  task.binding.controller.toggleWarningAssertion = (id, reason) => [id, reason];
  assert.match(missingNativeWarningAssertionContract(task.editor, task.binding), /assertedWarnings write/);
});

/** Adds Babel's query-client provider, recording list and compiled waveform region hook to a task. */
function baselineTask(query, registry = { 'rec-a': { plugins: { regions: { getRegions: () => [] } } } }) {
  const task = nativeTask();
  const { helpers: regionHelpers, memoCache } = nativeRegionScope(() => registry);
  const helpers = { isSyncingAnnotationsToWaveSurferRef: regionHelpers.isSyncingAnnotationsToWaveSurferRef,
    deleteRegionFromWaveSurfer: regionHelpers.deleteRegionFromWaveSurfer };
  // The compiled writer scope: `[lint, sync, waveSurferHelpers]` before the writer.
  task.editor.updateQueue.memoCache.data.push([() => {}, () => {}, helpers, task.writer], ...memoCache.data);
  Object.assign(task.editor.memoizedProps, { mode: 'transcription', transcriptionChunkProcessedRecordings: [{ processedRecordingId: 'rec-a' }] });
  const client = Object.create({ query, mutation() {}, requestAsPromise() {} });
  task.editor.return = { memoizedProps: { value: { client, queryClient: {} } } };
  return task;
}
const baselineRows = {
  'transcriptions.getReviewActionsForChunk': [{ id: 'task-a', level: 2, createdAt: '2026-10-30T00:00:00Z', workerId: null },
    { id: 'base', level: 1, createdAt: '2026-10-29T00:00:00Z', workerId: 'w' }],
  'transcriptions.getAnnotationsByReviewActionId': { lintErrors: [], annotations: [{ id: 'old', reviewActionId: 'base', type: 'transcription',
    content: 'old', intensity: null, processedRecordingId: 'rec-a', startTimeInSeconds: 0, endTimeInSeconds: 1 }] }
};

test('reset to earlier version: unreachable Babel skips; a changed endpoint or response fails', nativeFactoryOptions, async () => {
  const calls = [];
  const healthy = await probe('baseline-reset', context(baselineTask(async path => { calls.push(path); return baselineRows[path]; })));
  assert.equal(healthy.status, 'pass');
  assert.deepEqual(calls, Object.keys(baselineRows));
  const trpcError = (message, data) => Object.assign(new Error(message), { data });
  const unreachable = 'Couldn’t reach Babel to check this. It will be checked next time.';
  for (const [error, status, detail, debug] of [
    [new TypeError('Failed to fetch'), 'skip', unreachable, 'Failed to fetch'],
    [trpcError('Bad gateway', { httpStatus: 502, code: 'BAD_GATEWAY' }), 'skip', unreachable, 'Bad gateway · 502 · BAD_GATEWAY'],
    [trpcError('Slow down', { code: 'TOO_MANY_REQUESTS' }), 'skip', unreachable, 'Slow down · TOO_MANY_REQUESTS'],
    [trpcError('No procedure found', { httpStatus: 404, code: 'NOT_FOUND' }), 'fail', 'Babel’s earlier-version data changed.',
      'No procedure found · 404 · NOT_FOUND'],
    [trpcError('Invalid input', { code: 'BAD_REQUEST' }), 'fail', 'Babel’s earlier-version data changed.', 'Invalid input · BAD_REQUEST']
  ]) {
    const result = await probe('baseline-reset', context(baselineTask(async () => { throw error; })));
    assert.deepEqual([result.status, result.detail, result.debug], [status, detail, debug]);
  }
  const changed = await probe('baseline-reset', context(baselineTask(async path =>
    path === 'transcriptions.getAnnotationsByReviewActionId' ? { rows: [] } : baselineRows[path])));
  assert.deepEqual([changed.status, changed.debug], ['fail', 'baseline-response-incomplete']);
  const regionless = baselineTask(async path => baselineRows[path], {});
  assert.deepEqual((await probe('baseline-reset', context(regionless))).debug, 'baseline-regions-unavailable');
});

test('contract C-TEXT-1: reset to earlier version: numeric segment content in the current task and baseline passes', nativeFactoryOptions, async () => {
  const task = baselineTask(async path => path === 'transcriptions.getAnnotationsByReviewActionId'
    ? { ...baselineRows[path], annotations: baselineRows[path].annotations.map(row => ({ ...row, content: 11 })) } : baselineRows[path]);
  task.binding.annotations[0].content = 11;
  const outcome = await probe('baseline-reset', context(task));
  assert.notEqual(outcome.debug, 'baseline-current-source-invalid');
  assert.equal(outcome.status, 'pass', `${outcome.detail} ${outcome.debug ?? ''}`);
});

test('loading screen: passes once Babel’s loader was recognised among the editor’s imports, fails otherwise', nativeFactoryOptions, async () => {
  const attached = { ...HEALTHY, 'loading-screen': { state: 'installed' } };
  assert.equal((await probe('loading-screen', context(nativeTask(), { renderLease: lease({ states: attached }) }))).status, 'pass');
  const missing = await probe('loading-screen', context(nativeTask()));
  assert.equal(missing.status, 'fail');
  assert.equal(missing.detail, 'Helper couldn’t attach to Babel’s loading screen.');
  assert.equal((await probe('loading-screen', context(nativeTask(), { renderLease: null }))).status, 'fail');
});

function tilingContext() {
  const task = nativeTask({ mode: 'tiling' });
  const ctx = context(task, { renderLease: lease({ states: { ...HEALTHY, 'tiling-transcript': { state: 'installed' } } }) });
  pageDocument.queries['[data-babel-classic-row="true"][data-annotation-id]'] = task.rows;
  for (const row of task.rows) task.classicInputs.set(row.getAttribute('data-annotation-id'), { row });
  pageDocument.queries['[data-babel-tiling-toolbar]'] = [new Element()];
  return ctx;
}

test('Tiling: every pane carries Babel’s track colour, because speaker names are no longer on screen', nativeFactoryOptions, async () => {
  const ctx = tilingContext();
  const pane = color => Object.assign(new Element(), { style: { getPropertyValue: name => name === '--babel-tiling-speaker' ? color : '' } });
  pageDocument.queries['[data-babel-tiling-pane]'] = [pane('#64B5F6'), pane('#B083FF')];
  assert.equal((await probe('classic-editor', ctx)).status, 'pass');
  pageDocument.queries['[data-babel-tiling-pane]'] = [pane('#64B5F6'), pane('')];
  const result = await probe('classic-editor', ctx);
  assert.equal(result.status, 'fail');
  assert.equal(result.detail, 'Tiling can’t show the speakers’ colours.');
});

test('Tiling: Babel’s toolbar is taken out of the panel, and sits in the Diff View row whenever Babel renders that row', nativeFactoryOptions, async () => {
  const ctx = tilingContext();
  const diffSwitch = '#diff-mode[role="switch"], #show-answer[role="switch"]';
  assert.equal((await probe('classic-editor', ctx)).status, 'pass', 'no Diff View row: the toolbar stays in the panel');
  pageDocument.queries[diffSwitch] = [new Element()];
  const unmoved = await probe('classic-editor', ctx);
  assert.equal(unmoved.status, 'fail');
  assert.equal(unmoved.detail, 'Tiling couldn’t move the toolbar next to Diff View.');
  pageDocument.queries['[data-babel-tiling-toolbar-slot] [data-babel-tiling-toolbar]'] = [new Element()];
  assert.equal((await probe('classic-editor', ctx)).status, 'pass');
  pageDocument.queries['[data-babel-tiling-toolbar]'] = [];
  const absent = await probe('classic-editor', ctx);
  assert.equal(absent.status, 'fail');
  assert.equal(absent.detail, 'Tiling couldn’t take over Babel’s toolbar.');
});

test('play buttons: Babel’s toolbar has jump back, play/pause, jump forward and a divider as neighbours', nativeFactoryOptions, async () => {
  const play = 'button:is([aria-label="Play all tracks"], [aria-label="Pause all tracks"])';
  const selectors = [`button[aria-label^="Jump back "]:has(+ ${play})`, play,
    `${play} + button[aria-label^="Jump forward "]`, `${play} + button[aria-label^="Jump forward "] + div`];
  const ctx = context(nativeTask());
  for (const selector of selectors) pageDocument.queries[selector] = [new Element()];
  assert.equal((await probe('play-controls', ctx)).status, 'pass');
  pageDocument.queries[selectors[2]] = [];
  const result = await probe('play-controls', ctx);
  assert.equal(result.status, 'fail');
  assert.equal(result.detail, 'Helper can’t find Babel’s play buttons.');
  assert.match(result.debug, /Jump forward/);
});

test('faulty task: the workbench names the review level as a number and the task’s rows can be numbered', nativeFactoryOptions, async () => {
  const task = nativeTask({ mode: 'tiling' });
  const ctx = context(task);
  let result = await probe('fault-report', ctx);
  assert.equal(result.status, 'fail');
  assert.equal(result.detail, 'Helper can’t read this task’s review level.');
  task.editor.memoizedProps.reviewActionLevel = 'L1';
  assert.equal((await probe('fault-report', ctx)).status, 'fail', 'Babel’s level is a number, not a label');
  task.editor.memoizedProps.reviewActionLevel = 2;
  assert.equal((await probe('fault-report', ctx)).status, 'pass');
  for (const annotation of task.binding.annotations) annotation.processedRecordingId = null;
  result = await probe('fault-report', ctx);
  assert.equal(result.status, 'fail');
  assert.equal(result.detail, 'Helper can’t number this task’s segments.');
});

test('word lookup: the transcript column’s parent is a flex row, where the panel becomes the left column', nativeFactoryOptions, async t => {
  const card = new Element(), column = Object.assign(new Element(), { parentElement: card });
  const wrapper = Object.assign(new Element(), { parentElement: column }), scroll = Object.assign(new Element(), { parentElement: wrapper });
  let style = { display: 'flex', flexDirection: 'row' };
  pageDocument.defaultView = { getComputedStyle: element => element === card ? style : {} };
  t.after(() => { delete pageDocument.defaultView; });
  const ctx = context(nativeTask());
  assert.equal((await probe('lookup-panel', ctx)).status, 'fail', 'no transcript on the page');
  pageDocument.queries['[data-transcript-scroll]'] = [scroll];
  assert.equal((await probe('lookup-panel', ctx)).status, 'pass');
  style = { display: 'flex', flexDirection: 'column' };
  const result = await probe('lookup-panel', ctx);
  assert.equal(result.status, 'fail');
  assert.equal(result.detail, 'Helper can’t find the card around the transcript.');
});
