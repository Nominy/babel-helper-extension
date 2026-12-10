import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import ts from 'typescript';
import { nativeFactoryOptions, nativeEditorModuleId } from './fixtures/native-factory-source.mjs';
import { nativeCapture } from './fixtures/native-render-capture.mjs';

const { nativeTransportImports } = nativeFactoryOptions.skip ? {} : await import('./fixtures/native-transport.mjs');
const { Clock, BrowserAudio, NativeWave, createNativeWave } = nativeFactoryOptions.skip ? {} : await import('./fixtures/pitch-preserving-audio.mjs');

const bundle = await build({ entryPoints: ['src/content/pitch-preserving-media.ts'], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { createPitchPreservingMedia } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
const adapterBundle = await build({ entryPoints: ['src/content/native-render-wave.ts'], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { createNativeWaveAdapters } = await import(`data:text/javascript;base64,${Buffer.from(adapterBundle.outputFiles[0].contents).toString('base64')}`);

function fixture(shared = {}) {
  const clock = shared.clock || new Clock(), revoked = [], audio = new BrowserAudio(clock);
  shared.audio = audio;
  const documentRef = shared.documentRef || {
    createElement(name) { assert.equal(name, 'audio'); return audio; },
    defaultView: { setTimeout: clock.setTimeout.bind(clock), clearTimeout: clock.clearTimeout.bind(clock), URL: { revokeObjectURL: url => revoked.push(url) } }
  };
  const helper = createPitchPreservingMedia(documentRef);
  const wave = createNativeWave(helper.element);
  const originals = { play: wave.play, pause: wave.pause, setSrc: wave.setSrc, setTime: wave.setTime };
  helper.bind(wave);
  function ready(url = '/original.wav') {
    wave.setSrc(url); audio.metadata();
    if (audio.pendingSeek !== null) audio.completeSeek();
    else audio.canPlay();
  }
  return { helper, wave, audio, clock, revoked, originals, ready };
}
const capture = nativeFactoryOptions.skip ? undefined : nativeCapture(nativeEditorModuleId);
const transportHooks = nativeFactoryOptions.skip ? undefined : capture.nodes(node => ts.isFunctionExpression(node) && node.body.statements.some(statement =>
  ts.isReturnStatement(statement) && statement.expression && ts.isObjectLiteralExpression(statement.expression) &&
  ['seekAllTracksToTime', 'playRegionOnce', 'togglePlayPause'].every(name =>
    statement.expression.properties.some(property => property.name?.getText(capture.ast) === name))));
if (!nativeFactoryOptions.skip) assert.equal(transportHooks.length, 1, 'The current native transport hook must be uniquely identifiable');
const transportHook = nativeFactoryOptions.skip ? undefined : transportHooks[0];
const transportEvents = nativeFactoryOptions.skip ? undefined : Object.fromEntries(['play', 'pause'].map(kind => {
  const callbacks = capture.nodes(node => ts.isPropertyAssignment(node) &&
    node.name.getText(capture.ast) === (kind === 'play' ? 'onPlay' : 'onPause') &&
    capture.hasMembers(node.initializer, 'playbackSyncingRef', 'syncPlayStateFromTrack'));
  assert.equal(callbacks.length, 1, `The native ${kind} synchronization callback is unambiguous`);
  return [kind, callbacks[0].initializer];
}));

function pairedNativeTransport(t) {
  const clock = new Clock(), shared = { clock };
  shared.documentRef = {
    createElement() { return shared.audio; },
    defaultView: { setTimeout: clock.setTimeout.bind(clock), clearTimeout: clock.clearTimeout.bind(clock) }
  };
  const players = [fixture(shared), fixture(shared)];
  for (const f of players) { f.ready(); f.audio.deferTransport = true; }
  const cleanups = [];
  const react = {
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: current => ({ current }), useCallback: callback => callback, useMemo: callback => callback(),
    useEffect(callback) { const cleanup = callback(); if (cleanup) cleanups.push(cleanup); }
  };
  const transport = capture.evaluate(transportHook, capture.bindings([
    [capture.member(transportHook, 'useCallback').expression, react],
    ...nativeTransportImports(capture)
  ]), { window: shared.documentRef.defaultView, performance: { now: () => clock.now } })({
    getTracksRef: () => Object.fromEntries(players.map((f, key) => [String(key), { wavesurfer: f.wave }])),
    tracks: {}, localAnnotations: [], getTimelineIntervals: () => ({}), updateActiveRegion() {}, onTracksScrolled() {}
  });
  for (const [key, f] of players.entries()) {
    for (const kind of ['play', 'pause']) {
      const callback = transportEvents[kind];
      const onTransport = capture.evaluate(callback, capture.bindings([
        [capture.member(callback, 'playbackSyncingRef').expression, transport],
        [capture.member(callback, 'id').expression, { id: String(key) }]
      ]));
      // Babel's queued media events re-enter its synchronous transport guard after it cleared.
      // isGroupedTransport classifies those queued events; run the real native callback intact.
      f.wave.on(kind, () => queueMicrotask(() => {
        if (!f.helper.isGroupedTransport(kind)) onTransport();
      }));
    }
  }
  t.after(() => {
    for (const cleanup of cleanups) cleanup();
    for (const f of players) f.wave.destroy();
  });
  return { players, scope: transport, clock };
}

test('native play-all and pause-all keep their multi-track guard through queued media events', nativeFactoryOptions, async t => {
  const { players, scope, clock } = pairedNativeTransport(t);
  for (const f of players) { f.wave.setTime(5); f.audio.completeSeek(); }
  await new Promise(resolve => setImmediate(resolve));
  const seeks = [0, 0];
  for (const [key, f] of players.entries()) f.wave.on('seeking', () => seeks[key]++);
  scope.playAll();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seeks, [1, 1], 'Only the native initial alignment seeks; queued play events must not seek the peer again');
  for (const f of players) f.audio.completeSeek();
  clock.advance(200);
  scope.pauseAll();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seeks, [1, 1], 'Queued pause-all events must not asynchronously reseek paused peers');
  assert.deepEqual(players.map(f => [f.wave.getCurrentTime(), f.audio.paused]), [[5.2, true], [5.2, true]]);
});

test('an individual native play or pause still synchronizes the other speaker', nativeFactoryOptions, async t => {
  const { players } = pairedNativeTransport(t);
  for (const [key, f] of players.entries()) { f.wave.setTime(key ? 8 : 3); f.audio.completeSeek(); }
  await new Promise(resolve => setImmediate(resolve));
  await players[0].wave.play();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(players.map(f => [f.wave.getCurrentTime(), f.audio.paused]), [[3, false], [3, false]]);
  for (const f of players) if (f.audio.pendingSeek !== null) f.audio.completeSeek();
  players[0].wave.pause();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(players.map(f => [f.wave.getCurrentTime(), f.audio.paused]), [[3, true], [3, true]]);
});

test('backend-omitted native factories retain source position and bind native seek intent', nativeFactoryOptions, t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const documentRef = {
    createElement(name) { assert.equal(name, 'audio'); return new BrowserAudio(new Clock()); },
    defaultView: { setTimeout, clearTimeout, URL }
  };
  Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: documentRef });
  t.after(() => previousDocument ? Object.defineProperty(globalThis, 'document', previousDocument) : delete globalThis.document);
  // Isolate only renderer construction; the captured Player selects the native
  // default audio when options.media is absent, exactly as WaveSurfer does.
  class NativeFactory extends NativeWave {
    static create(options) { return createNativeWave(options.media); }
  }
  const options = { container: { ownerDocument: documentRef } };
  const native = NativeFactory.create(options);
  assert.equal(native.isExternalMedia, false, 'Omitted backend/media use the captured native audio default');
  native.destroy();
  const adapter = createNativeWaveAdapters(() => {});
  const wave = adapter.adaptImport({ NativeFactory }).NativeFactory.create(options);
  t.after(() => { wave.destroy(); adapter.release(); });
  const audio = wave.getMediaElement();
  wave.setSrc('/original.wav'); audio.metadata(); audio.canPlay();
  wave.setTime(9); audio.completeSeek();
  wave.setSrc('/enhanced.wav'); audio.metadata();
  if (audio.pendingSeek !== null) audio.completeSeek();
  assert.equal(wave.getCurrentTime(), 9, 'The current native creator must not restart paused playback when its backend is omitted');
  assert.equal(audio.paused, true);
  assert.equal(Object.hasOwn(wave, 'setSrc'), true);
  assert.equal(Object.hasOwn(wave, 'setTime'), true);
  assert.equal(Object.hasOwn(options, 'backend'), false, 'The native caller options remain untouched');
  assert.equal(Object.hasOwn(options, 'media'), false);
});

test('uses native browser accessors without invented WebAudio or readiness state', nativeFactoryOptions, () => {
  const f = fixture();
  assert.equal(f.helper.element, f.audio);
  assert.equal(f.audio.preload, 'auto');
  assert.equal(f.audio.preservesPitch, true);
  assert.equal(f.audio.readyState, 0);
  assert.ok(Number.isNaN(f.audio.duration));
  f.wave.setSrc('/original.wav');
  f.audio.currentTime = 12;
  f.audio.load();
  assert.equal(f.audio.currentTime, 0, 'Pending intent is not presented as a live clock');
  assert.equal(f.audio.currentSrc, '');
  assert.equal(f.audio.paused, true);
  for (const key of ['buffer', 'bufferNode', 'audioContext', 'stopAt', 'getChannelData']) assert.equal(key in f.audio, false, key);
  f.audio.metadata(); f.audio.completeSeek();
  assert.equal(f.audio.currentTime, 12);
  assert.equal(f.audio.currentSrc, '/original.wav');
  f.wave.destroy();
});

test('captured setSrc removal and load retain rate, volume, mute and latest source position', nativeFactoryOptions, async () => {
  const f = fixture(); f.ready();
  f.wave.setPlaybackRate(1.75, true); f.wave.setVolume(0.3); f.wave.setMuted(true);
  f.wave.setTime(18); f.audio.completeSeek();
  await f.wave.play(); f.clock.advance(2000);
  assert.equal(f.wave.getCurrentTime(), 21.5);
  f.wave.setSrc('/enhanced.wav');
  f.audio.load();
  assert.equal(f.audio.currentTime, 0);
  assert.equal(f.audio.duration, NaN);
  assert.equal(f.audio.playbackRate, 1.75);
  f.audio.metadata(); f.audio.completeSeek();
  assert.equal(f.wave.getCurrentTime(), 21.5);
  assert.equal(f.wave.getPlaybackRate(), 1.75);
  assert.equal(f.wave.getVolume(), 0.3);
  assert.equal(f.wave.getMuted(), true);
  assert.equal(f.audio.preservesPitch, true);
  assert.equal(f.wave.getDecodedData(), null, 'Transport does not substitute decoded source identity');
  f.wave.destroy();
});

test('loading seeks supersede retained position and stale seek notifications cannot overwrite newer intent', nativeFactoryOptions, () => {
  const f = fixture(); f.ready();
  f.wave.setTime(7); f.audio.completeSeek();
  f.wave.setSrc('/replacement.wav');
  f.audio.rejectEmptySeek = true;
  f.audio.currentTime = 19;
  f.audio.currentTime = 23;
  assert.equal(f.audio.currentTime, 0);
  f.audio.metadata();
  assert.equal(f.audio.pendingSeek, 23);
  f.audio.currentTime = 31;
  f.audio.emit('seeked'); // A queued notification arrives while the newer seek is active.
  assert.equal(f.audio.pendingSeek, 31, 'a stale notification does not replace the latest native seek');
  f.audio.completeSeek();
  assert.equal(f.audio.currentTime, 31);
  f.audio.emit('loadedmetadata'); f.audio.emit('seeked');
  assert.equal(f.audio.currentTime, 31, 'Settled intent is not replayed on later events');
  f.wave.destroy();
});

test('native seeks before metadata retain requested seconds instead of the zero-duration clamp', nativeFactoryOptions, () => {
  const f = fixture(); f.ready();
  f.wave.setTime(7); f.audio.completeSeek();
  f.wave.setSrc('/replacement.wav');
  assert.equal(f.wave.getDuration(), 0);
  f.wave.setTime(19);
  f.wave.setTime(23);
  assert.equal(f.wave.getCurrentTime(), 0, 'The live clock still reflects the unloaded native element');
  f.audio.metadata();
  assert.equal(f.audio.pendingSeek, 23, 'The latest native request survives its temporary clamp to zero');
  f.audio.completeSeek();
  assert.equal(f.wave.getCurrentTime(), 23);
  f.wave.setSrc('/original.wav');
  f.wave.setTime(0);
  f.audio.metadata();
  assert.equal(f.wave.getCurrentTime(), 0, 'An explicit newer seek to zero is never mistaken for a source reset');
  f.wave.destroy();
});

test('delayed seek completion preserves real playback advancement instead of seeking back', nativeFactoryOptions, async () => {
  const f = fixture(); f.ready();
  await f.wave.play();
  f.wave.setTime(10);
  f.audio.completeSeek(undefined, false);
  f.clock.advance(75);
  const position = f.wave.getCurrentTime();
  assert.equal(position, 10.075);
  f.audio.emit('seeked');
  assert.equal(f.wave.getCurrentTime(), position);
  assert.equal(f.audio.seeking, false);
  assert.equal(f.audio.pendingSeek, null);
  f.clock.advance(125);
  assert.equal(f.wave.getCurrentTime(), 10.2);
  f.wave.destroy();
});

test('a second source before metadata retains pending intent; attribute transitions also use native selection', nativeFactoryOptions, () => {
  const f = fixture(); f.ready();
  f.wave.setTime(8); f.audio.completeSeek();
  f.wave.setSrc('/first.wav'); f.audio.currentTime = 27;
  f.wave.setSrc('/second.wav');
  f.audio.removeAttribute('src'); f.audio.setAttribute('src', '/third.wav'); f.audio.load();
  f.audio.metadata(20); f.audio.completeSeek();
  assert.equal(f.audio.src, '/third.wav');
  assert.equal(f.audio.currentTime, 20, 'A shorter source uses its real duration to clamp a retained seek');
  f.wave.destroy();
});

test('native bounded play has one background deadline and re-arms at a new selected rate', nativeFactoryOptions, async () => {
  const f = fixture(); f.ready();
  const updates = []; f.wave.on('timeupdate', time => updates.push(time));
  const playing = f.wave.play(4, 8); f.audio.completeSeek(); await playing;
  assert.equal(f.wave.stopAtPosition, 8);
  assert.equal(f.clock.timers.size, 1);
  assert.equal(f.clock.deadline, 4001);
  f.clock.advance(1000);
  f.wave.setPlaybackRate(2, true);
  assert.equal(f.clock.timers.size, 1);
  assert.equal(f.clock.deadline, 2501);
  f.clock.advance(1501);
  assert.equal(f.audio.paused, true, 'No RAF or timeupdate polling is needed to stop in background');
  assert.equal(f.wave.stopAtPosition, null, 'Captured native pause callback clears its bounded state');
  assert.equal(f.clock.timers.size, 0);
  assert.ok(updates.includes(4), 'Captured setTime callback remains in the transport path');
  f.wave.destroy();
});

test('bounded clips cancel during buffering and re-arm on native playing and direct media seeks', nativeFactoryOptions, async () => {
  const f = fixture(); f.ready();
  const playing = f.wave.play(2, 10); f.audio.completeSeek(); await playing;
  f.clock.advance(1000); f.audio.waitForData();
  assert.equal(f.clock.timers.size, 0);
  f.clock.advance(15000);
  assert.equal(f.audio.currentTime, 3);
  assert.equal(f.audio.paused, false, 'Waiting does not invent a paused state');
  f.audio.resume();
  assert.equal(f.clock.deadline, 23001);
  f.audio.currentTime = 9;
  assert.equal(f.clock.timers.size, 0);
  f.audio.completeSeek();
  assert.equal(f.clock.deadline, 17001);
  f.clock.advance(1001);
  assert.equal(f.audio.paused, true);
  f.wave.destroy();
});

test('native setTime cancels its bound; later unbounded play and source teardown leave no old deadline', nativeFactoryOptions, async () => {
  const f = fixture(); f.ready();
  const playing = f.wave.play(0, 3); f.audio.completeSeek(); await playing;
  f.wave.setTime(1); f.audio.completeSeek();
  assert.equal(f.wave.stopAtPosition, null);
  assert.equal(f.clock.timers.size, 0);
  await f.wave.play();
  f.clock.advance(5000);
  assert.equal(f.audio.paused, false);
  const bounded = f.wave.play(1, 8); f.audio.completeSeek(); await bounded;
  f.wave.setSrc('/new.wav');
  assert.equal(f.clock.timers.size, 0);
  assert.equal(f.wave.stopAtPosition, null);
  f.wave.destroy();
});

test('destroy aborts pending source/seek intent, frees external media and restores owned descriptors', nativeFactoryOptions, async () => {
  const f = fixture(); f.ready();
  // Exercise the real captured blob creation branch, not a hand-written setSrc.
  const originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => 'blob:owned-by-native-wave';
  URL.revokeObjectURL = url => f.revoked.push(url);
  try {
    f.wave.setSrc('', new Blob(['audio'], { type: 'audio/wav' }));
    f.audio.currentTime = 11;
    f.wave.destroy();
    assert.deepEqual(f.revoked, ['blob:owned-by-native-wave']);
    assert.equal(f.audio.src, '');
    assert.equal(f.audio.paused, true);
    assert.equal(f.audio.removed, true);
    assert.equal(f.audio.loadCalls, 1);
    assert.equal(f.wave.play, f.originals.play);
    assert.equal(f.wave.setSrc, f.originals.setSrc);
    assert.equal(f.wave.setTime, f.originals.setTime);
    for (const key of ['src', 'currentTime', 'playbackRate', 'volume', 'muted', 'load', 'setAttribute', 'removeAttribute']) assert.equal(Object.hasOwn(f.audio, key), false, key);
    assert.equal([...f.audio.activeListeners.values()].reduce((sum, set) => sum + set.size, 0), 0);
    f.audio.metadata();
    assert.equal(f.audio.pendingSeek, null, 'Late metadata cannot replay disposed pending intent');
    f.helper.dispose();
    assert.equal(f.audio.loadCalls, 1, 'Dispose is idempotent');
    assert.throws(() => f.helper.bind(f.wave), /disposed/);
  } finally { URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke; }
});

test('descriptor restoration respects newer owners and follows their synchronous destroy cleanup', nativeFactoryOptions, async () => {
  const f = fixture();
  const saved = Object.getOwnPropertyDescriptor(f.audio, 'currentTime');
  const wrapper = { configurable: true, get() { return saved.get.call(this); }, set(value) { saved.set.call(this, value); } };
  Object.defineProperty(f.audio, 'currentTime', wrapper);
  f.wave.on('destroy', () => Object.defineProperty(f.audio, 'currentTime', saved));
  const replacementPlay = () => Promise.resolve();
  f.wave.play = replacementPlay;
  f.wave.destroy();
  await Promise.resolve();
  assert.equal(Object.hasOwn(f.audio, 'currentTime'), false, 'Layered owner restores first, then helper releases its own descriptor');
  assert.equal(f.wave.play, replacementPlay, 'A newer method owner is not overwritten');
});

test('cancelling a native-owned blob source revokes only owned URLs, not external blob sources', nativeFactoryOptions, () => {
  const f = fixture();
  const originalCreate = URL.createObjectURL;
  URL.createObjectURL = () => 'blob:native-cancelled';
  try {
    f.wave.setSrc('', new Blob(['audio'], { type: 'audio/wav' }));
    f.audio.currentTime = 7;
    f.audio.removeAttribute('src');
    assert.deepEqual(f.revoked, ['blob:native-cancelled']);
    f.audio.src = 'blob:external-owner';
    f.helper.dispose();
    assert.deepEqual(f.revoked, ['blob:native-cancelled'], 'Caller-owned blob is not revoked by helper');
    assert.equal(f.clock.timers.size, 0);
  } finally { URL.createObjectURL = originalCreate; }
});

test('disposing while native play is pending cannot schedule a late bounded deadline', nativeFactoryOptions, async () => {
  const f = fixture(); f.ready();
  const playing = f.wave.play(0, 4);
  f.wave.destroy();
  await playing;
  assert.equal(f.audio.paused, true);
  assert.equal(f.audio.src, '');
  assert.equal(f.clock.timers.size, 0);
});
