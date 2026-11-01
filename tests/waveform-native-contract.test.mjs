import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const source = await fs.readFile(new URL('../src/site/page-waveforms.ts', import.meta.url), 'utf8');
const resolverSource = (await fs.readFile(new URL('../src/site/waveform-resolvers.ts', import.meta.url), 'utf8'))
  .replaceAll('export function', 'function');
function section(start, end) { return source.slice(source.indexOf(start), source.indexOf(end)); }
function resolverSection(start, end) { return resolverSource.slice(resolverSource.indexOf(start), resolverSource.indexOf(end)); }

class Element { constructor(host = null) { this.host = host; this.isConnected = true; } getRootNode() { return { host: this.host }; } }

const registrySource = resolverSection('function collectRegistryCandidates(', '/** The one current native recording');
const exactSource = resolverSection('function findExactWaveCandidate(', '/** Plain lane facts');

test('native renderer shadow host, not the outer React options container, owns a local waveform gesture', () => {
  const host = new Element(), peer = new Element();
  const usable = new Function('HTMLElement', 'getDuration', 'getSourcePixelsPerSecond',
    `${resolverSection('function getCandidateContainer(', 'function isUsableWaveCandidate(')}
     ${resolverSection('function isUsableWaveCandidate(', 'function collectRegistryCandidates(')}
     return isUsableWaveCandidate;`)(Element, () => 10, () => 100);
  const wave = { renderer: { container: peer }, options: { container: host },
    getDuration() { return 10; }, setOptions() {}, getWrapper() {} };
  assert.equal(usable(wave, host), false);
  assert.equal(usable(wave, peer), true);
  delete wave.renderer;
  assert.equal(usable(wave, host), false, 'an options-container match must not replace missing native renderer ownership');
});

test('waveform ownership preserves recording IDs and rejects cross-lane, retired and ambiguous hosts', () => {
  const host = new Element(), otherHost = new Element();
  const wave = { getWrapper: () => new Element(host) }, otherWave = { getWrapper: () => new Element(otherHost) };
  const binding = { isCurrent: () => true, recordingTracks: [{ id: 'recording-a' }, { id: 'recording-b' }],
    waveTracks: [{ wave, trackId: 'recording-a' }, { wave: otherWave, trackId: 'recording-b' }] };
  const find = new Function('HTMLElement', 'readBabelPlaybackBindings', 'isUsableWaveCandidate',
    `${registrySource}\n${exactSource}\nreturn findExactWaveCandidate;`)(Element, () => binding, () => true);
  assert.equal(find(host).value, wave);
  assert.equal(find(host).trackId, 'recording-a');
  assert.equal(find(otherHost).value, otherWave);
  binding.waveTracks = [{ wave: otherWave, trackId: 'recording-a' }];
  assert.equal(find(host), null, 'a recording ID cannot redirect a local gesture to another lane');
  binding.waveTracks = [{ wave, trackId: 'retired-recording' }];
  assert.equal(find(host), null);
  binding.waveTracks = [{ wave, trackId: 'recording-a' }, { wave, trackId: 'recording-b' }];
  assert.equal(find(host), null);
  binding.waveTracks = [{ wave, trackId: 'recording-a' }];
  binding.isCurrent = () => false;
  assert.equal(find(host), null);
});

test('selection loop never substitutes a visible peer when the requested host lost its native wave', () => {
  const host = new Element(), peer = new Element(), wave = {};
  const get = new Function('HTMLElement', 'findLoopHostElement', 'getVisibleWaveHosts', 'findExactWaveCandidate',
    `${section('  function getLoopWaveSet(', '  function stopLoop(')}\nreturn getLoopWaveSet;`)(
    Element, () => host, () => [host, peer], candidate => candidate === peer ? { value: wave } : null);
  assert.equal(get('requested-host'), null);
});

test('minimap deferred navigation cannot scroll a replaced same-task waveform source', () => {
  const host = new Element(), wave = { setTime() {} };
  let current = true, frame = null, scrolls = 0;
  const playback = { reviewActionId: 'task-one', waves: [wave], isCurrent: () => current, seekToTime() {} };
  const navigate = new Function('resolveWaveForHost', 'HTMLElement', 'getDuration', 'clamp', 'getViewportMetrics',
    'getSourcePixelsPerSecond', 'readBabelPlaybackBindings', 'centerViewportOnTime', 'minimapNavigationTokens',
    'safe', 'window', 'findExactWaveCandidate',
    `${section('  function navigateSource(', '  function destroyLens(')}\nreturn navigateSource;`)(
    () => ({ host, wave }), Element, () => 10, (value, min, max) => Math.max(min, Math.min(max, value)),
    () => ({ totalWidth: 1000, visibleWidth: 200 }), () => 100, () => playback,
    () => { scrolls++; return 0; }, new WeakMap(), callback => callback(),
    { requestAnimationFrame(callback) { frame = callback; } }, () => ({ value: wave }));
  assert.equal(navigate('host', 3).ok, true);
  assert.equal(scrolls, 1);
  current = false;
  frame();
  assert.equal(scrolls, 1, 'same-task source replacement retires the queued frame');
});

test('horizontal zoom invokes only the committed native toolbar callback with the native array argument', () => {
  const slider = new Element();
  slider.getAttribute = name => ({ 'aria-valuemin': '10', 'aria-valuemax': '2000' })[name];
  const calls = [], binding = { isCurrent: () => true, zoomValue: 200, setZoom: value => calls.push(value) };
  const set = new Function('HTMLElement', 'getZoomSliderElement', 'readBabelPlaybackBindings', 'clamp',
    `${section('  function setZoomValue(', '  async function startLoop(')}\nreturn setZoomValue;`)(
    Element, () => slider, () => binding, (value, min, max) => Math.max(min, Math.min(max, value)));
  assert.deepEqual(set(250), { ok: true, target: 250, current: 200 });
  assert.deepEqual(calls, [[250]]);
  binding.isCurrent = () => false;
  assert.equal(set(300).ok, false);
  assert.deepEqual(calls, [[250]], 'stale toolbar cannot mutate zoom');
});

test('magnifier shares decoded native audio and rerenders only changed options or revisions', () => {
  const buffer = { duration: 12 }, calls = [];
  const sync = new Function('getDecodedAudioForPeaks', 'getDuration',
    `${section('  function syncLensDecodedAudio(', '  const minimapPeakCache')}\nreturn syncLensDecodedAudio;`)(() => buffer, () => buffer.duration);
  const record = { sourceWave: {}, source: { renderRevision: 0 }, wave: { options: {}, renderer: {
    reRender() { calls.push('render'); }
  }, setOptions(options) { calls.push(options); } } };
  assert.equal(sync(record), true);
  assert.equal(record.wave.decodedData, buffer);
  assert.equal(record.wave.renderer.audioData, buffer);
  assert.deepEqual(calls, ['render']);
  assert.equal(sync(record), true);
  assert.deepEqual(calls, ['render'], 'unchanged drag frames reuse the native render');
  sync(record, { minPxPerSec: 400 });
  assert.deepEqual(calls, ['render', { minPxPerSec: 400 }], 'native setOptions already rerenders');
});

function scaleHarness() {
  const commits = new Set(), timers = new Map(), events = new EventTarget();
  const lane = { id: 'recording-a', verticalZoom: 20 };
  const binding = { reviewActionId: 'task-one', tracks: [lane], isCurrent: () => f.current };
  const f = { binding, commits, timers, calls: [], reads: 0, current: true, unsupported: false };
  const control = { trackId: lane.id, reviewActionId: 'task-one', isCurrent: binding.isCurrent };
  const set = new Function('readBabelTrackBindings', 'waveformScaleState', 'bindWaveformScaleUnlock',
    'getWaveformScaleSliderByTrackId', 'HTMLElement', 'getWaveformScaleControl', 'setWaveformScaleValue',
    'subscribeBabelEditorCommits', 'window', 'BRIDGE_TEARDOWN_EVENT', 'WAVEFORM_SCALE_DEFAULT_MAX',
    `${section('  async function setWaveformScaleByTrackId(', '  function waitForZoomReady(')}\nreturn setWaveformScaleByTrackId;`)(
    () => { f.reads++; return f.binding; }, { max: 1000 }, () => {}, () => new Element(), Element, () => control,
    (_control, value) => { f.calls.push(value); return { ok: true, trackId: lane.id, target: value }; },
    listener => { if (f.unsupported) throw new Error('unavailable commit root'); commits.add(listener); return () => commits.delete(listener); },
    { addEventListener: (...args) => events.addEventListener(...args), removeEventListener: (...args) => events.removeEventListener(...args),
      setTimeout(callback, delay) { assert.equal(delay, 400); timers.set(1, callback); return 1; }, clearTimeout(id) { timers.delete(id); } },
    'teardown', 20);
  f.set = value => set(lane.id, value, 1000, 'task-one');
  f.commit = () => { for (const listener of [...commits]) listener(); };
  return f;
}

test('vertical scale confirms one lane through native commits without polling or touching its peer', async () => {
  const f = scaleHarness(), pending = f.set(40), reads = f.reads;
  assert.deepEqual(f.calls, [40]);
  assert.equal(f.commits.size, 1);
  assert.equal(f.timers.size, 1);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(f.reads, reads);
  f.binding.tracks[0].verticalZoom = 40;
  f.commit();
  assert.deepEqual(await pending, { ok: true, trackId: 'recording-a', target: 40, current: 40 });
  assert.equal(f.commits.size, 0);
  assert.equal(f.timers.size, 0);
});

test('vertical scale fails before mutation without native commits and releases its deadline on task change', async () => {
  const f = scaleHarness(); f.unsupported = true;
  assert.equal((await f.set(40)).reason, 'native-commit-subscription-failed');
  assert.deepEqual(f.calls, []);
  f.unsupported = false;
  const pending = f.set(40);
  f.binding = { ...f.binding, reviewActionId: 'task-two' };
  f.commit();
  assert.deepEqual(await pending, { ok: false, reason: 'stale-task' });
  assert.equal(f.commits.size, 0);
  assert.equal(f.timers.size, 0);
});

test('vertical scale does not confirm a replacement source sharing the same task and track ID', async () => {
  const f = scaleHarness(), pending = f.set(40);
  f.current = false;
  f.binding.tracks[0].verticalZoom = 40;
  f.commit();
  assert.deepEqual(await pending, { ok: false, reason: 'stale-source' });
  assert.equal(f.commits.size, 0);
  assert.equal(f.timers.size, 0);
});

test('a minimap lane read before its native wave loads is announced once that wave becomes usable', () => {
  const host = new Element();
  const listeners = new Map();
  const wave = {
    usable: false,
    on(event, listener) { listeners.set(event, listener); return () => listeners.delete(event); }
  };
  let registered = [];
  const commits = new Set();
  const events = [];
  const window = { dispatchEvent: event => events.push(event.type) };
  const { getMinimapData, waveReadinessWatches } = new Function(
    'window', 'CustomEvent', 'HTMLElement', 'CONTENT_EVENT', 'minimapSources', 'resolveWaveForHost', 'resolveHostWave',
    'isUsableWaveCandidate', 'collectRegistryCandidates', 'subscribeBabelEditorCommits', 'safe',
    `${section('  const waveReadinessWatches', '  function getMinimapData(')}
     ${section('  function getMinimapData(', '  function ensureLens(')}
     return { getMinimapData, waveReadinessWatches };`)(
    window, class { constructor(type) { this.type = type; } }, Element, 'content-changed', new Map(),
    () => ({ host, wave: registered.length ? wave : null }), () => ({ host, wave: registered.length ? wave : null }),
    candidate => candidate.usable, () => registered.map(value => ({ value })),
    callback => { commits.add(callback); return () => commits.delete(callback); },
    (callback, fallback) => { try { return callback(); } catch { return fallback; } });
  const commit = () => { for (const callback of [...commits]) callback(); };

  assert.deepEqual(getMinimapData('marker', { peakBins: 64 }), { ok: false, reason: 'missing-wave' });
  assert.deepEqual(getMinimapData('marker', { peakBins: 64 }), { ok: false, reason: 'missing-wave' });
  assert.equal(commits.size, 1, 'repeated reads share one watch');
  commit();
  assert.deepEqual(events, [], 'a commit without a usable wave announces nothing');
  registered = [wave];
  commit();
  assert.deepEqual([...listeners.keys()].sort(), ['decode', 'ready'], 'a wave published later is watched');
  assert.deepEqual(events, []);
  wave.usable = true;
  listeners.get('ready')();
  assert.deepEqual(events, ['content-changed']);
  assert.equal(commits.size, 0);
  assert.equal(listeners.size, 0);
  assert.equal(waveReadinessWatches.size, 0);
  commit();
  assert.deepEqual(events, ['content-changed'], 'the announcement happens once');
});
