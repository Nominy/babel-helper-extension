import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { importBundle } from './fixtures/bundle.mjs';
import { nativeEditorModuleId, nativeFactorySource, nativeFactoryExports, nativeWaveModuleId } from './fixtures/native-factory-source.mjs';
import { nativeCapture } from './fixtures/native-render-capture.mjs';

const nativeFixturePlugin = { name: 'native-fixture', setup(build) {
  build.onResolve({ filter: /^@nominy\/babel-babel-runtime$/ }, () => ({ path: 'runtime', namespace: 'fixture' }));
  build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
    export const AUDIO_ENHANCEMENT_STATE_EVENT = 'babel-audio-enhancement-state';
    export const readAudioEnhancementState = () => globalThis.nativePlaybackFixture.source || null;
    export const readBabelPlaybackBindings = () => globalThis.nativePlaybackFixture.read();
    export const subscribeBabelEditorCommits = listener => globalThis.nativePlaybackFixture.subscribe(listener);
  ` }));
  build.onResolve({ filter: /features\/speaker-workflow$/ }, () => ({ path: 'speaker', namespace: 'speaker-fixture' }));
  build.onLoad({ filter: /.*/, namespace: 'speaker-fixture' }, () => ({ contents: 'export const setSpeakerWorkflow = () => { throw new Error("not part of playback test"); };' }));
} };

function load(entry) {
  return importBundle({
    entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent',
    plugins: [nativeFixturePlugin]
  }, { key: nativeFixturePlugin.name });
}
const { subscribeNativePlayback } = await load('src/content/native-playback-events.ts');
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

// Execute the current WaveSurfer export with isolated media, timer and renderer seams.
const NativeWave = new Function('AudioBuffer', `
  const exports = {};
  (${nativeFactorySource(nativeWaveModuleId)})({}, exports, {
    d(target, definitions) {
      for (const [name, get] of Object.entries(definitions)) Object.defineProperty(target, name, { get });
    }
  });
  return exports.A;
`)({ prototype: {} });

function capturedWave(t) {
  const media = Object.assign(new EventTarget(), {
    currentTime: 0, duration: 30, playbackRate: 1, volume: 1, muted: false,
    paused: true, ended: false, seeking: false, src: '', currentSrc: ''
  });
  const native = Object.assign(Object.create(NativeWave.prototype), {
    listeners: {}, media, mediaSubscriptions: [], decodedData: { duration: 30 },
    options: { media }, stopAtPosition: null, abortController: null,
    timer: { start() {}, stop() {} },
    renderer: { zooms: [], renderProgress() {}, render() {}, zoom(value) { this.zooms.push(value); } }
  });
  native.initPlayerEvents();
  t.after(() => native.unsubscribePlayerEvents());
  return native;
}

function wave() {
  const events = new Map();
  const rateListeners = new Set();
  const media = {
    addEventListener(name, listener) { assert.equal(name, 'ratechange'); rateListeners.add(listener); },
    removeEventListener(name, listener) { rateListeners.delete(listener); }
  };
  return {
    events, rateListeners, time: 1, paused: true, rate: 1,
    on(name, callback) { if (!events.has(name)) events.set(name, new Set()); events.get(name).add(callback); return () => this.un(name, callback); },
    un(name, callback) { events.get(name)?.delete(callback); },
    emit(name, ...args) { for (const callback of [...events.get(name) || []]) callback(...args); },
    getCurrentTime() { return this.time; }, getDuration() { return 30; },
    getPlaybackRate() { return this.rate; }, isPlaying() { return !this.paused; },
    getMediaElement() { return media; },
    setPlaybackRate(rate) { this.rate = rate; for (const listener of [...rateListeners]) listener(); },
    seekTo(ratio) { this.time = 30 * ratio; this.emit('seeking'); this.emit('timeupdate'); },
    listenerCount() { return [...events.values()].reduce((sum, set) => sum + set.size, 0) + rateListeners.size; }
  };
}

function fixture(t) {
  const saved = new Map(['window', 'document', 'CustomEvent', 'nativePlaybackFixture'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const window = new EventTarget();
  const document = new EventTarget();
  const commits = new Set();
  const timers = new Map();
  let timerId = 0;
  const native = wave();
  const f = {
    window, document, commits, timers, wave: native, now: 0,
    bindings: { reviewActionId: 'task-one', waves: [native], recordingTracks: [{ id: 'recording-one', label: 'Speaker 1' }] }, reads: 0,
    read() { this.reads++; return this.bindings; },
    subscribe(listener) { if (this.unsupported) throw new Error('unsupported FiberRoot descriptor'); commits.add(listener); return () => commits.delete(listener); },
    commit() { for (const listener of [...commits]) listener(); }
  };
  f.bindings.isCurrent = function() {
    return this.reviewActionId === f.bindings.reviewActionId &&
      this.waves === f.bindings.waves && this.recordingTracks === f.bindings.recordingTracks;
  };
  f.bindings.togglePlayPause = () => { native.paused = !native.paused; native.emit(native.paused ? 'pause' : 'play'); };
  Object.assign(window, {
    performance: { now: () => f.now },
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  Object.assign(globalThis, { window, document, nativePlaybackFixture: f, CustomEvent: class extends Event { constructor(name, init) { super(name); this.detail = init.detail; } } });
  t.after(() => {
    window.__babelHelperPlaybackBridge?.dispose();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return f;
}

async function bridge(f) {
  let provider;
  f.window.BabelMods = { unsafe: { services: {
    provide(_id, value) { provider = value; return { dispose() { provider = null; } }; },
    invoke(_id, method, ...args) { return provider[method](...args); }
  } } };
  const module = await load('src/content/playback-bridge.ts');
  module.initPlaybackBridge();
  return f.window.__babelHelperPlaybackBridge;
}

test('native play, seek, pause, rate, loading and ready push clocks without timers', async t => {
  const f = fixture(t);
  const samples = [];
  const release = subscribeNativePlayback(sample => samples.push(sample));
  await flush();
  assert.equal(samples.at(-1).paused, true);
  f.wave.paused = false;
  f.wave.time = 8;
  f.wave.emit('play'); f.wave.emit('timeupdate'); f.wave.emit('seeking');
  await flush();
  assert.equal(samples.length, 2, 'synchronous native signals coalesce');
  assert.equal(samples.at(-1).currentTime, 8);
  f.wave.rate = 2;
  for (const listener of f.wave.rateListeners) listener();
  await flush();
  assert.equal(samples.at(-1).playbackRate, 2);
  f.wave.emit('load'); f.wave.emit('loading');
  await flush();
  assert.equal(samples.at(-1).reason, 'playback-loading');
  assert.equal(samples.at(-1).paused, null);
  f.wave.time = 0; f.wave.emit('ready');
  await flush();
  assert.equal(samples.at(-1).currentTime, 0);
  f.wave.paused = true; f.wave.emit('pause');
  await flush();
  assert.equal(samples.at(-1).paused, true);
  assert.equal(f.timers.size, 0);
  release();
  assert.equal(f.wave.listenerCount(), 0);
  assert.equal(f.commits.size, 0);
});

test('a player load error is not a compatibility failure: sampling continues and loading clears', async t => {
  const f = fixture(t);
  const samples = [];
  const release = subscribeNativePlayback(sample => samples.push(sample));
  await flush();
  f.wave.emit('load'); f.wave.emit('loading');
  await flush();
  assert.equal(samples.at(-1).reason, 'playback-loading');
  f.wave.emit('error', new Error('Failed to fetch audio'));
  await flush();
  assert.equal(samples.some(sample => sample.fatal), false);
  assert.equal(samples.at(-1).ok, true, 'the clock is sampled again instead of waiting for a ready that never comes');
  f.wave.time = 5; f.wave.emit('seeking');
  await flush();
  assert.equal(samples.at(-1).currentTime, 5, 'the subscription is still live');
  release();
  assert.equal(f.wave.listenerCount(), 0);
});

test('commits replace native membership and stale source callbacks cannot publish', async t => {
  const f = fixture(t);
  const samples = [];
  const release = subscribeNativePlayback(sample => samples.push(sample));
  await flush();
  const old = f.wave;
  const stale = [...old.events.get('pause')];
  const replacement = wave(); replacement.time = 12;
  f.bindings = { ...f.bindings, reviewActionId: 'task-two', waves: [replacement] };
  f.commit();
  await flush();
  assert.equal(old.listenerCount(), 0);
  assert.equal(samples.at(-1).reviewActionId, 'task-two');
  assert.equal(samples.at(-1).currentTime, 12);
  const count = samples.length;
  for (const callback of stale) callback();
  await flush();
  assert.equal(samples.length, count);
  replacement.emit('destroy');
  await flush();
  assert.equal(samples.at(-1).reason, 'playback-loading');
  assert.equal(replacement.listenerCount(), 0);
  release();
  assert.equal(f.commits.size, 0);
});

test('unsupported hook and partially attached native listeners fail and release ownership', async t => {
  const f = fixture(t);
  f.unsupported = true;
  assert.throws(() => subscribeNativePlayback(() => {}), /unsupported FiberRoot/);
  assert.equal(f.wave.listenerCount(), 0);
  f.unsupported = false;
  const on = f.wave.on;
  f.wave.on = function(name, callback) { on.call(this, name, callback); if (name === 'pause') throw new Error('broken subscription'); return () => this.un(name, callback); };
  assert.throws(() => subscribeNativePlayback(() => {}), /broken subscription/);
  assert.equal(f.wave.listenerCount(), 0);
  assert.equal(f.commits.size, 0);
});

test('replacement subscription failure is terminal, not a paused sample or retry loop', async t => {
  const f = fixture(t);
  const samples = [];
  subscribeNativePlayback(sample => samples.push(sample));
  await flush();
  const unsupported = wave(); unsupported.on = undefined;
  f.bindings = { ...f.bindings, waves: [unsupported] };
  f.commit();
  await flush();
  assert.equal(samples.at(-1).fatal, true);
  assert.equal(samples.at(-1).paused, null);
  assert.equal(f.wave.listenerCount(), 0);
  assert.equal(f.commits.size, 0);
  assert.equal(f.timers.size, 0);
});

test('pause commands settle from native events and retain only an explicit failure deadline', async t => {
  const f = fixture(t);
  const page = await bridge(f);
  const playing = page.setPlaybackPaused(false);
  assert.equal(f.timers.size, 1);
  assert.equal([...f.timers.values()][0].delay, 500);
  await flush();
  assert.equal((await playing).via, 'native-event');
  assert.equal(f.timers.size, 0);
  assert.equal(f.wave.listenerCount(), 0);
  assert.equal(f.commits.size, 0);
  f.bindings.togglePlayPause = () => {};
  const paused = page.setPlaybackPaused(true);
  await flush();
  const deadline = [...f.timers.values()][0];
  deadline.callback();
  assert.equal((await paused).reason, 'native-playback-timeout');
  assert.equal(f.timers.size, 0);
  assert.equal(f.wave.listenerCount(), 0);
});

test('Escape pause keeps the audible shared-clock position instead of Babel\'s later stop time', async t => {
  const { fixture: streaming } = await import('./fixtures/native-streaming.mjs');
  const f = fixture(t);
  const { ctx, clock, entries } = await streaming({ tracks: 2 });
  t.after(() => clock.pause());
  // Babel's captured clock subtracts output latency only while playing.
  ctx.outputLatency = 0.12;
  const players = entries.map(({ media }) => {
    const native = wave();
    native.getMediaElement = () => media;
    native.getCurrentTime = () => media.currentTime;
    native.getDuration = () => media.duration;
    native.isPlaying = () => !media.paused;
    return native;
  });
  f.bindings.waves = players;
  const pausedAt = [];
  f.bindings.togglePlayPause = () => {
    if (players.some(native => native.isPlaying())) { clock.pause(); pausedAt.push(clock.position); } else clock.play();
    for (const native of players) native.emit(native.isPlaying() ? 'play' : 'pause');
  };
  const page = await bridge(f);
  clock.seek(0.5);
  assert.equal((await page.setPlaybackPaused(false)).paused, false);
  for (let step = 0; step < 10; step++) { ctx.currentTime += 0.1; clock.tick(); }
  const audible = clock.currentTime;
  assert.ok(audible > 1.2 && clock.stopTime - audible > 0.1, 'playing position lags the scheduled stop time by output latency');
  const paused = await page.setPlaybackPaused(true);
  assert.equal(paused.paused, true);
  assert.equal(paused.currentTime, audible);
  // The clock pauses at the audible position itself; no listener sees the later stop time.
  assert.deepEqual(pausedAt, [audible]);
  assert.ok(!Object.hasOwn(clock, 'stopTime'), 'the audible hold ends with the toggle');
  assert.deepEqual(entries.map(({ media }) => media.currentTime), [audible, audible]);
  assert.equal(clock.members.size, 2);
  // Repeated Escape cycles never creep forward while paused.
  assert.equal((await page.setPlaybackPaused(false)).paused, false);
  assert.equal((await page.setPlaybackPaused(true)).currentTime, audible);
});

test('native media rate changes publish the new speed without moving the source clock', async t => {
  const f = fixture(t);
  await bridge(f);
  const samples = [];
  const release = subscribeNativePlayback(sample => samples.push(sample));
  await flush();
  f.wave.setPlaybackRate(2);
  await flush();
  assert.equal(samples.at(-1).playbackRate, 2);
  assert.equal(samples.at(-1).currentTime, 1);
  assert.equal(samples.at(-1).event, 'ratechange');
  release();
});

test('hidden transport signals defer sampling until visibility and owned source ready', async t => {
  const f = fixture(t);
  const samples = [];
  const release = subscribeNativePlayback(sample => samples.push(sample));
  await flush();
  let clockReads = 0;
  f.wave.getCurrentTime = function() { clockReads++; return this.time; };
  f.document.hidden = true;
  f.wave.time = 8; f.wave.emit('timeupdate');
  await flush();
  assert.equal(clockReads, 0);
  assert.equal(samples.at(-1).currentTime, 1);
  f.document.hidden = false;
  f.document.dispatchEvent(new Event('visibilitychange'));
  await flush();
  assert.equal(samples.at(-1).currentTime, 8);
  f.source = { taskId: 'task-one', status: 'switching' };
  f.window.dispatchEvent(new Event('babel-audio-enhancement-state'));
  await flush();
  assert.equal(samples.at(-1).reason, 'playback-loading');
  assert.equal(clockReads, 1);
  f.source.status = 'ready'; f.wave.time = 3;
  f.window.dispatchEvent(new Event('babel-audio-enhancement-state'));
  await flush();
  assert.equal(samples.at(-1).currentTime, 3);
  release();
});

test('bridge teardown cancels pending commands and releases their native leases', async t => {
  const f = fixture(t);
  const page = await bridge(f);
  f.bindings.togglePlayPause = () => {};
  const command = page.setPlaybackPaused(false);
  page.dispose();
  assert.equal((await command).reason, 'playback-disposed');
  assert.equal(f.commits.size, 0);
  assert.equal(f.wave.listenerCount(), 0);
  assert.equal(f.timers.size, 0);
});

test('queued samples and repeated cleanup retain their original document owner', async t => {
  const f = fixture(t);
  let removedDocumentListeners = 0;
  const remove = f.document.removeEventListener.bind(f.document);
  f.document.removeEventListener = (...args) => { removedDocumentListeners++; remove(...args); };
  const samples = [];
  const release = subscribeNativePlayback(sample => samples.push(sample));
  // Retire the environment before its initial queued notification completes.
  // The replacement deliberately has no event methods: it owns none of this
  // subscription's listeners and must never be consulted for cleanup.
  globalThis.document = {};
  await flush();
  assert.equal(samples.length, 0);
  assert.equal(removedDocumentListeners, 1);
  assert.equal(f.wave.listenerCount(), 0);
  assert.equal(f.commits.size, 0);
  release();
  assert.equal(removedDocumentListeners, 1, 'cleanup is idempotent before touching the owner');
});

test('clock event bursts have a 66ms event-only cadence and ordinary commits publish nothing', async t => {
  const f = fixture(t);
  const samples = [];
  const release = subscribeNativePlayback(sample => samples.push(sample));
  await flush();
  const initialReads = f.reads;
  let clockReads = 0;
  f.wave.getCurrentTime = function() { clockReads++; return this.time; };
  for (let time = 1; time <= 1000; time++) {
    f.now = time;
    f.wave.time = time / 1000;
    f.wave.emit('timeupdate');
    f.commit();
    await flush();
  }
  assert.equal(samples.length, 16, 'initial notification plus 15 native clock samples, not 1000');
  assert.equal(clockReads, 15);
  assert.equal(f.reads, initialReads, 'ordinary commits and native timeupdates never rediscover bindings');
  assert.equal(f.timers.size, 0, 'no trailing timer, watchdog or render loop');
  f.now = 1001;
  f.wave.time = 0.2;
  f.wave.emit('seeking');
  await flush();
  assert.equal(samples.at(-1).currentTime, 0.2, 'seek bypasses clock coalescing');
  f.wave.paused = true;
  f.wave.emit('pause');
  await flush();
  assert.equal(samples.at(-1).paused, true);
  const listenerCount = f.wave.listenerCount();
  f.bindings = { ...f.bindings, recordingTracks: [{ id: 'recording-one', label: 'Updated lane' }] };
  f.commit();
  await flush();
  assert.equal(samples.at(-1).recordingTracks[0].label, 'Updated lane');
  assert.equal(f.reads, initialReads + 1, 'only relevant metadata replacement reconciles');
  assert.equal(f.wave.listenerCount(), listenerCount, 'metadata-only commit does not churn wave listeners');
  release();
});

const capture = nativeCapture(nativeEditorModuleId);
const hooks = capture.nodes(node => ts.isFunctionExpression(node) && node.body.statements.some(statement =>
  ts.isReturnStatement(statement) && statement.expression && ts.isObjectLiteralExpression(statement.expression) &&
  ['seekAllTracksToTime', 'playRegionOnce', 'togglePlayPause'].every(name =>
    statement.expression.properties.some(property => property.name?.getText(capture.ast) === name))));
assert.equal(hooks.length, 1, 'The current native transport hook must be uniquely identifiable');
// The current transport also recognizes streaming media and delegates its bounds
// to their shared clock. Keep that real class (and its emitter import) intact;
// these browser-media fixtures exercise the non-streaming deadline fallback.
const streamingMedia = capture.one(node => ts.isClassDeclaration(node) &&
  node.members.some(member => member.name?.getText(capture.ast) === 'setPlaybackBounds'));
const emitterReference = streamingMedia.heritageClauses[0].types[0].expression.expression;
const emitterImport = capture.declaration(emitterReference).initializer;
assert.ok(ts.isCallExpression(emitterImport) && ts.isNumericLiteral(emitterImport.arguments[0]),
  'The captured streaming media emitter is an explicit native module dependency');
const emitterExports = nativeFactoryExports(Number(emitterImport.arguments[0].text));

function boundedPlaybackFixture(f) {
  const waves = [f.wave, wave()], cleanups = [];
  for (const player of waves) {
    player.play = () => { player.paused = false; player.emit('play'); };
    player.pause = () => { player.paused = true; player.emit('pause'); };
    player.rate = 2;
  }
  const react = {
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: current => ({ current }), useCallback: callback => callback, useMemo: callback => callback(),
    useEffect(callback) { const cleanup = callback(); if (cleanup) cleanups.push(cleanup); }
  };
  const transport = capture.evaluate(hooks[0],
    capture.bindings([
      [capture.member(hooks[0], 'useCallback').expression, react],
      [emitterReference, emitterExports]
    ]),
    { window: f.window, performance: { now: () => f.now } })({
    getTracksRef: () => Object.fromEntries(waves.map((player, index) => [index, { wavesurfer: player }])),
    tracks: {}, localAnnotations: [], getTimelineIntervals: () => ({}), updateActiveRegion() {}, onTracksScrolled() {}
  });
  return { waves, playRegion: transport.playRegionOnce, seek: transport.seekAllTracksToTime,
    toggle: transport.togglePlayPause, cancel: () => { for (const cleanup of cleanups) cleanup(); } };
}

  test('native bounded playback uses rate-aware deadline and removes its listener at end crossing', t => {
    const f = fixture(t), playback = boundedPlaybackFixture(f);
    playback.playRegion(1, 3);
    assert.equal([...f.timers.values()][0].delay, 2000, '2 audio seconds at 2x plus the native one-second grace');
    assert.ok(playback.waves.every(player => !player.paused));
    f.now = 500; f.wave.time = 2; f.wave.emit('timeupdate', 2);
    assert.equal(f.timers.size, 1);
    f.now = 1000; f.wave.time = 3; f.wave.emit('timeupdate', 3);
    assert.ok(playback.waves.every(player => player.paused && player.time === 3));
    assert.equal(f.timers.size, 0);
    assert.equal(f.wave.listenerCount(), 0);
  });

  test('native bounded playback cancels on external seek, explicit seek and toggle without stale stops', t => {
    const f = fixture(t), playback = boundedPlaybackFixture(f);
    playback.playRegion(1, 3);
    f.wave.time = 20; f.wave.emit('timeupdate', 20);
    assert.equal(f.timers.size, 0);
    assert.equal(f.wave.listenerCount(), 0);
    assert.equal(f.wave.time, 20, 'A discontinuity cancels, rather than seeking back to the old bound');
    assert.equal(f.wave.paused, false);
    playback.playRegion(1, 3);
    playback.seek(10);
    assert.equal(f.timers.size, 0);
    assert.ok(playback.waves.every(player => player.time === 10));
    playback.playRegion(1, 3);
    playback.toggle();
    assert.equal(f.timers.size, 0);
    assert.equal(f.wave.listenerCount(), 0);
    assert.ok(playback.waves.every(player => player.paused));
    playback.playRegion(1, 3);
    f.wave.time = 0; f.wave.emit('timeupdate', 0);
    assert.equal(f.timers.size, 0, 'Backward loop jumps cancel the old range as well');
    playback.playRegion(1, 3);
    playback.cancel();
    playback.cancel();
    assert.equal(f.timers.size, 0);
    assert.equal(f.wave.listenerCount(), 0, 'The native unmount cleanup is idempotent');
  });

  test('native bounded playback deadline detects a seek even without a timeupdate', t => {
    const f = fixture(t), playback = boundedPlaybackFixture(f);
    playback.playRegion(1, 3);
    const deadline = [...f.timers.values()][0];
    f.now = 2000; f.wave.time = 20;
    deadline.callback();
    assert.equal(f.wave.time, 20);
    assert.equal(f.wave.paused, false);
    assert.equal(f.timers.size, 0);
    assert.equal(f.wave.listenerCount(), 0);
  });

test('current captured WaveSurfer forwards media clock metadata and owns actual emitter unsubscription', async t => {
  const f = fixture(t), native = capturedWave(t), samples = [], times = [];
  f.bindings = { ...f.bindings, waves: [native] };
  const releaseTime = native.on('timeupdate', value => times.push(value));
  const release = subscribeNativePlayback(sample => samples.push(sample));
  t.after(release);
  await flush();
  assert.equal(samples.at(-1).paused, true);
  native.media.currentTime = 7.25; native.media.paused = false;
  native.media.dispatchEvent(new Event('play'));
  native.media.dispatchEvent(new Event('timeupdate'));
  await flush();
  assert.deepEqual(times, [7.25]);
  assert.equal(samples.at(-1).currentTime, 7.25);
  assert.equal(samples.at(-1).paused, false);
  native.media.playbackRate = 1.75; native.media.dispatchEvent(new Event('ratechange'));
  await flush();
  assert.equal(samples.at(-1).playbackRate, 1.75);
  assert.equal(samples.at(-1).currentTime, 7.25);
  native.media.currentTime = 30; native.media.paused = true; native.media.ended = true;
  native.media.dispatchEvent(new Event('ended'));
  await flush();
  assert.equal(times.at(-1), 30, 'The native ended callback supplies the duration endpoint');
  assert.equal(samples.at(-1).event, 'finish');
  assert.equal(samples.at(-1).paused, true);
  releaseTime(); releaseTime(); release();
  assert.equal(Object.values(native.listeners).reduce((sum, listeners) => sum + listeners.size, 0), 0);
  assert.equal(f.commits.size, 0);
});

test('current captured load decodes before ready and releases the decoder-owned zoom lease', async t => {
  const f = fixture(t), native = capturedWave(t), events = [], samples = [];
  native.decodedData = null;
  f.bindings = { ...f.bindings, waves: [native] };
  const releases = ['load', 'decode', 'ready'].map(name => native.on(name, value =>
    events.push({ name, value, decoded: Boolean(native.getDecodedData()) })));
  const originalZoom = native.zoom;
  const release = subscribeNativePlayback(sample => samples.push(sample));
  t.after(release);
  native.zoom(450);
  assert.deepEqual(native.renderer.zooms, [], 'A real undecoded wave cannot be zoomed yet');
  await native.loadAudio('', undefined, [[0, 0.5, -0.5]], 30);
  await flush();
  assert.deepEqual(events, [
    { name: 'load', value: '', decoded: false },
    { name: 'decode', value: 30, decoded: true },
    { name: 'ready', value: 30, decoded: true }
  ]);
  assert.deepEqual(native.renderer.zooms, [450]);
  assert.equal(native.getDecodedData().duration, 30);
  assert.equal(samples.at(-1).ok, true);
  assert.equal(samples.at(-1).event, 'ready');
  for (const cleanup of releases) cleanup();
  release();
  assert.equal(native.zoom, originalZoom);
  assert.equal(Object.values(native.listeners).reduce((sum, listeners) => sum + listeners.size, 0), 0);
});

test('asynchronous native speed waits for committed intent and both players without ratechange notifications', async t => {
  const f = fixture(t), peer = wave();
  f.bindings.waves.push(peer);
  f.bindings.speedValue = 1;
  const calls = [];
  // Both deployed toolbar wrappers intentionally return undefined.
  f.bindings.setSpeed = speed => { calls.push(speed); };
  const api = await bridge(f);
  let settled = false;
  const pending = api.setPlaybackSpeed(1.5).then(result => { settled = true; return result; });
  await flush();
  assert.deepEqual(calls, ['1.5']);
  assert.equal(settled, false);
  f.bindings.speedValue = 1.5; f.commit();
  await flush();
  assert.equal(settled, false, 'optimistic toolbar intent is not applied audio');
  f.wave.rate = 1.5; f.wave.time = 4; f.wave.emit('seeking');
  await flush();
  assert.equal(settled, false, 'the first completed player cannot acknowledge its peer');
  peer.rate = 1.5; peer.emit('seeking');
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(result.playbackRate, 1.5);
  assert.equal(result.currentTime, 4);
  assert.equal(result.reactUpdated, true);
  assert.deepEqual(calls, ['1.5'], 'no retry or direct media speed write');
  assert.equal(f.wave.listenerCount(), 0);
  assert.equal(peer.listenerCount(), 0);
  assert.equal(f.commits.size, 0);
  assert.equal(f.timers.size, 0);
});

test('speed replies wait for native completion and reject stale sources, task changes and deadlines', async t => {
  const f = fixture(t), api = await bridge(f), replies = [];
  f.window.addEventListener('babel-helper-playback-response', event => replies.push(event.detail));
  for (const transition of ['complete', 'source', 'task', 'timeout', 'teardown']) {
    f.bindings = { ...f.bindings, reviewActionId: 'task-one', waves: [wave()], speedValue: 1 };
    let calls = 0;
    f.bindings.setSpeed = () => { calls++; };
    f.window.dispatchEvent(new CustomEvent('babel-helper-playback-request', {
      detail: { id: transition, operation: 'adjust-speed', payload: { direction: 1, steps: [1, 2] } }
    }));
    await flush();
    assert.equal(replies.some(reply => reply.id === transition), false);
    if (transition === 'complete') {
      f.bindings.speedValue = 2; f.bindings.waves[0].rate = 2; f.commit();
    } else if (transition === 'source') {
      f.bindings = { ...f.bindings, waves: [wave()] }; f.commit();
    } else if (transition === 'task') {
      f.bindings = { ...f.bindings, reviewActionId: 'task-two' }; f.commit();
    } else if (transition === 'timeout') {
      assert.equal([...f.timers.values()][0].delay, 10000);
      [...f.timers.values()][0].callback();
    } else api.dispose();
    await flush();
    const result = replies.find(reply => reply.id === transition)?.result;
    assert.ok(result, 'the event facade sends a resolved result, never a Promise');
    assert.equal(result.ok, transition === 'complete');
    if (transition !== 'complete') assert.equal(result.reason, {
      source: 'playback-replaced', task: 'stale-task', timeout: 'native-speed-timeout', teardown: 'playback-disposed'
    }[transition]);
    assert.equal(calls, 1);
    assert.equal(f.commits.size, 0);
    assert.equal(f.timers.size, 0);
    assert.equal(f.bindings.waves[0].listenerCount(), 0);
  }
});
