import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { nativeFactorySource } from './fixtures/native-factory-source.mjs';
import { createNativeWave } from './fixtures/pitch-preserving-audio.mjs';

const bundle = await build({ entryPoints: ['src/content/native-waveform-readiness.ts'], bundle: true,
  write: false, format: 'esm', platform: 'browser', logLevel: 'silent' });
const source = bundle.outputFiles[0].text;
const first = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const second = await import(`data:text/javascript;base64,${Buffer.from(source + '\n// independent MAIN bundle').toString('base64')}`);

class Wave {
  decoded = null;
  calls = [];
  listeners = new Map();
  getDecodedData() { return this.decoded; }
  zoom(value) {
    if (!this.decoded) throw new Error('No audio loaded');
    this.calls.push(value);
    this.emit('zoom', value);
  }
  on(name, listener) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(listener);
    return () => this.un(name, listener);
  }
  un(name, listener) { this.listeners.get(name)?.delete(listener); }
  emit(name, ...args) { for (const listener of [...this.listeners.get(name) || []]) listener(...args); }
}

test('native ready zoom synchronization waits for the other decoded lane without polling', () => {
  const a = new Wave(), b = new Wave();
  a.on('ready', () => a.zoom(100));
  a.on('zoom', value => b.zoom(value));
  const release = first.acquireNativeZoomReadiness(b);
  a.decoded = {};
  a.emit('ready');
  assert.deepEqual(a.calls, [100]);
  assert.deepEqual(b.calls, [], 'an unloaded lane cannot receive a renderer zoom');
  b.zoom(250);
  b.decoded = {};
  b.emit('ready');
  assert.deepEqual(b.calls, [250], 'the latest requested zoom is applied on actual readiness');
  release();
});

test('a newer native ready-handler zoom supersedes the earlier queued value', () => {
  const wave = new Wave();
  wave.on('ready', () => wave.zoom(300));
  const release = first.acquireNativeZoomReadiness(wave);
  wave.zoom(100);
  wave.decoded = {};
  wave.emit('ready');
  assert.deepEqual(wave.calls, [300]);
  release();
});

test('independent owners share one native guard and release pending work without stale replay', () => {
  const wave = new Wave(), original = wave.zoom;
  const a = first.acquireNativeZoomReadiness(wave);
  const b = second.acquireNativeZoomReadiness(wave);
  const wrapped = wave.zoom;
  wave.zoom(200);
  a();
  assert.equal(wave.zoom, wrapped);
  b();
  assert.equal(wave.zoom, original);
  assert.equal(Object.hasOwn(wave, 'zoom'), false);
  wave.decoded = {};
  wave.emit('ready');
  assert.deepEqual(wave.calls, []);
  assert.equal(wave.listeners.get('ready').size, 0);
  a(); b();
});

test('destroyed or invalid native readiness cannot replay zoom or hide a failure', () => {
  const wave = new Wave(), original = wave.zoom;
  const release = first.acquireNativeZoomReadiness(wave);
  wave.zoom(100);
  assert.throws(() => wave.emit('ready'), /no decoded audio/);
  wave.emit('destroy');
  assert.equal(wave.zoom, original);
  wave.decoded = {};
  wave.emit('ready');
  assert.deepEqual(wave.calls, []);
  release();
  const unsupported = new Wave();
  unsupported.un = undefined;
  assert.throws(() => first.acquireNativeZoomReadiness(unsupported), /notifications are unavailable/);
  assert.equal(unsupported.zoom, original);
});

const WebAudioPlayer = new Function(`
  const exports = {}, require = { d(target, definitions) {
    for (const [name, get] of Object.entries(definitions)) Object.defineProperty(target, name, { get });
  } };
  (${nativeFactorySource(9852)})({}, exports, require);
  return exports.Z;
`)();

test('captured native WebAudio ready cannot reuse its old buffer while the separate media decoder is pending', async t => {
  const priorFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = priorFetch; });
  const decode = Promise.withResolvers(), entered = Promise.withResolvers(), played = [];
  globalThis.fetch = async () => new Response(new Uint8Array([1, 2, 3]));
  const gain = { connect() {}, disconnect() {}, gain: { value: 1 } };
  const context = {
    currentTime: 0, destination: {}, createGain: () => gain,
    decodeAudioData() { entered.resolve(); return decode.promise; },
    createBufferSource() {
      return { playbackRate: { value: 1 }, connect() {}, disconnect() {}, stop() {},
        start() { played.push(this.buffer); } };
    }
  };
  const media = new WebAudioPlayer(context);
  const oldAudio = { duration: 2 }, newAudio = { duration: 2 };
  media.buffer = oldAudio;
  media.currentSrc = 'blob:old';
  const wave = { getMediaElement: () => media };
  let waveReady = false, admitted = 0;
  const readiness = first.acquireNativeSourceReadiness(wave, () => {
    if (waveReady && readiness.isReady()) { admitted++; void media.play(); }
  });
  assert.equal(readiness.isReady(), true, 'an unchanged decoded source needs no new event');
  media.src = 'blob:new';
  await entered.promise;
  assert.equal(media.buffer, oldAudio, 'the deployed setter retains the old PCM until its decoder completes');
  waveReady = true;
  assert.equal(readiness.isReady(), false, 'WaveSurfer ready is not WebAudio canplay');
  assert.deepEqual(played, []);
  decode.resolve(newAudio);
  for (let index = 0; index < 12; index++) await Promise.resolve();
  assert.equal(admitted, 1);
  assert.deepEqual(played, [newAudio], 'resumed native play uses only the newly decoded source');
  assert.equal(readiness.isReady(), true);
  readiness.release();
  assert.equal(media.listeners.canplay.size, 0);
});

test('native media readiness releases its exact listener and fails closed if the player is replaced', () => {
  const context = { createGain: () => ({ connect() {} }), destination: {} };
  const media = new WebAudioPlayer(context);
  let current = media, notifications = 0;
  const readiness = first.acquireNativeSourceReadiness({ getMediaElement: () => current }, () => notifications++);
  current = new WebAudioPlayer(context);
  assert.throws(() => readiness.isReady(), /player was replaced/);
  readiness.release(); readiness.release();
  media.emit('canplay');
  assert.equal(notifications, 0);
  assert.equal(media.listeners.canplay.size, 0);
  assert.equal(first.acquireNativeSourceReadiness({ getMediaElement: () => ({ src: 'html.wav' }) }, () => {}), null,
    'ordinary HTML media retains its own asynchronous play boundary');
});

test('same-clock source handoff keeps real native seeking available while src temporarily clears its duration', () => {
  const media = new WebAudioPlayer({ createGain: () => ({ connect() {}, gain: { value: 1 } }), destination: {}, currentTime: 0 });
  media.buffer = { duration: 12 };
  media.currentSrc = 'blob:old';
  const wave = createNativeWave(media), seeks = [];
  const releaseSeek = wave.on('seeking', time => seeks.push(time));
  const readiness = first.acquireNativeSourceReadiness(wave, () => {}, 12);
  media.removeAttribute('src');
  assert.equal(media.buffer, null);
  assert.equal(wave.getDuration(), 12, 'duration remains the validated source duration, not temporary decoder emptiness');
  wave.seekTo(6.25 / wave.getDuration());
  assert.equal(media.currentTime, 6.25);
  assert.deepEqual(seeks, [6.25], 'only the captured native media setter emits the seek');
  readiness.release();
  assert.equal(Object.hasOwn(media, 'duration'), false);
  assert.equal(wave.getDuration(), 0);
  releaseSeek();
  wave.unsubscribePlayerEvents();
});

test('a newer duration owner survives source readiness teardown', () => {
  const media = new WebAudioPlayer({ createGain: () => ({ connect() {} }), destination: {} });
  const readiness = first.acquireNativeSourceReadiness({ getMediaElement: () => media }, () => {}, 12);
  const newer = () => 24;
  Object.defineProperty(media, 'duration', { configurable: true, get: newer });
  readiness.release();
  assert.equal(Object.getOwnPropertyDescriptor(media, 'duration').get, newer);
});
