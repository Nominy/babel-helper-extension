import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { importBundle } from './fixtures/bundle.mjs';
import { nativeEditorModuleId, nativeFactorySource } from './fixtures/native-factory-source.mjs';
import { nativeCapture } from './fixtures/native-render-capture.mjs';
import { Clock, Media, Pcm } from './fixtures/native-streaming.mjs';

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

const Wave = new Function('AudioBuffer', `
  const exports = {};
  (${nativeFactorySource(99407)})({}, exports, {
    d(target, definitions) { for (const [name, get] of Object.entries(definitions)) Object.defineProperty(target, name, { get }); }
  });
  return exports.Z;
`)({ prototype: {} });
const capture = nativeCapture(nativeEditorModuleId);
const [StoreDeclaration] = capture.nodes(node => ts.isClassDeclaration(node) &&
  ['playableDuration', 'trackFor', 'rebuildRequired', 'buildSnapshot'].every(name =>
    node.members.some(member => member.name?.getText(capture.ast) === name)));
const Store = capture.evaluate(StoreDeclaration, new Map(), { localStorage: pageWindow.localStorage, performance, setTimeout, clearTimeout });

const runtime = { name: 'self-test-runtime', setup(build) {
  build.onResolve({ filter: /^@nominy\/babel-babel-runtime$/ }, () => ({ path: 'runtime', namespace: 'self-test' }));
  build.onLoad({ filter: /.*/, namespace: 'self-test' }, () => ({ contents: `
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
        44, FRAMES, partial ? bytes.subarray(0, bytes.length / 2) : bytes, reader, new AbortController());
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

test('healthy current Babel: progressive results, every bridge check passes and the live task is untouched', async t => {
  const task = await liveTask(t, { partialDownload: true });
  const before = liveState(task);
  let delivered = false;
  const results = await selfTest({ reviewActionId: 'task-a', features: { audioEnhancement: false } }, result => {
    const download = result.checks.find(check => check.id === 'streaming-audio');
    if (!delivered && download.status === 'pending' && download.detail.startsWith('Downloading the task audio')) {
      delivered = true;
      task.deliver();
    }
  });
  assert.ok(delivered, 'The bridge waits on the native download and reports its progress');
  assert.ok(results[0].checks.every(check => check.status === 'pending' && check.title && check.impact));
  assert.ok(results.slice(0, -1).every(result => !result.done));
  const final = byId(results.at(-1));
  assert.equal(results.at(-1).done, true);
  assert.equal(results.at(-1).reviewActionId, 'task-a');
  for (const check of Object.values(final)) assert.equal(check.status, 'pass', `${check.id}: ${check.detail}`);
  assert.match(final['streaming-audio'].detail, /finished downloading/);
  await task.lanes[0].pumped;
  sameLiveState(before, liveState(task));
});

test('a broken streaming contract fails the affected checks with the native reason, never the live task', async t => {
  class ChangedMedia extends Media {}
  // A Babel release that drops the transport-reset notification Helper relies on.
  ChangedMedia.prototype.onTransportReset = undefined;
  const task = await liveTask(t, { MediaClass: ChangedMedia });
  assert.match(String(task.coverageError), /streaming transport is unsupported/, 'The live observer refuses the changed player');
  const before = liveState(task);
  const final = byId((await selfTest({ reviewActionId: 'task-a' })).at(-1));
  for (const id of ['native-editor', 'transcript', 'playback', 'helper-bridges']) assert.equal(final[id].status, 'pass', id);
  assert.equal(final['streaming-audio'].status, 'fail');
  assert.match(final['streaming-audio'].detail, /Helper cannot use Babel's streaming audio: .*transport or shared-clock ownership is unsupported/);
  assert.equal(final['listening-progress'].status, 'fail');
  assert.match(final['listening-progress'].detail, /stopped: Native listening streaming transport is unsupported for rec-a/);
  assert.equal(final['isolated-audio-switch'].status, 'fail');
  assert.match(final['isolated-audio-switch'].detail, /transport or shared-clock ownership is unsupported/);
  assert.equal(final['isolated-transport'].status, 'fail');
  assert.equal(final['isolated-listening'].status, 'fail');
  assert.match(final['isolated-listening'].detail, /stopped at Babel's player handoff: Native listening streaming transport is unsupported/);
  sameLiveState(before, liveState(task));
});

test('a player whose seek no longer reaches the shared clock fails the transport check with the observed positions', async t => {
  // A changed native player that ignores currentTime assignments.
  class SeeklessMedia extends Media {
    get currentTime() { return this.clock.currentTime; }
    set currentTime(_seconds) {}
  }
  const task = await liveTask(t, { MediaClass: SeeklessMedia });
  const before = liveState(task);
  const final = byId((await selfTest({ reviewActionId: 'task-a' })).at(-1));
  assert.equal(final['isolated-transport'].status, 'fail');
  assert.match(final['isolated-transport'].detail, /Seeking did not move both speakers to 1 s \(they are at 0\.000 s and 0\.000 s\)/);
  assert.equal(final['isolated-audio-switch'].status, 'pass', final['isolated-audio-switch'].detail);
  assert.equal(final['streaming-audio'].status, 'pass', final['streaming-audio'].detail);
  sameLiveState(before, liveState(task));
});

test('standard players, missing hooks and absent connections are skipped or explained', async t => {
  await liveTask(t, { streaming: false, coverage: false, hooks: { state: 'unsupported', reason: 'Native renderer scroll method changed' } });
  const final = byId((await selfTest({ reviewActionId: 'task-a', features: { audioEnhancement: true } })).at(-1));
  assert.equal(final['native-editor'].status, 'fail');
  assert.match(final['native-editor'].detail, /wave scroll \(Native renderer scroll method changed\)/);
  assert.equal(final['helper-bridges'].status, 'fail');
  assert.match(final['helper-bridges'].detail, /audio enhancement/);
  assert.equal(final.playback.status, 'pass');
  assert.equal(final['streaming-audio'].status, 'skip');
  assert.equal(final['listening-progress'].status, 'skip');
  for (const id of ['isolated-audio-switch', 'isolated-transport', 'isolated-listening']) assert.equal(final[id].status, 'skip', id);
});

test('cancel stops a waiting run and releases its native subscriptions', async t => {
  const task = await liveTask(t);
  task.session = { reviewActionId: 'task-b', readOnly: false };
  const subscriptions = task.commits.size;
  const run = selfTest({ reviewActionId: 'task-a' });
  assert.equal(byId(run.results.at(-1))['native-editor'].detail, 'Waiting for Babel\'s editor to load…');
  assert.ok(task.commits.size > subscriptions, 'The run waits on native editor commits');
  pageWindow.dispatchEvent(new CustomEvent('babel-helper:self-test-cancel', { detail: JSON.stringify({ requestId: run.requestId }) }));
  assert.equal(task.commits.size, subscriptions);
  const count = run.results.length;
  task.session = { reviewActionId: 'task-a', readOnly: false };
  for (const listener of [...task.commits]) listener();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.results.length, count, 'A cancelled run publishes nothing further');
});
