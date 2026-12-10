import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';
import { AudioWorkerFixture } from './fixtures/audio-enhancement-worker.mjs';
import { nativeFactoryOptions } from './fixtures/native-factory-source.mjs';

const { fixture } = nativeFactoryOptions.skip ? {} : await import('./fixtures/native-streaming.mjs');

const TASK = 'task-a';
const FRAMES = 96000, SAMPLE_RATE = 32000;
const PLAY_ALL = '[aria-label="Play all tracks"], [aria-label="Pause all tracks"]';

const runtime = { name: 'compat-enhancement-runtime', setup(build) {
  build.onResolve({ filter: /^@nominy\/babel-babel-runtime$/ }, () => ({ path: 'runtime', namespace: 'compat-enhancement' }));
  build.onLoad({ filter: /.*/, namespace: 'compat-enhancement' }, () => ({ contents: `
    const task = () => globalThis.enhancementTask;
    export const parseBabelRoute = () => ({ isTranscriptionRoute: true, reviewActionId: task().id });
    export const readBabelEditorState = () => ({ reviewActionId: task().id, tracks: task().tracks });
    export const readBabelSessionState = () => ({ reviewActionId: task().id, readOnly: task().readOnly });
    export const findBabelEditorFiber = () => task().fiber;
    export const readBabelPlaybackBindings = () => null;
    export const subscribeBabelEditorCommits = listener => {
      if (task().commitsBroken) throw new Error('Babel editor root is unavailable.');
      task().commits.add(listener);
      return () => task().commits.delete(listener);
    };
  ` }));
} };
const { ENHANCEMENT_COMPAT_PROBES: probes } = await importBundle({
  entryPoints: ['src/content/compat/enhancement-probes.ts'], bundle: true, format: 'esm', platform: 'browser',
  write: false, logLevel: 'silent', plugins: [runtime]
}, { key: `${runtime.name}:enhancement-probes` });

/** A RIFF WAV like Babel serves: mono float32, optionally WAVE_FORMAT_EXTENSIBLE or with a chunk after the PCM. */
function wav({ frames = FRAMES, format = 3, trailer = 0 } = {}) {
  const fmtSize = format === 65534 ? 40 : 16;
  const dataOffset = 20 + fmtSize + 8;
  const bytes = new Uint8Array(dataOffset + frames * 4 + (trailer ? 8 + trailer : 0));
  const view = new DataView(bytes.buffer);
  const text = (offset, value) => { for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i); };
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, fmtSize, true); view.setUint16(20, format, true); view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true); view.setUint32(28, SAMPLE_RATE * 4, true); view.setUint16(32, 4, true); view.setUint16(34, 32, true);
  if (format === 65534) { view.setUint16(36, 22, true); view.setUint16(38, 32, true); view.setUint32(40, 4, true); view.setUint16(44, 3, true); }
  text(dataOffset - 8, 'data'); view.setUint32(dataOffset - 4, frames * 4, true);
  if (trailer) { text(dataOffset + frames * 4, 'LIST'); view.setUint32(dataOffset + frames * 4 + 4, trailer, true); }
  return bytes;
}

/** Babel's audio host: honours byte ranges and records every request. */
function audioServer(files, status = 200) {
  const requests = [];
  async function fetch(input, init = {}) {
    const range = new Headers(init.headers).get('Range');
    const request = { url: String(input), range, served: 0 };
    requests.push(request);
    const bytes = files.get(request.url);
    if (status !== 200 || !bytes) return new Response(null, { status: status !== 200 ? status : 404 });
    if (!range) {
      request.served = bytes.length;
      return new Response(bytes, { status: 200, headers: { 'Content-Length': String(bytes.length) } });
    }
    const [, start, end] = /^bytes=(\d+)-(\d*)$/.exec(range);
    const last = end ? Math.min(Number(end), bytes.length - 1) : bytes.length - 1;
    const body = bytes.slice(Number(start), last + 1);
    request.served = body.length;
    return new Response(body, { status: 206, headers: { 'Content-Range': `bytes ${start}-${last}/${bytes.length}` } });
  }
  return { fetch, requests };
}

/** A non-streaming player: decoded audio, plain media element, no zoom. */
class DecodedWave {
  constructor(duration) {
    this.events = new Map();
    this.decoded = { duration, sampleRate: 8000, length: duration * 8000, numberOfChannels: 1 };
    this.media = { src: '' };
  }
  load() {} loadBlob() {} getDecodedData() { return this.decoded; } getCurrentTime() { return 0; } getPlaybackRate() { return 1; }
  isPlaying() { return false; } pause() {} play() {} setTime() {} setPlaybackRate() {}
  getMediaElement() { return this.media; }
  on(event, listener) {
    const set = this.events.get(event) ?? new Set();
    this.events.set(event, set.add(listener));
    return () => set.delete(listener);
  }
  un(event, listener) { this.events.get(event)?.delete(listener); }
  once(event, listener) { return this.on(event, listener); }
}

const listenerCount = wave => wave instanceof DecodedWave
  ? [...wave.events.values()].reduce((sum, set) => sum + set.size, 0)
  : Object.values(wave.listeners).reduce((sum, set) => sum + set.size, 0);

/** Streaming speakers (two by default) loaded and downloaded like Babel's, a toolbar, a running denoising bridge. */
async function liveTask(t, { streaming = true, trackCount = 2, readOnly = false, file = {}, status = 200, toolbar = true, bridge = { workerUrl: 'fixture-worker' } } = {}) {
  let waves, clock = null;
  if (streaming) {
    const live = await fixture({ tracks: Math.max(1, trackCount) });
    clock = live.clock;
    t.after(() => clock.pause());
    waves = live.entries.map(entry => entry.wave);
    for (const [index, { wave, media, pcm }] of live.entries.entries()) {
      await wave.load(media.src, [pcm.channels[0].slice()], FRAMES / SAMPLE_RATE);
      assert.ok(wave.getDecodedData()?.length, `lane ${index} decoded`);
    }
  } else {
    waves = Array.from({ length: Math.max(1, trackCount) }, () => new DecodedWave(3));
  }
  const tracks = waves.map((wave, index) => ({
    id: `rec-${index}`, label: `Speaker ${index + 1}`,
    audioUrl: streaming ? wave.getMediaElement().src : `https://audio.example/plain-${index}.mp3`
  })).slice(0, trackCount);
  const server = audioServer(new Map(tracks.map(track => [track.audioUrl, wav(file)])), status);
  const registry = Object.fromEntries(tracks.map((track, index) => [track.id, { wavesurfer: waves[index] }]));
  const attributes = new Map([['data-babel-helper-native-session',
    JSON.stringify({ href: 'https://babel.test/transcription', status: 'ready', reviewActionId: TASK })]]);
  const toolbarElement = { tagName: 'DIV' };
  const task = {
    id: TASK, tracks, readOnly, commits: new Set(), commitsBroken: false, waves, server,
    fiber: { memoizedState: { memoizedState: { current: registry }, next: null } },
    playback: { reviewActionId: TASK, waves, waveTracks: tracks.map((track, index) => ({ trackId: track.id, wave: waves[index] })) },
    document: {
      documentElement: { getAttribute: key => attributes.get(key) ?? null },
      querySelector: selector => toolbar && selector === PLAY_ALL ? { parentElement: toolbarElement } : null
    },
    window: { location: { href: 'https://babel.test/transcription', origin: 'https://babel.test' }, fetch: server.fetch,
      ...(bridge ? { __babelHelperAudioEnhancementBridge: bridge } : {}) },
    attributes, toolbarElement
  };
  globalThis.enhancementTask = task;
  t.after(() => { delete globalThis.enhancementTask; });
  return task;
}

/** The runner's probe context; deadlines are capped so timeouts stay fast. */
function context(task, deadlineCap = 5000) {
  const progress = [];
  return {
    progress: detail => progress.push(detail), progressed: progress,
    reviewActionId: TASK, readOnly: task.readOnly, mode: 'native', route: 'task',
    documentRef: task.document, windowRef: task.window, session: { reviewActionId: TASK, readOnly: task.readOnly },
    playback: task.playback, waves: task.waves, cancelled: false,
    waitFor(evaluate, deadlineMs, onTimeout, attach) {
      return new Promise((resolve, reject) => {
        let done = false;
        const releases = [];
        const finish = action => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          task.commits.delete(wake);
          for (const release of releases) release();
          action();
        };
        function wake() {
          if (done) return;
          let value;
          try { value = evaluate(); } catch (error) { finish(() => reject(error)); return; }
          if (value !== undefined) finish(() => resolve(value));
        }
        const timer = setTimeout(() => finish(() => { try { resolve(onTimeout()); } catch (error) { reject(error); } }),
          Math.min(deadlineMs, deadlineCap));
        task.commits.add(wake);
        releases.push(...(attach?.(wake) ?? []));
        wake();
      });
    }
  };
}

function useWorker(t, Worker) {
  const saved = globalThis.Worker;
  globalThis.Worker = Worker;
  t.after(() => { globalThis.Worker = saved; });
}

async function runAll(task, deadlineCap) {
  const outcomes = {};
  for (const [id, probe] of Object.entries(probes)) outcomes[id] = await probe(context(task, deadlineCap));
  return outcomes;
}

test('compatible streaming task passes every denoising check without touching the live players', nativeFactoryOptions, async t => {
  useWorker(t, AudioWorkerFixture);
  const task = await liveTask(t, { file: { trailer: 6 } });
  const before = task.waves.map(wave => ({ listeners: listenerCount(wave), own: Reflect.ownKeys(wave).length,
    load: wave.load, loadBlob: wave.loadBlob, play: wave.play, zoom: Object.hasOwn(wave, 'zoom') }));
  const outcomes = await runAll(task);
  assert.deepEqual(Object.fromEntries(Object.entries(outcomes).map(([id, outcome]) => [id, outcome.status])), {
    'denoise-players': 'pass', 'denoise-source': 'pass', 'denoise-mix': 'pass', 'denoise-controls': 'pass'
  }, JSON.stringify(outcomes));
  assert.deepEqual(task.waves.map(wave => ({ listeners: listenerCount(wave), own: Reflect.ownKeys(wave).length,
    load: wave.load, loadBlob: wave.loadBlob, play: wave.play, zoom: Object.hasOwn(wave, 'zoom') })), before);
  assert.equal(task.commits.size, 0, 'every subscription released');
  // Header and the chunk after the PCM only: never the audio a second time.
  const file = wav({ trailer: 6 }).length;
  for (const track of task.tracks) {
    const requests = task.server.requests.filter(request => request.url === track.audioUrl);
    assert.deepEqual(requests.map(request => request.range), ['bytes=0-65535', `bytes=${file - 14}-`]);
    assert.ok(requests.reduce((sum, request) => sum + request.served, 0) < file / 4);
  }
  const [worker] = AudioWorkerFixture.instances.slice(-1);
  assert.deepEqual(worker.requests, ['mix', 'encode']);
  assert.equal(worker.terminated, true, 'the private worker is released');
});

test('one, three and eight speakers bind every lane; no speakers or more than eight fail with a plain reason', nativeFactoryOptions, async t => {
  useWorker(t, AudioWorkerFixture);
  for (const trackCount of [1, 3]) {
    const task = await liveTask(t, { trackCount });
    const outcomes = await runAll(task);
    assert.deepEqual(Object.fromEntries(Object.entries(outcomes).map(([id, outcome]) => [id, outcome.status])), {
      'denoise-players': 'pass', 'denoise-source': 'pass', 'denoise-mix': 'pass', 'denoise-controls': 'pass'
    }, `${trackCount} speakers: ${JSON.stringify(outcomes)}`);
    for (const track of task.tracks) assert.ok(task.server.requests.some(request => request.url === track.audioUrl), `${track.label} checked`);
  }
  const eight = await liveTask(t, { streaming: false, trackCount: 8 });
  assert.deepEqual(await probes['denoise-players'](context(eight)), { status: 'pass', detail: 'Denoising can switch every speaker’s audio.' });
  // Each task replaces the page the probes read, so check each before building the next.
  for (const [trackCount, detail] of [[0, 'Babel didn’t list any speaker audio for this task.'], [9, 'Denoising supports up to 8 speakers.']]) {
    const task = await liveTask(t, { streaming: false, trackCount });
    for (const id of ['denoise-players', 'denoise-source']) {
      assert.deepEqual(await probes[id](context(task)), { status: 'fail', detail }, `${trackCount} speakers: ${id}`);
    }
  }
  const readOnly = await liveTask(t, { readOnly: true });
  assert.deepEqual(await probes['denoise-players'](context(readOnly)), { status: 'skip', detail: 'Denoising is off for read-only tasks.' });
});

test('players the bridge cannot drive fail with the cause', nativeFactoryOptions, async t => {
  const missing = await liveTask(t);
  missing.waves[1].loadBlob = undefined;
  const lacking = await probes['denoise-players'](context(missing));
  assert.equal(lacking.status, 'fail');
  assert.equal(lacking.detail, 'Babel’s audio player changed, so Helper can’t switch its audio.');
  assert.equal(lacking.debug, 'Speaker 2: player lacks loadBlob.');

  const leaky = await liveTask(t);
  const on = leaky.waves[0].on;
  leaky.waves[0].on = function(event, listener) { on.call(this, event, listener); };
  const disposer = await probes['denoise-players'](context(leaky));
  assert.equal(disposer.status, 'fail');
  assert.equal(disposer.debug, 'Speaker 1: The ready subscription has no disposer.');
  assert.equal(listenerCount(leaky.waves[0]), 0, 'the probe removed its own listener');

  const frozen = await liveTask(t);
  Object.defineProperty(frozen.waves[0], 'play', { value: frozen.waves[0].play, writable: false });
  assert.equal((await probes['denoise-players'](context(frozen))).debug, 'Speaker 1: play can’t be replaced.');

  const regions = await liveTask(t);
  const plugin = { getRegions: () => [{ id: 'turn-1', start: 0, end: 1 }], addRegion() {} };
  regions.waves[0].getActivePlugins = () => [plugin];
  assert.equal((await probes['denoise-players'](context(regions))).debug, 'Speaker 1: Regions lack setOptions or remove.');

  const commits = await liveTask(t);
  commits.commitsBroken = true;
  const unsubscribed = await probes['denoise-players'](context(commits));
  assert.deepEqual(unsubscribed, { status: 'fail', detail: 'Helper can’t follow Babel’s editor, so denoising would stop.',
    debug: 'Babel editor root is unavailable.' });

  const session = await liveTask(t);
  session.attributes.set('data-babel-helper-native-session',
    JSON.stringify({ href: 'https://babel.test/transcription', status: 'error', error: 'commit root missing' }));
  assert.equal((await probes['denoise-players'](context(session))).debug, 'commit root missing');
});

test('source audio Helper cannot capture fails before the user asks for denoising', nativeFactoryOptions, async t => {
  const extensible = await liveTask(t, { file: { format: 65534 } });
  const format = await probes['denoise-source'](context(extensible));
  assert.equal(format.status, 'fail');
  assert.equal(format.detail, 'Helper couldn’t read this task’s audio file for denoising.');
  assert.match(format.debug, /^Speaker 1: Native WAV requires nonempty PCM16 or float32/);

  const shorter = await liveTask(t, { file: { frames: FRAMES - 320 } });
  const timing = await probes['denoise-source'](context(shorter));
  assert.equal(timing.detail, 'This task’s audio file doesn’t match what Babel plays, so denoising would fail.');
  assert.equal(timing.debug, 'Speaker 1: Source WAV duration does not match the loaded native player.');

  const forbidden = await liveTask(t, { status: 403 });
  assert.equal((await probes['denoise-source'](context(forbidden))).debug, 'Speaker 1: Source download returned HTTP 403.');
});

test('non-streaming players fall back to their decoded audio when the file can’t be read', nativeFactoryOptions, async t => {
  const task = await liveTask(t, { streaming: false, status: 404 });
  assert.deepEqual(await probes['denoise-players'](context(task)), { status: 'pass', detail: 'Denoising can switch every speaker’s audio.' });
  assert.deepEqual(await probes['denoise-source'](context(task)), { status: 'pass', detail: 'Every speaker’s audio is ready for denoising.' });
});

test('denoising mix and controls explain a blocked worker, a missing bridge and a missing toolbar', nativeFactoryOptions, async t => {
  useWorker(t, class { constructor() { throw new Error('Refused to create a worker (CSP).'); } });
  const blocked = await liveTask(t);
  assert.deepEqual(await probes['denoise-mix'](context(blocked)), { status: 'fail',
    detail: 'Helper’s audio processing can’t run on this page.', debug: 'Refused to create a worker (CSP).' });
  const unbridged = await liveTask(t, { bridge: null });
  assert.equal((await probes['denoise-mix'](context(unbridged))).detail, 'Denoising isn’t running on this page.');
  const bare = await liveTask(t, { toolbar: false });
  const controls = await probes['denoise-controls'](context(bare, 20));
  assert.equal(controls.status, 'fail');
  assert.equal(controls.detail, 'Helper couldn’t find Babel’s player toolbar for the denoising panel.');
});
