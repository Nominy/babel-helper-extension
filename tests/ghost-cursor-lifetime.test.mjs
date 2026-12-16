import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function loadEntry(entryPoint, options = {}) {
  const result = await build({ entryPoints: [entryPoint], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent', ...options });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
}

const { registerGhostCursor } = await loadEntry('src/features/ghost-cursor.ts');
const { createRowTimeApi } = await loadEntry('src/site/row-time.ts');
const { registerFocusToggle } = await loadEntry('src/features/focus-toggle-feature.ts');
const { registerSpeakerWorkflow } = await loadEntry('src/features/speaker-workflow.ts');
const { registerPlaybackRowTracking } = await loadEntry('src/features/playback-row-tracking.ts');
const { buildCurrentL0TimingTaskId } = await loadEntry('src/services/l0-timing-identity.ts');
const { createState } = await loadEntry('src/core/state-store.ts');
const { getCurrentL0TimingIndex, parseL0TimingUpdate } = await loadEntry('src/content/l0-timing-listener.ts');
const { registerAutoSegmentation } = await loadEntry('src/features/auto-segmentation.ts');
const tilingWorkflow = await loadEntry('src/features/speaker-workflow.ts', {
  plugins: [{
    name: 'tiling-workflow-native-bindings',
    setup(build) {
      build.onResolve({ filter: /^@nominy\/babel-babel-runtime$/ }, () => ({ path: 'runtime', namespace: 'tiling-workflow' }));
      build.onLoad({ filter: /.*/, namespace: 'tiling-workflow' }, () => ({ contents: `
        export const readBabelTrackBindings = () => document.tilingWorkflowFixture.readBindings();
        export const flushBabelClassicInputs = () => document.tilingWorkflowFixture.flushInputs();
        export const subscribeBabelEditorCommits = callback => document.tilingWorkflowFixture.subscribe(callback);
        export const readAudioEnhancementState = () => null;
      ` }));
    }
  }]
});
const SOURCE_EVENT = 'babel-audio-enhancement-state';

class ElementFixture {
  constructor(tagName = 'div') {
    this.tagName = tagName;
    this.children = [];
    this.style = {};
    this.dataset = {};
    this.attributes = new Map();
    this.parentNode = null;
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.offsetWidth = 300;
    this.offsetHeight = 24;
    this.textContent = '';
  }
  get parentElement() { return this.parentNode; }
  get ownerDocument() { return globalThis.document; }
  get isConnected() { return this.root === true || this.parentNode?.isConnected === true; }
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; return child; }
  remove() { this.parentNode?.removeChild(this); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  dispatchEvent() { return true; }
  removeAttribute(name) { this.attributes.delete(name); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(value) { if (value) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector) ?? null; }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches?.(selector)) return child;
      const found = child.querySelector?.(selector);
      if (found) return found;
    }
    return null;
  }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [...(child.matches?.(selector) ? [child] : []), ...(child.querySelectorAll?.(selector) ?? [])]);
  }
  matches(selector) {
    if (selector === '[data-babel-tiling]' || selector === '[data-babel-tiling-pane]') return this.hasAttribute(selector.slice(1, -1));
    if (selector === '[data-babel-tiling-pane][hidden]') return this.hasAttribute('data-babel-tiling-pane') && this.hidden;
    return (selector === '[data-transcript-scroll]' && this.hasAttribute('data-transcript-scroll')) || selector === this.tagName ||
      (selector.includes('section[data-annotation-id]') && this.tagName === 'section' && Boolean(this.dataset.annotationId)) ||
      (selector.includes('[data-slate-editor') && this.getAttribute('data-slate-editor') === 'true');
  }
  getBoundingClientRect() {
    const preceding = this.tagName === 'span' ? this.parentNode.children.slice(0, this.parentNode.children.indexOf(this)) : [];
    const left = 10 + preceding.reduce((length, child) => length + (child.textContent?.length ?? 0), 0) * 5;
    return { top: 10, bottom: 34, left, right: left + 300, height: 24, width: 300 };
  }
}
class EditorControlFixture {
  constructor(row, value) {
    this.row = row;
    this.element = row.appendChild(new ElementFixture('div'));
    this.element.setAttribute('data-slate-editor', 'true');
    this.value = value;
    this.selectionStart = 0;
    this.selectionEnd = 0;
  }
  get isConnected() { return this.row.isConnected; }
  getCaretRect(offset) { return { top: 10, left: 10 + offset * 5, height: 24 }; }
}
class RowFixture extends ElementFixture {
  constructor(annotationId, lane) {
    super('section');
    this.identity = { annotationId, processedRecordingId: `stable-${lane}`, speakerKey: `stable-${lane}`, trackLabel: `Speaker ${lane}`, startText: '0:00', endText: '0:20', startSeconds: 0, endSeconds: 20 };
    this.dataset.annotationId = annotationId;
    this.setAttribute('data-annotation-id', annotationId);
    this.editor = new EditorControlFixture(this, 'alpha beta gamma delta');
  }
  dispatchEvent(event) {
    if (event.type !== 'babel-helper:editor-control') return true;
    const request = JSON.parse(event.detail);
    if (!['read', 'identity', 'offsetAtPoint', 'select'].includes(request.operation)) return false;
    if (request.operation === 'select') {
      this.editor.selectionStart = request.start;
      this.editor.selectionEnd = request.end;
    }
    const offset = request.operation === 'offsetAtPoint'
      ? Math.max(0, Math.min(this.editor.value.length, Math.floor((request.x - 10) / 5)))
      : this.editor.selectionStart;
    this.setAttribute('data-babel-helper-editor-result', JSON.stringify({
      ...this.identity,
      id: request.id, ok: true, annotationId: this.identity.annotationId,
      reviewActionId: document.documentElement.getAttribute('data-babel-review-action-id'),
      text: this.editor.value, start: offset, end: offset, direction: 'none', readOnly: false
    }));
    return true;
  }
}

async function flush() { for (let count = 0; count < 5; count += 1) await Promise.resolve(); }

function createHarness(t) {
  const descriptors = new Map();
  const install = (key, value) => {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  const documentListeners = new Map();
  const sourceListeners = new Set();
  const intervals = new Map();
  const playbackListeners = new Set();
  const timers = new Map();
  let nextTimerId = 0;
  const root = new ElementFixture('html');
  root.root = true;
  const body = root.appendChild(new ElementFixture('body'));
  const head = root.appendChild(new ElementFixture('head'));
  const document = {
    documentElement: root, body, head, hidden: false, activeElement: body,
    get location() { return window.location; },
    createElement: (tagName) => new ElementFixture(tagName),
    createTextNode: (textContent) => ({ textContent, parentNode: null }),
    querySelector: (selector) => selector.startsWith('style[') ? head.children.find((child) => child.tagName === 'style') ?? null : body.querySelector(selector),
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    addEventListener(type, callback) {
      if (!documentListeners.has(type)) documentListeners.set(type, new Set());
      documentListeners.get(type).add(callback);
    },
    removeEventListener(type, callback) { documentListeners.get(type)?.delete(callback); }
  };
  const window = {
    matchMedia: () => ({ matches: true }),
    location: { pathname: '/transcription/shared', search: '', href: 'https://babel.test/transcription/shared' },
    devicePixelRatio: 1,
    getComputedStyle: () => ({ lineHeight: '24px', overflowY: 'visible' }),
    addEventListener(type, callback) { if (type === SOURCE_EVENT) sourceListeners.add(callback); },
    removeEventListener(type, callback) { if (type === SOURCE_EVENT) sourceListeners.delete(callback); },
    setTimeout(callback) { const id = ++nextTimerId; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); }
  };
  document.defaultView = window;
  install('document', document);
  install('window', window);
  install('location', window.location);
  install('HTMLElement', ElementFixture);
  install('Element', ElementFixture);
  install('CustomEvent', class extends Event {
    constructor(type, options) { super(type); this.detail = options.detail; }
  });
  window.CustomEvent = globalThis.CustomEvent;
  install('getComputedStyle', window.getComputedStyle);
  install('setInterval', (callback) => { const id = ++nextTimerId; intervals.set(id, callback); return id; });
  install('clearInterval', (id) => intervals.delete(id));
  root.setAttribute('data-babel-review-action-id', 'task-one');
  let source = { version: 2, taskId: 'task-one', status: 'ready', strength: 0, desiredStrength: 0, variantKey: '', revision: 1 };
  root.setAttribute('data-babel-audio-enhancement', JSON.stringify(source));
  const rows = [new RowFixture('annotation-one', 1), new RowFixture('annotation-two', 2)];
  rows.forEach((row) => body.appendChild(row));
  const pendingPlayback = [];
  let playbackCalls = 0;
  const harness = { playback: { ok: true, paused: false, currentTime: 1 }, bridge: async () => ({ ok: true }) };
  root.dispatchEvent = event => {
    if (event.type !== 'babel-helper:editor-control') return true;
    const request = JSON.parse(event.detail);
    if (request.operation !== 'session') return true;
    if (!window.location.pathname.startsWith('/transcription/')) return true;
    root.setAttribute('data-babel-helper-editor-result', JSON.stringify({
      id: request.id, ok: true,
      reviewActionId: harness.nativeTaskId || root.getAttribute('data-babel-review-action-id') || source.taskId,
      readOnly: false, routeKey: window.location.pathname + window.location.search
    }));
    return true;
  };
  const playbackSample = () => ({ ...harness.playback,
    recordingTracks: harness.recordingTracks || [...new Map(rows.map(row => [
      row.identity.processedRecordingId, { id: row.identity.processedRecordingId, label: row.identity.trackLabel }
    ])).values()]
  });
  const helper = {
    state: createState(), config: { features: { proportionalCursorRestore: true }, rowEditorSelector: '[data-slate-editor="true"]' },
    settings: { ghostCursor: { gradientEnabled: false } },
    runtime: { isSessionInteractive: () => window.location.pathname.startsWith('/transcription/') },
    isFeatureEnabled: () => true,
    getTranscriptRows: () => rows.filter((row) => row.isConnected),
    getRowIdentity: (row) => row?.identity ?? null,
    getRowSpeakerKey: (row) => row?.identity.speakerKey ?? '',
    normalizeText: (element) => element.textContent,
    rowMatchesIdentity: (row, identity) => row.identity.annotationId === identity.annotationId,
    findRowByIdentity: (identity) => rows.find((row) => row.isConnected && row.identity.annotationId === identity.annotationId) ?? null,
    getRowEditor: (row) => row?.editor ?? null,
    getRowTextValue: (row) => row?.editor.value ?? '',
    getActiveRowEditor: () => harness.focusedEditor ?? null,
    setCurrentRow(row) { this.state.currentRow = row; this.state.currentRowIdentity = row?.identity ?? null; },
    getCurrentRow() { return this.findRowByIdentity(this.state.currentRowIdentity ?? {}) ?? null; },
    getPlaybackState() { playbackCalls += 1; return pendingPlayback.shift()?.promise ?? Promise.resolve({ ...harness.playback }); },
    subscribePlayback(listener) {
      playbackListeners.add(listener);
      queueMicrotask(() => {
        if (playbackListeners.has(listener) && !document.hidden) listener(playbackSample());
      });
      return () => playbackListeners.delete(listener);
    },
    reportPlaybackFailure(result) { harness.failure = result; },
    focusRow(row, options = {}) {
      harness.focusedEditor = row.editor;
      document.activeElement = row.editor.element;
      row.editor.selectionStart = options.selectionStart ?? 0;
      row.editor.selectionEnd = options.selectionEnd ?? row.editor.selectionStart;
      helper.setCurrentRow(row);
      return true;
    }
  };
  helper.state.cursorBaseline = 6;
  helper.state.blurPlaybackTime = 1;
  helper.state.lastBlur = { row: rows[0], selectionStart: 6, selectionEnd: 6, direction: 'none' };
  helper.setCurrentRow(rows[0]);
  const api = { time: createRowTimeApi(helper), playback: { unavailablePlaybackState: () => ({ ok: false }), callPlaybackBridge: (...args) => harness.bridge(...args) } };
  api.cursor = registerGhostCursor(helper, api);
  api.speaker = registerSpeakerWorkflow(helper, api);
  registerFocusToggle(helper, api);
  registerPlaybackRowTracking(helper);
  Object.assign(harness, {
    helper, api, rows, body, root, window, sourceListeners, documentListeners, intervals, timers, playbackListeners,
    playbackCalls: () => playbackCalls,
    tiling() {
      const layout = body.appendChild(new ElementFixture());
      layout.setAttribute('data-babel-tiling', '');
      layout.dataset.babelTilingVisibility = 'all';
      const panes = rows.map(row => {
        const pane = layout.appendChild(new ElementFixture());
        pane.setAttribute('data-babel-tiling-pane', row.identity.processedRecordingId);
        pane.setAttribute('data-transcript-scroll', '');
        pane.clientTop = 0;
        pane.clientHeight = 24;
        pane.scrollHeight = 2000;
        row.remove();
        pane.appendChild(row);
        return pane;
      });
      const requests = [];
      layout.dispatchEvent = event => {
        const request = JSON.parse(event.detail);
        requests.push(request);
        if (layout.blocked) return true;
        layout.dataset.babelTilingVisibility = request.trackId ?? 'all';
        panes.forEach(pane => { pane.hidden = request.trackId !== null && pane.getAttribute('data-babel-tiling-pane') !== request.trackId; });
        return true;
      };
      return { layout, panes, requests };
    },
    deferPlayback() { const request = Promise.withResolvers(); pendingPlayback.push(request); return request; },
    visibility(hidden) {
      document.hidden = hidden;
      for (const listener of [...documentListeners.get('visibilitychange') || []]) listener({ type: 'visibilitychange' });
      if (!hidden) queueMicrotask(() => {
        for (const listener of [...playbackListeners]) listener(playbackSample());
      });
    },
    publish(update) {
      source = { ...source, ...update, revision: source.revision + 1 };
      root.setAttribute('data-babel-audio-enhancement', JSON.stringify(source));
      for (const listener of [...sourceListeners]) listener({ type: SOURCE_EVENT });
    },
    installTiming(tracks) {
      helper.state.l0TimingIndex = parseL0TimingUpdate({
        type: 'babel-gold-drafting:l0-timing-update', version: 1,
        taskId: buildCurrentL0TimingTaskId(helper), tracks
      });
      helper.state.l0TimingPairKey = source.pairedVariantKey || null;
    },
    async tick() { for (const listener of [...playbackListeners]) listener(playbackSample()); await flush(); },
    async start(row = rows[0]) { api.cursor.startGhostCursor(row); await flush(); },
    replaceRow(row) {
      row.remove();
      const replacement = new RowFixture(row.identity.annotationId, row.identity.trackLabel.endsWith('1') ? 1 : 2);
      replacement.identity = { ...row.identity };
      rows[rows.indexOf(row)] = replacement;
      body.appendChild(replacement);
      helper.invalidateRowTimeCache();
      return replacement;
    }
  });
  t.after(() => {
    helper.unbindRowTracking();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return harness;
}

const words = (starts) => ['alpha', 'beta', 'gamma', 'delta'].map((text, index) => ({ id: text, text, startSeconds: starts[index], endSeconds: starts[index] + 1 }));

test('Tiling passive ghost playback switches away from a hidden pane without revealing it', async t => {
  const h = createHarness(t), tiling = h.tiling();
  await h.start();
  tiling.panes[0].hidden = true;
  tiling.layout.dataset.babelTilingVisibility = 'stable-2';
  h.rows[0].editor.getCaretRect = () => { throw new Error('hidden pane geometry must not be sampled'); };
  await h.tick();
  assert.equal(h.helper.state.ghostCursorRow, h.rows[1]);
  assert.equal(h.helper.state.lastBlur.row, h.rows[1]);
  assert.equal(h.helper.state.ghostCursorLaneLock.speakerKey, 'stable-2');
  assert.equal(tiling.panes[0].hidden, true);
  assert.deepEqual(tiling.requests, [], 'passive playback cannot change pane visibility');
  h.api.cursor.stopGhostCursor();
});

test('Tiling passive ghost playback follows the visible pane as each of three speakers is soloed in turn', async t => {
  const h = createHarness(t), third = h.body.appendChild(new RowFixture('annotation-three', 3));
  h.rows.push(third);
  h.helper.invalidateRowTimeCache();
  const tiling = h.tiling();
  await h.start();
  for (const visible of [1, 2, 0]) {
    tiling.panes.forEach((pane, index) => { pane.hidden = index !== visible; });
    await h.tick();
    assert.equal(h.helper.state.ghostCursorRow, h.rows[visible], `Speaker ${visible + 1} is the only visible lane`);
  }
  h.api.cursor.stopGhostCursor();
});

test('Tiling playback starting from a hidden earlier speaker shows the visible speaker ghost', async t => {
  const h = createHarness(t), tiling = h.tiling();
  Object.assign(h.rows[1].identity, { startSeconds: 5, endSeconds: 15, startText: '0:05', endText: '0:15' });
  h.helper.invalidateRowTimeCache();
  h.helper.bindRowTracking();
  h.playback = { ok: true, paused: true, currentTime: 6 };
  await h.tick();
  h.bridge = async (_operation, { targetLabel }) => { tiling.panes[0].hidden = targetLabel !== null; return { ok: true }; };
  assert.equal(await h.helper.switchSpeakerWorkflow('Speaker 2'), true);
  const caretRect = h.rows[0].editor.getCaretRect;
  h.rows[0].editor.getCaretRect = () => { throw new Error('hidden pane geometry must not be sampled'); };
  h.playback.paused = false;
  await h.tick();
  assert.deepEqual(h.helper.getGhostCursorTarget(), { row: h.rows[1], offset: 0 });
  assert.equal(h.helper.state.ghostCursorElement.style.display, '');
  h.rows[0].editor.getCaretRect = caretRect;
  assert.equal(await h.helper.resetSpeakerWorkflow(), true);
  h.playback.currentTime = 16;
  await h.tick();
  assert.equal(h.helper.getGhostCursorTarget()?.row, h.rows[0], 'An ended visible lane yields to the still-active speaker');
});

test('Tiling Tab switches visible lanes and scrolls only the destination pane without changing visibility', async t => {
  const h = createHarness(t), tiling = h.tiling();
  await h.start();
  h.body.scrollTop = 17;
  h.rows[1].editor.getCaretRect = offset => ({ top: 80, left: 10 + offset * 5, height: 24 });
  assert.equal(h.helper.toggleGhostCursorLane(), true);
  assert.equal(h.helper.state.ghostCursorRow, h.rows[1]);
  assert.equal(tiling.layout.dataset.babelTilingVisibility, 'all');
  assert.deepEqual(tiling.requests, []);
  assert.equal(tiling.panes[0].scrollTop, 0);
  assert.equal(tiling.panes[1].scrollTop, 70);
  assert.equal(h.body.scrollTop, 17);
  h.api.cursor.stopGhostCursor();
});

test('Tiling focused Tab can reach a visible later-starting speaker without inventing a playback clock', t => {
  const h = createHarness(t), tiling = h.tiling();
  h.rows[1].identity.startSeconds = 5;
  h.rows[1].identity.startText = '0:05';
  h.helper.invalidateRowTimeCache();
  h.playback = { ok: true, paused: true, currentTime: 0 };
  h.helper.focusRow(h.rows[0], { selectionStart: 4 });
  assert.equal(h.helper.toggleGhostCursorLane(), true);
  assert.equal(h.focusedEditor, h.rows[1].editor);
  assert.equal(h.rows[1].editor.selectionStart, 0);
  assert.equal(tiling.layout.dataset.babelTilingVisibility, 'all');
  assert.deepEqual(tiling.requests, []);
  assert.equal(h.playbackCalls(), 0, 'Focused navigation must not query or invent a playback clock');
  assert.equal(h.helper.state.ghostCursorPlaybackTime, null);
});

for (const focused of [false, true]) {
  test(`Tiling Tab cannot reveal a hidden speaker with ${focused ? 'editor focus' : 'an active ghost'}`, async t => {
    const h = createHarness(t), tiling = h.tiling();
    tiling.panes[1].hidden = true;
    tiling.layout.dataset.babelTilingVisibility = 'stable-1';
    h.rows[1].editor.getCaretRect = () => { throw new Error('Hidden speaker geometry must not be sampled'); };
    if (focused) {
      h.helper.focusRow(h.rows[0], { selectionStart: 4 });
    } else {
      await h.start();
    }
    const target = h.helper.getGhostCursorTarget(), editor = h.focusedEditor;
    assert.equal(h.helper.toggleGhostCursorLane(), false);
    assert.deepEqual(h.helper.getGhostCursorTarget(), target);
    assert.equal(h.focusedEditor, editor);
    assert.equal(tiling.layout.dataset.babelTilingVisibility, 'stable-1');
    assert.equal(tiling.panes[1].hidden, true);
    assert.deepEqual(tiling.requests, []);
  });
}

test('Tiling speaker workflow flushes native input before any filter, collapse or mute side effect', async t => {
  const h = createHarness(t), effects = [];
  h.tiling();
  const tracks = ['Speaker 1', 'Speaker 2'].map((label, index) => {
    const track = { id: `stable-${index + 1}`, label, collapsed: false, muted: false };
    track.toggleCollapsed = () => { effects.push(`collapse:${track.id}`); track.collapsed = !track.collapsed; };
    track.toggleMuted = () => { effects.push(`mute:${track.id}`); track.muted = !track.muted; };
    return track;
  });
  const bindings = {
    reviewActionId: 'task-one', filterValue: 'all', tracks, isCurrent: () => true,
    setFilter(value) { effects.push(`filter:${value}`); bindings.filterValue = value; }
  };
  let composing = true;
  document.tilingWorkflowFixture = {
    flushInputs() { effects.push('flush'); return !composing; },
    readBindings() { effects.push('read'); return bindings; },
    subscribe() { return () => {}; }
  };
  assert.deepEqual(await tilingWorkflow.setSpeakerWorkflow('Speaker 1'), { ok: false, reason: 'native-input-pending' });
  assert.deepEqual(effects, ['flush'], 'composition refusal causes no binding reads or workflow mutations');
  composing = false;
  effects.length = 0;
  assert.deepEqual(await tilingWorkflow.setSpeakerWorkflow('Speaker 1'), { ok: true });
  assert.deepEqual(effects, ['flush', 'read', 'collapse:stable-2', 'mute:stable-2', 'filter:stable-1', 'read']);
  effects.length = 0;
  assert.deepEqual(await tilingWorkflow.setSpeakerWorkflow(null), { ok: true });
  assert.deepEqual(effects, ['flush', 'read', 'collapse:stable-2', 'mute:stable-2', 'filter:all', 'read']);
});

for (const [name, currentTime, offset] of [['current segment', 51.5, 11], ['gap after the latest segment', 71.5, 22]]) {
  test(`speaker workflow reveals the time-matched caret in a ${name}, not the first segment`, async t => {
    const h = createHarness(t), tiling = h.tiling();
    const later = [1, 2].map((lane, index) => {
      const row = new RowFixture(`later-${lane}`, lane);
      Object.assign(row.identity, { startSeconds: 40, endSeconds: lane === 1 ? 90 : 60, startText: '0:40', endText: lane === 1 ? '1:30' : '1:00' });
      h.rows.push(row);
      const pane = tiling.panes[index];
      pane.appendChild(row);
      pane.clientHeight = pane.offsetHeight = 200;
      pane.getBoundingClientRect = () => ({ top: 100, bottom: 300, left: 0, right: 300, width: 300, height: 200 });
      row.editor.getCaretRect = caret => {
        assert.equal(pane.hidden, false, 'Hidden speaker geometry is never a navigation target');
        return { top: 1000 - pane.scrollTop, left: 10 + caret * 5, height: 24 };
      };
      return row;
    });
    h.helper.invalidateRowTimeCache();
    h.playback.currentTime = currentTime;
    await h.start();
    h.body.scrollTop = 17;
    h.bridge = async () => {
      tiling.panes[0].hidden = true;
      tiling.layout.dataset.babelTilingVisibility = 'stable-2';
      return { ok: true };
    };
    assert.equal(await h.helper.switchSpeakerWorkflow('Speaker 2'), true);
    assert.deepEqual(h.helper.getGhostCursorTarget(), { row: later[1], offset });
    assert.equal(h.helper.state.currentRow, later[1], 'The bridge completion publishes the matched row before another clock event');
    assert.equal(h.helper.state.lastBlur.row, later[1]);
    assert.equal(tiling.panes[1].scrollTop, 812, 'The current caret, including a completed segment in a gap, is centered');
    assert.equal(h.helper.state.ghostCursorElement.style.display, '');
    assert.equal(tiling.panes[0].scrollTop, 0, 'The other speaker retains its independent scroll position');
    assert.equal(h.body.scrollTop, 17);
    assert.equal(h.playback.currentTime, currentTime, 'Lane navigation must not seek playback');
    tiling.panes[1].scrollTop = 300;
    await h.tick();
    assert.equal(tiling.panes[1].scrollTop, 300, 'Later samples do not undo manual scrolling after the explicit reveal');
  });
}

test('speaker workflow uses the latest pending sample and waits for its committed lane remount', async t => {
  const h = createHarness(t), tiling = h.tiling();
  const later = [1, 2].map((lane, index) => {
    const row = new RowFixture(`later-${lane}`, lane);
    Object.assign(row.identity, { startSeconds: 40, endSeconds: 60, startText: '0:40', endText: '1:00' });
    h.rows.push(row);
    tiling.panes[index].appendChild(row);
    return row;
  });
  h.helper.invalidateRowTimeCache();
  h.playback.currentTime = 43;
  await h.start();
  const pending = Promise.withResolvers();
  h.bridge = () => pending.promise;
  const switching = h.helper.switchSpeakerWorkflow('Speaker 2');
  h.rows[1].remove();
  later[1].remove();
  h.helper.invalidateRowTimeCache();
  h.playback.currentTime = 71.5;
  await h.tick();
  pending.resolve({ ok: true });
  assert.equal(await switching, true);
  assert.equal(h.helper.state.ghostCursorLaneLock.speakerKey, 'stable-2', 'A temporary empty lane cannot drop the explicit lock');
  assert.equal(h.helper.state.ghostCursorLaneLock.source, 'manual');
  assert.equal(h.helper.getGhostCursorTarget(), null, 'No other-lane or first-row target is exposed while the lane remounts');
  assert.equal(h.helper.state.ghostCursorElement.style.display, 'none');
  const replacement = h.replaceRow(later[1]);
  tiling.panes[1].appendChild(replacement);
  await h.tick();
  assert.deepEqual(h.helper.getGhostCursorTarget(), { row: replacement, offset: replacement.editor.value.length });
  assert.equal(h.helper.state.currentRow, replacement);
  assert.equal(h.helper.state.lastBlur.row, replacement);
  assert.equal(h.playbackCalls(), 0, 'Remount completion uses native subscription clocks, never a command/source resample');
});

test('speaker workflow reprojects its latest pending native clock without a post-commit sample', async t => {
  const h = createHarness(t);
  h.playback.currentTime = 2;
  await h.start();
  const pending = Promise.withResolvers();
  h.bridge = () => pending.promise;
  const switching = h.helper.switchSpeakerWorkflow('Speaker 2');
  h.playback.currentTime = 14;
  await h.tick();
  pending.resolve({ ok: true });
  assert.equal(await switching, true);
  assert.deepEqual(h.helper.getGhostCursorTarget(), { row: h.rows[1], offset: 17 });
  assert.equal(h.helper.state.currentRow, h.rows[1]);
  assert.equal(h.helper.state.ghostCursorPlaybackTime, 14);
  assert.equal(h.playbackCalls(), 0);
});

test('speaker workflow cannot replay a clock retired by a paired audio-source change', async t => {
  const h = createHarness(t);
  await h.start();
  const pending = Promise.withResolvers();
  h.bridge = () => pending.promise;
  const switching = h.helper.switchSpeakerWorkflow('Speaker 2');
  h.playback.currentTime = 14;
  await h.tick();
  h.publish({ status: 'switching', desiredStrength: 100 });
  h.publish({ status: 'ready', strength: 100, variantKey: 'enhanced-b' });
  pending.resolve({ ok: true });
  assert.equal(await switching, true);
  assert.equal(h.helper.getGhostCursorTarget(), null);
  assert.equal(h.helper.state.ghostCursorPlaybackTime, null);
  assert.equal(h.helper.state.ghostCursorElement.style.display, 'none', 'The old source cannot paint at bridge completion');
  h.playback.currentTime = 8;
  await h.tick();
  assert.deepEqual(h.helper.getGhostCursorTarget(), { row: h.rows[1], offset: 6 });
  assert.equal(h.helper.state.ghostCursorPlaybackTime, 8);
});

test('published timing is prepared once per lane and reused by playback, backwards seeks and word clicks', async t => {
  const h = createHarness(t);
  h.installTiming([
    { lane: 'stable-1', tokens: words([0, 6, 12, 18]) },
    { lane: 'stable-2', tokens: words([0, 2, 4, 6]) }
  ]);
  await h.start();
  const cache = h.api.cursor.timingAlignmentCache;
  const prepared = cache.getStatistics();
  assert.deepEqual(prepared, {
    lanePreparations: 2, alignmentPreparations: 2, tokenVisits: 8, lanes: 2, rows: 2
  });
  for (const time of [3, 6, 9, 12, 14, 18, 19, 2]) {
    h.playback.currentTime = time;
    await h.tick();
  }
  assert.equal(h.helper.state.ghostCursorOffset, 5, 'a backwards seek retires the old floor');
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 12);
  assert.deepEqual(cache.getStatistics(), prepared, 'neither ticks nor clicks repeat tokenization/LCS');

  h.rows[0].editor.value = 'alpha newly beta gamma delta';
  h.playback.currentTime = 12;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorOffset, 17, 'a real text edit remaps current anchors');
  assert.equal(cache.getStatistics().alignmentPreparations, 3);
  assert.equal(cache.getStatistics().tokenVisits, 8);

  h.rows[0].identity.startSeconds = 13;
  h.helper.invalidateRowTimeCache();
  const timestampBeforeRemount = h.helper.getL0TimestampForRowOffset(h.rows[0], 24);
  assert.equal(timestampBeforeRemount, 18);
  assert.equal(cache.getStatistics().alignmentPreparations, 4, 'in-place range edits rebuild row preparation');
  const replacement = h.replaceRow(h.rows[0]);
  h.playback.currentTime = 14;
  await h.tick();
  assert.equal(h.helper.getL0TimestampForRowOffset(replacement, 24), timestampBeforeRemount,
    'remounting preserves the edited text/range word seek');
  assert.equal(cache.getStatistics().lanePreparations, 2, 'remounts reuse the immutable lane lookup');
  assert.equal(cache.getStatistics().rows, 2);

  h.rows[1].remove();
  h.helper.invalidateRowTimeCache();
  await h.tick();
  assert.equal(cache.getStatistics().rows, 1, 'filtered/disconnected row text and references are released');
  h.playback.paused = true;
  await h.tick();
  assert.equal(cache.getStatistics().rows, 0);
  assert.equal(cache.getStatistics().lanes, 0, 'cursor teardown releases the active timing revision');
});

test('ghost refreshes republished clocks and live arbitrary arrays without stale click or playback alignment', async t => {
  const h = createHarness(t);
  const tracks = [{ lane: 'stable-1', tokens: words([0, 6, 12, 18]) }];
  h.installTiming(tracks);
  await h.start();
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 12);
  tracks[0].tokens[2].startSeconds = 9;
  tracks[0].tokens[2].endSeconds = 10;
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 12,
    'the published copy is not changed by producer mutation');
  h.installTiming(tracks);
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 9);
  h.playback.currentTime = 9;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorOffset, 11);

  h.helper.state.l0TimingIndex = { taskId: buildCurrentL0TimingTaskId(h.helper), tracks };
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 9);
  tracks[0].tokens[2].startSeconds = 11;
  tracks[0].tokens[2].endSeconds = 12;
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 11,
    'unpublished object identity cannot conceal an in-place clock edit');
  tracks[0].tokens = words([0, 1, 2, 3]);
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 2);
  assert.equal(h.api.cursor.timingAlignmentCache.getStatistics().rows, 0);
});

test('prepared no-anchor results keep the existing proportional ghost fallback', async t => {
  const h = createHarness(t);
  h.rows[0].editor.value = 'completely unmatched words';
  h.helper.state.cursorBaseline = 0;
  h.installTiming([{ lane: 'stable-1', tokens: words([0, 6, 12, 18]) }]);
  h.playback.currentTime = 8;
  await h.start();
  const expected = h.api.cursor.computeRestoreOffset(
    h.rows[0].editor.value, h.api.time.getRowTimeRange(h.rows[0]), 8, 1, 0);
  assert.equal(h.helper.state.ghostCursorOffset, expected.offset);
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 2), null);
  const prepared = h.api.cursor.timingAlignmentCache.getStatistics();
  await h.tick();
  assert.deepEqual(h.api.cursor.timingAlignmentCache.getStatistics(), prepared);
  assert.equal(h.helper.state.ghostCursorOffset, expected.offset);
});

test('cached word seeking follows published recording aliases and same-object row identity edits', t => {
  const h = createHarness(t);
  const row = h.rows[0];
  Object.assign(row.identity, { processedRecordingId: '', speakerKey: 'Speaker 1', trackLabel: 'Speaker 1' });
  h.installTiming([
    { lane: 'recording-a', tokens: words([0, 6, 12, 18]) },
    { lane: 'recording-b', tokens: words([0, 1, 2, 3]) }
  ]);
  h.root.setAttribute('data-babel-recording-lanes', JSON.stringify({
    reviewActionId: 'task-one', tracks: [{ id: 'recording-a', label: 'Speaker 1' }]
  }));
  assert.equal(h.helper.getL0TimestampForRowOffset(row, 12), 12);
  assert.equal(h.helper.getL0TimestampForRowOffset(row, 12), 12);
  assert.equal(h.api.cursor.timingAlignmentCache.getStatistics().alignmentPreparations, 1);
  h.root.setAttribute('data-babel-recording-lanes', JSON.stringify({
    reviewActionId: 'task-one', tracks: [{ id: 'recording-b', label: 'Speaker 1' }]
  }));
  assert.equal(h.helper.getL0TimestampForRowOffset(row, 12), 2,
    'a new verified lane publication invalidates the cached alias resolution');
  row.identity.processedRecordingId = 'recording-a';
  h.helper.invalidateRowTimeCache();
  assert.equal(h.helper.getL0TimestampForRowOffset(row, 12), 12,
    'the current stable row identity takes precedence over a display alias');
  h.root.setAttribute('data-babel-review-action-id', 'task-two');
  assert.equal(h.helper.getL0TimestampForRowOffset(row, 12), null);
  assert.equal(h.api.cursor.timingAlignmentCache.getStatistics().lanes, 0);
});

test('ghost restore scrolls only the native viewport and has no outer fallback', t => {
  const h = createHarness(t);
  const viewport = new ElementFixture();
  viewport.matches = selector => selector === '[data-transcript-scroll]';
  viewport.clientTop = 1;
  viewport.clientHeight = 200;
  viewport.offsetHeight = 202;
  viewport.scrollHeight = 500;
  viewport.scrollTop = 150;
  viewport.getBoundingClientRect = () => ({ top: 10, bottom: 212, height: 202 });
  h.body.appendChild(viewport);
  h.rows[0].remove();
  viewport.appendChild(h.rows[0]);
  h.body.scrollTop = 31;
  h.api.cursor.scrollToCaret(h.rows[0], 6);
  assert.equal(viewport.scrollTop, 61);
  assert.equal(h.body.scrollTop, 31);
  h.rows[0].remove();
  h.body.appendChild(h.rows[0]);
  h.api.cursor.scrollToCaret(h.rows[0], 6);
  assert.equal(h.body.scrollTop, 31, 'missing transcript viewport must not select an outer scrolling element');
});

test('paired source switching freezes one cursor, preserves baseline/lane, and uses only current-variant timing', async (t) => {
  const h = createHarness(t);
  h.installTiming([{ lane: 'stable-1', tokens: words([0, 6, 12, 18]) }, { lane: 'stable-2', tokens: words([0, 2, 4, 6]) }]);
  await h.start();
  const element = h.helper.state.ghostCursorElement;
  assert.equal(h.playbackListeners.size, 1);
  assert.equal(h.intervals.size, 0);
  assert.equal(h.helper.state.ghostCursorOffset, 6);
  h.publish({ status: 'switching', desiredStrength: 100 });
  assert.equal(h.intervals.size, 0, 'source publication suspends all cursor wakeups until ready');
  h.playback = { ok: true, paused: true, currentTime: 0 };
  h.root.removeAttribute('data-babel-review-action-id');
  const calls = h.playbackCalls();
  await h.tick();
  assert.equal(await h.helper.syncCurrentRowToPlayback(), null);
  assert.equal(h.playbackCalls(), calls, 'owned load does not query its temporarily paused transport');
  assert.equal(h.helper.state.ghostCursorElement, element);
  assert.equal(h.helper.state.ghostCursorOffset, 6);
  assert.equal(element.style.display, 'none');
  assert.equal(h.helper.toggleGhostCursorLane(), true, 'lane choice can change while projection is frozen');
  h.root.setAttribute('data-babel-review-action-id', 'task-one');
  h.publish({ status: 'ready', strength: 100, variantKey: 'enhanced-a' });
  h.playback = { ok: true, paused: false, currentTime: 3 };
  await h.tick();
  assert.equal(h.helper.state.l0TimingIndex, null, 'original word times are not reused for enhanced audio');
  assert.equal(h.helper.state.ghostCursorProjectionSpeakerKey, 'stable-2');
  h.installTiming([{ lane: 'stable-1', tokens: words([0, 1, 3, 10]) }, { lane: 'stable-2', tokens: words([0, 1, 3, 10]) }]);
  await h.tick();
  assert.equal(h.helper.state.ghostCursorOffset, 11);
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[1], 12), 3);
  const projection = h.helper.state.ghostCursorLaneProjections['stable-2'];
  const rememberedTime = h.helper.state.ghostCursorPlaybackTime;
  h.publish({ message: 'Cache hit', progress: { phase: 'cache-hit', trackId: 'stable-2', trackIndex: 1, trackCount: 2, completedChunks: 0, totalChunks: 0 } });
  assert.equal(h.helper.state.ghostCursorLaneProjections['stable-2'], projection);
  assert.equal(h.helper.state.ghostCursorPlaybackTime, rememberedTime, 'progress revision does not churn transport');
  assert.notEqual(element.style.display, 'none');
  h.publish({ status: 'switching', desiredStrength: 0, progress: undefined });
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[1], 12), null);
  h.publish({ status: 'ready', strength: 0, variantKey: '' });
  await h.tick();
  assert.equal(h.helper.state.ghostCursorOffset, 11, 'source change retains the projected caret floor');
  h.installTiming([{ lane: 'stable-1', tokens: words([0, 1, 3, 5]) }, { lane: 'stable-2', tokens: words([0, 1, 3, 5]) }]);
  h.playback.currentTime = 6;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorOffset, 22);
  assert.equal(h.helper.state.cursorBaseline, 6);
  assert.equal(h.helper.state.ghostCursorElement, element);
  assert.equal(h.playbackListeners.size, 1, 'ready retains exactly one native cursor subscription');
  h.playback.paused = true;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorElement, null, 'a real pause after paired ready disposes normally');
  assert.equal(h.intervals.size, 0);
  assert.equal(h.sourceListeners.size, 0);
});

test('returning to Original restores its word pins and Escape caret without another timing publication', async (t) => {
  const h = createHarness(t);
  h.helper.state.blurRestorePending = true;
  h.installTiming([{ lane: 'stable-1', tokens: words([0, 1, 2, 10]) }]);
  await h.start();
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 2);
  const element = h.helper.state.ghostCursorElement;
  h.publish({ status: 'switching', desiredStrength: 100 });
  h.publish({ status: 'ready', strength: 100, variantKey: 'enhanced-a' });
  h.installTiming([{ lane: 'stable-1', tokens: words([0, 6, 12, 18]) }]);
  await h.tick();
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 12);
  h.publish({ status: 'switching', desiredStrength: 0 });
  h.publish({ status: 'ready', strength: 0, variantKey: '' });
  h.playback.currentTime = 4;
  await h.tick();
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 2);
  assert.equal(h.helper.state.ghostCursorElement, element);
  assert.equal(h.helper.state.ghostCursorOffset, 16, 'the cursor reaches the timed end of gamma, not the proportional character');
  assert.equal(h.helper.toggleEditorFocus(), true);
  assert.equal(h.rows[0].editor.selectionStart, 16);
  assert.equal(h.rows[0].editor.selectionEnd, 16);
});

test('Enhanced-only word pins remain timed on its verified Original clock without becoming Original ASR results', async (t) => {
  const h = createHarness(t);
  const variant = 'b'.repeat(64);
  h.publish({ strength: 100, desiredStrength: 100, variantKey: variant, pairedVariantKey: variant });
  h.helper.state.blurRestorePending = true;
  h.installTiming([{ lane: 'stable-1', tokens: words([0, 1, 2, 10]) }]);
  await h.start();
  const element = h.helper.state.ghostCursorElement;
  for (let cycle = 0; cycle < 3; cycle++) {
    h.publish({ status: 'switching', desiredStrength: 0 });
    h.publish({ status: 'ready', strength: 0, variantKey: '' });
    h.playback.currentTime = 4;
    await h.tick();
    assert.equal(getCurrentL0TimingIndex(h.helper.state, h.helper), null, 'ASR/segmentation lookup stays source-specific');
    assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 2);
    assert.equal(h.helper.state.ghostCursorOffset, 16);
    assert.equal(h.helper.state.ghostCursorElement, element);
    h.publish({ status: 'switching', desiredStrength: 100 });
    h.publish({ status: 'ready', strength: 100, variantKey: variant });
    await h.tick();
    assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 2);
  }
  h.publish({ status: 'ready', strength: 0, desiredStrength: 0, variantKey: '' });
  await h.tick();
  assert.equal(h.helper.toggleEditorFocus(), true);
  assert.equal(h.rows[0].editor.selectionStart, 16);
  h.publish({ pairedVariantKey: 'c'.repeat(64) });
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), null, 'another paired graph cannot borrow the old pins');
  h.publish({ pairedVariantKey: undefined });
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), null, 'no clock proof means no cross-source playback timing');
  h.publish({ pairedVariantKey: variant });
  h.installTiming([{ lane: 'stable-1', tokens: words([0, 6, 12, 18]) }]);
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 12, 'Original-specific timing takes precedence once available');
});

test('mixed strengths retain paired playback pins while recognition identities and timing ownership stay distinct', async (t) => {
  const h = createHarness(t);
  const fullPair = 'b'.repeat(64);
  h.publish({ strength: 100, desiredStrength: 100, variantKey: fullPair, pairedVariantKey: fullPair });
  h.installTiming([{ lane: 'stable-1', tokens: words([0, 1, 2, 10]) }]);
  await h.start();
  const element = h.helper.state.ghostCursorElement;
  for (const strength of [65, 25, 0, 100]) {
    h.publish({ status: 'switching', desiredStrength: strength });
    assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), null);
    h.publish({ status: 'ready', strength, variantKey: strength === 0 ? '' : strength === 100 ? fullPair : `${strength}`.padEnd(64, 'a') });
    h.playback.currentTime = 4;
    await h.tick();
    assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 2);
    assert.equal(h.helper.state.ghostCursorOffset, 16);
    assert.equal(h.helper.state.ghostCursorElement, element);
    assert.equal(Boolean(getCurrentL0TimingIndex(h.helper.state, h.helper)), strength === 100);
  }
  h.publish({ strength: 65, desiredStrength: 65, variantKey: 'c'.repeat(64) });
  h.installTiming([{ lane: 'stable-1', tokens: words([0, 6, 12, 18]) }]);
  await h.tick();
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 12);
  h.publish({ strength: 25, desiredStrength: 25, variantKey: 'd'.repeat(64) });
  await h.tick();
  assert.equal(getCurrentL0TimingIndex(h.helper.state, h.helper), null);
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 12, 'latest paired mix pins may guide another playback strength');
  h.publish({ pairedVariantKey: 'e'.repeat(64), variantKey: 'f'.repeat(64) });
  await h.tick();
  assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), null, 'different full source/model pair cannot borrow the old mix pins');
});

function registerSegmentationWithoutAudio(h) {
  h.helper.trimAllSegmentsToAudio = async () => ({ ok: false, reason: 'missing-native-audio' });
  registerAutoSegmentation(h.helper, {
    site: {
      clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
      discoverWaveformContainers: () => [],
      getRowTimeLabels: row => ({ startText: row.identity.startText, endText: row.identity.endText })
    },
    progress: { updateLongTaskProgress() {}, dismissLongTaskProgress() {} },
    loop: {}, trim: {}, split: {}
  });
}

test('auto segmentation uses available exact or paired timestamps without requiring a timing provider', async t => {
  for (const strength of [0, 50, 100]) await t.test(`strength ${strength}`, async t => {
    const h = createHarness(t), pair = 'b'.repeat(64);
    h.publish({ strength: 100, desiredStrength: 100, variantKey: pair, pairedVariantKey: pair });
    h.installTiming([{ lane: 'stable-1', tokens: words([0, 1, 2, 10]) }]);
    assert.equal(h.helper.getL0TimestampForRowOffset(h.rows[0], 12), 2);
    h.publish({ strength, desiredStrength: strength, variantKey: strength === 0 ? '' : strength === 100 ? pair : 'c'.repeat(64) });
    registerSegmentationWithoutAudio(h);
    const result = await h.helper.autoSegmentVisibleSilences();
    assert.equal(result.reason, 'missing-native-audio', 'existing clocks reach waveform processing rather than provider admission/wait');
    assert.equal(h.helper.state.autoSegmentationPending, false);
  });
});

test('auto segmentation interrupted by a task change releases its run claim for the next task', async t => {
  const h = createHarness(t), pair = 'b'.repeat(64);
  h.publish({ strength: 100, desiredStrength: 100, variantKey: pair, pairedVariantKey: pair });
  h.installTiming([{ lane: 'stable-1', tokens: words([0, 1, 2, 10]) }]);
  registerSegmentationWithoutAudio(h);
  h.helper.trimAllSegmentsToAudio = async () => {
    h.root.setAttribute('data-babel-review-action-id', 'task-two');
    return { ok: true };
  };
  const interrupted = await h.helper.autoSegmentVisibleSilences();
  assert.equal(interrupted.reason, 'task-changed');
  assert.equal(h.helper.state.autoSegmentationPending, false, 'no run holds the claim any longer');
  h.helper.trimAllSegmentsToAudio = async () => ({ ok: false, reason: 'missing-native-audio' });
  h.helper.sleep = async () => {};
  const next = await h.helper.autoSegmentVisibleSilences();
  assert.notEqual(next.reason, 'auto-segmentation-pending');
});

const fixtureTime = seconds => `0:${String(seconds).padStart(2, '0')}`;

// Waveform-backed auto segmentation over the harness rows: timing is published,
// the first trim succeeds and the selection bridge reports `runs(speakerKey)`.
function registerSegmentationOverWaveform(h, { runs = () => [], preTrim = { ok: true }, postTrim = { ok: false, reason: 'post-trim-stop' }, trim = {} } = {}) {
  const pair = 'b'.repeat(64);
  h.publish({ strength: 100, desiredStrength: 100, variantKey: pair, pairedVariantKey: pair });
  h.installTiming([{ lane: 'stable-1', tokens: words([0, 1, 2, 10]) }]);
  let trims = 0;
  h.helper.sleep = async () => {};
  h.helper.trimAllSegmentsToAudio = async () => (++trims === 1 ? preTrim : postTrim);
  registerAutoSegmentation(h.helper, {
    site: {
      clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
      discoverWaveformContainers: () => [],
      getRowTimeLabels: row => ({ startText: row.identity.startText, endText: row.identity.endText }),
      getRowTimeRange: row => ({ startSeconds: row.identity.startSeconds, endSeconds: row.identity.endSeconds }),
      callSelectionBridge: async (operation, payload) => ({ ok: true, runs: runs(payload.speakerKey) })
    },
    progress: { updateLongTaskProgress() {}, dismissLongTaskProgress() {} },
    loop: {}, trim,
    split: {
      buildSmartSplitPlanForRow: row => ({ sourceText: row.editor.value }),
      getSmartSplitTextParts: () => ({ firstText: 'alpha', secondText: 'beta' })
    }
  });
}

test('auto segmentation addresses each later cut in a segment to the row the previous native split created', async t => {
  const h = createHarness(t);
  let created = 0;
  const splitRequests = [];
  h.helper.splitSegmentAtTime = async options => {
    splitRequests.push(options.annotationId);
    const row = h.rows.find(item => item.isConnected && item.identity.annotationId === options.annotationId);
    if (!row) return { ok: false, reason: 'row-not-found' };
    const lane = row.identity.processedRecordingId.endsWith('1') ? 1 : 2;
    const parts = [[row.identity.startSeconds, options.splitSeconds], [options.splitSeconds, row.identity.endSeconds]]
      .map(([start, end]) => {
        const part = new RowFixture(`split-${++created}`, lane);
        Object.assign(part.identity, { startSeconds: start, endSeconds: end, startText: fixtureTime(start), endText: fixtureTime(end) });
        return part;
      });
    const index = h.rows.indexOf(row);
    row.remove();
    parts.forEach(part => h.body.appendChild(part));
    h.rows.splice(index, 1, ...parts);
    return { ok: true, leftAnnotationId: parts[0].identity.annotationId, rightAnnotationId: parts[1].identity.annotationId };
  };
  registerSegmentationOverWaveform(h, { runs: speakerKey => speakerKey === 'stable-1' ? [{ splitSeconds: 5 }, { splitSeconds: 15 }] : [] });
  const result = await h.helper.autoSegmentVisibleSilences();
  assert.equal(result.reason, 'post-trim-stop');
  assert.equal(result.splitCount, 2, 'both pauses in one segment are cut');
  assert.deepEqual(splitRequests, ['annotation-one', 'split-1']);
});

test('silent-row cleanup restores the neighbour text when the native delete is refused', async t => {
  const h = createHarness(t);
  const silent = new RowFixture('annotation-silent', 2);
  Object.assign(silent.identity, { startSeconds: 30, endSeconds: 40, startText: fixtureTime(30), endText: fixtureTime(40) });
  silent.editor.value = 'tail words';
  h.rows.push(silent);
  h.body.appendChild(silent);
  const neighbour = h.rows[1]; // same lane; redistribution has no timestamps for it
  const before = neighbour.editor.value;
  const deletes = [];
  h.helper.joinSegmentText = (left, right) => `${left} ${right}`;
  h.helper.setEditableValue = (editor, value) => { editor.value = value; return true; };
  h.helper.deleteSegmentWithNativeAction = async options => { deletes.push(options.annotationId); return { ok: false, reason: 'native-rejected' }; };
  h.helper.splitSegmentAtTime = async () => { throw new Error('No pauses, no splits'); };
  registerSegmentationOverWaveform(h, {
    postTrim: { ok: true },
    trim: { requestTrimTargets: async target => ({ ok: true, foundAudio: target.annotationId !== 'annotation-silent' }) }
  });
  await h.helper.autoSegmentVisibleSilences();
  assert.deepEqual(deletes, ['annotation-silent']);
  assert.equal(silent.editor.value, 'tail words');
  assert.equal(neighbour.editor.value, before, 'the kept neighbour does not duplicate the undeleted text');
});

test('auto segmentation reports a pre-trim boundary edit as a change', async t => {
  const h = createHarness(t);
  registerSegmentationOverWaveform(h, {
    preTrim: { ok: true, changedCount: 1 },
    postTrim: { ok: true, changedCount: 0 },
    trim: { requestTrimTargets: async () => ({ ok: true, foundAudio: true }) }
  });
  const result = await h.helper.autoSegmentVisibleSilences();
  assert.equal(result.splitCount, 0);
  assert.equal(result.merge.mergeCount, 0);
  assert.equal(result.cleanup.deleteCount, 0);
  assert.equal(result.redistribution.changedCount, 0);
  assert.equal(result.changed, true);
});

test('auto segmentation merge plans for identical timestamps in different lanes stay distinct', async t => {
  const h = createHarness(t);
  // Without annotation ids, each lane's pair is keyed by its displayed times.
  const span = (row, start, end) => Object.assign(row.identity,
    { annotationId: '', startSeconds: start, endSeconds: end, startText: `${start}`, endText: `${end}` });
  for (const lane of [1, 2]) {
    span(h.rows[lane - 1], 0, 2);
    const next = new RowFixture('', lane);
    span(next, 2.5, 4);
    h.rows.push(next);
    h.body.appendChild(next);
  }
  const attempts = [];
  h.helper.mergeSegmentWithNativeAction = async options => { attempts.push(options.speakerKey); return { ok: false, reason: 'native-rejected' }; };
  registerSegmentationOverWaveform(h);
  await h.helper.autoSegmentVisibleSilences();
  assert.deepEqual(attempts.sort(), ['stable-1', 'stable-2']);
});

test('auto segmentation accepts timestamps arriving while broker admission is pending and releases that pending port', async t => {
  const h = createHarness(t), previousChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  const messages = new Set(), disconnects = new Set();
  let disconnected = 0, requests = 0;
  const event = group => ({ addListener: listener => group.add(listener), removeListener: listener => group.delete(listener) });
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime: {
    sendMessage() { throw new Error('Message transport must not be used'); },
    connect() { return { onMessage: event(messages), onDisconnect: event(disconnects),
      postMessage() { requests++; }, disconnect() { disconnected++; } }; }
  } } });
  t.after(() => previousChrome ? Object.defineProperty(globalThis, 'chrome', previousChrome) : delete globalThis.chrome);
  h.root.setAttribute('data-babel-gold-drafting-extension-id', 'a'.repeat(32));
  registerSegmentationWithoutAudio(h);
  h.helper.sleep = async () => { h.installTiming([{ lane: 'stable-1', tokens: words([0, 1, 2, 10]) }]); await flush(); };
  const result = await h.helper.autoSegmentVisibleSilences();
  assert.equal(result.reason, 'missing-native-audio');
  assert.equal(requests, 1);
  assert.equal(disconnected, 1);
  assert.equal(h.helper.state.autoSegmentationPending, false);
});

test('native source-ready samples resume the same cursor without command reads', async (t) => {
  const h = createHarness(t);
  h.helper.getPlaybackState = () => { throw new Error('automation must not query the clock'); };
  await h.start();
  const element = h.helper.state.ghostCursorElement;
  h.publish({ status: 'switching', desiredStrength: 100 });
  h.playback = { ok: true, paused: true, currentTime: 0 };
  await h.tick();
  assert.equal(h.helper.state.ghostCursorElement, element);
  assert.equal(element.style.display, 'none');
  h.publish({ status: 'ready', strength: 100, variantKey: 'enhanced-a' });
  h.playback = { ok: true, paused: false, currentTime: 8 };
  await h.tick();
  assert.equal(h.helper.state.ghostCursorPlaybackTime, 8);
  assert.notEqual(element.style.display, 'none');
  h.publish({ message: 'Cache ready' });
  h.playback.currentTime = 14;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorPlaybackTime, 14);
  assert.equal(h.intervals.size + h.timers.size, 0);
});

test('an explicit pause retained by the native paired load stops normally at ready', async (t) => {
  const h = createHarness(t);
  await h.start();
  const element = h.helper.state.ghostCursorElement;
  h.publish({ status: 'switching', desiredStrength: 100 });
  h.playback.paused = true;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorElement, element);
  h.publish({ status: 'ready', strength: 100, variantKey: 'enhanced-a' });
  await h.tick();
  assert.equal(h.playback.paused, true, 'cursor does not force the native transport to resume');
  assert.equal(h.helper.state.ghostCursorElement, null);
  assert.equal(h.intervals.size, 0);
  assert.equal(h.sourceListeners.size, 0);
});

test('row synchronization consumes native samples only and suspends owned source loads', async (t) => {
  const h = createHarness(t);
  await h.start();
  const element = h.helper.state.ghostCursorElement;
  h.helper.getPlaybackState = () => { throw new Error('row synchronization must not query'); };
  h.publish({ status: 'switching', desiredStrength: 100 });
  assert.equal(h.helper.syncCurrentRowToPlayback({ ok: true, paused: true, currentTime: 0 }), null);
  h.publish({ status: 'ready', strength: 100, variantKey: 'enhanced-a' });
  h.playback.currentTime = 5;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorElement, element);
  assert.equal(h.helper.state.ghostCursorPlaybackTime, 5);
});

test('speaker filtering retargets committed connected rows and repeated lane toggles own one subscription', async (t) => {
  const h = createHarness(t);
  await h.start();
  const element = h.helper.state.ghostCursorElement;
  const switchRequest = Promise.withResolvers();
  h.bridge = () => switchRequest.promise;
  const switching = h.helper.switchSpeakerWorkflow('Speaker 2');
  h.rows[0].remove();
  const secondRow = h.replaceRow(h.rows[1]);
  await h.tick();
  assert.equal(h.helper.state.ghostCursorElement, element);
  assert.equal(element.style.display, 'none');
  switchRequest.resolve({ ok: true });
  assert.equal(await switching, true);
  h.playback.currentTime = 8;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorRow, secondRow);
  assert.equal(h.helper.state.lastBlur.row, secondRow);
  assert.equal(h.helper.state.ghostCursorLaneLock.speakerKey, 'stable-2');
  assert.equal(h.helper.state.ghostCursorElement, element);
  const firstRow = h.replaceRow(h.rows[0]);
  h.bridge = async () => ({ ok: true });
  assert.equal(await h.helper.switchSpeakerWorkflow('Speaker 1'), true);
  await h.tick();
  assert.equal(h.helper.state.ghostCursorRow, firstRow);
  assert.equal(await h.helper.resetSpeakerWorkflow(), true);
  await h.tick();
  for (let count = 0; count < 10; count += 1) {
    assert.equal(h.helper.toggleGhostCursorLane(), true);
    await h.tick();
    assert.equal(h.helper.state.ghostCursorRow.isConnected, true);
  }
  assert.equal(h.playbackListeners.size, 1);
  assert.equal(h.sourceListeners.size, 1);
  assert.equal(h.helper.state.ghostCursorElement, element);
});

test('same-annotation remount preserves baseline while same-route task navigation cannot reuse that identity', async (t) => {
  const h = createHarness(t);
  await h.start();
  const element = h.helper.state.ghostCursorElement;
  const replacement = h.replaceRow(h.rows[0]);
  h.playback.currentTime = 8;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorRow, replacement);
  assert.equal(h.helper.state.lastBlur.row, replacement);
  assert.equal(h.helper.getGhostCursorTarget().row, replacement);
  assert.equal(h.helper.state.cursorBaseline, 6);
  assert.equal(h.helper.state.ghostCursorElement, element);
  h.nativeTaskId = 'task-two';
  h.publish({ taskId: 'task-two', strength: 0, desiredStrength: 0, variantKey: '' });
  assert.equal(h.helper.getGhostCursorTarget(), null);
  assert.equal(h.intervals.size, 0);
  assert.equal(h.sourceListeners.size, 0);
  assert.deepEqual(h.helper.state.ghostCursorLaneProjections, {});
  await h.start(replacement);
  const nextElement = h.helper.state.ghostCursorElement;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorElement, nextElement, 'prior task completion cannot dispose the new task');
  h.window.location.pathname = '/projects';
  h.window.location.href = 'https://babel.test/projects';
  await h.tick();
  assert.equal(h.helper.state.ghostCursorElement, null);
  assert.equal(h.intervals.size, 0);
  assert.equal(h.sourceListeners.size, 0);
});

test('row tracking teardown cancels cursor ownership and late synchronization across repeated sessions', async (t) => {
  const h = createHarness(t);
  for (let count = 0; count < 3; count += 1) {
    h.helper.bindRowTracking();
    await h.start();
    const retired = [...h.playbackListeners];
    h.helper.unbindRowTracking();
    for (const listener of retired) listener({ ok: true, paused: false, currentTime: 10 });
    assert.equal(h.helper.state.ghostCursorRow, null);
    assert.equal(h.helper.state.ghostCursorElement, null);
    assert.equal(h.helper.state.ghostCursorLaneLock, null);
    assert.equal(h.intervals.size, 0);
    assert.equal(h.timers.size, 0);
    assert.equal(h.sourceListeners.size, 0);
    assert.equal([...h.documentListeners.values()].reduce((sum, listeners) => sum + listeners.size, 0), 0);
  }
});

test('cancelled speaker work cannot change a new task lane or release its pending operation', async (t) => {
  const h = createHarness(t);
  await h.start();
  const previousRequest = Promise.withResolvers();
  h.bridge = () => previousRequest.promise;
  const previousSwitch = h.helper.switchSpeakerWorkflow('Speaker 2');
  h.helper.unbindRowTracking();
  h.root.setAttribute('data-babel-review-action-id', 'task-two');
  h.publish({ taskId: 'task-two' });
  await h.start();
  const currentRequest = Promise.withResolvers();
  h.bridge = () => currentRequest.promise;
  const currentSwitch = h.helper.switchSpeakerWorkflow('Speaker 1');
  previousRequest.resolve({ ok: true });
  assert.equal(await previousSwitch, false);
  assert.equal(h.helper.state.speakerSwitchPending, true);
  assert.notEqual(h.helper.state.ghostCursorLaneLock?.speakerKey, 'stable-2');
  currentRequest.resolve({ ok: true });
  assert.equal(await currentSwitch, true);
  assert.equal(h.helper.state.speakerSwitchPending, false);
  assert.equal(h.helper.state.ghostCursorLaneLock.speakerKey, 'stable-1');
  await h.tick();
  assert.equal(h.helper.state.ghostCursorRow.isConnected, true);
  assert.equal(h.playbackListeners.size, 1);
});

test('Escape teardown preserves valid same-task lane projections for focused Tab switching', async (t) => {
  const h = createHarness(t);
  h.playback.currentTime = 8;
  await h.start();
  const target = h.helper.getGhostCursorTarget();
  h.helper.state.blurRestorePending = true;
  assert.equal(h.helper.toggleEditorFocus(), true);
  assert.equal(h.helper.getActiveRowEditor(), h.rows[0].editor);
  assert.equal(h.rows[0].editor.selectionStart, target.offset);
  assert.equal(h.helper.state.ghostCursorElement, null);
  assert.equal(h.helper.toggleGhostCursorLane(), true);
  assert.equal(h.helper.getActiveRowEditor(), h.rows[1].editor);
  assert.equal(h.helper.toggleGhostCursorLane(), true);
  assert.equal(h.helper.getActiveRowEditor(), h.rows[0].editor);
  assert.equal(h.rows[0].editor.selectionStart >= target.offset, true);
  assert.equal(h.intervals.size, 0);
  assert.equal(h.sourceListeners.size, 0);
});

test('same-row Escape restore reports its restore playback time to the Escape cycle', t => {
  const h = createHarness(t);
  const cycles = [];
  h.helper.analytics = { record() {}, endEscCycle: data => cycles.push(data) };
  h.helper.state.blurRestorePending = true;
  h.helper.state.restorePlaybackTime = 8;
  assert.equal(h.helper.toggleEditorFocus(), true);
  assert.equal(h.helper.getActiveRowEditor(), h.rows[0].editor);
  assert.equal(h.helper.state.restorePlaybackTime, null);
  assert.equal(cycles.length, 1);
  assert.equal(cycles[0].playbackTime, 8, 'the cycle keeps the playback time it restored from');
  assert.equal(cycles[0].proportional, true);
});

for (const [label, text] of [['empty', ''], ['whitespace-only', ' \t\n ']]) {
  for (const timed of [false, true]) {
    test(`Tab selects the time-matched ${label} segment at caret zero${timed ? ' with word timing' : ''}`, async t => {
      const h = createHarness(t);
      const previous = h.rows[1];
      previous.identity.endSeconds = 5;
      previous.identity.endText = '0:05';
      const blank = new RowFixture('blank-segment', 2);
      blank.identity.startSeconds = 5;
      blank.identity.startText = '0:05';
      blank.editor.value = text;
      h.rows.push(blank);
      h.body.appendChild(blank);
      if (timed) h.installTiming([
        { lane: 'stable-1', tokens: words([0, 6, 12, 18]) },
        { lane: 'stable-2', tokens: words([0, 2, 4, 6]) }
      ]);
      await h.start();
      assert.equal(h.helper.state.ghostCursorLaneProjections['stable-2'].row, previous);
      h.playback.currentTime = 8;
      await h.tick();
      const primaryOffset = h.helper.getGhostCursorTarget().offset;
      assert.ok(primaryOffset > 0, 'the nonempty lane retains its word/proportional offset');
      assert.equal(h.helper.toggleGhostCursorLane(), true);
      assert.deepEqual(h.helper.getGhostCursorTarget(), { row: blank, offset: 0 },
        'the blank matching playback replaces the previous segment projection');
      assert.equal(h.helper.state.ghostCursorProjectionSource, 'manual');
      await h.tick();
      assert.equal(h.helper.state.currentRow, blank, 'playback preserves the manual lane choice');
      assert.equal(h.helper.state.ghostCursorOffset, 0);

      h.helper.state.blurRestorePending = true;
      assert.equal(h.helper.toggleEditorFocus(), true);
      assert.equal(h.helper.getActiveRowEditor(), blank.editor);
      assert.equal(blank.editor.selectionStart, 0);
      assert.equal(blank.editor.selectionEnd, 0);
      assert.equal(h.helper.toggleGhostCursorLane(), true);
      assert.equal(h.helper.getActiveRowEditor(), h.rows[0].editor);
      assert.equal(h.rows[0].editor.selectionStart, primaryOffset);
      assert.equal(h.helper.toggleGhostCursorLane(), true);
      assert.equal(h.helper.getActiveRowEditor(), blank.editor);
      assert.equal(blank.editor.selectionStart, 0);
      assert.equal(blank.editor.selectionEnd, 0);
    });
  }
}

test('blank lane navigation retains source and task ownership guards', async t => {
  const h = createHarness(t);
  h.rows[1].editor.value = '';
  await h.start();
  h.publish({ status: 'switching', desiredStrength: 100 });
  assert.equal(h.helper.toggleGhostCursorLane(), true, 'only the pending manual lane choice changes');
  assert.equal(h.helper.state.ghostCursorProjectionSpeakerKey, 'stable-2');
  assert.equal(h.helper.state.ghostCursorElement.style.display, 'none');
  assert.equal(h.helper.state.currentRow, h.rows[0]);
  assert.equal(h.helper.getActiveRowEditor(), null);
  h.publish({ status: 'ready', strength: 100, variantKey: 'enhanced-a' });
  await h.tick();
  assert.deepEqual(h.helper.getGhostCursorTarget(), { row: h.rows[1], offset: 0 });
  h.nativeTaskId = 'replacement-task';
  assert.equal(h.helper.toggleGhostCursorLane(), false);
  assert.equal(h.helper.getGhostCursorTarget(), null);
  assert.deepEqual(h.helper.state.ghostCursorLaneProjections, {});
});

test('native speaker filtering with equal row counts/ranges rebuilds the lane cache instead of retaining detached rows', async (t) => {
  const h = createHarness(t);
  h.rows[1].remove();
  await h.start(h.rows[0]);
  const element = h.helper.state.ghostCursorElement;
  h.playback.currentTime = 8;
  for (const lane of [1, 0, 1, 0]) {
    h.rows[1 - lane].remove();
    h.body.appendChild(h.rows[lane]);
    h.helper.invalidateRowTimeCache();
    await h.tick();
    assert.equal(h.helper.state.ghostCursorRow, h.rows[lane]);
    assert.equal(h.helper.state.ghostCursorRow.isConnected, true);
    assert.equal(h.helper.state.ghostCursorElement, element);
    assert.notEqual(element.style.display, 'none');
    assert.equal(h.api.time.getRowTimeEntries()[0].row, h.rows[lane]);
  }
  assert.equal(h.playbackListeners.size, 1);
  assert.equal(h.sourceListeners.size, 1);
});

test('disabling proportional restore live removes its cursor and subscriptions', async (t) => {
  const h = createHarness(t);
  await h.start();
  assert.notEqual(h.helper.state.ghostCursorElement, null);
  h.helper.config.features.proportionalCursorRestore = false;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorElement, null);
  assert.equal(h.intervals.size, 0);
  assert.equal(h.sourceListeners.size, 0);
  assert.equal(h.helper.getGhostCursorTarget(), null);
});

test('shortening a native turn clamps a remembered proportional baseline to raw text length', (t) => {
  const h = createHarness(t);
  const result = h.api.cursor.computeRestoreOffset('short', { startSeconds: 0, endSeconds: 20 }, 10, 1, 200);
  assert.deepEqual(result, { offset: 5, clamped: true });
});

test('an Escape playback query cannot restore focus or resume audio in a replacement task', async (t) => {
  const h = createHarness(t);
  const changes = [];
  h.helper.setPlaybackPaused = async (paused) => { changes.push(paused); };
  const pending = h.deferPlayback();
  assert.equal(h.helper.handleEscapeWorkflow(), true);
  await flush();
  h.root.setAttribute('data-babel-review-action-id', 'task-replacement');
  pending.resolve({ ok: true, paused: false, currentTime: 7 });
  await flush();
  assert.deepEqual(changes, []);
  assert.equal(h.focusedEditor, undefined);
  assert.equal(h.helper.state.ghostCursorElement, null);
});

test('Classic caret restoration centers when reachable and preserves visible content near the start', t => {
  const h = createHarness(t);
  const row = h.rows[0];
  row.setAttribute('data-babel-classic-row', 'true');
  h.body.setAttribute('data-transcript-scroll', '');
  h.body.clientTop = 0;
  h.body.clientHeight = 200;
  h.body.offsetHeight = 200;
  h.body.scrollTop = 0;
  h.body.scrollHeight = 1000;
  h.body.getBoundingClientRect = () => ({ top: 100, bottom: 300, height: 200 });
  const header = h.body.appendChild(new ElementFixture('thead'));
  header.getBoundingClientRect = () => ({ height: 20 });
  let caretTop = 150;
  row.getBoundingClientRect = () => ({ top: caretTop, height: 16 });
  row.editor.getCaretRect = () => ({ top: caretTop, height: 16 });
  h.api.cursor.scrollToCaret(row, 6);
  assert.equal(h.body.scrollTop, 0, 'not enough content above: keep the visible caret in place');
  h.body.scrollTop = 200;
  h.api.cursor.scrollToCaret(row, 6);
  assert.equal(h.body.scrollTop, 148, 'center a visible caret when the position is reachable');
  caretTop = 202;
  h.api.cursor.scrollToCaret(row, 6);
  assert.equal(h.body.scrollTop, 148, 'already centered must remain stable');
  h.body.scrollTop = 790;
  caretTop = 290;
  h.api.cursor.scrollToCaret(row, 6);
  assert.equal(h.body.scrollTop, 800, 'centering clamps at the bottom');
  h.body.scrollTop = 200;
  caretTop = 190;
  row.getBoundingClientRect = () => ({ top: 190, height: 40 });
  h.api.cursor.scrollToCaret(row, 6);
  assert.equal(h.body.scrollTop, 200, 'a centered row stays put even when its caret is above the row midpoint');
  row.getBoundingClientRect = () => ({ top: 100, height: 400 });
  caretTop = 250;
  h.api.cursor.scrollToCaret(row, 6);
  assert.equal(h.body.scrollTop, 248, 'an oversized row centers the requested caret instead');
});

test('contract C-ESC-1: Escape without a rendered ghost restores the playback segment, not a stale first-row blur', async t => {
  const h = createHarness(t), tiling = h.tiling();
  const later = new RowFixture('later-second', 2);
  Object.assign(later.identity, { startSeconds: 40, endSeconds: 60 });
  tiling.panes[1].appendChild(later);
  h.rows.push(later);
  h.helper.invalidateRowTimeCache();
  h.playback.currentTime = 50;
  h.helper.state.blurRestorePending = true;
  h.helper.setPlaybackPaused = async () => ({ ok: true, paused: true });
  await h.helper.switchSpeakerWorkflow('Speaker 2');
  h.helper.handleEscapeWorkflow();
  await flush();
  assert.equal(h.focusedEditor?.row, later);
});

test('contract C-ESC-1: Escape during the selected speaker remount pauses without focusing another row', async t => {
  const h = createHarness(t);
  const skillEvents = [];
  h.helper.skillEvents = { listening: true, emit: (name, data) => skillEvents.push([name, data]) };
  h.playback.currentTime = 8;
  await h.helper.switchSpeakerWorkflow('Speaker 2');
  assert.deepEqual(skillEvents, [['speaker:switched', { speaker: 'Speaker 2' }]]);
  h.rows[1].remove();
  h.helper.invalidateRowTimeCache();
  let pauses = 0;
  h.helper.setPlaybackPaused = async () => { pauses++; return { ok: true, paused: true }; };
  h.helper.state.blurRestorePending = true;
  h.helper.handleEscapeWorkflow();
  await flush();
  assert.equal(pauses, 1, 'Escape always pauses');
  assert.equal(h.focusedEditor, undefined, 'the other speaker\'s row is never focused');
  assert.deepEqual(skillEvents.at(-1), ['focus:paused', { state: 2, rowId: null }]);
});

test('contract C-ESC-1: Escape between segments pauses and returns to the end of the segment where speech stopped', async t => {
  const h = createHarness(t);
  h.rows[1].remove();
  h.rows.splice(1, 1);
  const later = new RowFixture('later-first', 1);
  Object.assign(later.identity, { startSeconds: 40, endSeconds: 60 });
  h.body.appendChild(later);
  h.rows.push(later);
  h.helper.invalidateRowTimeCache();
  h.playback.currentTime = 30;
  let pauses = 0;
  h.helper.setPlaybackPaused = async () => { pauses++; return { ok: true, paused: true }; };
  h.helper.handleEscapeWorkflow();
  await flush();
  assert.equal(pauses, 1);
  assert.equal(h.focusedEditor?.row, h.rows[0]);
  assert.equal(h.focusedEditor.selectionStart, h.rows[0].editor.value.length);
});

test('contract C-ESC-1: Escape before the first segment pauses and returns to the start of the next one', async t => {
  const h = createHarness(t);
  h.rows[1].remove();
  h.rows.splice(1, 1);
  Object.assign(h.rows[0].identity, { startSeconds: 10, endSeconds: 20 });
  h.helper.invalidateRowTimeCache();
  h.playback.currentTime = 3;
  let pauses = 0;
  h.helper.setPlaybackPaused = async () => { pauses++; return { ok: true, paused: true }; };
  h.helper.handleEscapeWorkflow();
  await flush();
  assert.equal(pauses, 1);
  assert.equal(h.focusedEditor?.row, h.rows[0]);
  assert.equal(h.focusedEditor.selectionStart, 0);
});


test('contract C-ESC-1: Escape waits for pause and restores the captured ghost after pause removes it', async t => {
  const h = createHarness(t);
  h.playback.currentTime = 8;
  await h.start();
  h.helper.state.blurRestorePending = true;
  const target = h.api.cursor.getGhostCursorTarget();
  const paused = Promise.withResolvers();
  h.helper.setPlaybackPaused = () => paused.promise;
  h.helper.handleEscapeWorkflow();
  await flush();
  assert.equal(h.focusedEditor, undefined, 'pending pause must not focus or scroll the transcript');
  h.playback.paused = true;
  await h.tick();
  assert.equal(h.api.cursor.getGhostCursorTarget(), null);
  paused.resolve({ ok: true, paused: true });
  await flush();
  assert.equal(h.focusedEditor, target.row.editor);
  assert.equal(h.focusedEditor.selectionStart, target.offset);
  assert.equal(h.focusedEditor.selectionEnd, target.offset);
});

for (const change of ['task', 'source', 'focus', 'text', 'detached', 'pause-failure']) {
  test(`Escape does not restore a captured caret after ${change} during pause`, async t => {
    const h = createHarness(t);
    h.playback.currentTime = 8;
    await h.start();
    h.helper.state.blurRestorePending = true;
    const target = h.api.cursor.getGhostCursorTarget();
    const paused = Promise.withResolvers();
    h.helper.setPlaybackPaused = () => paused.promise;
    h.helper.handleEscapeWorkflow();
    await flush();
    if (change === 'task') h.root.setAttribute('data-babel-review-action-id', 'replacement-task');
    if (change === 'source') h.publish({ variantKey: 'replacement-audio', strength: 1 });
    if (change === 'focus') document.activeElement = h.rows[1].editor.element;
    if (change === 'text') target.row.editor.value = 'edited while waiting';
    if (change === 'detached') target.row.remove();
    paused.resolve({ ok: change !== 'pause-failure', paused: true });
    await flush();
    assert.equal(h.focusedEditor, undefined);
    assert.equal(h.helper.state.blurRestorePending, true);
  });
}

test('ghost lane switching uses native track IDs and includes a third custom-labeled speaker', async (t) => {
  const h = createHarness(t);
  const third = new RowFixture('annotation-three', 3);
  h.rows.push(third);
  h.body.appendChild(third);
  const labels = ['Interviewer', 'Guest', 'Interpreter'];
  h.rows.forEach((row, index) => { row.identity.trackLabel = labels[index]; });
  h.helper.getEditorSnapshot = () => assert.fail('lane cycling must use native recording metadata');
  await h.start();
  assert.equal(h.helper.toggleGhostCursorLane(), true);
  assert.equal(h.helper.getGhostCursorTarget()?.row, h.rows[1]);
  assert.equal(h.helper.toggleGhostCursorLane(), true);
  assert.equal(h.helper.getGhostCursorTarget()?.row, third);
});

test('exact word seek owns native mousedown/mouseup and never falls through on missing timing', async t => {
  const h = createHarness(t);
  h.helper.bindRowTracking();
  const sought = [];
  h.helper.seekPlaybackBySeconds = async seconds => { sought.push(seconds); return true; };
  let timestamp = null;
  h.helper.getL0TimestampForRowOffset = (_row, offset) => offset === 6 ? timestamp : null;
  const gesture = (type, target = h.rows[0].editor.element) => {
    const event = { type, target, button: 0, altKey: true, clientX: 40, clientY: 15,
      preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
    for (const listener of h.documentListeners.get(type) || []) listener(event);
    return event;
  };
  for (const type of ['mousedown', 'mouseup', 'click']) {
    assert.equal(gesture(type).stopped, true, `${type} must not reach native approximate playback`);
    assert.equal(h.focusedEditor, undefined, 'activation must not remount Slate inside the mouse event');
  }
  await flush();
  assert.deepEqual(sought, []);
  assert.equal(h.focusedEditor, undefined, 'missing timing must not activate a native turn and seek its start');
  assert.equal(h.playbackCalls(), 0);
  timestamp = 4.5;
  for (const type of ['mousedown', 'mouseup', 'click']) gesture(type);
  await flush();
  assert.deepEqual(sought, [3.5], 'one exact seek from current time 1');
  const outside = new ElementFixture('input');
  h.body.appendChild(outside);
  assert.equal(gesture('mousedown', outside).stopped, undefined);
  h.helper.isFeatureEnabled = key => key !== 'rowActions';
  assert.equal(gesture('mousedown').stopped, undefined, 'disabled restores native gesture handling');
});

test('word seek rechecks exact timing after asynchronous playback state resolves', async t => {
  const h = createHarness(t);
  h.helper.bindRowTracking();
  const sought = [];
  h.helper.seekPlaybackBySeconds = async seconds => { sought.push(seconds); return true; };
  let timestamp = 4.5;
  h.helper.getL0TimestampForRowOffset = () => timestamp;
  const pending = h.deferPlayback();
  for (const type of ['mousedown', 'mouseup', 'click']) {
    for (const listener of h.documentListeners.get(type)) listener({
      type, target: h.rows[0].editor.element, button: 0, altKey: true, clientX: 40, clientY: 15,
      preventDefault() {}, stopImmediatePropagation() {}
    });
  }
  await flush();
  assert.equal(h.playbackCalls(), 1);
  timestamp = null;
  pending.resolve({ ok: true, currentTime: 1 });
  await flush();
  assert.deepEqual(sought, []);
});

test('ghost follows authoritative speed samples, rewinds within a row, and stops on pause', async t => {
  const h = createHarness(t);
  h.installTiming([{ lane: 'stable-1', tokens: words([0, 6, 12, 18]) }]);
  await h.start();
  const initial = h.helper.state.ghostCursorOffset;
  h.playback = { ok: true, paused: false, currentTime: 14, playbackRate: 2 };
  await h.tick();
  const advanced = h.helper.state.ghostCursorOffset;
  assert.ok(advanced > initial);
  assert.equal(h.helper.state.ghostCursorElement.style.transition, 'transform 66ms linear');
  h.playback = { ok: true, paused: false, currentTime: 1, playbackRate: 0.5 };
  await h.tick();
  assert.ok(h.helper.state.ghostCursorOffset < advanced, 'rewind retires forward-only projection floor');
  assert.equal(h.helper.state.ghostCursorElement.style.transition, 'none');
  h.playback.paused = true;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorElement, null);
  assert.equal(h.intervals.size, 0);
});

test('contract C-ESC-2: rewinding before every segment retires the pre-seek ghost target instead of restoring it on Escape', async t => {
  const h = createHarness(t);
  for (const row of h.rows) Object.assign(row.identity, { startSeconds: 5, endSeconds: 20 });
  h.helper.invalidateRowTimeCache();
  h.playback = { ok: true, paused: false, currentTime: 15 };
  await h.start();
  await h.tick();
  assert.ok(h.helper.state.ghostCursorOffset > 0, 'the ghost advanced into the first segment');
  h.playback = { ok: true, paused: false, currentTime: 1 };
  await h.tick();
  assert.equal(h.helper.state.ghostCursorElement.style.display, 'none');
  assert.equal(h.helper.getGhostCursorTarget(h.playback), null, 'no segment owns the rewound clock yet');
});

test('blurring snapshots the native caret instead of retaining a stale input baseline', async t => {
  const h = createHarness(t);
  const row = h.rows[0];
  Object.assign(row.identity, { startSeconds: 0.5, endSeconds: 8 });
  row.editor.value = 'Проверяем движение курсора вместе со звуком без задержки на каждом следующем слове.';
  h.helper.invalidateRowTimeCache();
  h.helper.state.cursorBaseline = row.editor.value.length;
  h.helper.focusRow(row, { selectionStart: 0, selectionEnd: 0 });
  h.helper.isEditable = element => element === row.editor.element;
  row.editor.element.blur = () => {
    h.focusedEditor = null;
    document.activeElement = h.body;
  };

  assert.equal(h.helper.toggleEditorFocus(), true);
  assert.equal(h.helper.state.lastBlur.selectionStart, 0);
  assert.equal(h.helper.state.cursorBaseline, 0, 'native selection changes need not emit an input or keyup event');
  h.helper.state.blurPlaybackTime = 0.5;
  h.playback.currentTime = 0.9013333333333334;
  await h.start();
  assert.equal(h.helper.state.ghostCursorOffset, 0, 'the first projection must use the just-blurred caret');
  h.playback.currentTime = 3.1013333333333333;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorOffset, 19, 'normal forward playback advances from that caret');
});

for (const { blurTime, beforeOffset, description } of [
  { blurTime: 0.5, beforeOffset: 44, description: 'a one-second rewind' },
  { blurTime: 5, beforeOffset: 48, description: 'a rewind before the original blur' }
]) {
  test(`untimed ghost preserves reaction compensation across ${description} and lane changes`, async t => {
    const h = createHarness(t);
    for (const row of h.rows) {
      Object.assign(row.identity, { startSeconds: 0.5, endSeconds: 8 });
      row.editor.value = 'Проверяем движение курсора вместе со звуком без задержки на каждом следующем слове.';
    }
    h.helper.invalidateRowTimeCache();
    h.helper.state.cursorBaseline = 0;
    h.helper.state.blurPlaybackTime = blurTime;
    h.helper.state.blurRestorePending = true;
    h.playback = { ok: true, paused: false, currentTime: blurTime, playbackRate: 2 };
    await h.start();
    h.playback.currentTime = 5.226666666666667;
    await h.tick();
    assert.equal(h.helper.state.ghostCursorOffset, beforeOffset);
    const element = h.helper.state.ghostCursorElement;
    const beforeLeft = h.rows[0].editor.getCaretRect(beforeOffset).left;

    h.playback.currentTime = 4.264000000000001;
    await h.tick();
    assert.equal(h.helper.state.ghostCursorOffset, 34, 'rewind projects compensated time, not the raw seek destination');
    const rewindLeft = h.rows[0].editor.getCaretRect(34).left;
    assert.ok(rewindLeft < beforeLeft);
    assert.equal(element.style.transform, `translate3d(${rewindLeft}px, 10px, 0)`);
    assert.equal(element.style.transition, 'none', 'the backward jump is immediate');
    assert.equal(h.helper.state.ghostCursorLaneProjections['stable-2'].offset, 34);
    assert.equal(h.helper.toggleGhostCursorLane(), true);
    assert.equal(h.helper.state.ghostCursorRow, h.rows[1]);
    assert.equal(h.helper.state.ghostCursorOffset, 34, 'Tab must not restore the retired blur-time floor');

    h.playback.currentTime = 4.482666666666667;
    await h.tick();
    assert.equal(h.helper.state.ghostCursorOffset, 37, 'forward samples resume from the compensated rewind position');
    assert.equal(h.helper.toggleEditorFocus(), true);
    assert.equal(h.rows[1].editor.selectionStart, 37, 'Escape restores the rendered lane and rewound position');
  });
}

test('ghost reads caret geometry before writing styles and snaps across row boundaries', async t => {
  const h = createHarness(t);
  Object.assign(h.rows[1].identity, {
    speakerKey: 'stable-1', processedRecordingId: 'stable-1', trackLabel: 'Speaker 1',
    startSeconds: 20, endSeconds: 40
  });
  h.helper.invalidateRowTimeCache();
  await h.start();
  const element = h.helper.state.ghostCursorElement;
  const operations = [];
  element.style = new Proxy(element.style, {
    set(target, key, value) { operations.push(`write:${String(key)}`); target[key] = value; return true; }
  });
  const original = h.rows[1].editor.getCaretRect;
  h.rows[1].editor.getCaretRect = function(offset) {
    operations.push('caret');
    return original.call(this, offset);
  };
  h.playback.currentTime = 21;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorRow, h.rows[1]);
  assert.equal(h.helper.state.lastBlur.row, h.rows[1]);
  assert.equal(operations[0], 'caret');
  assert.equal(element.style.transition, 'none', 'do not animate diagonally from the previous turn');
});

test('retired row callbacks cannot affect the replacement session subscription', async t => {
  const h = createHarness(t);
  const samples = [];
  h.helper.syncCurrentRowToPlayback = sample => samples.push(sample.currentTime);
  h.helper.bindRowTracking();
  await flush();
  const [retired] = h.playbackListeners;
  h.helper.unbindRowTracking();
  h.helper.bindRowTracking();
  await flush();
  const before = samples.length;
  retired({ ok: true, currentTime: 99 });
  assert.equal(samples.length, before);
  h.playback.currentTime = 7;
  await h.tick();
  assert.equal(samples.at(-1), 7);
  assert.equal(h.playbackListeners.size, 1);
  assert.equal(h.timers.size, 0);
});

test('hidden playback owns no row or cursor timers and resumes from the current native clock', async t => {
  const h = createHarness(t);
  await h.start();
  h.helper.bindRowTracking();
  const element = h.helper.state.ghostCursorElement;
  assert.equal(h.playbackListeners.size, 2);
  assert.equal(h.intervals.size + h.timers.size, 0);
  h.visibility(true);
  const calls = h.playbackCalls();
  assert.equal(h.intervals.size, 0);
  assert.equal(h.timers.size, 0);
  for (let index = 0; index < 30; index++) await h.tick();
  assert.equal(await h.helper.syncCurrentRowToPlayback(), null);
  assert.equal(h.playbackCalls(), calls, 'hidden time performs no native clock discovery');
  assert.equal(element.style.display, 'none');
  h.playback.currentTime = 8;
  h.visibility(false);
  await flush();
  assert.equal(h.playbackCalls(), calls, 'visibility uses a native notification, not command reads');
  assert.equal(h.helper.state.ghostCursorPlaybackTime, 8);
  assert.equal(h.helper.state.ghostCursorElement, element);
  assert.equal(h.playbackListeners.size, 2);
  assert.equal(h.intervals.size + h.timers.size, 0);
  h.helper.unbindRowTracking();
  h.visibility(true);
  h.visibility(false);
  assert.equal(h.intervals.size, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.documentListeners.get('visibilitychange').size, 0);
});

test('hidden native samples cannot render a cursor before a fresh visible event', async t => {
  const h = createHarness(t);
  await h.start();
  const element = h.helper.state.ghostCursorElement;
  h.visibility(true);
  h.playback.currentTime = 19;
  await h.tick();
  assert.equal(element.style.display, 'none');
  assert.equal(h.helper.state.ghostCursorPlaybackTime, 1);
  h.playback.currentTime = 8;
  h.visibility(false);
  await flush();
  assert.equal(h.helper.state.ghostCursorPlaybackTime, 8);
  assert.notEqual(element.style.display, 'none');
});

test('native subscription failure stops cursor automation without a timer fallback', async t => {
  const h = createHarness(t);
  h.helper.subscribePlayback = () => { throw new Error('unsupported WaveSurfer .on'); };
  await h.start();
  assert.equal(h.helper.state.ghostCursorElement, null);
  assert.match(h.failure.message, /unsupported WaveSurfer/);
  assert.equal(h.intervals.size + h.timers.size, 0);
  assert.equal(h.playbackCalls(), 0);
});

test('native subscription failure does not record a ghost cursor start', async t => {
  const h = createHarness(t);
  const events = [];
  h.helper.analytics = { record: name => events.push(name) };
  h.helper.subscribePlayback = () => { throw new Error('unsupported WaveSurfer .on'); };
  await h.start();
  assert.equal(h.helper.state.ghostCursorElement, null);
  assert.ok(!events.includes('ghost:start'), `recorded ${events.join(', ')}`);
});

test('steady frames use indexed off-lane gaps and read active text once', async t => {
  const h = createHarness(t);
  h.rows[1].identity.endSeconds = 2;
  const third = new RowFixture('annotation-three', 3);
  third.identity.endSeconds = 3;
  h.rows.push(third);
  h.body.appendChild(third);
  h.playback.currentTime = 10;
  await h.start();
  const activeEditor = h.rows[0].editor;
  const text = activeEditor.value;
  let textReads = 0;
  Object.defineProperty(activeEditor, 'value', { configurable: true, get() { textReads++; return text; } });
  let collections = 0;
  const getRows = h.helper.getTranscriptRows;
  h.helper.getTranscriptRows = () => { collections++; return getRows(); };
  await h.tick();
  assert.equal(collections, 0, 'unchanged lane gaps reuse the committed row/time index');
  assert.equal(textReads, 1, 'the renderer reuses text sampled earlier in this same frame');
  assert.equal(h.helper.state.ghostCursorLaneProjections['stable-2'].row, h.rows[1]);
  assert.equal(h.helper.state.ghostCursorLaneProjections['stable-3'].row, third);
  assert.equal(h.helper.state.ghostCursorLaneProjections['stable-2'].offset, h.rows[1].editor.value.length);
  assert.equal(h.helper.state.ghostCursorLaneProjections['stable-3'].offset, third.editor.value.length);
});

test('indexed lane projection preserves overlapping playback preference and fresh remounts', async t => {
  const h = createHarness(t);
  const overlapping = new RowFixture('overlapping-two', 2);
  overlapping.identity.startSeconds = 1;
  overlapping.identity.endSeconds = 6;
  h.rows.push(overlapping);
  h.body.appendChild(overlapping);
  h.helper.state.lastPlaybackRow = overlapping;
  h.helper.state.lastPlaybackRowIdentity = overlapping.identity;
  h.playback.currentTime = 4;
  await h.start();
  assert.equal(h.helper.state.ghostCursorLaneProjections['stable-2'].row, overlapping,
    'the previously selected overlapping turn wins while active');
  h.playback.currentTime = 8;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorLaneProjections['stable-2'].row, h.rows[1],
    'a still-active turn wins over the remembered ended turn');
  h.rows[1].identity.endSeconds = 5;
  h.helper.invalidateRowTimeCache();
  await h.tick();
  assert.equal(h.helper.state.ghostCursorLaneProjections['stable-2'].row, overlapping,
    'gaps project the latest ending turn');
  const replacement = h.replaceRow(overlapping);
  await h.tick();
  assert.equal(h.helper.state.ghostCursorLaneProjections['stable-2'].row, replacement,
    'a committed remount is visible without a timer or transcript rescan');
});

test('published timing identity skips row discovery but still reads every task and source change', t => {
  const h = createHarness(t);
  let collections = 0;
  const getRows = h.helper.getTranscriptRows;
  h.helper.getTranscriptRows = () => { collections++; return getRows(); };
  assert.equal(JSON.parse(buildCurrentL0TimingTaskId(h.helper)).baseTaskId, 'task-one');
  h.root.setAttribute('data-babel-review-action-id', 'task-two');
  assert.equal(JSON.parse(buildCurrentL0TimingTaskId(h.helper)).baseTaskId, 'task-two');
  h.publish({ taskId: 'task-two', strength: 100, variantKey: 'enhanced-two' });
  assert.equal(JSON.parse(buildCurrentL0TimingTaskId(h.helper)).audioVariantKey, 'enhanced-two');
  assert.equal(collections, 0, 'published ownership needs no transcript discovery');
  h.root.removeAttribute('data-babel-review-action-id');
  assert.deepEqual(JSON.parse(buildCurrentL0TimingTaskId(h.helper)).stableLaneIds, ['stable-1', 'stable-2']);
  assert.equal(collections, 1, 'unpublished tasks retain the live row-identity fallback');
});

test('ghost frames reuse one index across active turns, all-lane gaps and the next boundary', async t => {
  const h = createHarness(t);
  h.rows[0].identity.endSeconds = 2;
  h.rows[1].identity.endSeconds = 3;
  const next = new RowFixture('next-one', 1);
  next.identity.startSeconds = 8;
  next.identity.endSeconds = 12;
  h.rows.push(next);
  h.body.appendChild(next);
  await h.start();

  let collections = 0;
  let rebuilds = 0;
  const getRows = h.helper.getTranscriptRows;
  h.helper.getTranscriptRows = () => { collections++; return getRows(); };
  h.helper.perf = { count(name) { if (name === 'row-cache.rebuild') rebuilds++; } };
  for (const [currentTime, row] of [
    [1.5, h.rows[0]],
    [2, h.rows[1]],
    [3, h.rows[1]],
    [4, h.rows[1]],
    [7.999, h.rows[1]],
    [8, next],
    [9, next]
  ]) {
    collections = rebuilds = 0;
    h.playback.currentTime = currentTime;
    await h.tick();
    assert.equal(collections, 0, `no transcript collection at ${currentTime}, including active/lane/latest lookups`);
    assert.equal(rebuilds, 0, `a valid gap at ${currentTime} never forces a cache rebuild`);
    assert.equal(h.helper.state.ghostCursorRow, row, `the live turn wins immediately at ${currentTime}`);
    assert.notEqual(h.helper.state.ghostCursorElement.style.display, 'none');
  }
  assert.equal(h.helper.state.ghostCursorLaneProjections['stable-2'].row, h.rows[1]);
  assert.equal(h.helper.state.ghostCursorLaneProjections['stable-2'].offset, h.rows[1].editor.value.length);
});

test('gap frames observe in-place timing edits, same-identity remounts and rewinds without stale gap caching', async t => {
  const h = createHarness(t);
  h.rows.forEach(row => { row.identity.endSeconds = 2; });
  const next = new RowFixture('next-one', 1);
  next.identity.startSeconds = 8;
  next.identity.endSeconds = 12;
  h.rows.push(next);
  h.body.appendChild(next);
  h.playback.currentTime = 4;
  await h.start();
  assert.equal(h.helper.state.ghostCursorRow, h.rows[0], 'the locked lane owns its normal gap projection');

  let collections = 0;
  let rebuilds = 0;
  const getRows = h.helper.getTranscriptRows;
  h.helper.getTranscriptRows = () => { collections++; return getRows(); };
  h.helper.perf = { count(name) { if (name === 'row-cache.rebuild') rebuilds++; } };
  const frame = async (row, expectedRebuilds) => {
    collections = rebuilds = 0;
    await h.tick();
    assert.equal(collections, expectedRebuilds);
    assert.equal(rebuilds, expectedRebuilds, 'only changed row identities/times rebuild the collection');
    assert.equal(h.helper.state.ghostCursorRow, row);
  };
  await frame(h.rows[0], 0);
  next.identity.startSeconds = 4;
  h.helper.invalidateRowTimeCache();
  await frame(next, 1);
  next.identity.startSeconds = 7;
  h.helper.invalidateRowTimeCache();
  await frame(h.rows[0], 1);
  const previous = h.rows[0];
  const replacement = h.replaceRow(previous);
  replacement.identity = { ...previous.identity };
  await frame(replacement, 1);
  assert.equal(h.helper.state.lastBlur.row, replacement, 'restore follows the current native row');
  assert.equal(h.helper.state.ghostCursorOffset, replacement.editor.value.length);
  h.playback.currentTime = 1;
  await frame(replacement, 0);
  assert.ok(h.helper.state.ghostCursorOffset < replacement.editor.value.length, 'rewind retires the gap-end floor');
  h.playback.currentTime = 7;
  await frame(next, 0);
});

test('fresh row lookup preserves overlap preference and latest-end gaps after a reused row array remounts', t => {
  const h = createHarness(t);
  const overlap = new RowFixture('overlap-one', 1);
  overlap.identity.startSeconds = 1;
  overlap.identity.endSeconds = 6;
  h.rows[0].identity.endSeconds = 5;
  h.rows.push(overlap);
  h.body.appendChild(overlap);
  h.helper.getTranscriptRows = () => h.rows;
  h.api.time.rememberPlaybackRow(overlap);
  assert.equal(h.api.time.findRowEntryByPlaybackTime(4, { speakerKey: 'stable-1' }).row, overlap);
  assert.equal(h.api.time.findRowEntryByPlaybackTime(7, { speakerKey: 'stable-1' }), null);
  assert.equal(h.api.time.findLatestRowEntryBeforePlaybackTime(7, { speakerKey: 'stable-1' }).row, overlap);
  const replacement = h.replaceRow(overlap);
  replacement.identity = { ...overlap.identity };
  assert.equal(h.api.time.findRowEntryByPlaybackTime(4, { speakerKey: 'stable-1' }).row, replacement);
  assert.equal(h.api.time.findLatestRowEntryBeforePlaybackTime(7, { speakerKey: 'stable-1' }).row, replacement);
  h.rows.splice(h.rows.indexOf(replacement), 1);
  h.helper.invalidateRowTimeCache();
  assert.equal(h.api.time.findRowEntryByPlaybackTime(4, { speakerKey: 'stable-1' }).row, h.rows[0],
    'a still-connected row excluded by the current filter cannot win through previous-row preference');
});

test('ghost transport follows native task identity while Gold publication remains stale', async t => {
  const h = createHarness(t);
  await h.start();
  h.nativeTaskId = 'task-two';
  h.publish({ taskId: 'task-two' });
  assert.equal(h.helper.state.ghostCursorElement, null);
  assert.equal(h.root.getAttribute('data-babel-review-action-id'), 'task-one');
  await h.start();
  const current = h.helper.state.ghostCursorElement;
  h.playback.currentTime = 7;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorElement, current);
  assert.equal(h.helper.state.ghostCursorPlaybackTime, 7);
  h.root.setAttribute('data-babel-review-action-id', 'task-two');
  h.playback.currentTime = 8;
  await h.tick();
  assert.equal(h.helper.state.ghostCursorElement, current, 'late Gold publication cannot retire native ownership');
  assert.equal(h.helper.state.ghostCursorPlaybackTime, 8);
});

test('active ghost and row subscriber reuse one index and preserve global history with a lane lock', async t => {
  const h = createHarness(t);
  h.helper.getEditorSnapshot = () => assert.fail('native playback must not request a transcript snapshot');
  await h.start();
  h.helper.bindRowTracking();
  await flush();
  let collections = 0;
  h.helper.getTranscriptRows = () => { collections++; return h.rows.filter(row => row.isConnected); };
  h.playback.currentTime = 7;
  await h.tick();
  assert.equal(collections, 0, 'neither subscriber rediscovers unchanged rows');
  assert.equal(h.helper.state.lastPlaybackRow, h.rows[0]);
  assert.equal(h.helper.toggleGhostCursorLane(), true);
  assert.equal(h.helper.state.currentRow, h.rows[1], 'Tab immediately publishes its rendered lane');
  collections = 0;
  h.playback.currentTime = 8;
  await h.tick();
  assert.equal(collections, 0);
  assert.equal(h.helper.state.currentRow, h.rows[1], 'manual native recording lane remains authoritative');
  assert.equal(h.helper.state.lastPlaybackRow, h.rows[0], 'global playback overlap preference is preserved');
  assert.equal(h.playbackCalls(), 0);
});

test('native recording metadata controls single-lane projections without snapshot refresh', async t => {
  const h = createHarness(t);
  h.recordingTracks = [{ id: 'stable-1', label: 'Only native lane' }];
  h.helper.getEditorSnapshot = () => assert.fail('recording metadata must come from the native playback sample');
  const readEditor = h.helper.getRowEditor;
  let offLaneReads = 0;
  h.helper.getRowEditor = row => { if (row === h.rows[1]) offLaneReads++; return readEditor(row); };
  await h.start();
  h.playback.currentTime = 8;
  await h.tick();
  assert.equal(offLaneReads, 0);
  assert.equal(h.helper.toggleGhostCursorLane(), false);
  h.recordingTracks = [
    { id: 'stable-1', label: 'Only native lane' }, { id: 'stable-2', label: 'New native lane' }
  ];
  await h.tick();
  assert.ok(offLaneReads > 0);
  assert.equal(h.helper.toggleGhostCursorLane(), true);
});
