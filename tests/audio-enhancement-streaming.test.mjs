import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { AudioWorkerFixture } from './fixtures/audio-enhancement-worker.mjs';
import { nativeFactoryOptions } from './fixtures/native-factory-source.mjs';

const { fixture, audioBuffer } = nativeFactoryOptions.skip ? {} : await import('./fixtures/native-streaming.mjs');

function wav(sample, frames = 96000) {
  const bytes = new ArrayBuffer(44 + frames * 2), view = new DataView(bytes);
  for (const [offset, text] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  }
  view.setUint32(4, bytes.byteLength - 8, true); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 32000, true);
  view.setUint32(28, 64000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  view.setUint32(40, frames * 2, true);
  for (let i = 0; i < frames; i++) view.setInt16(44 + i * 2, sample, true);
  return bytes;
}
const hash = async bytes => Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
const runtime = fileURLToPath(import.meta.resolve('@nominy/babel-babel-runtime'));
const bundle = await build({ entryPoints: ['src/content/audio-enhancement-bridge.ts'], bundle: true,
  format: 'esm', platform: 'browser', write: false, logLevel: 'silent', plugins: [{ name: 'native-editor-discovery', setup(builder) {
    builder.onResolve({ filter: /^@nominy\/babel-babel-runtime$/ }, () => ({ path: 'editor', namespace: 'streaming-test' }));
    builder.onLoad({ filter: /.*/, namespace: 'streaming-test' }, () => ({ loader: 'js', resolveDir: process.cwd(), contents: `
      export * from ${JSON.stringify(runtime)};
      export const findBabelEditorFiber = () => globalThis.__streamingEditor.fiber;
      export const readBabelEditorState = () => globalThis.__streamingEditor.state;
      export const readBabelSessionState = () => ({ reviewActionId: 'stream-task', readOnly: false });
      export const parseBabelRoute = () => ({ isTranscriptionRoute: true, reviewActionId: 'stream-task' });
      export const subscribeBabelEditorCommits = () => () => {};
    ` }));
  } }] });
const bridgeUrl = `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`;

for (const [playing, downloading] of [[false, false], [true, false], [false, true]]) test(`streaming enhancement preserves native pair and restores Original (${playing ? 'playing' : 'paused'}${downloading ? ', generated while Babel is still downloading' : ''})`, nativeFactoryOptions, async t => {
  const saved = new Map();
  function install(key, value) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  let facade;
  t.after(async () => {
    try { await facade?.dispose(); }
    finally { for (const [key, value] of saved) value ? Object.defineProperty(globalThis, key, value) : delete globalThis[key]; }
  });
  const { ctx, clock, entries } = await fixture({ tracks: 2 });
  t.after(() => clock.pause());
  const originals = [wav(2048), wav(4096)], enhanced = [wav(8192), wav(-16384)];
  const tracks = entries.map(({ media }, index) => ({ id: `lane-${index}`, label: `Lane ${index}`, audioUrl: media.src }));
  for (let i = 0; i < entries.length; i++) await entries[i].wave.load(tracks[i].audioUrl, [entries[i].pcm.channels[0].slice()], 3);
  const registry = Object.fromEntries(entries.map(({ wave }, index) => [tracks[index].id, { wavesurfer: wave }]));
  install('__streamingEditor', { state: { reviewActionId: 'stream-task', tracks }, fiber: { memoizedState: { memoizedState: { current: registry } } } });
  const listeners = new Map(), messages = [], attributes = new Map();
  const window = { location: { origin: 'https://babel.test', href: 'https://babel.test/transcription?reviewActionId=stream-task' },
    setTimeout, clearTimeout,
    fetch: async input => new Response(originals[tracks.findIndex(track => track.audioUrl === String(input))]),
    addEventListener(name, listener) { const list = listeners.get(name) ?? new Set(); list.add(listener); listeners.set(name, list); },
    removeEventListener(name, listener) { listeners.get(name)?.delete(listener); },
    dispatchEvent() {}, postMessage(data) { messages.push(data); },
    BabelMods: { unsafe: { services: { provide: () => ({ dispose() {} }) } } }
  };
  install('window', window); install('fetch', (...args) => window.fetch(...args));
  install('document', { documentElement: { getAttribute: key => attributes.get(key), setAttribute: (key, value) => attributes.set(key, value), removeAttribute: key => attributes.delete(key) } });
  install('CustomEvent', class { constructor(type, options) { this.type = type; this.detail = options.detail; } });
  install('Worker', AudioWorkerFixture);
  let beforeDecode;
  ctx.decodeAudioData = async bytes => {
    const view = new DataView(bytes), sample = view.getInt16(44, true) / 32768;
    await beforeDecode?.();
    return audioBuffer([new Float32Array((bytes.byteLength - 44) / 2).fill(sample)]);
  };
  clock.seek(0.75); clock.setRate(1.5);
  entries[0].media.muted = true; entries[1].media.volume = 0.4; entries[1].media.pannerNode.pan.value = -0.6;
  if (playing) clock.play();
  const bridge = await import(bridgeUrl);
  bridge.initAudioEnhancementBridge('fixture-worker');
  facade = window.__babelHelperAudioEnhancementBridge;
  await facade.setEnabled(true);
  if (downloading) {
    // Babel's streaming reader has not delivered every Original frame yet.
    for (const { pcm } of entries) { pcm.complete = false; pcm.framesAvailable = pcm.totalFrames - 1; }
    const generating = facade.generate();
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(facade.getState().status, 'processing', facade.getState().message);
    assert.match(facade.getState().message, /finish downloading/);
    assert.equal(messages.some(message => message.type === 'sources-ready'), false);
    for (const { pcm } of entries) { pcm.framesAvailable = pcm.totalFrames; pcm.complete = true; pcm.emit('complete'); }
    await generating;
  } else {
    await facade.generate();
  }
  const sources = messages.find(message => message.type === 'sources-ready');
  assert.ok(sources, facade.getState().message);
  await facade.selectStrength(100);
  const command = { source: 'babel-helper-audio-enhancement-command', type: 'install',
    sessionId: sources.sessionId, taskId: sources.taskId, variantKey: 'a'.repeat(64), model: 'fixture', cacheStatus: 'hit',
    tracks: await Promise.all(sources.tracks.map(async (track, index) => ({ ...track, bytes: enhanced[index],
      mimeType: 'audio/wav', totalBytes: enhanced[index].byteLength, chunkCount: 1, wavSha256: await hash(enhanced[index]) }))) };
  const installed = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(facade.getState().message)), 3000);
    const post = window.postMessage;
    window.postMessage = data => {
      post(data);
      if (data.type === 'state' && ['ready', 'error'].includes(data.state.status)) { clearTimeout(timeout); resolve(); }
    };
  });
  for (const listener of listeners.get('message') || []) listener({ source: window, origin: window.location.origin, data: command });
  await installed;
  assert.equal(facade.getState().status, 'ready', facade.getState().message);
  assert.deepEqual(entries.map(({ pcm }) => pcm.channels[0][0]), [0.25, -0.5]);
  assert.equal(clock.members.size, 2);
  assert.equal(clock.paused, !playing);
  assert.equal(clock.currentTime, 0.75);
  assert.equal(clock.rate, 1.5);
  assert.equal(entries[0].media.muted, true);
  assert.equal(entries[1].media.volume, 0.4);
  assert.equal(entries[1].media.pannerNode.pan.value, -0.6);
  assert.ok(entries.every(({ media, pcm }) => !media.released && !pcm.controller.signal.aborted));
  if (playing) assert.deepEqual(entries.map(({ media }) => media.sources[0].buffer.getChannelData(0)[0]), [0.25, -0.5]);
  await facade.selectStrength(50);
  assert.deepEqual(entries.map(({ pcm }) => pcm.channels[0][0]), [0.15625, -0.1875]);
  if (!playing) {
    const renderer = entries[1].wave.renderer;
    const render = renderer.render;
    renderer.render = function(...args) {
      renderer.render = render;
      throw new Error('Second streaming waveform redraw failed');
    };
    await facade.selectStrength(100);
    assert.equal(facade.getState().status, 'error');
    assert.equal(facade.getState().strength, 50);
    assert.deepEqual(entries.map(({ pcm }) => pcm.channels[0][0]), [0.15625, -0.1875]);
    assert.equal(clock.paused, true);
    assert.equal(clock.members.size, 2);
    await facade.selectStrength(100);
    assert.equal(facade.getState().status, 'ready', facade.getState().message);
    assert.deepEqual(entries.map(({ pcm }) => pcm.channels[0][0]), [0.25, -0.5]);
  }
  // Pausing either lane during preparation is a shared-clock intent. The other
  // lane must not resurrect playback when the selected pair commits.
  if (playing) {
    let paused = false;
    beforeDecode = async () => { if (!paused) { paused = true; entries[0].wave.pause(); entries[0].wave.setTime(1.25); } };
    await facade.selectStrength(100);
    beforeDecode = undefined;
    assert.equal(clock.paused, true);
    assert.equal(clock.currentTime, 1.25);
  }
  await facade.setEnabled(false);
  assert.deepEqual(entries.map(({ pcm }) => pcm.channels[0][0]), [0.0625, 0.125]);
  assert.equal(clock.members.size, 2);
  clock.play();
  assert.deepEqual(entries.map(({ media }) => media.sources[0].buffer.getChannelData(0)[0]), [0.0625, 0.125]);
  clock.pause();
});
