import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';
import { nativeFactorySource } from './fixtures/native-factory-source.mjs';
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
// Babel passes its initial decoder as explicit media before the streaming handoff.
class InitialMedia extends HTMLElement {
  constructor() {
    super('audio');
    Object.assign(this, { currentTime: 0, playbackRate: 1, volume: 1, muted: false, src: '', currentSrc: '', paused: true, seeking: false, ended: false });
  }
  play() { return Promise.resolve(); }
  pause() {}
  load() {}
  canPlayType() { return ''; }
}
Object.assign(globalThis, {
  window: Object.assign(new EventTarget(), { devicePixelRatio: 1, AbortController, setTimeout, clearTimeout, performance }),
  document: Object.assign(new EventTarget(), { documentElement: new HTMLElement('html'), createElement: tagName => new HTMLElement(tagName) }),
  Node, HTMLElement, requestAnimationFrame: () => 0, cancelAnimationFrame() {}
});

const Wave = new Function('AudioBuffer', `
  const exports = {};
  (${nativeFactorySource(99407)})({}, exports, {
    d(target, definitions) { for (const [name, get] of Object.entries(definitions)) Object.defineProperty(target, name, { get }); }
  });
  return exports.Z;
`)({ prototype: {} });
const { createNativeWaveAdapters } = await importBundle({ entryPoints: ['src/content/native-render-wave.ts'], bundle: true,
  format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });

const SAMPLE_RATE = 32000, FRAMES = 96000;
const babelDelay = rate => rate === 1 ? 0 : 0.1;
const flush = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };

async function handedOffWave(t, adapter) {
  const context = { sampleRate: SAMPLE_RATE, currentTime: 0, baseLatency: 0, state: 'running', destination: {},
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
    createStereoPanner: () => ({ pan: { value: 0 }, connect() {}, disconnect() {} }) };
  const clock = new Clock(context);
  // Babel's handoff installs its SoundTouch latency table on the shared clock.
  clock.setProcessingDelay(babelDelay);
  const pcm = new Pcm('https://audio.example/rec-a.wav', { sampleRate: SAMPLE_RATE, channels: 1, bytesPerFrame: 4, encoding: 'float32' },
    44, FRAMES, new Uint8Array(new Float32Array(FRAMES).buffer), { read: () => new Promise(() => {}), cancel() {} }, new AbortController());
  await pcm.pump();
  const NativeWave = adapter ? adapter.adaptImport(Wave) : Wave;
  const wave = NativeWave.create({ container: document.createElement('div'), media: new InitialMedia() });
  await null;
  // Babel's handoff: swap in the streaming player, then load its URL with preview peaks.
  const media = new Media(clock, pcm);
  wave.setMediaElement(media);
  media.joinClock();
  await wave.load(media.src, [new Float32Array(64)], FRAMES / SAMPLE_RATE);
  t.after(() => { clock.pause(); adapter?.release(); });
  return { wave, media };
}

test('Babel\'s streaming player alone leaves WaveSurfer without a duration and stuck seeking', async t => {
  const { wave, media } = await handedOffWave(t, null);
  assert.equal(wave.getDuration(), 3);
  assert.equal(wave.getState().duration.value, 0, 'the hover label multiplies by this duration');
  media.currentTime = 1;
  await flush();
  assert.equal(wave.getState().isSeeking.value, true);
});

test('streaming players publish their duration and settle each seek', async t => {
  const { wave, media } = await handedOffWave(t, createNativeWaveAdapters(() => {}));
  assert.equal(wave.getState().duration.value, 3);
  media.currentTime = 1;
  assert.equal(wave.getState().isSeeking.value, true);
  await flush();
  assert.equal(wave.getState().isSeeking.value, false, 'later timeupdates are playback, not more seeks');
  assert.equal(wave.getCurrentTime(), 1);
});

// Babel's SoundTouchNode export: a processor-named AudioWorkletNode with a stretch-parameter port API.
class SoundTouchNode {
  static processorName = 'soundtouch-processor';
  stretch = [];
  setStretchParameters(params) { this.stretch.push(params); }
}

test('each pitch-preserving SoundTouch node Babel connects gets speech stretch parameters', async t => {
  const adapter = createNativeWaveAdapters(() => {});
  const { media } = await handedOffWave(t, adapter);
  // Babel's connectNewProcessor: gain -> fresh SoundTouchNode on every play, seek and speed change.
  const nodes = [new SoundTouchNode(), new SoundTouchNode()];
  for (const node of nodes) media.getGainNode().connect(node);
  media.getGainNode().connect(media.context.destination);
  const speech = { sequenceMs: 40, seekWindowMs: 15, overlapMs: 8, quickSeek: false };
  assert.deepEqual(nodes.map(node => node.stretch), [[speech], [speech]]);
  // The shared clock compensates the shorter speech latency, not Babel's music-default table.
  assert.equal(media.clock.processingDelay(1), 0);
  assert.equal(media.clock.processingDelay(0.5), 0.0401);
  assert.ok(Math.abs(media.clock.processingDelay(1.75) - 0.05685) < 1e-9);
  adapter.release();
  assert.equal(media.clock.processingDelay, babelDelay);
  const later = new SoundTouchNode();
  media.getGainNode().connect(later);
  assert.deepEqual(later.stretch, [], 'released adapters leave Babel\'s processor defaults');
});
