import test from 'node:test';
import { setMaxListeners } from 'node:events';
import assert from 'node:assert/strict';
import ts from 'typescript';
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
// Each task installs the live listening observer's document listeners until its test ends.
setMaxListeners(50, pageDocument);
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

const runtime = { name: 'compat-audio-runtime', setup(build) {
  build.onResolve({ filter: /^@nominy\/babel-babel-runtime$/ }, () => ({ path: 'runtime', namespace: 'compat-audio' }));
  build.onLoad({ filter: /.*/, namespace: 'compat-audio' }, () => ({ contents: `
    const task = () => globalThis.compatAudioTask;
    export const AUDIO_ENHANCEMENT_STATE_EVENT = 'babel-helper:audio-enhancement-state';
    export const readAudioEnhancementState = () => null;
    export const findBabelEditorFiber = () => task()?.editor ?? null;
    export const readBabelPlaybackBindings = () => task()?.playback ?? null;
    export const readBabelTrackBindings = () => task()?.tracks ?? null;
    // Imported by the denoising and waveform-tool probes in the same table; tested in their own files.
    export const parseBabelRoute = () => ({ reviewActionId: task()?.session.reviewActionId ?? '' });
    export const readBabelEditorState = () => null;
    export const readBabelSessionState = () => task()?.session ?? null;
    export const readBabelAnnotationBindings = () => null;
    export const readBabelTranscriptBindings = () => null;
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
const { AUDIO_COMPAT_PROBES: probes } = await bundle('src/content/compat/audio-probes.ts');

const SAMPLE_RATE = 32000, FRAMES = 96000;
const RENDER_LEASE = Symbol.for('babel-helper/native-render-performance');
const WAVE_BOUNDARIES = ['wave-pause-clock', 'wave-scroll', 'wave-regions-viewport', 'wave-regions-events', 'wave-active-query'];

function renderLease(boundaries) {
  return Object.assign(() => {}, { status: () => Object.fromEntries([
    [`${nativeEditorModuleId}:editor-imports`, { state: 'installed' }],
    ...Object.entries(boundaries).map(([boundary, status]) => [`${nativeEditorModuleId}:${boundary}`, status])
  ]) });
}
const installed = names => Object.fromEntries(names.map(name => [name, { state: 'installed' }]));

/** Babel's track lanes and its transcript speaker filter: "all", then the lanes from `tracks.map(...)` as a nested array. */
function trackBindings({ ids = ['rec-a', 'rec-b'], labels = ids.map((_, index) => `Speaker ${index + 1}`), options = ['all', ...ids],
  toggles = true } = {}) {
  const setFilter = () => { throw new Error('the live filter must not change'); };
  const toggle = () => { throw new Error('live lanes must not change'); };
  const [first, ...rest] = options.map(value => ({ props: { value, children: value } }));
  const filter = { memoizedProps: { value: 'all', onValueChange: setFilter,
    children: [{ props: { children: { props: { placeholder: 'Select track' } } } }, { props: { children: [first, rest] } }] } };
  const bindings = { reviewActionId: 'task-a', isCurrent: () => true, filterValue: 'all', setFilter,
    tracks: ids.map((id, index) => ({ id, label: labels[index], collapsed: false, muted: false,
      verticalZoom: 1, adjustVerticalZoom: toggle, ...(toggles ? { toggleCollapsed: toggle, toggleMuted: toggle } : {}) })) };
  return { bindings, filter };
}

/** A live task: handed-off waveform players (two by default) on one native clock, a loaded native listening store. */
async function liveTask(t, { streaming = true, MediaClass = Media, PcmClass = Pcm, partialDownload = false, coverage = true,
  hooks = installed(WAVE_BOUNDARIES), speedValue = 1, ids = ['rec-a', 'rec-b'], tracks = trackBindings({ ids }) } = {}) {
  const context = { sampleRate: SAMPLE_RATE, currentTime: 0, baseLatency: 0, state: 'running', destination: {}, scheduled: [],
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
    createStereoPanner: () => ({ pan: { value: 0 }, connect() {}, disconnect() {} }),
    createBuffer() { throw new Error('live audio must not be scheduled'); },
    createBufferSource() { throw new Error('live audio must not be scheduled'); },
    decodeAudioData() { throw new Error('live audio must not be decoded'); } };
  const clock = new Clock(context);
  const lanes = [];
  let deliver = null;
  for (const [index, id] of ids.entries()) {
    const wave = new Wave({ container: pageDocument.createElement('div') });
    await null; // WaveSurfer's constructor-queued init runs on its empty decoder before any handoff.
    const lane = { id, wave };
    if (streaming) {
      const bytes = new Uint8Array(new Float32Array(FRAMES).fill((index + 1) / 8).buffer);
      const partial = partialDownload && index === 0;
      const remainder = Promise.withResolvers();
      if (partial) deliver = () => remainder.resolve({ done: false, value: bytes.subarray(bytes.length / 2) });
      const reader = { read: () => remainder.promise, cancel() {} };
      lane.pcm = new PcmClass(`https://audio.example/${id}.wav`, { sampleRate: SAMPLE_RATE, channels: 1, bytesPerFrame: 4, encoding: 'float32' },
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
  store.setSpeakerSegments(Object.fromEntries(ids.map(id => [id, [{ start: 0, end: 3 }]])));
  for (const { id } of lanes) store.setTrackDuration(id, 3);
  const coverageFiber = coverage ? { memoizedProps: { coverage: store, onJumpToNextGap() {} } } : null;
  const children = [coverageFiber, tracks?.filter].filter(Boolean);
  children.reduce((previous, fiber) => (previous.sibling = fiber));
  const editor = { memoizedProps: { reviewActionId: 'task-a' }, memoizedState: { memoizedState: store, next: null }, child: children[0] ?? null };
  const task = {
    editor, store, clock, context, lanes, commits: new Set(), deliver,
    session: { reviewActionId: 'task-a', readOnly: false },
    tracks: tracks?.bindings ?? null,
    playback: { reviewActionId: 'task-a', waves: lanes.map(lane => lane.wave),
      waveTracks: lanes.map(lane => ({ trackId: lane.id, wave: lane.wave })),
      recordingTracks: ids.map((id, index) => ({ id, label: `Speaker ${index + 1}` })),
      isCurrent: () => true, seekToTime() {}, togglePlayPause() {}, setSpeed() {}, speedValue }
  };
  globalThis.compatAudioTask = task;
  pageWindow[RENDER_LEASE] = renderLease(hooks);
  try { task.releaseCoverage = installNativeCoveragePerformance(); }
  catch (error) { task.coverageError = error; }
  t.after(() => {
    task.releaseCoverage?.();
    delete pageWindow[Symbol.for('babel-helper/native-coverage')];
    delete pageWindow[RENDER_LEASE];
    globalThis.compatAudioTask = null;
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
    listeners: task.lanes.map(lane => Object.entries(lane.wave.listeners).map(([name, set]) => [name, set.size])),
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
  assert.deepEqual(after.listeners.map(lane => lane.filter(([, size]) => size)), before.listeners.map(lane => lane.filter(([, size]) => size)),
    'Every live player subscription is released');
  assert.deepEqual(after.channels, before.channels);
  assert.deepEqual(after.clock, before.clock);
  assert.equal(after.snapshot, before.snapshot);
  assert.deepEqual(after.heard, before.heard);
  assert.equal(after.storage, before.storage, 'The page\'s listening storage is never written');
}

/** The runner's probe context: editor commits wake every wait; deadlines are capped to keep timeouts fast. */
function probeContext(task, { waves = task.lanes.filter(lane => lane.media).map(lane => lane.wave), deadline = 2000 } = {}) {
  const context = {
    reviewActionId: 'task-a', readOnly: false, mode: 'native', route: 'task',
    documentRef: pageDocument, windowRef: pageWindow, session: task.session, playback: task.playback, waves,
    cancelled: false, progressed: [],
    waitFor(evaluate, deadlineMs, onTimeout, attach) {
      const { promise, resolve, reject } = Promise.withResolvers();
      let settled = false;
      const releases = [];
      const finish = action => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        task.commits.delete(wake);
        for (const release of releases) release();
        action();
      };
      const wake = () => {
        if (settled) return;
        let value;
        try { value = evaluate(); } catch (error) { finish(() => reject(error)); return; }
        if (value !== undefined) finish(() => resolve(value));
      };
      const timer = setTimeout(() => finish(() => { try { resolve(onTimeout()); } catch (error) { reject(error); } }), Math.min(deadlineMs, deadline));
      task.commits.add(wake);
      try { releases.push(...(attach?.(wake) ?? [])); } catch (error) { finish(() => reject(error)); return promise; }
      wake();
      return promise;
    },
    progress(detail) { context.progressed.push(detail); }
  };
  return context;
}
const probe = (id, context) => Promise.resolve(probes[id](context));

test('healthy current Babel: every audio probe passes together, waits for the download and leaves the live task untouched', nativeFactoryOptions, async t => {
  const log = [];
  class LoggedPcm extends Pcm {
    constructor(url, ...rest) { super(url, ...rest); log.push(['create', url.split('/').slice(0, -1).join('/')]); }
  }
  class LoggedMedia extends Media {
    release() { log.push(['release', this.pcm.url.split('/').slice(0, -1).join('/')]); return super.release(); }
  }
  const task = await liveTask(t, { partialDownload: true, PcmClass: LoggedPcm, MediaClass: LoggedMedia });
  const before = liveState(task);
  const context = probeContext(task);
  const download = probe('streaming-audio', Object.assign(probeContext(task), {
    progress(detail) { if (/\d+%/.test(detail) && task.deliver) { task.deliver(); task.deliver = null; } }
  }));
  // Waveform-tool and denoising probes have their own harnesses (compat-waveform/enhancement-probes.test.mjs).
  const ids = ['playback', 'waveform-hooks', 'playback-speed', 'speaker-tracks', 'listening-progress',
    'isolated-audio-switch', 'isolated-transport', 'isolated-listening'];
  const outcomes = Object.fromEntries(await Promise.all([
    download.then(outcome => ['streaming-audio', outcome]),
    ...ids.map(async id => [id, await probe(id, context)])
  ]));
  assert.equal(task.deliver, null, 'The download check waits on the native download and reports its progress');
  for (const [id, outcome] of Object.entries(outcomes)) assert.equal(outcome.status, 'pass', `${id}: ${outcome.detail} ${outcome.debug ?? ''}`);
  assert.equal(outcomes.playback.detail, '2 audio tracks ready.');
  // Private scenarios never overlap: each releases its players before the next creates any.
  const scenarios = log.filter(([, url]) => url.startsWith('babel-helper-self-test:'));
  assert.equal(scenarios.filter(([event]) => event === 'create').length, 5, 'Switch, transport and listening built their private players');
  const live = new Set();
  for (const [event, scenario] of scenarios) {
    if (event === 'create') {
      assert.ok([...live].every(open => open === scenario), `${scenario} started while ${[...live]} was running`);
      live.add(scenario);
    } else live.delete(scenario);
  }
  assert.equal(live.size, 0, 'Every private player was released');
  await task.lanes[0].pumped;
  sameLiveState(before, liveState(task));
});

test('a broken streaming contract fails the streaming checks with the native reason, never the live task', nativeFactoryOptions, async t => {
  class ChangedMedia extends Media {}
  // A Babel release that drops the transport-reset notification Helper relies on.
  ChangedMedia.prototype.onTransportReset = undefined;
  const task = await liveTask(t, { MediaClass: ChangedMedia });
  assert.match(String(task.coverageError), /streaming transport is unsupported/, 'The live observer refuses the changed player');
  const before = liveState(task);
  const context = probeContext(task);
  const outcome = async id => probe(id, context);
  assert.equal((await outcome('playback')).status, 'pass');
  const streaming = await outcome('streaming-audio');
  assert.equal(streaming.status, 'fail');
  assert.match(streaming.debug, /transport or shared-clock ownership is unsupported/);
  const listening = await outcome('listening-progress');
  assert.equal(listening.status, 'fail');
  assert.match(listening.debug, /Native listening streaming transport is unsupported for rec-a/);
  const isolated = await Promise.all(['isolated-audio-switch', 'isolated-transport', 'isolated-listening'].map(outcome));
  assert.deepEqual(isolated.map(result => result.status), ['fail', 'fail', 'fail']);
  assert.match(isolated[0].debug, /transport or shared-clock ownership is unsupported/);
  assert.match(isolated[2].debug, /Native listening streaming transport is unsupported/);
  sameLiveState(before, liveState(task));
});

test('a player whose seek no longer reaches the shared clock fails speaker sync with the observed positions', nativeFactoryOptions, async t => {
  // A changed native player that ignores currentTime assignments.
  class SeeklessMedia extends Media {
    get currentTime() { return this.clock.currentTime; }
    set currentTime(_seconds) {}
  }
  const task = await liveTask(t, { MediaClass: SeeklessMedia });
  const before = liveState(task);
  const context = probeContext(task);
  const transport = await probe('isolated-transport', context);
  assert.equal(transport.status, 'fail');
  assert.match(transport.debug, /Seeking did not move every speaker to 1 s \(they are at 0\.000 s, 0\.000 s\)/);
  assert.equal((await probe('isolated-audio-switch', context)).status, 'pass');
  assert.equal((await probe('streaming-audio', context)).status, 'pass');
  sameLiveState(before, liveState(task));
});

test('standard players and views without a listening requirement skip the streaming and listening checks', nativeFactoryOptions, async t => {
  const task = await liveTask(t, { streaming: false, coverage: false });
  const context = probeContext(task, { waves: [] });
  assert.equal((await probe('playback', context)).status, 'pass');
  for (const id of ['streaming-audio', 'listening-progress', 'isolated-audio-switch', 'isolated-transport', 'isolated-listening']) {
    assert.equal((await probe(id, context)).status, 'skip', id);
  }
});

test('playback fails when Babel’s players no longer own their event subscriptions, and releases what it attached', nativeFactoryOptions, async t => {
  const task = await liveTask(t);
  const wave = task.lanes[1].wave;
  // A WaveSurfer release whose `finish` subscription returns no disposer.
  wave.on = function(name, callback, options) {
    const off = Wave.prototype.on.call(this, name, callback, options);
    return name === 'finish' ? undefined : off;
  };
  const before = liveState(task);
  const outcome = await probe('playback', probeContext(task));
  assert.equal(outcome.status, 'fail');
  assert.equal(outcome.detail, 'Helper couldn’t follow playback.');
  assert.match(outcome.debug, /WaveSurfer finish did not return an unsubscribe function/);
  sameLiveState(before, liveState(task));
});

test('playback names missing transport controls and media without rate notifications', nativeFactoryOptions, async t => {
  const task = await liveTask(t);
  task.playback.setSpeed = null;
  assert.equal((await probe('playback', probeContext(task))).detail, 'Helper can’t use speed.');
  task.playback.setSpeed = () => {};
  const media = task.lanes[0].media;
  media.addEventListener = undefined;
  t.after(() => { delete media.addEventListener; });
  const outcome = await probe('playback', probeContext(task));
  assert.equal(outcome.status, 'fail');
  assert.match(outcome.debug, /media ratechange subscription is unavailable/);
});

test('waveform hooks require every adapter Babel’s tracks trigger, including the timeline when tracks have one', nativeFactoryOptions, async () => {
  class Timeline { initTimeline() {} updateVisibleNotches() {} defaultTimeInterval() {} }
  const context = hooks => {
    if (hooks) pageWindow[RENDER_LEASE] = renderLease(hooks);
    else delete pageWindow[RENDER_LEASE];
    return { windowRef: pageWindow, playback: { waves: [{ getActivePlugins: () => [new Timeline()] }] } };
  };
  const all = [...WAVE_BOUNDARIES, 'wave-timeline'];
  assert.equal(probes['waveform-hooks'](context(installed(all))).status, 'pass');
  const missing = probes['waveform-hooks'](context(installed(WAVE_BOUNDARIES)));
  assert.equal(missing.detail, 'Helper didn’t recognize Babel’s waveform.');
  assert.equal(missing.debug, 'Not installed: wave-timeline');
  const broken = probes['waveform-hooks'](context({ ...installed(all), 'wave-scroll': { state: 'unsupported', reason: 'Native renderer scroll method changed' } }));
  assert.equal(broken.status, 'fail');
  assert.equal(broken.debug, 'wave-scroll (Native renderer scroll method changed)');
  assert.equal(probes['waveform-hooks'](context(null)).status, 'fail');
  delete pageWindow[RENDER_LEASE];
});

test('playback speed needs Babel’s committed speed to match its players', nativeFactoryOptions, async t => {
  const task = await liveTask(t);
  assert.equal((await probe('playback-speed', probeContext(task))).status, 'pass');
  task.playback.speedValue = null;
  const unread = await probe('playback-speed', probeContext(task, { deadline: 20 }));
  assert.equal(unread.detail, 'Helper can’t read Babel’s playback speed.');
  task.playback.speedValue = 1.5;
  const mismatch = await probe('playback-speed', probeContext(task, { deadline: 20 }));
  assert.equal(mismatch.detail, 'Babel’s speed setting doesn’t match its players.');
  assert.equal(mismatch.debug, 'speedValue 1.5; rates 1, 1');
});

test('speaker lanes need lane toggles and a speaker filter that lists each lane, and skip tasks without speaker lanes', nativeFactoryOptions, async t => {
  const outcome = async options => {
    const task = await liveTask(t, { tracks: options && trackBindings(options) });
    return probe('speaker-tracks', probeContext(task));
  };
  assert.equal((await outcome({})).status, 'pass');
  const unlisted = await outcome({ options: ['all', 'Speaker 1', 'Speaker 2'] });
  assert.equal(unlisted.detail, 'Helper can’t filter the transcript by speaker.');
  assert.match(unlisted.debug, /Speaker 1, Speaker 2/);
  assert.equal((await outcome({ toggles: false })).detail, 'Helper can’t show, hide or mute speaker lanes.');
  assert.equal((await outcome({ labels: ['Recording 1', 'Recording 2'] })).status, 'skip');
  assert.equal((await outcome(null)).detail, 'Helper couldn’t find Babel’s speaker lanes.');
});

test('a three-speaker task passes speaker sync on one shared clock and needs every speaker in the filter', nativeFactoryOptions, async t => {
  const ids = ['rec-a', 'rec-b', 'rec-c'];
  const task = await liveTask(t, { ids });
  const before = liveState(task);
  const context = probeContext(task);
  const transport = await probe('isolated-transport', context);
  assert.equal(transport.status, 'pass', `${transport.detail} ${transport.debug ?? ''}`);
  assert.equal((await probe('speaker-tracks', context)).detail, '3 speaker lanes ready.');
  sameLiveState(before, liveState(task));
  const partial = await liveTask(t, { ids, tracks: trackBindings({ ids, options: ['all', 'rec-a', 'rec-b'] }) });
  const unlisted = await probe('speaker-tracks', probeContext(partial));
  assert.equal(unlisted.detail, 'Helper can’t filter the transcript by speaker.');
  assert.match(unlisted.debug, /^Filter has no option for Speaker 3:/);
});

test('a cancelled run abandons its queued private scenarios', nativeFactoryOptions, async t => {
  const task = await liveTask(t);
  const context = probeContext(task);
  const first = probe('isolated-transport', context);
  const second = probe('isolated-audio-switch', context);
  context.cancelled = true;
  await assert.rejects(first, error => error.constructor.name === 'SelfTestCancelled');
  await assert.rejects(second, error => error.constructor.name === 'SelfTestCancelled');
  assert.equal(task.clock.members.size, 2, 'Only the private players were released');
});
