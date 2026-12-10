import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import ts from 'typescript';
import { nativeFactoryOptions, nativeEditorModuleId, nativeFactoryExports, nativeMediaModuleId } from './fixtures/native-factory-source.mjs';
import { nativeCapture } from './fixtures/native-render-capture.mjs';

const { fixture: streamingFixture } = nativeFactoryOptions.skip ? {} : await import('./fixtures/native-streaming.mjs');

// Resolve lexical dependencies, not today's minified aliases, from the current store's public methods.
const capture = nativeFactoryOptions.skip ? undefined : nativeCapture(nativeEditorModuleId);
const stores = nativeFactoryOptions.skip ? undefined : capture.nodes(node => ts.isClassDeclaration(node) &&
  ['playableDuration', 'trackFor', 'rebuildRequired', 'buildSnapshot'].every(name =>
    node.members.some(member => member.name?.getText(capture.ast) === name)));
if (!nativeFactoryOptions.skip) assert.equal(stores.length, 1, 'The current native listening store must be uniquely identifiable');
function createStore(environment) {
  const Store = capture.evaluate(stores[0], new Map(), {
    localStorage: environment.localStorage, performance: environment.performance,
    setTimeout: environment.setTimeout, clearTimeout: environment.clearTimeout
  });
  return new Store();
}
const bundle = await build({ entryPoints: ['src/content/native-coverage-performance.ts'], bundle: true,
  format: 'esm', platform: 'browser', write: false, logLevel: 'silent', plugins: [{ name: 'native-coverage-contract', setup(build) {
    build.onResolve({ filter: /^@nominy\/babel-babel-runtime$/ }, () => ({ path: 'runtime', namespace: 'fixture' }));
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
      export const findBabelEditorFiber = () => globalThis.coverageFixture?.editor || null;
      export const readBabelPlaybackBindings = () => globalThis.coverageFixture?.playback || null;
      export const subscribeBabelEditorCommits = listener => { globalThis.coverageFixture.commits.add(listener); return () => globalThis.coverageFixture.commits.delete(listener); };
    ` }));
  } }] });
const { attachNativeCoverage, readNativeCoverageBinding, installNativeCoveragePerformance } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

// A native HTML media contract: currentTime advances independently of callbacks,
// rate changes never relocate it, and seeks/source loads use native media events.
class NativeMedia {
  constructor(duration) {
    this._time = 0; this._src = 'native-original'; this.currentSrc = this._src;
    this._muted = false; this._playbackRate = 1; this._volume = 1;
    this.duration = duration; this.readyState = 4; this.paused = true;
    this.seeking = false; this.ended = false; this.stalled = false; this.events = new Map();
  }
  addEventListener(name, listener) { if (!this.events.has(name)) this.events.set(name, new Set()); this.events.get(name).add(listener); }
  removeEventListener(name, listener) { this.events.get(name)?.delete(listener); }
  emit(name) { for (const listener of [...this.events.get(name) || []]) listener(new Event(name)); }
  get src() { return this._src; }
  set src(value) { this._src = value; this.load(); }
  get currentTime() { return this._time; }
  set currentTime(value) {
    this.seeking = true; this._time = value; this.ended = false;
    this.emit('seeking'); this.emit('timeupdate');
    this.seeking = false; this.emit('seeked');
  }
  get playbackRate() { return this._playbackRate; }
  set playbackRate(value) { this._playbackRate = value; this.emit('ratechange'); }
  get volume() { return this._volume; }
  set volume(value) { this._volume = value; this.emit('volumechange'); }
  get muted() { return this._muted; }
  set muted(value) { this._muted = value; this.emit('volumechange'); }
  play() { if (this.paused) { this.paused = false; this.ended = false; this.emit('play'); this.emit('playing'); } return Promise.resolve(); }
  pause() { if (!this.paused) { this.paused = true; this.emit('pause'); } }
  load() { this._time = 0; this.readyState = 0; this.paused = true; this.emit('emptied'); this.emit('loadstart'); }
  fastSeek(time) { this.currentTime = time; }
  finish() { this._time = this.duration; this.paused = true; this.ended = true; this.emit('ended'); }
}

function fixture(t, { duration = 30, ids = ['a'], segments = {} } = {}) {
  const timers = new Map(), writes = [], storage = new Map();
  let nextTimer = 0;
  const f = { timers, writes, storage, wall: 0, current: true, waves: new Map(), commits: new Set() };
  const environment = Object.assign(new EventTarget(), {
    performance: { now: () => f.wall },
    setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, due: f.wall + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem(key, value) { storage.set(key, value); writes.push(JSON.parse(value)); },
      removeItem: key => storage.delete(key), key: index => [...storage.keys()][index] ?? null,
      get length() { return storage.size; }
    }
  });
  f.environment = environment;
  const store = createStore(environment);
  store.load('task-a'); store.setDuration(duration); store.setSpeakerSegments(segments);
  f.store = store;
  f.nativeSnapshot = store.buildSnapshot.bind(store);
  f.originalRecord = store.recordTime;
  for (const id of ids) {
    const media = new NativeMedia(duration), events = new Map();
    const wave = { getMediaElement: () => media, getDuration: () => duration, getCurrentTime: () => media.currentTime,
      decoded: { duration }, getDecodedData() { return this.decoded; },
      on(name, listener) { if (!events.has(name)) events.set(name, new Set()); events.get(name).add(listener); return () => this.un(name, listener); },
      un(name, listener) { events.get(name)?.delete(listener); },
      emit(name) { for (const listener of [...events.get(name) || []]) listener(); }, events, media };
    media.addEventListener('timeupdate', () => store.recordTime(id, wave.getCurrentTime(), wave.getDuration(), !media.paused && media.volume > 0));
    store.setTrackDuration(id, duration);
    f.waves.set(id, wave);
  }
  const playback = { reviewActionId: 'task-a', waveTracks: [...f.waves].map(([trackId, wave]) => ({ trackId, wave })), isCurrent: () => f.current };
  f.playback = playback;
  const binding = { store, playback, taskId: 'task-a', isCurrent: () => f.current && store.reviewActionId === 'task-a' };
  f.attach = () => { f.lease = attachNativeCoverage(binding, environment); return f.lease; };
  f.advance = (seconds, tick = true) => {
    f.wall += seconds * 1000;
    for (const { media } of f.waves.values()) {
      if (!media.paused && !media.stalled && !media.seeking && media.readyState >= 2) {
        media._time = Math.min(media.duration, media._time + seconds * media.playbackRate);
      }
      if (tick) media.emit('timeupdate');
    }
  };
  f.ready = (id = ids[0]) => {
    const wave = f.waves.get(id);
    wave.decoded = { duration }; wave.media.currentSrc = wave.media.src; wave.media.readyState = 4;
    wave.media.emit('loadedmetadata'); wave.media.emit('canplay'); wave.emit('ready');
  };
  f.runTimers = () => { for (const [id, timer] of [...timers]) if (timer.due <= f.wall) { timers.delete(id); timer.callback(); } };
  f.media = f.waves.get(ids[0])?.media;
  t.after(() => f.lease?.dispose());
  return f;
}

async function streamedCoverage(t, handoff = false) {
  const f = fixture(t, { duration: 3, ids: ['a', 'b'], segments: {
    a: [{ start: 0, end: 3 }], b: [{ start: 0, end: 3 }]
  } });
  const native = await streamingFixture({ tracks: 2 });
  native.ctx.state = 'running';
  const oldMedia = [];
  for (const [index, wave] of [...f.waves.values()].entries()) {
    oldMedia.push(wave.media);
    wave.getMediaElement = () => wave.media;
    wave.getCurrentTime = () => wave.media.currentTime;
    wave.setMediaElement = function(media) { this.media = media; return media; };
    if (!handoff) wave.setMediaElement(native.entries[index].media);
  }
  const originalSeek = native.clock.seek, originalRate = native.clock.setRate;
  f.attach();
  if (handoff) for (const [index, wave] of [...f.waves.values()].entries()) {
    const media = native.entries[index].media;
    media.leaveClock();
    assert.equal(wave.setMediaElement(media), media);
    media.joinClock();
    wave.emit('load'); wave.emit('ready');
  }
  f.stream = native;
  f.oldMedia = oldMedia;
  f.tick = seconds => {
    f.wall += seconds * 1000;
    native.ctx.currentTime += seconds;
    native.clock.tick();
    for (const wave of f.waves.values()) wave.emit('timeupdate');
  };
  t.after(() => {
    f.lease.dispose();
    assert.equal(native.clock.seek, originalSeek);
    assert.equal(native.clock.setRate, originalRate);
    native.clock.pause();
  });
  return f;
}

test('native streaming handoff continues listening and persists genuine per-speaker progress', nativeFactoryOptions, async t => {
  const f = await streamedCoverage(t, true);
  const { clock, entries } = f.stream;
  entries[1].media.muted = true;
  clock.play(); f.tick(0.55); clock.pause();
  assert.ok(f.store.trackFor('a').heard.has(4), 'Half a second of actual playback is recorded after media replacement');
  assert.equal(f.store.trackFor('b').heard.size, 0, 'Muted speaker earns no listening');
  assert.ok(f.store.timeline.has(4));
  assert.ok(f.writes.some(write => write.timeline.length), 'Pause flushes genuine progress to native storage');
  const before = [...f.store.timeline];
  f.oldMedia[0]._time = 2; f.oldMedia[0].emit('timeupdate');
  assert.deepEqual([...f.store.timeline], before, 'Retired media cannot write listening credit');
  assertNativeSnapshot(f);
});

test('streaming seek, shared rate changes, buffering and paused time cannot manufacture listening', nativeFactoryOptions, async t => {
  const f = await streamedCoverage(t);
  const { clock, entries } = f.stream;
  clock.play(); f.tick(0.55);
  const heard = () => [...f.store.trackFor('a').heard];
  const first = heard();
  entries[0].media.currentTime = 2;
  assert.deepEqual(heard(), first, 'Seeking both lanes earns no skipped interval');
  entries[0].media.playbackRate = 2;
  f.tick(0.3);
  assert.ok(f.store.trackFor('a').heard.has(23));
  assert.deepEqual([...f.store.trackFor('a').heard], [...f.store.trackFor('b').heard], 'A shared rate boundary applies to both lanes');
  assert.equal(f.store.timeline.has(10), false, 'Unheard seek gap stays unheard');
  clock.pause();
  const paused = heard();
  f.tick(4);
  assert.deepEqual(heard(), paused);
  clock.seek(1);
  for (const { pcm } of entries) { pcm.complete = false; pcm.framesAvailable = 0; pcm.rangeUnsupported = true; }
  clock.play();
  assert.equal(clock.stalled, true);
  f.tick(1);
  assert.deepEqual(heard(), paused, 'A stalled stream earns no wall-time credit');
  for (const { pcm } of entries) { pcm.complete = true; pcm.framesAvailable = pcm.totalFrames; }
  clock.onData(); f.tick(0.3); clock.pause();
  assert.ok(f.store.timeline.has(12), 'Progress resumes only when native audio resumes');
  assertNativeSnapshot(f);
});

test('PCM selection replacement resets listening without losing the streaming transport', nativeFactoryOptions, async t => {
  const f = await streamedCoverage(t);
  const { clock, entries } = f.stream;
  clock.play(); f.tick(0.55); clock.pause();
  const before = [...f.store.timeline];
  entries[0].pcm.channels = [new Float32Array(entries[0].pcm.totalFrames).fill(0.3)];
  const wave = f.waves.get('a');
  wave.emit('load'); wave.emit('ready');
  f.tick(2);
  assert.deepEqual([...f.store.timeline], before);
  clock.play(); f.tick(0.35); clock.pause();
  assert.ok(f.store.trackFor('a').heard.has(7));
  assert.equal(clock.members.size, 2);
});

function assertNativeSnapshot(f) { assert.deepEqual(f.store.getSnapshot(), f.nativeSnapshot()); }

test('current native accepted intervals and fractional speaker bins match the incremental store', nativeFactoryOptions, t => {
  const duration = 3.07, segments = { a: [{ start: 0.07, end: 0.33 }, { start: 0.25, end: 1.03 }],
    b: [{ start: 1.13, end: 4 }] };
  const f = fixture(t, { duration, ids: ['a', 'b'], segments });
  const native = createStore(f.environment);
  native.setDuration(duration); native.setSpeakerSegments(segments);
  for (const id of ['a', 'b']) native.setTrackDuration(id, duration);
  f.attach(); f.media.play();
  for (const seconds of [0.07, 0.13, 0.31, 0.61, 0.17, 0.59]) {
    f.advance(seconds);
    native.recordTime('a', f.media.currentTime, duration, true, f.wall);
    assert.deepEqual([...f.store.timeline], [...native.timeline]);
    assert.deepEqual([...f.store.trackFor('a').heard], [...native.trackFor('a').heard]);
    assert.deepEqual(f.store.getSnapshot(), native.getSnapshot());
  }
  f.media.pause();
  assertNativeSnapshot(f);
});

test('current native speaker-gap insertion order remains exact for unsorted annotation spans', nativeFactoryOptions, t => {
  const f = fixture(t, { duration: 4, segments: { a: [
    { start: 2, end: 2.2 }, { start: 0, end: 0.2 }, { start: 2.2, end: 2.4 }
  ] } });
  f.attach();
  assert.equal(f.store.getSnapshot().speakers[0].gapCount, 3);
  assertNativeSnapshot(f);
  f.media.play(); f.advance(0.13); assertNativeSnapshot(f);
  f.media.currentTime = 2; f.advance(0.13); assertNativeSnapshot(f);
  f.advance(0.13); f.media.pause(); assertNativeSnapshot(f);
});

test('helper persistence round-trips through current native task-scoped load and retention metadata', nativeFactoryOptions, t => {
  const f = fixture(t, { segments: { a: [{ start: 0, end: 2 }] } });
  f.attach(); f.media.play(); f.advance(1.25, false); f.store.flush();
  const saved = JSON.parse(f.storage.get('tx-listen-coverage:task-a'));
  assert.equal(saved.reviewActionId, 'task-a');
  assert.equal(typeof saved.savedAt, 'number');
  assert.equal(f.storage.has('tx-listen-coverage'), false, 'Never recreate the obsolete single-task authority');
  const native = createStore(f.environment);
  native.setDuration(30); native.setTrackDuration('a', 30); native.setSpeakerSegments(f.store.segments);
  native.load('task-a');
  assert.deepEqual([...native.timeline], [...f.store.timeline]);
  assert.deepEqual([...native.trackFor('a').heard], [...f.store.trackFor('a').heard]);
  assert.deepEqual(native.getSnapshot(), f.store.getSnapshot());
  native.load('task-b');
  assert.equal(native.timeline.size, 0, 'A different task cannot inherit this task’s listening');
  native.load('task-a');
  assert.ok(native.timeline.has(12), 'Switching tasks retains the successful task checkpoint');
});

test('current native storage merges update existing Sets, required gaps and subsequent persistence', nativeFactoryOptions, t => {
  const f = fixture(t, { duration: 6, segments: { a: [{ start: 2, end: 3 }] } });
  f.attach(); f.media.play(); f.advance(0.5);
  const timeline = f.store.timeline, heard = f.store.trackFor('a').heard;
  const incoming = JSON.stringify({ reviewActionId: 'task-a', timeline: [[20, 29]], tracks: { a: [[20, 29]] }, savedAt: Date.now() });
  const before = f.store.getSnapshot();
  f.store.mergeStored('tx-listen-coverage:task-b', incoming);
  assert.equal(f.store.getSnapshot(), before);
  f.store.mergeStored('tx-listen-coverage:task-a', incoming);
  assert.equal(f.store.timeline, timeline);
  assert.equal(f.store.trackFor('a').heard, heard);
  assert.equal(f.store.getSnapshot().speakers[0].percent, 100);
  assertNativeSnapshot(f);
  f.store.flush();
  const native = createStore(f.environment); native.setDuration(6); native.load('task-a');
  assert.deepEqual([...native.timeline].sort((a, b) => a - b), [...timeline].sort((a, b) => a - b));
  assert.deepEqual([...native.trackFor('a').heard].sort((a, b) => a - b), [...heard].sort((a, b) => a - b));
});

test('multi-second and high-rate listening intentionally exceed the current native strict rejection', nativeFactoryOptions, t => {
  const f = fixture(t);
  const native = createStore(f.environment); native.setDuration(30); native.setTrackDuration('a', 30);
  f.attach(); f.media.play(); f.advance(6.2); f.media.pause();
  native.recordTime('a', 6.2, 30, true, 6200);
  assert.equal(native.timeline.size, 0, 'Current native rejects a real interval above two seconds');
  assert.ok(f.store.timeline.has(61), 'The explicitly more-lax helper retains actual multi-second progress');
  f.media.currentTime = 10; f.media.playbackRate = 3; f.media.play(); f.advance(0.5); f.media.pause();
  native.recordTime('a', 10, 30, false, 6200);
  native.recordTime('a', 11.5, 30, true, 6700);
  assert.equal(native.timeline.size, 0, 'Current native’s fixed 1.25x wall-clock bound also rejects 3x');
  assert.ok(f.store.timeline.has(114), 'The helper bounds credit at the actual selected playback rate');
  assertNativeSnapshot(f);
});

test('advancing native media credits a multi-second UI stall including the endpoint before pause', nativeFactoryOptions, t => {
  const f = fixture(t); f.attach(); f.media.play();
  f.advance(6.2, false); f.media.pause();
  assert.ok(f.store.timeline.has(61));
  assert.equal(f.store.timeline.has(64), false);
  assertNativeSnapshot(f);
  assert.equal(f.writes.length, 1);
  assert.equal(f.timers.size, 0);
});

test('seeks, loop jumps, pause, mute, zero volume and source replacement never create connecting coverage', nativeFactoryOptions, t => {
  const f = fixture(t, { duration: 60 }); f.attach(); f.media.play();
  f.advance(1, false); f.media.currentTime = 10;
  assert.equal(f.store.timeline.has(50), false);
  f.advance(1); f.media.muted = true;
  f.advance(5); f.media.muted = false;
  f.advance(1); f.media.volume = 0;
  f.advance(5); f.media.volume = 1;
  f.advance(1); f.media.pause();
  f.advance(5); f.media.play(); f.media.currentTime = 2;
  f.advance(1); f.media.src = 'native-enhanced';
  f.advance(8); f.ready(); f.media.currentTime = 30; f.media.play();
  f.advance(1); f.lease.flush();
  for (const bin of [50, 125, 185, 245, 65, 85]) assert.equal(f.store.timeline.has(bin), false, `bin ${bin} was never audible`);
  for (const bin of [5, 105, 165, 225, 25, 305]) assert.ok(f.store.timeline.has(bin), `bin ${bin} was audible`);
  assertNativeSnapshot(f);
});

test('rate changes preserve old endpoints and use actual media progress at every selected speed', nativeFactoryOptions, t => {
  const f = fixture(t, { duration: 120 }); f.attach(); f.media.play();
  let expected = 0;
  for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
    const position = f.media.currentTime;
    f.media.playbackRate = rate;
    assert.equal(f.media.currentTime, position);
    f.advance(2, false); expected += 2 * rate;
  }
  f.media.pause();
  assert.ok(f.store.timeline.has(Math.floor((expected - 0.1) / 0.1)));
  assert.equal(f.store.timeline.has(Math.ceil((expected + 0.2) / 0.1)), false);
  assert.equal(f.store.getSnapshot().gaps[0].start > expected - 0.1, true);
  assertNativeSnapshot(f);
});

test('monotonic elapsed time bounds positive media-clock jumps but never supplies missing progress', nativeFactoryOptions, t => {
  const f = fixture(t); f.attach(); f.media.play();
  f.media._time = 10; f.wall += 100; f.media.emit('timeupdate');
  assert.equal(f.store.timeline.size, 0, 'An unannounced impossible clock jump is not listening');
  f.wall += 10000; f.media.emit('timeupdate');
  assert.equal(f.store.timeline.size, 0, 'A stationary clock is not listening');
  f.advance(1, false); f.media.pause();
  assert.ok(f.store.timeline.has(105));
  assert.equal(f.store.timeline.has(50), false);
  assertNativeSnapshot(f);
});

for (const { rate, stationaryMs, catchupMs } of [
  { rate: 1, stationaryMs: 80, catchupMs: 120 },
  { rate: 3, stationaryMs: 40, catchupMs: 60 }
]) test(`repeated quantized native clock readings retain playback allowance at ${rate}x`, nativeFactoryOptions, t => {
  const f = fixture(t); f.attach(); f.media.playbackRate = rate; f.media.play();
  f.wall = stationaryMs;
  f.media.emit('timeupdate');
  f.media.emit('timeupdate');
  assert.equal(f.store.timeline.size, 0, 'Callbacks without media progress cannot supply listening');
  f.wall = catchupMs;
  f.media._time = catchupMs / 1000 * rate;
  f.media.emit('timeupdate');
  assert.ok(f.store.timeline.has(1), 'The clock catch-up includes playback before its final callback interval');
  assert.equal(f.store.timeline.has(2), false, 'Elapsed playback allowance never invents media progress');
  f.media.pause();
  assertNativeSnapshot(f);
});

test('quantized clock allowance cannot cross mute, seek or rate boundaries', nativeFactoryOptions, t => {
  const f = fixture(t); f.attach(); f.media.play();
  f.wall = 80; f.media.emit('timeupdate');
  f.media.muted = true;
  f.wall = 120; f.media._time = 0.12; f.media.emit('timeupdate');
  assert.equal(f.store.timeline.size, 0);
  f.media.muted = false;
  f.wall = 200; f.media.emit('timeupdate');
  f.media.currentTime = 10;
  f.wall = 240; f.media._time = 10.04; f.media.emit('timeupdate');
  assert.equal(f.store.timeline.has(50), false, 'A seek must not spend earlier clock allowance');
  f.wall = 320; f.media.emit('timeupdate');
  f.media.playbackRate = 3;
  f.wall = 340; f.media._time = 10.22; f.media.emit('timeupdate');
  assert.equal(f.store.timeline.has(102), false, 'A rate boundary starts a new playback allowance');
  assertNativeSnapshot(f);
});

test('natural end credits only the native final position even when delivery is delayed', nativeFactoryOptions, t => {
  const f = fixture(t, { duration: 10.03 }); f.attach(); f.media.play();
  f.advance(12, false); f.media.finish();
  assert.equal(f.store.getSnapshot().percent, 100);
  assert.equal(f.store.timeline.size, 101);
  assertNativeSnapshot(f);
});

test('the native inclusive bins and last-half-second tail are unchanged for fractional durations', nativeFactoryOptions, t => {
  const f = fixture(t, { duration: 10.03 }); f.attach(); f.media.play();
  f.advance(9.6, false); f.media.pause();
  assert.equal(f.store.getSnapshot().percent, 100);
  assert.equal(f.store.timeline.size, 101);
  assertNativeSnapshot(f);
});

test('waiting, seeking, insufficient readyState and stale tasks cannot gain wall-time credit', nativeFactoryOptions, t => {
  const f = fixture(t); f.attach(); f.media.play();
  f.advance(1, false); f.media.stalled = true; f.media.readyState = 1; f.media.emit('waiting');
  f.advance(20); assert.equal(f.store.timeline.has(15), false);
  f.media.readyState = 4; f.media.stalled = false; f.media.emit('playing');
  f.advance(1);
  f.media.seeking = true; f.media._time = 10; f.media.emit('seeking');
  f.advance(10); f.media.seeking = false; f.media.emit('seeked');
  f.advance(1);
  assert.equal(f.store.timeline.has(50), false);
  assert.ok(f.store.timeline.has(105));
  f.current = false; f.advance(9); f.media.pause();
  assert.equal(f.store.timeline.has(120), false);
  assertNativeSnapshot(f);
});

test('a replaced decoded buffer and an in-place source reload cannot connect listening spans', nativeFactoryOptions, t => {
  const f = fixture(t); f.attach(); f.media.play(); f.advance(1);
  f.waves.get('a').decoded = { duration: 30 };
  f.advance(3);
  assert.equal(f.store.timeline.has(20), false);
  f.advance(1); f.media.load(); f.advance(10); f.ready();
  f.media.currentTime = 10; f.media.play(); f.advance(1); f.media.pause();
  assert.ok(f.store.timeline.has(45));
  assert.ok(f.store.timeline.has(105));
  assert.equal(f.store.timeline.has(65), false);
  assertNativeSnapshot(f);
});

test('native pause/end ordering retains final credit when timeupdate is delivered first', nativeFactoryOptions, t => {
  const f = fixture(t, { duration: 10 }); f.attach(); f.media.play();
  f.advance(2, false); f.media.paused = true; f.media.emit('timeupdate'); f.media.emit('pause');
  assert.ok(f.store.timeline.has(19));
  f.media.play(); f.advance(20, false);
  f.media.paused = true; f.media.ended = true; f.media.emit('timeupdate'); f.media.emit('ended');
  assert.equal(f.store.getSnapshot().percent, 100);
  assertNativeSnapshot(f);
});

test('only actual advancement below the rate-aware monotonic bound earns coverage', nativeFactoryOptions, t => {
  const f = fixture(t); f.attach(); f.media.play(); f.media.playbackRate = 2;
  f.wall += 10000; f.media._time = 0.5; f.media.emit('timeupdate'); f.media.pause();
  assert.ok(f.store.timeline.has(4));
  assert.equal(f.store.timeline.has(10), false);
  assertNativeSnapshot(f);
});

test('native seeking notifications block even plausible forward jumps and backward loop jumps', nativeFactoryOptions, t => {
  const f = fixture(t); f.attach(); f.media.play(); f.advance(1, false);
  f.wall += 5000; f.media._time = 4; f.media.seeking = true; f.media.emit('seeking');
  f.media.seeking = false; f.media.emit('seeked'); f.advance(1);
  assert.equal(f.store.timeline.has(25), false);
  assert.ok(f.store.timeline.has(45));
  f.media.fastSeek(0); f.advance(1); f.media.pause();
  assert.ok(f.store.timeline.has(5));
  assert.equal(f.store.timeline.has(20), false);
  assertNativeSnapshot(f);
});

test('speaker requirements stay independent of union timeline coverage and annotation edits rebuild only the index', nativeFactoryOptions, t => {
  const f = fixture(t, { duration: 6.05, ids: ['a', 'b'], segments: { a: [{ start: 0, end: 2 }], b: [{ start: 2, end: 4 }] } });
  f.attach(); f.media.play(); f.advance(6.1); f.media.pause();
  assert.equal(f.store.getSnapshot().timelineGapCount, 0);
  assert.equal(f.store.getSnapshot().speakers.find(speaker => speaker.trackId === 'b').percent, 0);
  assertNativeSnapshot(f);
  const b = f.waves.get('b').media; b.currentTime = 2; b.play(); f.advance(2); b.pause();
  assert.equal(f.store.getSnapshot().percent, 100);
  assertNativeSnapshot(f);
  f.store.setSpeakerSegments({ a: [{ start: 0, end: 2 }], b: [{ start: 1, end: 4.5 }] });
  assert.ok(f.store.getSnapshot().speakers.find(speaker => speaker.trackId === 'b').gapCount > 0);
  assertNativeSnapshot(f);
});

test('incremental playback never scans old sets or required bins and snapshots stay stable without new bins', nativeFactoryOptions, t => {
  const f = fixture(t, { duration: 300, segments: { a: [{ start: 0, end: 300 }] } }); f.attach();
  f.store.timeline[Symbol.iterator] = () => { throw new Error('timeline full scan'); };
  f.store.required.get('a')[Symbol.iterator] = () => { throw new Error('required full scan'); };
  f.media.play(); f.advance(1);
  const snapshot = f.store.getSnapshot();
  f.media.emit('timeupdate');
  assert.equal(f.store.getSnapshot(), snapshot);
  f.advance(1); f.lease.flush();
  assert.ok(f.store.timeline.has(19));
});

test('writes are bounded during playback, getter reads do not cancel notifications, and native load receives flushed task data', nativeFactoryOptions, t => {
  const f = fixture(t); f.attach();
  let notifications = 0; f.store.subscribe(() => notifications++);
  f.media.play();
  for (let index = 0; index < 100; index++) { f.advance(0.02); f.store.getSnapshot(); f.runTimers(); }
  assert.ok(notifications > 0 && notifications <= 10);
  assert.ok(f.writes.length <= 1);
  f.advance(0.4); f.store.load('task-b');
  assert.equal(f.writes.at(-1).reviewActionId, 'task-a');
  assert.ok(f.writes.at(-1).timeline[0][1] >= 23);
  assert.equal(f.store.reviewActionId, 'task-b');
  assert.equal(f.store.timeline.size, 0);
  f.advance(5);
  assert.equal(f.store.timeline.size, 0);
});

test('teardown restores only owned native methods and releases timers and source listeners', nativeFactoryOptions, t => {
  const f = fixture(t); const descriptor = Object.getOwnPropertyDescriptor(f.media, 'currentTime'); f.attach();
  f.media.play(); f.advance(1);
  const foreign = () => 'new owner'; f.store.recordTime = foreign;
  f.lease.dispose();
  assert.equal(f.store.recordTime, foreign);
  assert.deepEqual(Object.getOwnPropertyDescriptor(f.media, 'currentTime'), descriptor);
  assert.equal(f.timers.size, 0);
  assert.equal([...f.media.events.values()].reduce((sum, listeners) => sum + listeners.size, 0), 1);
  assert.equal([...f.waves.get('a').events.values()].reduce((sum, listeners) => sum + listeners.size, 0), 0);
});

test('teardown restores layered source-helper accessors and leaves later media owners untouched', nativeFactoryOptions, t => {
  const f = fixture(t), layered = {};
  for (const key of ['currentTime', 'src']) {
    const native = Object.getOwnPropertyDescriptor(NativeMedia.prototype, key);
    Object.defineProperty(f.media, key, {
      configurable: true, enumerable: true,
      get() { return native.get.call(this); },
      set(value) { native.set.call(this, value); }
    });
    layered[key] = Object.getOwnPropertyDescriptor(f.media, key);
  }
  const nativePlay = f.media.play;
  f.media.play = function() { return nativePlay.call(this); };
  const helperPlay = f.media.play;
  f.attach(); f.media.play(); f.advance(1);
  const laterPause = () => {};
  f.media.pause = laterPause;
  f.lease.dispose();
  assert.deepEqual(Object.getOwnPropertyDescriptor(f.media, 'currentTime'), layered.currentTime);
  assert.deepEqual(Object.getOwnPropertyDescriptor(f.media, 'src'), layered.src);
  assert.equal(f.media.play, helperPlay);
  assert.equal(f.media.pause, laterPause);
});

test('wave destruction flushes its boundary once and releases native media observation', nativeFactoryOptions, t => {
  const f = fixture(t); f.attach(); f.media.play(); f.advance(2, false);
  const wave = f.waves.get('a');
  wave.emit('destroy');
  assert.ok(f.store.timeline.has(19));
  assert.equal(f.writes.length, 1);
  assert.equal(f.timers.size, 0);
  assert.equal([...wave.events.values()].reduce((sum, listeners) => sum + listeners.size, 0), 0);
  f.advance(5); f.media.pause(); f.lease.flush();
  assert.equal(f.store.timeline.has(40), false);
  assertNativeSnapshot(f);
});

test('an unownable backend fails before playback mutation and rolls back the store lease', nativeFactoryOptions, t => {
  const f = fixture(t);
  const native = Object.getOwnPropertyDescriptor(NativeMedia.prototype, 'currentTime');
  Object.defineProperty(f.media, 'currentTime', { ...native, configurable: false });
  assert.throws(() => f.attach());
  assert.equal(f.store.recordTime, f.originalRecord);
  assert.equal(f.store.timeline.size, 0);
  assert.equal(f.timers.size, 0);
  assert.equal(f.media.paused, true);
});

test('Fiber discovery requires the same real store in editor state and coverage props; lifecycle flush is authoritative', nativeFactoryOptions, t => {
  const f = fixture(t);
  const document = new EventTarget(); document.hidden = false;
  f.editor = { memoizedProps: { reviewActionId: 'task-a' }, memoizedState: { memoizedState: f.store },
    child: { memoizedProps: { coverage: f.store, onJumpToNextGap() {} } } };
  const saved = new Map(['window', 'document', 'coverageFixture'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, { window: f.environment, document, coverageFixture: f });
  let release;
  t.after(() => {
    release?.();
    for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  });
  assert.equal(readNativeCoverageBinding(document).store, f.store);
  const originalProps = f.editor.child.memoizedProps;
  f.editor.child.memoizedProps = { ...originalProps, coverage: {} };
  assert.throws(() => readNativeCoverageBinding(document), /does not match/);
  f.editor.child.memoizedProps = originalProps;
  release = installNativeCoveragePerformance();
  f.media.play(); f.advance(4, false);
  document.dispatchEvent(new Event('submit'));
  assert.ok(f.store.snapshot.percent >= 13);
  assert.equal(f.writes.length, 1);
  f.advance(1, false); document.hidden = true; document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(f.writes.length, 2);
  release(); release = null;
  assert.equal(f.commits.size, 0);
  assert.equal(f.store.recordTime, f.originalRecord);
});

test('coverage discovery never owns a gate-free view or a store whose task has not loaded', nativeFactoryOptions, t => {
  const f = fixture(t), document = new EventTarget();
  f.editor = { memoizedProps: { reviewActionId: 'task-a' }, memoizedState: { memoizedState: f.store }, child: null };
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'coverageFixture');
  globalThis.coverageFixture = f;
  t.after(() => { if (saved) Object.defineProperty(globalThis, 'coverageFixture', saved); else delete globalThis.coverageFixture; });
  assert.equal(readNativeCoverageBinding(document), null, 'Native read-only/admin/annotation views omit coverage props');
  f.editor.child = { memoizedProps: { coverage: f.store, onJumpToNextGap() {} } };
  f.store.load(null);
  assert.equal(readNativeCoverageBinding(document), null, 'The native passive load owns task activation');
  assert.equal(f.store.recordTime, f.originalRecord);
  assert.equal(f.media.paused, true);
});

test('captured WebAudio listening uses native ticks and never credits seeks, mute or an undecoded replacement', nativeFactoryOptions, async t => {
  const exports = nativeFactoryExports(nativeMediaModuleId);
  const f = fixture(t), wave = f.waves.get('a'), gain = { connect() {}, disconnect() {}, gain: { value: 1 } };
  const context = {
    get currentTime() { return f.wall / 1000; }, destination: {}, createGain: () => gain,
    createBufferSource: () => ({ playbackRate: { value: 1 }, connect() {}, disconnect() {}, start() {}, stop() {} }),
    decodeAudioData: async () => ({ duration: 30 })
  };
  const media = new exports.A(context);
  media.currentSrc = 'blob:original';
  media.buffer = { duration: 30 };
  wave.media = media;
  wave.getMediaElement = () => media;
  wave.getCurrentTime = () => media.currentTime;
  const advance = milliseconds => { f.wall += milliseconds; wave.emit('timeupdate'); };
  f.attach();
  assert.equal(media.readyState, undefined, 'the captured native WebAudio player is not HTML media');
  await media.play(); advance(1250);
  assert.ok(f.store.timeline.has(12), 'actual AudioContext-driven progress earns listening credit');
  media.muted = true; advance(2000); media.muted = false;
  assert.equal(f.store.timeline.has(20), false);
  media.currentTime = 10; advance(500);
  assert.equal(f.store.timeline.has(50), false, 'a genuine native seek cannot connect its skipped interval');
  assert.ok(f.store.timeline.has(104));
  const time = media.currentTime;
  media.playbackRate = 2; media.currentTime = time;
  advance(250);
  assert.ok(f.store.timeline.has(109), 'SoundTouch rate-and-position updates use the selected source-clock rate');
  const priorFetch = globalThis.fetch, download = Promise.withResolvers();
  globalThis.fetch = () => download.promise;
  t.after(() => { globalThis.fetch = priorFetch; });
  wave.emit('load'); media.src = 'blob:replacement'; wave.emit('ready');
  const before = [...f.store.timeline];
  advance(1000);
  assert.deepEqual([...f.store.timeline], before, 'waveform ready cannot credit the old media buffer for a new source');
  download.resolve(new Response(new Uint8Array([1, 2, 3])));
  for (let index = 0; index < 16; index++) await Promise.resolve();
  media.pause(); await media.play(); advance(250);
  assert.ok(f.store.timeline.size > before.length, 'the decoded native canplay source resumes real coverage');
  f.lease.dispose();
  assert.equal(media.listeners.canplay.size, 0);
  assert.equal(wave.events.get('timeupdate').size, 0);
  assert.equal(Object.hasOwn(media, 'currentTime'), false, 'teardown restores inherited native accessors');
});
