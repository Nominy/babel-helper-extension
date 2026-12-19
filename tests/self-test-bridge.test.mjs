import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import { importBundle } from './fixtures/bundle.mjs';
import { nativeFactoryOptions, nativeEditorModuleId, nativeFactorySource, nativePcmStream, nativeWaveModuleId } from './fixtures/native-factory-source.mjs';
import { nativeCapture } from './fixtures/native-render-capture.mjs';

const { Clock, Media, Pcm } = nativeFactoryOptions.skip ? {} : await import('./fixtures/native-streaming.mjs');

// Minimal detached DOM for the captured WaveSurfer: no layout, so nothing renders.
class Node extends EventTarget {}
class HTMLElement extends Node {
  constructor(tagName) {
    super();
    Object.assign(this, { tagName, style: {}, children: [], parts: new Map(), clientWidth: 0, clientHeight: 0, scrollLeft: 0, scrollWidth: 0,
      classList: { toggle() {}, add() {}, remove() {} } });
  }
  attachShadow() { return new HTMLElement('#shadow-root'); }
  set innerHTML(_value) { this.parts.clear(); }
  querySelector(selector) {
    if (!this.parts.has(selector)) this.parts.set(selector, new HTMLElement(selector));
    return this.parts.get(selector);
  }
  appendChild(child) { this.children.push(child); return child; }
  cloneNode() { return new HTMLElement(this.tagName); }
  remove() {}
  removeAttribute() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
}
// The initial HTML decoder Babel's waveform starts with, before the streaming handoff.
class HTMLAudioElement extends HTMLElement {
  constructor() {
    super('audio');
    Object.assign(this, { _time: 0, _rate: 1, _volume: 1, _muted: false, _src: '', currentSrc: '', paused: true, readyState: 0, seeking: false, ended: false });
  }
  get currentTime() { return this._time; } set currentTime(value) { this._time = value; }
  get playbackRate() { return this._rate; } set playbackRate(value) { this._rate = value; }
  get volume() { return this._volume; } set volume(value) { this._volume = value; }
  get muted() { return this._muted; } set muted(value) { this._muted = value; }
  get src() { return this._src; } set src(value) { this._src = value; }
  play() { return Promise.resolve(); }
  pause() {}
  load() {}
  canPlayType() { return ''; }
}
const pageDocument = Object.assign(new EventTarget(), { hidden: false, documentElement: new HTMLElement('html'),
  createElement: tagName => tagName === 'audio' ? new HTMLAudioElement() : new HTMLElement(tagName) });
const pageStorage = new Map(), pageStorageWrites = [];
const pageWindow = Object.assign(new EventTarget(), { devicePixelRatio: 1, AbortController, setTimeout, clearTimeout, performance,
  localStorage: { getItem: key => pageStorage.get(key) ?? null, setItem(key, value) { pageStorageWrites.push(key); pageStorage.set(key, value); },
    removeItem(key) { pageStorageWrites.push(key); pageStorage.delete(key); }, key: index => [...pageStorage.keys()][index] ?? null,
    get length() { return pageStorage.size; } } });
Object.assign(globalThis, { window: pageWindow, document: pageDocument, Node, HTMLElement,
  requestAnimationFrame: () => 0, cancelAnimationFrame() {} });

const Wave = nativeFactoryOptions.skip ? undefined : new Function('AudioBuffer', `
  const exports = {};
  (${nativeFactorySource(nativeWaveModuleId)})({}, exports, {
    d(target, definitions) { for (const [name, get] of Object.entries(definitions)) Object.defineProperty(target, name, { get }); }
  });
  return exports.A;
`)({ prototype: {} });
const capture = nativeFactoryOptions.skip ? undefined : nativeCapture(nativeEditorModuleId);
const [StoreDeclaration] = nativeFactoryOptions.skip ? [] : capture.nodes(node => ts.isClassDeclaration(node) &&
  ['playableDuration', 'trackFor', 'rebuildRequired', 'buildSnapshot'].every(name =>
    node.members.some(member => member.name?.getText(capture.ast) === name)));
const Store = nativeFactoryOptions.skip ? undefined : capture.evaluate(StoreDeclaration, new Map(), { localStorage: pageWindow.localStorage, performance, setTimeout, clearTimeout });

// The real runtime, with the readers the runner and audio probes use pointed at the live task.
const realRuntime = fileURLToPath(new URL('../node_modules/@nominy/babel-babel-runtime/src/index.mjs', import.meta.url));
const runtime = { name: 'self-test-runtime', setup(build) {
  build.onResolve({ filter: /^@nominy\/babel-babel-runtime$/ }, () => ({ path: 'runtime', namespace: 'self-test' }));
  build.onLoad({ filter: /.*/, namespace: 'self-test' }, () => ({ resolveDir: process.cwd(), contents: `
    export * from ${JSON.stringify(realRuntime)};
    const task = () => globalThis.selfTestTask;
    export const findBabelEditorFiber = () => task()?.editor ?? null;
    export const readBabelSessionState = () => task()?.session ?? null;
    export const readBabelTranscriptBindings = () => task()?.transcript ?? null;
    export const readBabelPlaybackBindings = () => task()?.playback ?? null;
    export const subscribeBabelEditorCommits = listener => {
      const commits = task().commits;
      commits.add(listener);
      return () => commits.delete(listener);
    };
  ` }));
} };
const bundle = entry => importBundle({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser',
  write: false, logLevel: 'silent', plugins: [runtime] }, { key: `${runtime.name}:${entry}` });
const { installNativeCoveragePerformance } = await bundle('src/content/native-coverage-performance.ts');
await bundle('src/content/self-test-bridge.ts');

const SAMPLE_RATE = 32000, FRAMES = 96000;
const RENDER_LEASE = Symbol.for('babel-helper/native-render-performance');

/** A live task: two handed-off waveform players on one native clock, a loaded native listening store. */
async function liveTask(t, { streaming = true, MediaClass = Media, partialDownload = false, coverage = true, hooks = { state: 'installed' } } = {}) {
  const context = { sampleRate: SAMPLE_RATE, currentTime: 0, baseLatency: 0, state: 'running', destination: {}, scheduled: [],
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
    createStereoPanner: () => ({ pan: { value: 0 }, connect() {}, disconnect() {} }),
    createBuffer() { throw new Error('live audio must not be scheduled'); },
    createBufferSource() { throw new Error('live audio must not be scheduled'); },
    decodeAudioData() { throw new Error('live audio must not be decoded'); } };
  const clock = new Clock(context);
  const lanes = [];
  let deliver = null;
  for (const [index, id] of ['rec-a', 'rec-b'].entries()) {
    const wave = new Wave({ container: pageDocument.createElement('div') });
    await null; // WaveSurfer's constructor-queued init runs on its empty decoder before any handoff.
    const lane = { id, wave };
    if (streaming) {
      const bytes = new Uint8Array(new Float32Array(FRAMES).fill((index + 1) / 8).buffer);
      const partial = partialDownload && index === 0;
      const remainder = Promise.withResolvers();
      if (partial) deliver = () => remainder.resolve({ done: false, value: bytes.subarray(bytes.length / 2) });
      const reader = { read: () => remainder.promise, cancel() {} };
      lane.pcm = new Pcm(`https://audio.example/${id}.wav`, { sampleRate: SAMPLE_RATE, channels: 1, bytesPerFrame: 4, encoding: 'float32' },
        44, FRAMES, partial ? bytes.subarray(0, bytes.length / 2) : bytes, reader, ...nativePcmStream());
      lane.pumped = lane.pcm.pump();
      if (!partial) await lane.pumped;
      lane.media = new MediaClass(clock, lane.pcm);
      lane.media.joinClock();
      wave.setMediaElement(lane.media);
      await wave.load(lane.media.src, [new Float32Array(64)], FRAMES / SAMPLE_RATE);
    } else {
      await wave.load('', [new Float32Array(64)], 3);
    }
    lanes.push(lane);
  }
  const store = new Store();
  store.load('task-a');
  store.setDuration(3);
  store.setSpeakerSegments({ 'rec-a': [{ start: 0, end: 3 }], 'rec-b': [{ start: 0, end: 3 }] });
  for (const { id } of lanes) store.setTrackDuration(id, 3);
  const editor = { memoizedProps: { reviewActionId: 'task-a' }, memoizedState: { memoizedState: store, next: null },
    child: coverage ? { memoizedProps: { coverage: store, onJumpToNextGap() {} } } : null };
  const task = {
    editor, store, clock, context, lanes, commits: new Set(), deliver,
    session: { reviewActionId: 'task-a', readOnly: false },
    transcript: { reviewActionId: 'task-a', readOnly: false, annotations: [{ id: 'turn-1' }], controller: {}, history: {} },
    playback: { reviewActionId: 'task-a', waves: lanes.map(lane => lane.wave),
      waveTracks: lanes.map(lane => ({ trackId: lane.id, wave: lane.wave })),
      recordingTracks: [{ id: 'rec-a', label: 'Speaker 1' }, { id: 'rec-b', label: 'Speaker 2' }],
      isCurrent: () => true, seekToTime() {}, togglePlayPause() {}, setSpeed() {} }
  };
  globalThis.selfTestTask = task;
  pageWindow[RENDER_LEASE] = Object.assign(() => {}, { status: () => ({ [`${nativeEditorModuleId}:editor-imports`]: { state: 'installed' },
    [`${nativeEditorModuleId}:wave-scroll`]: hooks }) });
  pageWindow.__babelHelperPlaybackBridge = {};
  pageWindow.__babelHelperRecoveredEditorBridge = {};
  try { task.releaseCoverage = installNativeCoveragePerformance(); }
  catch (error) { task.coverageError = error; }
  t.after(() => {
    task.releaseCoverage?.();
    delete pageWindow[Symbol.for('babel-helper/native-coverage')];
    delete pageWindow.__babelHelperAudioEnhancementBridge;
    globalThis.selfTestTask = null;
  });
  return task;
}

function liveState(task) {
  const own = value => Reflect.ownKeys(value).map(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return [key, 'value' in descriptor ? descriptor.value : descriptor.get];
  });
  return {
    // Download bookkeeping (pending bytes) legitimately advances while the check waits.
    objects: [task.store, task.clock, ...task.lanes.flatMap(lane => [lane.wave, lane.media].filter(Boolean))].map(own)
      .concat(task.lanes.filter(lane => lane.pcm).map(lane => own(lane.pcm).filter(([key]) => key !== 'pending'))),
    channels: task.lanes.map(lane => lane.pcm?.channels),
    clock: [task.clock.paused, task.clock.position, task.clock.playbackRate, task.clock.members.size],
    snapshot: task.store.getSnapshot(),
    heard: [...task.store.tracks.values()].map(track => track.heard.size),
    storage: pageStorageWrites.length
  };
}
function sameLiveState(before, after) {
  assert.equal(after.objects.length, before.objects.length);
  before.objects.forEach((entries, index) => {
    assert.deepEqual(after.objects[index].map(([key]) => key), entries.map(([key]) => key), 'No live object gained or lost a property');
    entries.forEach(([key, value], position) => {
      if (typeof value === 'function' || (value && typeof value === 'object')) {
        assert.equal(after.objects[index][position][1], value, `Live ${String(key)} keeps its identity`);
      }
    });
  });
  assert.deepEqual(after.channels, before.channels);
  assert.deepEqual(after.clock, before.clock);
  assert.equal(after.snapshot, before.snapshot);
  assert.deepEqual(after.heard, before.heard);
  assert.equal(after.storage, before.storage, 'The page\'s listening storage is never written');
}

let nextRequest = 0;
function selfTest(request, onResult = () => {}) {
  const requestId = `request-${++nextRequest}`;
  const results = [];
  const { promise, resolve } = Promise.withResolvers();
  const listener = event => {
    const result = JSON.parse(event.detail);
    if (result.requestId !== requestId) return;
    results.push(result);
    onResult(result);
    if (result.done) { pageWindow.removeEventListener('babel-helper:self-test-result', listener); resolve(results); }
  };
  pageWindow.addEventListener('babel-helper:self-test-result', listener);
  pageWindow.dispatchEvent(new CustomEvent('babel-helper:self-test-request', { detail: JSON.stringify({ requestId, ...request }) }));
  return Object.assign(promise, { requestId, results });
}
const byId = result => Object.fromEntries(result.checks.map(check => [check.id, check]));

const AUDIO_CHECKS = ['streaming-audio', 'listening-progress', 'isolated-audio-switch', 'isolated-transport', 'isolated-listening']
  .map(id => ({ id, group: id === 'streaming-audio' || id === 'isolated-audio-switch' ? 'Denoise audio' : 'Helper' }));

test('healthy current Babel: every requested check is listed up front, results stream in, and the live task is untouched', nativeFactoryOptions, async t => {
  const task = await liveTask(t, { partialDownload: true });
  const before = liveState(task);
  let delivered = false;
  const results = await selfTest({ reviewActionId: 'task-a', mode: 'native', route: 'task', checks: AUDIO_CHECKS }, result => {
    const download = result.checks.find(check => check.id === 'streaming-audio');
    if (!delivered && download.status === 'pending' && /\d+%/.test(download.detail)) {
      delivered = true;
      task.deliver();
    }
  });
  assert.ok(delivered, 'The check waits on the native download and reports its progress');
  assert.deepEqual(results[0].checks.map(({ id, group }) => ({ id, group })), AUDIO_CHECKS, 'every requested check is seeded, with its feature');
  assert.ok(results[0].checks.every(check => check.status === 'pending' && check.title && check.impact));
  assert.ok(results.slice(0, -1).every(result => !result.done));
  const final = byId(results.at(-1));
  assert.equal(results.at(-1).done, true);
  assert.equal(results.at(-1).reviewActionId, 'task-a');
  for (const check of Object.values(final)) assert.equal(check.status, 'pass', `${check.id}: ${check.detail} ${check.debug ?? ''}`);
  await task.lanes[0].pumped;
  sameLiveState(before, liveState(task));
});

test('unknown check ids are dropped and the run ends at once instead of waiting', nativeFactoryOptions, async t => {
  await liveTask(t);
  const results = await selfTest({ reviewActionId: 'task-a', checks: [{ id: 'not-a-check', group: 'Helper' }] });
  assert.equal(results.at(-1).done, true);
  assert.deepEqual(results.at(-1).checks, [], 'unknown ids are dropped, not run');
});

test('cancel stops a waiting run and releases its native subscriptions', nativeFactoryOptions, async t => {
  const task = await liveTask(t);
  task.session = { reviewActionId: 'task-b', readOnly: false };
  const subscriptions = task.commits.size;
  const run = selfTest({ reviewActionId: 'task-a', checks: [{ id: 'native-editor', group: 'Helper' }] });
  assert.equal(byId(run.results.at(-1))['native-editor'].status, 'pending');
  assert.ok(task.commits.size > subscriptions, 'The run waits on native editor commits');
  pageWindow.dispatchEvent(new CustomEvent('babel-helper:self-test-cancel', { detail: JSON.stringify({ requestId: run.requestId }) }));
  assert.equal(task.commits.size, subscriptions);
  const count = run.results.length;
  task.session = { reviewActionId: 'task-a', readOnly: false };
  for (const listener of [...task.commits]) listener();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.results.length, count, 'A cancelled run publishes nothing further');
});
