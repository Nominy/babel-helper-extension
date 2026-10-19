import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { nativeFactorySource } from './fixtures/native-factory-source.mjs';
import { createNativeSource } from './fixtures/native-source.mjs';

const bundle = await build({ entryPoints: ['src/content/pitch-preserving-media.ts'], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { createPitchPreservingMedia } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
const exports = {};
const require = () => { throw new Error('Unexpected captured native dependency'); };
require.d = (target, entries) => { for (const [key, get] of Object.entries(entries)) Object.defineProperty(target, key, { get }); };
new Function(`return (${nativeFactorySource(99407)})`)()({}, exports, require);
const NativeWave = exports.Z, NativePlayer = Object.getPrototypeOf(NativeWave);

class Clock {
  now = 0;
  next = 0;
  timers = new Map();
  setTimeout(callback, delay) { const id = ++this.next; this.timers.set(id, { at: this.now + delay, callback }); return id; }
  clearTimeout(id) { this.timers.delete(id); }
  advance(milliseconds) {
    this.now += milliseconds;
    for (const [id, timer] of [...this.timers]) if (timer.at <= this.now && this.timers.delete(id)) timer.callback();
  }
  get deadline() { return this.timers.size ? Math.min(...[...this.timers.values()].map(timer => timer.at)) : null; }
}

// The test seam models browser source selection and an independently advancing
// media clock, not the helper's retention algorithm. Captured WaveSurfer Player,
// source selection, async play(start,end), events and destroy all execute intact.
class BrowserAudio extends EventTarget {
  #src = '';
  #position = 0;
  #at = 0;
  #rate = 1;
  #volume = 1;
  #muted = false;
  #paused = true;
  #duration = NaN;
  #ready = 0;
  #seeking = false;
  pendingSeek = null;
  rejectEmptySeek = false;
  removed = false;
  loadCalls = 0;
  deferTransport = false;
  activeListeners = new Map();
  constructor(clock) { super(); this.clock = clock; }
  addEventListener(name, callback, options) {
    super.addEventListener(name, callback, options);
    if (!this.activeListeners.has(name)) this.activeListeners.set(name, new Set());
    this.activeListeners.get(name).add(callback);
  }
  removeEventListener(name, callback, options) { super.removeEventListener(name, callback, options); this.activeListeners.get(name)?.delete(callback); }
  emit(name) {
    const dispatch = () => this.dispatchEvent(new Event(name));
    if (this.deferTransport && ['play', 'pause', 'playing'].includes(name)) queueMicrotask(dispatch);
    else dispatch();
  }
  get src() { return this.#src; }
  set src(value) { this.#src = String(value); this.selectResource(); }
  get currentSrc() { return this.#ready ? this.#src : ''; }
  get currentTime() {
    return this.#position + (!this.#paused && !this.#seeking && this.#ready >= 3 ? (this.clock.now - this.#at) * this.#rate / 1000 : 0);
  }
  set currentTime(value) {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite seek');
    if (!this.#ready) {
      if (this.rejectEmptySeek) throw new DOMException('Metadata unavailable', 'InvalidStateError');
      this.#position = value;
      return;
    }
    this.#position = value;
    this.#at = this.clock.now;
    this.pendingSeek = value;
    this.#seeking = true;
    this.emit('seeking');
  }
  get playbackRate() { return this.#rate; }
  set playbackRate(value) {
    if (!Number.isFinite(value) || value <= 0) throw new DOMException('Unsupported rate', 'NotSupportedError');
    this.#position = this.currentTime;
    this.#at = this.clock.now;
    this.#rate = value;
    this.emit('ratechange');
  }
  get volume() { return this.#volume; }
  set volume(value) { this.#volume = value; this.emit('volumechange'); }
  get muted() { return this.#muted; }
  set muted(value) { this.#muted = Boolean(value); this.emit('volumechange'); }
  get paused() { return this.#paused; }
  get seeking() { return this.#seeking; }
  get ended() { return false; }
  get duration() { return this.#duration; }
  get readyState() { return this.#ready; }
  canPlayType() { return 'probably'; }
  removeAttribute(name) { if (name.toLowerCase() === 'src') { this.#src = ''; this.selectResource(); } }
  setAttribute(name, value) { if (name.toLowerCase() === 'src') { this.#src = value; this.selectResource(); } }
  selectResource() {
    this.#position = 0; this.#at = this.clock.now; this.#paused = true;
    this.#ready = 0; this.#duration = NaN; this.#seeking = false; this.pendingSeek = null;
    this.#rate = 1; this.#volume = 1; this.#muted = false;
    this.emit('emptied');
  }
  metadata(duration = 90) {
    this.#position = 0; this.#duration = duration; this.#ready = 1;
    this.#rate = 1; this.#volume = 1; this.#muted = false;
    this.emit('durationchange'); this.emit('loadedmetadata');
  }
  completeSeek(position = this.pendingSeek, notify = true) {
    assert.notEqual(position, null, 'Browser has an outstanding seek');
    this.pendingSeek = null; this.#position = position; this.#at = this.clock.now;
    this.#seeking = false; this.#ready = 4;
    if (notify) this.emit('seeked');
  }
  play() {
    if (this.#paused) {
      this.#paused = false; this.#at = this.clock.now;
      this.emit('play'); if (this.#ready >= 3) this.emit('playing');
    }
    return Promise.resolve();
  }
  pause() {
    const wasPaused = this.#paused;
    this.#position = this.currentTime; this.#at = this.clock.now; this.#paused = true;
    if (!wasPaused) this.emit('pause');
  }
  waitForData() { this.#position = this.currentTime; this.#at = this.clock.now; this.#ready = 2; this.emit('waiting'); }
  resume() { this.#at = this.clock.now; this.#ready = 4; this.emit('playing'); }
  canPlay() { this.#ready = 4; this.emit('canplay'); }
  load() { this.loadCalls++; this.selectResource(); }
  remove() { this.removed = true; }
}

function createNativeWave(media) {
  const wave = new NativePlayer({ media });
  Object.setPrototypeOf(wave, NativeWave.prototype);
  Object.assign(wave, {
    subscriptions: [], mediaSubscriptions: [], reactiveCleanups: [], plugins: [], decodedData: null, stopAtPosition: null,
    timer: { start() {}, stop() {}, destroy() {} }, renderer: { renderProgress() {}, destroy() {} }
  });
  wave.initPlayerEvents();
  return wave;
}

function fixture(shared = {}) {
  const clock = shared.clock || new Clock(), revoked = [], audio = new BrowserAudio(clock);
  shared.audio = audio;
  const documentRef = shared.documentRef || {
    createElement(name) { assert.equal(name, 'audio'); return audio; },
    defaultView: { setTimeout: clock.setTimeout.bind(clock), clearTimeout: clock.clearTimeout.bind(clock), URL: { revokeObjectURL: url => revoked.push(url) } }
  };
  const helper = createPitchPreservingMedia(documentRef);
  const wave = createNativeWave(helper.element);
  const originals = { play: wave.play, pause: wave.pause, setSrc: wave.setSrc };
  helper.bind(wave);
  function ready(url = '/original.wav') {
    wave.setSrc(url); audio.metadata();
    if (audio.pendingSeek !== null) audio.completeSeek();
    else audio.canPlay();
  }
  return { helper, wave, audio, clock, revoked, originals, ready };
}

function pairedNativeTransport(t) {
  const clock = new Clock(), shared = { clock };
  shared.documentRef = {
    createElement() { return shared.audio; },
    defaultView: { setTimeout: clock.setTimeout.bind(clock), clearTimeout: clock.clearTimeout.bind(clock) }
  };
  const players = [fixture(shared), fixture(shared)];
  for (const f of players) { f.ready(); f.audio.deferTransport = true; }
  const native = createNativeSource(nativeFactorySource(59327));
  const scope = { p3: Object.fromEntries(players.map((f, key) => [key, { wavesurfer: f.wave }])), h2: { current: false } };
  for (const name of ['T3', 'C3', 'I2', 'A2']) scope[name] = native.callback(name, scope, 'seekAllTracksToTime');
  for (const [key, f] of players.entries()) {
    for (const kind of ['play', 'pause']) f.wave.on(kind, () => queueMicrotask(() => {
      if (!scope.h2.current && !f.helper.isGroupedTransport(kind)) scope.C3(key, kind === 'play');
    }));
  }
  t.after(() => { for (const f of players) f.wave.destroy(); });
  return { players, scope, clock };
}

test('native play-all and pause-all keep their multi-track guard through queued media events', async t => {
  const { players, scope, clock } = pairedNativeTransport(t);
  for (const f of players) { f.wave.setTime(5); f.audio.completeSeek(); }
  await new Promise(resolve => setImmediate(resolve));
  const seeks = [0, 0];
  for (const [key, f] of players.entries()) f.wave.on('seeking', () => seeks[key]++);
  scope.I2();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seeks, [1, 1], 'Only the native initial alignment seeks; queued play events must not seek the peer again');
  for (const f of players) f.audio.completeSeek();
  clock.advance(200);
  scope.A2();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seeks, [1, 1], 'Queued pause-all events must not asynchronously reseek paused peers');
  assert.deepEqual(players.map(f => [f.wave.getCurrentTime(), f.audio.paused]), [[5.2, true], [5.2, true]]);
});

test('an individual native play or pause still synchronizes the other speaker', async t => {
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

test('uses native browser accessors without invented WebAudio or readiness state', () => {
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

test('captured setSrc removal and load retain rate, volume, mute and latest source position', async () => {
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

test('loading seeks supersede retained position and stale seek notifications cannot overwrite newer intent', () => {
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

test('delayed seek completion preserves real playback advancement instead of seeking back', async () => {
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

test('a second source before metadata retains pending intent; attribute transitions also use native selection', () => {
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

test('native bounded play has one background deadline and re-arms at a new selected rate', async () => {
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

test('bounded clips cancel during buffering and re-arm on native playing and direct media seeks', async () => {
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

test('native setTime cancels its bound; later unbounded play and source teardown leave no old deadline', async () => {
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

test('destroy aborts pending source/seek intent, frees external media and restores owned descriptors', async () => {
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
    for (const key of ['src', 'currentTime', 'playbackRate', 'volume', 'muted', 'load', 'setAttribute', 'removeAttribute']) assert.equal(Object.hasOwn(f.audio, key), false, key);
    assert.equal([...f.audio.activeListeners.values()].reduce((sum, set) => sum + set.size, 0), 0);
    f.audio.metadata();
    assert.equal(f.audio.pendingSeek, null, 'Late metadata cannot replay disposed pending intent');
    f.helper.dispose();
    assert.equal(f.audio.loadCalls, 1, 'Dispose is idempotent');
    assert.throws(() => f.helper.bind(f.wave), /disposed/);
  } finally { URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke; }
});

test('descriptor restoration respects newer owners and follows their synchronous destroy cleanup', async () => {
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

test('cancelling a native-owned blob source revokes only owned URLs, not external blob sources', () => {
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

test('disposing while native play is pending cannot schedule a late bounded deadline', async () => {
  const f = fixture(); f.ready();
  const playing = f.wave.play(0, 4);
  f.wave.destroy();
  await playing;
  assert.equal(f.audio.paused, true);
  assert.equal(f.audio.src, '');
  assert.equal(f.clock.timers.size, 0);
});
