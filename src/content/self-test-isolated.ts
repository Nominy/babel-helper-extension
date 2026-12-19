// @ts-nocheck
import { errorMessage } from '../core/error-message';
import { attachNativeCoverage } from './native-coverage-performance';
import { readNativeStreamingSource } from './native-streaming-source';

/**
 * Self-test scenarios that run Helper's real streaming integrations against
 * private instances of the page's live Babel classes. The live task's players,
 * clock, PCM, listening store, storage and React state are only read for their
 * constructors; every instance here uses a silent virtual AudioContext that
 * produces no output and needs no user gesture. Scenarios take the startup
 * check's probe context and run one at a time, even when their checks run together.
 */
const SAMPLE_RATE = 8000;
const DURATION = 3;
const FRAMES = SAMPLE_RATE * DURATION;
const ORIGINAL = 0.25;
const REPLACEMENT = 0.5;
const SECOND_LANE = 0.125;
const STORAGE_PREFIX = 'tx-listen-coverage:';

/** `message` is shown to the user; `debug` goes only to copied diagnostics. */
export class SelfTestFailure extends Error {
  constructor(message: string, debug?: string) {
    super(message);
    this.debug = debug;
  }
}
export class SelfTestCancelled extends Error {}

function expect(condition, message) {
  if (!condition) throw new SelfTestFailure(message);
}
async function step(label, action) {
  try { return await action(); }
  catch (error) {
    if (error instanceof SelfTestFailure || error instanceof SelfTestCancelled) throw error;
    throw new SelfTestFailure(`${label}: ${errorMessage(error)}`);
  }
}

function isStreamingMedia(media) {
  return Boolean(media) && ('pcm' in media || 'onTransportReset' in media);
}
export function isStreamingWave(wave) {
  return isStreamingMedia(wave.getMediaElement?.());
}

/** Constructors of the live streaming player, or null for Babel's non-streaming players. */
export function readLiveStreamingClasses(wave) {
  const media = wave?.getMediaElement?.();
  if (!isStreamingMedia(media)) return null;
  const classes = { Wave: wave.constructor, Media: media.constructor, Clock: media.clock?.constructor, Pcm: media.pcm?.constructor };
  const missing = Object.entries(classes).filter(([, value]) => typeof value !== 'function').map(([name]) => name);
  if (missing.length) {
    throw new SelfTestFailure('Babel’s audio player changed.', `Missing: ${missing.join(', ')}`);
  }
  return classes;
}

function virtualContext() {
  const node = () => ({ connect() {}, disconnect() {} });
  const context = {
    sampleRate: SAMPLE_RATE, currentTime: 0, baseLatency: 0, outputLatency: 0, state: 'running',
    destination: node(), sources: [],
    createGain: () => ({ ...node(), gain: { value: 1 } }),
    createStereoPanner: () => ({ ...node(), pan: { value: 0 } }),
    createBuffer(count, length, sampleRate) {
      const channels = Array.from({ length: count }, () => new Float32Array(length));
      return { sampleRate, length, duration: length / sampleRate, numberOfChannels: count,
        getChannelData: index => channels[index], copyToChannel(samples, index) { channels[index].set(samples); } };
    },
    createBufferSource() {
      const source = { ...node(), buffer: null, playbackRate: { value: 1 }, onended: null, started: null, stopped: false,
        start(when, offset) { this.started = { when, offset }; }, stop() { this.stopped = true; } };
      context.sources.push(source);
      return source;
    },
    // Replacement bytes are raw mono float32 samples prepared by this test.
    async decodeAudioData(bytes) {
      const samples = new Float32Array(bytes);
      return { sampleRate: SAMPLE_RATE, length: samples.length, duration: samples.length / SAMPLE_RATE,
        numberOfChannels: 1, getChannelData: () => samples };
    }
  };
  return context;
}

function createScenario(classes, probe, label) {
  const documentRef = probe.documentRef;
  const context = virtualContext();
  const clock = new classes.Clock(context);
  const lanes = [];
  const scenario = { context, clock, lanes, wall: 0, id: `babel-helper-self-test:${probe.reviewActionId}:${label}:${++scenarios}` };
  scenario.checkpoint = () => { if (probe.cancelled) throw new SelfTestCancelled('Self-test cancelled'); };
  scenario.addLane = async (value, handoff = true) => {
    const index = lanes.length;
    const samples = new Float32Array(FRAMES).fill(value);
    const reader = { read: () => Promise.resolve({ done: true, value: undefined }), cancel() {} };
    // Native openOnce: the stream controller owns the current body request (aborted when the body completes).
    const controller = new AbortController(), request = new AbortController();
    controller.signal.addEventListener('abort', () => request.abort(), { once: true });
    const pcm = new classes.Pcm(`${scenario.id}/lane-${index}.wav`,
      { sampleRate: SAMPLE_RATE, channels: 1, bytesPerFrame: 4, encoding: 'float32' },
      44, FRAMES, new Uint8Array(samples.buffer), reader, request, controller);
    expect(pcm.controller === controller && pcm.request === request,
      'Babel\'s streaming audio no longer accepts a downloaded recording the way Helper expects.');
    const lane = { pcm, media: null, wave: null, initial: null, value };
    lanes.push(lane);
    await pcm.pump();
    scenario.checkpoint();
    expect(pcm.complete === true && pcm.framesAvailable === FRAMES && pcm.error === null,
      'Babel\'s streaming audio did not accept a fully downloaded recording.');
    lane.media = new classes.Media(clock, pcm);
    lane.wave = new classes.Wave({ container: documentRef.createElement('div') });
    lane.initial = lane.wave.getMediaElement();
    // WaveSurfer initializes in a microtask queued by its constructor and loads any
    // source it finds then. Let it initialize on its empty decoder, as Babel's waves do
    // long before the streaming handoff; otherwise it would fetch the private URL.
    await null;
    scenario.checkpoint();
    if (handoff) await scenario.handOff(lane);
    return lane;
  };
  // Babel's own handoff: the waveform starts on its initial decoder, then
  // switches to the streaming player and reloads the same URL with peaks.
  scenario.handOff = async lane => {
    lane.wave.setMediaElement(lane.media);
    lane.media.joinClock();
    await lane.wave.load(lane.media.src, [new Float32Array(64).fill(lane.value)], lane.pcm.duration);
    scenario.checkpoint();
    expect(lane.wave.getDecodedData() && lane.wave.getMediaElement() === lane.media,
      'Babel\'s waveform did not finish loading the streaming player.');
  };
  // The native clock ticks from its own interval and WaveSurfer emits
  // timeupdate from its animation frame. Drive both for the virtual clock.
  scenario.advance = seconds => {
    scenario.wall += seconds * 1000;
    context.currentTime += seconds;
    clock.tick();
    for (const lane of lanes) lane.wave.emit('timeupdate', lane.wave.getCurrentTime());
  };
  scenario.dispose = () => {
    const failures = [];
    const attempt = action => { try { action(); } catch (error) { failures.push(errorMessage(error)); } };
    attempt(() => clock.pause());
    for (const lane of lanes) {
      if (lane.wave) {
        attempt(() => { if (lane.wave.getMediaElement() !== lane.initial) lane.wave.setMediaElement(lane.initial); });
        attempt(() => lane.wave.destroy());
      }
      // Native release leaves the clock, aborts the private reader and disconnects nodes.
      if (lane.media) attempt(() => { lane.media.src = ''; });
      else attempt(() => lane.pcm.abort());
    }
    if (failures.length) throw new SelfTestFailure(`Helper could not clean up its test player: ${failures.join('; ')}`);
  };
  return scenario;
}

let scenarios = 0;
let queue = Promise.resolve();

/**
 * Runs one scenario on fresh private instances after any running one; resolves
 * `{ status, detail, debug? }`, rejects only on cancellation.
 */
function within(classes, probe, label, body) {
  const result = queue.then(() => runScenario(classes, probe, label, body));
  queue = result.then(() => {}, () => {});
  return result;
}

async function runScenario(classes, probe, label, body) {
  if (probe.cancelled) throw new SelfTestCancelled('Self-test cancelled');
  const failed = error => ({ status: 'fail', detail: 'The test didn’t pass.',
    debug: error instanceof SelfTestFailure ? [error.message, error.debug].filter(Boolean).join(' ') : errorMessage(error) });
  let scenario;
  try { scenario = createScenario(classes, probe, label); }
  catch (error) { return failed(new SelfTestFailure(`Babel's streaming player could not be built for the test: ${errorMessage(error)}`)); }
  let detail;
  try { detail = await body(scenario); }
  catch (error) {
    // The scenario failure stays primary; a cleanup failure is appended, never dropped.
    let cleanupFailure = null;
    try { scenario.dispose(); } catch (cleanup) { cleanupFailure = cleanup; }
    if (error instanceof SelfTestCancelled) {
      if (cleanupFailure) console.error('[Babel Helper] Self-test cleanup failed:', cleanupFailure);
      throw error;
    }
    const result = failed(error);
    if (cleanupFailure) result.debug += ` ${errorMessage(cleanupFailure)}`;
    return result;
  }
  try { scenario.dispose(); }
  catch (error) { return failed(error); }
  return { status: 'pass', detail };
}

function playsOnly(sources, value) {
  if (!sources.length) return false;
  for (const source of sources) {
    const data = source.buffer?.getChannelData(0);
    if (!data?.length) return false;
    for (let index = 0; index < data.length; index++) if (data[index] !== value) return false;
  }
  return true;
}
function stillOwned(lane, clock) {
  return lane.media.released === false && clock.members.has(lane.media) && lane.wave.getMediaElement() === lane.media;
}

/** Helper's enhancement switch: prepare, commit and roll back PCM without releasing the native stream. */
export function runIsolatedAudioSwitch(classes, probe) {
  return within(classes, probe, 'audio-switch', async scenario => {
    const lane = await step('Babel\'s streaming player rejected a test recording', () => scenario.addLane(ORIGINAL));
    const source = await step('Helper cannot read Babel\'s streaming audio', () => readNativeStreamingSource(lane.wave));
    expect(source, 'Helper no longer recognizes Babel\'s streaming player, so it cannot switch to enhanced audio.');
    const replacement = new Float32Array(FRAMES).fill(REPLACEMENT);
    const prepared = await step('Helper could not prepare enhanced audio for Babel\'s player', () => source.prepare(replacement.buffer));
    scenario.checkpoint();
    const restore = await step('Helper could not switch Babel\'s player to enhanced audio', () => source.apply(prepared));
    await step('Babel\'s waveform did not reload after the audio switch',
      () => lane.wave.load(source.src, prepared.peaks, prepared.duration));
    scenario.checkpoint();
    expect(stillOwned(lane, scenario.clock),
      'Switching to enhanced audio disconnected Babel\'s streaming player from playback.');
    let from = scenario.context.sources.length;
    await step('Babel\'s player could not play enhanced audio', () => lane.wave.play());
    lane.wave.pause();
    expect(playsOnly(scenario.context.sources.slice(from), REPLACEMENT),
      'After switching to enhanced audio, Babel\'s player still played the previous audio.');
    await step('Helper could not switch back to the Original audio', () => restore());
    expect(source.current === source.original && source.isCurrent(),
      'Switching back to the Original audio did not restore Babel\'s recording.');
    from = scenario.context.sources.length;
    await step('Babel\'s player could not play the Original audio', () => lane.wave.play());
    lane.wave.pause();
    expect(playsOnly(scenario.context.sources.slice(from), ORIGINAL),
      'After switching back, Babel\'s player did not play the Original audio.');
    expect(stillOwned(lane, scenario.clock),
      'Switching back to the Original audio disconnected Babel\'s streaming player from playback.');
    return 'Switching audio works.';
  });
}

/** Every speaker shares one native clock: Helper's pitch-preserving speed, seek and play/pause move all lanes together. */
export function runIsolatedTransport(classes, probe) {
  // One private lane per task speaker; a shared clock needs at least two lanes to prove anything.
  const count = Math.max(2, probe.waves.length);
  return within(classes, probe, 'transport', async scenario => {
    const lanes = await step('Babel\'s streaming player rejected the test recordings', async () => {
      const added = [];
      for (let index = 0; index < count; index++) added.push(await scenario.addLane(index ? SECOND_LANE : ORIGINAL));
      return added;
    });
    const first = lanes[0], last = lanes[count - 1];
    const sources = await step('Helper cannot read Babel\'s streaming audio',
      () => lanes.map(lane => readNativeStreamingSource(lane.wave)));
    expect(sources.every(Boolean), 'Helper no longer recognizes Babel\'s streaming player.');
    expect(sources.every(source => source.clock === sources[0].clock) && scenario.clock.members.size === count,
      'Babel no longer plays every speaker from one shared clock, so Helper cannot keep them in sync.');
    // Helper's speed commands always request pitch-preserving rate changes.
    await step('Changing playback speed failed', () => first.wave.setPlaybackRate(1.5, true));
    expect(lanes.every(lane => lane.wave.getPlaybackRate() === 1.5),
      'Changing the speed on one speaker did not change it on the others.');
    await step('Seeking failed', () => last.wave.setTime(1));
    const positions = lanes.map(lane => lane.wave.getCurrentTime());
    expect(positions.every(position => position === 1),
      `Seeking did not move every speaker to 1 s (they are at ${positions.map(position => position.toFixed(3)).join(' s, ')} s).`);
    const from = scenario.context.sources.length;
    await step('Starting playback failed', () => first.wave.play());
    expect(lanes.every(lane => lane.wave.isPlaying()), 'Starting playback on one speaker did not start the others.');
    const scheduled = scenario.context.sources.slice(from);
    const started = lanes.map(lane => scheduled.find(source => lane.media.sources.includes(source)));
    expect(started.every(source => source?.started) && started.every(source =>
      source.started.when === started[0].started.when && source.started.offset === started[0].started.offset &&
      source.playbackRate.value === 1.5),
    'The speakers were scheduled to start at different times or speeds.');
    scenario.advance(0.4);
    const times = lanes.map(lane => lane.wave.getCurrentTime());
    expect(times.every(time => time === times[0]) && Math.abs(times[0] - (1 + 0.35 * 1.5)) < 1e-6,
      `The speakers drifted apart during playback (${times.map(time => time.toFixed(3)).join(' s vs ')} s).`);
    await step('Pausing playback failed', () => last.wave.pause());
    expect(lanes.every(lane => !lane.wave.isPlaying() && lane.media.sources.length === 0),
      'Pausing one speaker did not stop the others.');
    const paused = lanes.map(lane => lane.wave.getCurrentTime());
    expect(paused.every(time => time === paused[0]), 'The speakers paused at different positions.');
    return 'Speakers stay in sync.';
  });
}

/** Helper's listening observer on a private native store, following Babel's streaming handoff. */
export function runIsolatedListening(classes, Store, probe) {
  return within(classes, probe, 'listening', async scenario => {
    const [first, second] = await step('Babel\'s streaming player rejected the test recordings', async () =>
      [await scenario.addLane(ORIGINAL, false), await scenario.addLane(SECOND_LANE, false)]);
    const storage = new Map();
    const timers = new Map();
    let nextTimer = 0;
    // In-memory storage and timers: nothing reaches the page's localStorage.
    const environment = {
      performance: { now: () => scenario.wall },
      setTimeout(callback, delay) { timers.set(++nextTimer, { callback, delay }); return nextTimer; },
      clearTimeout(id) { timers.delete(id); },
      localStorage: {
        getItem: key => storage.get(key) ?? null, setItem(key, value) { storage.set(key, String(value)); },
        removeItem: key => storage.delete(key), key: index => [...storage.keys()][index] ?? null,
        get length() { return storage.size; }
      }
    };
    const store = await step('Babel\'s listening tracker could not be created for the test', () => {
      const created = new Store();
      // Never call native load(): it migrates and prunes the page's real storage.
      created.reviewActionId = scenario.id;
      created.setDuration(DURATION);
      created.setSpeakerSegments({ a: [{ start: 0, end: DURATION }], b: [{ start: 0, end: DURATION }] });
      created.setTrackDuration('a', DURATION);
      created.setTrackDuration('b', DURATION);
      return created;
    });
    const nativeRecordTime = store.recordTime;
    const binding = { store, taskId: scenario.id, isCurrent: () => store.reviewActionId === scenario.id,
      playback: { reviewActionId: scenario.id, isCurrent: () => true,
        waveTracks: [{ trackId: 'a', wave: first.wave }, { trackId: 'b', wave: second.wave }] } };
    const lease = await step('Helper could not attach its listening tracker', () => attachNativeCoverage(binding, environment));
    try {
      for (const lane of [first, second]) await step('Babel\'s player handoff failed', () => scenario.handOff(lane));
      const status = lease.status();
      expect(status.active, `Helper's listening tracker stopped at Babel's player handoff: ${status.error}`);
      expect(status.tracks.every(track => track.mediaIsCurrent),
        'Helper\'s listening tracker did not follow Babel\'s switch to the streaming player.');
      second.media.muted = true;
      await step('Starting playback failed', () => first.wave.play());
      scenario.advance(0.55);
      first.wave.pause();
      expect(store.trackFor('a').heard.has(4) && store.timeline.has(4),
        'Half a second of audible playback was not credited as listened.');
      expect(store.trackFor('b').heard.size === 0, 'A muted speaker was credited as listened.');
      await step('Seeking failed', () => second.wave.setTime(2));
      await step('Resuming playback failed', () => first.wave.play());
      scenario.advance(0.35);
      first.wave.pause();
      expect(store.trackFor('a').heard.has(21), 'Playback after a seek was not credited as listened.');
      expect(!store.timeline.has(10), 'The section skipped by seeking was credited as listened.');
      const saved = storage.get(STORAGE_PREFIX + scenario.id);
      expect(saved && JSON.parse(saved).timeline?.length > 0, 'Listening progress was not saved when playback paused.');
    } finally {
      lease.dispose();
    }
    expect(store.recordTime === nativeRecordTime && !Object.hasOwn(scenario.clock, 'seek') && timers.size === 0,
      'Helper did not fully release its listening hooks from the test player.');
    return 'Listening is counted correctly.';
  });
}
