// @ts-nocheck
import { findBabelEditorFiber, readBabelPlaybackBindings, subscribeBabelEditorCommits } from '@nominy/babel-babel-runtime';
import { NativeCoverageIndex } from './native-coverage-index';
import { acquireNativeSourceReadiness } from './native-waveform-readiness';

const STORAGE_PREFIX = 'tx-listen-coverage:';
const PUBLISH_DELAY = 200;
const SAVE_DELAY = 2000;
const storeOwners = new WeakMap();
// Read by the MAIN self-test: { read(): { status: 'attached'|'idle'|'stopped', error?, reviewActionId?, tracks } }.
const STATUS_KEY = Symbol.for('babel-helper/native-coverage');
const STORE_METHODS = ['recordTime', 'buildSnapshot', 'publish', 'save', 'flush', 'load', 'mergeSaved', 'mergeStored', 'getSnapshot', 'nextGapStart', 'rebuildRequired', 'trackFor', 'playableDuration', 'setTrackDuration'];

function coverageStore(value) {
  return value && STORE_METHODS.every(key => typeof value[key] === 'function') &&
    value.timeline instanceof Set && value.tracks instanceof Map && value.required instanceof Map &&
    value.trackDurations instanceof Map && value.listeners instanceof Set;
}

/** The coverage store is both editor state and a coverage prop, never an arbitrary descendant store. */
export function readNativeCoverageBinding(documentRef = document) {
  const editor = findBabelEditorFiber(documentRef);
  if (!editor) return null;
  let store = null;
  for (let hook = editor.memoizedState; hook; hook = hook.next) {
    if (!coverageStore(hook.memoizedState)) continue;
    if (store && store !== hook.memoizedState) throw new Error('Native listening store hook is ambiguous');
    store = hook.memoizedState;
  }
  let propStore = null;
  const stack = [];
  if (editor.child) stack.push(editor.child);
  while (stack.length) {
    const fiber = stack.pop(), props = fiber.memoizedProps;
    if (props?.coverage && (typeof props.onJumpToNextGap === 'function' ||
        typeof props.onJumpToUnheard === 'function' || typeof props.trackId === 'string' || typeof props.isBlocked === 'boolean')) {
      if (propStore && propStore !== props.coverage) throw new Error('Native listening coverage prop ownership is ambiguous');
      propStore = props.coverage;
    }
    if (fiber.sibling) stack.push(fiber.sibling);
    if (fiber.child) stack.push(fiber.child);
  }
  // Read-only/admin/annotation views deliberately do not expose the listening gate.
  if (!propStore) return null;
  if (!store || propStore !== store) throw new Error('Native listening coverage prop does not match the editor state hook');
  const playback = readBabelPlaybackBindings(documentRef);
  if (!playback || playback.reviewActionId !== editor.memoizedProps.reviewActionId) throw new Error('Native listening playback task ownership is unavailable');
  // Native load is a passive effect; the next native store publication commits its loaded task.
  if (store.reviewActionId !== playback.reviewActionId) return null;
  if (!Array.isArray(playback.waveTracks)) throw new Error('Native listening requires verified waveform/recording-ID bindings');
  const taskId = playback.reviewActionId;
  return { store, playback, taskId, editor, isCurrent() {
    const current = findBabelEditorFiber(documentRef);
    return store.reviewActionId === taskId && current?.memoizedProps.reviewActionId === taskId &&
      (current === editor || current?.alternate === editor) && playback.isCurrent();
  } };
}

function descriptorFor(object, key) {
  for (let owner = object; owner; owner = Object.getPrototypeOf(owner)) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    if (descriptor) return descriptor;
  }
  return null;
}

/** Observe the verified native media clock without replacing playback or transport. */
function bindAudioTrack(wave, trackId, owner) {
  const media = wave.getMediaElement?.();
  const webAudio = typeof media?.getGainNode === 'function' && typeof media.getChannelData === 'function';
  const streaming = Boolean(media?.pcm);
  if (streaming && (!media.clock || !(media.clock.members instanceof Set) ||
      media.context !== media.clock.context || typeof media.onTransportReset !== 'function' ||
      !Array.isArray(media.pcm.channels) || typeof media.pcm.availableFrom !== 'function' ||
      !['play', 'pause', 'seek', 'setRate', 'setBounds'].every(key => typeof media.clock[key] === 'function'))) {
    throw new Error(`Native listening streaming transport is unsupported for ${trackId}`);
  }
  if (!media || (!streaming && !webAudio && !Number.isFinite(media.readyState)) || typeof media.addEventListener !== 'function' ||
      typeof media.removeEventListener !== 'function' || typeof wave.getDecodedData !== 'function' ||
      typeof wave.on !== 'function' || typeof wave.un !== 'function') {
    throw new Error(`Native listening media playback is unavailable for ${trackId}`);
  }
  const setters = ['currentTime', 'playbackRate', 'volume', 'muted', 'src'];
  const descriptors: Record<string, PropertyDescriptor> = {};
  for (const key of setters) {
    const descriptor = descriptorFor(media, key);
    if (!descriptor?.get || !descriptor?.set || Object.getOwnPropertyDescriptor(media, key)?.configurable === false) {
      throw new Error(`Native listening cannot own media ${key} for ${trackId}`);
    }
    descriptors[key] = descriptor;
  }
  const mediaMethods = streaming ? [] : ['play', 'pause', 'load'];
  for (const key of mediaMethods) {
    if (typeof media[key] !== 'function') throw new Error(`Native listening requires media ${key} for ${trackId}`);
  }
  let active = true, depth = 0, loading = (!streaming && !webAudio && media.readyState < 2) || !wave.getDecodedData();
  let buffering = false, generation = 0, baseline = null, spare = {};
  const cleanups = [];
  let sourceReadiness = null;
  const valid = () => active && owner.isCurrent() && wave.getMediaElement() === media;
  function readEndpoint(target) {
    target.clock = owner.now();
    target.time = media.currentTime;
    target.rate = media.playbackRate;
    target.buffer = wave.getDecodedData();
    target.mediaBuffer = streaming ? media.pcm.channels : webAudio ? media.buffer : null;
    target.src = media.src;
    target.currentSrc = media.currentSrc;
    target.generation = generation;
    target.seeking = media.seeking;
    target.audible = !loading && !buffering &&
      (streaming ? !media.released && media.clock.members.has(media) && !media.clock.stalled &&
        media.context.state === 'running' && !media.error && !media.pcm.error
        : webAudio ? sourceReadiness?.isReady() : media.readyState >= 2) && !media.seeking &&
      !media.paused && !media.ended && !media.muted && media.volume > 0 && Boolean(target.buffer);
    return target;
  }
  function reset() { baseline = valid() ? readEndpoint(baseline || {}) : null; }
  function sample(boundary = false) {
    if (depth || !valid()) { if (!depth) baseline = null; return; }
    const next = readEndpoint(spare), previous = baseline;
    baseline = next;
    spare = previous || {};
    const track = owner.store.trackFor(trackId);
    track.lastTime = next.time;
    track.lastWallTime = next.clock;
    // Browsers may queue a final timeupdate after marking the element paused or
    // ended, before delivering pause/ended. Preserve that genuine final delta.
    const closing = boundary || media.paused || media.ended;
    if (!previous?.audible || (!next.audible && !closing) || next.seeking || loading ||
        previous.buffer !== next.buffer || previous.src !== next.src || previous.currentSrc !== next.currentSrc ||
        previous.mediaBuffer !== next.mediaBuffer ||
        previous.generation !== next.generation || (!closing && previous.rate !== next.rate) ||
        !Number.isFinite(next.time) || !Number.isFinite(previous.rate) || previous.rate <= 0) return;
    const elapsed = (next.clock - previous.clock) / 1000, advanced = next.time - previous.time;
    const bound = elapsed * previous.rate;
    // Media currentTime can stay quantized while native callbacks keep arriving.
    // Keep that interval's clock budget until the media clock actually advances;
    // otherwise its eventual catch-up is compared only with the final callback's
    // elapsed time and genuine listening is discarded as an impossible jump.
    if (advanced === 0 && next.audible && previous.rate === next.rate) {
      baseline = previous;
      spare = next;
      return;
    }
    // The native clock must really advance. Monotonic elapsed time only bounds
    // that progress; neither a stalled clock nor a seek can earn wall-time credit.
    if (!(elapsed > 0) || !(advanced > 0) || advanced > bound + 0.05) return;
    const duration = wave.getDuration();
    const end = Math.min(duration, previous.time + Math.min(advanced, bound));
    if (!(duration > 0) || previous.time < 0 || end <= previous.time) return;
    if (owner.store.trackDurations.get(trackId) !== duration) {
      owner.store.setTrackDuration(trackId, duration);
      if (!valid() || wave.getDecodedData() !== next.buffer || media.src !== next.src ||
          media.currentSrc !== next.currentSrc || generation !== next.generation) return;
    }
    if (owner.index.credit(trackId, previous.time, end, duration)) owner.changed();
  }
  function beginBoundary() {
    if (!depth) sample(true);
    depth++;
  }
  function endBoundary() {
    depth--;
    if (!depth) reset();
  }
  function boundary(action, sourceChange = false) {
    if (!valid()) return action();
    if (!depth) sample(true);
    if (sourceChange) { loading = true; generation++; }
    depth++;
    try { return action(); }
    finally {
      depth--;
      if (sourceChange) owner.flush(false);
      if (!depth) reset();
    }
  }
  function ownMethod(key) {
    const descriptor = Object.getOwnPropertyDescriptor(media, key), original = media[key];
    const wrapped = function(...args) {
      const result = boundary(() => original.apply(this, args), key === 'load');
      // Close/persist an explicit pause even when its native event is delivered
      // synchronously inside our boundary or queued until after the caller.
      if (key === 'pause') owner.flush(false);
      return result;
    };
    Object.defineProperty(media, key, { configurable: true, writable: true, value: wrapped });
    cleanups.push(() => {
      if (media[key] !== wrapped) return;
      if (descriptor) Object.defineProperty(media, key, descriptor);
      else delete media[key];
    });
  }
  const release = () => {
    if (!active) return;
    active = false;
    for (const cleanup of cleanups.reverse()) cleanup();
    baseline = null;
  };
  try {
    sourceReadiness = acquireNativeSourceReadiness(wave, reset);
    if (sourceReadiness) cleanups.push(sourceReadiness.release);
    for (const key of setters) {
      // These setters change every member's clock. Observe their shared native
      // methods once, including direct SoundTouch and bounded-play callers.
      if (streaming && (key === 'currentTime' || key === 'playbackRate')) continue;
      const original = descriptors[key], own = Object.getOwnPropertyDescriptor(media, key);
      const set = function(value) { return boundary(() => original.set.call(this, value), key === 'src'); };
      Object.defineProperty(media, key, { configurable: true, enumerable: original.enumerable, get: original.get, set });
      cleanups.push(() => {
        if (Object.getOwnPropertyDescriptor(media, key)?.set !== set) return;
        if (own) Object.defineProperty(media, key, own);
        else delete media[key];
      });
    }
    for (const key of mediaMethods) ownMethod(key);
    if (typeof media.fastSeek === 'function') ownMethod('fastSeek');
    function onMedia(name, callback) {
      const guarded = () => { if (valid()) callback(); };
      media.addEventListener(name, guarded);
      cleanups.push(() => media.removeEventListener(name, guarded));
    }
    function onWave(name, callback) {
      const guarded = () => { if (valid()) callback(); };
      cleanups.push(() => wave.un(name, guarded));
      if (typeof wave.on(name, guarded) !== 'function') throw new Error(`Native listening ${name} subscription is not owned`);
    }
    function sourceLoading() {
      sample(true);
      loading = true; buffering = false; generation++;
      reset(); owner.flush(false);
    }
    onWave('load', sourceLoading);
    onWave('ready', () => { loading = false; buffering = false; reset(); });
    // WebAudio advances from AudioContext time and has no periodic media
    // timeupdate. Observe the existing native WaveSurfer ticks, never a timer.
    if (webAudio || streaming) onWave('timeupdate', () => sample());
    onWave('destroy', () => { sample(true); owner.flush(false); release(); });
    onMedia('loadstart', sourceLoading);
    onMedia('emptied', sourceLoading);
    onMedia('seeking', reset);
    onMedia('seeked', reset);
    onMedia('play', reset);
    onMedia('playing', () => { sample(); buffering = false; reset(); });
    onMedia('waiting', () => { sample(true); buffering = true; reset(); });
    onMedia('error', () => { sample(true); loading = true; reset(); owner.flush(false); });
    onMedia('timeupdate', () => sample());
    onMedia('ratechange', () => { sample(true); reset(); });
    onMedia('volumechange', () => { sample(true); reset(); });
    for (const name of ['pause', 'ended']) onMedia(name, () => {
      if (!depth) { sample(true); reset(); owner.flush(false); }
    });
    reset();
    return { trackId, wave, media, clock: streaming ? media.clock : null, sample, reset, release, beginBoundary, endBoundary };
  } catch (error) { release(); throw error; }
}

/** Kept separate from discovery so regressions exercise the actual patched store/backend boundary. */
export function attachNativeCoverage(binding, environment = window) {
  const { store, taskId } = binding;
  if (!coverageStore(store) || store.reviewActionId !== taskId) throw new Error('Native listening store/task contract is unavailable');
  if (storeOwners.has(store)) throw new Error('Native listening store is already owned');
  let active = true, publishTimer = null, saveTimer = null, persistenceDirty = false, published = store.snapshot;
  let recordTimePatch = null, stopError = null;
  const patches = [], tracks = new Map(), clocks = new Map();
  const index = new NativeCoverageIndex(store);
  const owner = { store, index, now: () => environment.performance.now(),
    isCurrent: () => active && store.recordTime === recordTimePatch && binding.isCurrent(), changed, flush };
  storeOwners.set(store, owner);
  const originalGetSnapshot = store.getSnapshot;
  function cancelPublish() { if (publishTimer !== null) environment.clearTimeout(publishTimer); publishTimer = null; }
  function cancelSave() { if (saveTimer !== null) environment.clearTimeout(saveTimer); saveTimer = null; }
  function publishNow(notify = true) {
    if (notify) cancelPublish();
    store.snapshot = index.snapshot();
    if (notify && store.snapshot !== published) {
      published = store.snapshot;
      for (const listener of store.listeners) listener();
    }
    return store.snapshot;
  }
  function persistNow() {
    cancelSave();
    if (!persistenceDirty || store.reviewActionId !== taskId) return;
    // Native task-scoped storage remains the only authority, including its retention timestamp.
    try {
      environment.localStorage.setItem(STORAGE_PREFIX + taskId, JSON.stringify({ ...index.persisted(taskId), savedAt: Date.now() }));
      persistenceDirty = false;
    } catch (error) {
      // Storage failure must be visible, but cannot interrupt native pause/seek.
      console.error('[Babel Helper] Native listening persistence failed:', error);
    }
  }
  function changed() {
    persistenceDirty = true;
    if (publishTimer === null) publishTimer = environment.setTimeout(() => {
      publishTimer = null;
      if (owner.isCurrent()) publishNow();
    }, PUBLISH_DELAY);
    if (saveTimer === null) saveTimer = environment.setTimeout(() => {
      saveTimer = null;
      if (active) persistNow();
    }, SAVE_DELAY);
  }
  function flush(sample = true, persist = true) {
    if (!active) return;
    if (sample && owner.isCurrent()) for (const track of tracks.values()) track.sample();
    publishNow();
    if (persist) persistNow();
  }
  function patch(key, value) {
    const descriptor = Object.getOwnPropertyDescriptor(store, key);
    Object.defineProperty(store, key, { configurable: true, writable: true, value });
    patches.push(() => {
      if (store[key] !== value) return;
      if (descriptor) Object.defineProperty(store, key, descriptor);
      else delete store[key];
    });
  }
  function releaseTrack(track) {
    track.release();
    const group = clocks.get(track.clock);
    if (!group) return;
    group.tracks.delete(track);
    if (group.tracks.size) return;
    for (const restore of group.restores.reverse()) restore();
    clocks.delete(track.clock);
  }
  function bindTrack(wave, trackId) {
    const track = bindAudioTrack(wave, trackId, owner);
    tracks.set(trackId, track);
    if (!track.clock) return;
    let group = clocks.get(track.clock);
    if (group) { group.tracks.add(track); return; }
    group = { tracks: new Set([track]), restores: [] };
    clocks.set(track.clock, group);
    for (const key of ['play', 'pause', 'seek', 'setRate', 'setBounds']) {
      const clock = track.clock, original = clock[key];
      const descriptor = Object.getOwnPropertyDescriptor(clock, key);
      const wrapped = function(...args) {
        if (this !== clock || !owner.isCurrent()) return original.apply(this, args);
        const members = [...group.tracks];
        for (const member of members) member.beginBoundary();
        try { return original.apply(this, args); }
        finally {
          for (const member of members) member.endBoundary();
          if (key === 'pause') flush(false);
        }
      };
      Object.defineProperty(clock, key, { configurable: true, writable: true, value: wrapped });
      group.restores.push(() => {
        if (clock[key] !== wrapped) return;
        if (descriptor) Object.defineProperty(clock, key, descriptor);
        else delete clock[key];
      });
    }
  }
  function stopObservation(error) {
    stopError = error;
    // An unsupported observer must not break Babel's own player handoff.
    try { dispose(); }
    catch (cleanupError) { console.error('[Babel Helper] Native listening cleanup failed:', cleanupError); }
    console.error('[Babel Helper] Native listening coverage stopped:', error);
  }
  function observeMediaReplacement(wave, trackId) {
    const original = wave.setMediaElement;
    if (typeof original !== 'function') return;
    const descriptor = Object.getOwnPropertyDescriptor(wave, 'setMediaElement');
    const wrapped = function(...args) {
      if (this === wave && owner.isCurrent()) {
        try { tracks.get(trackId)?.sample(true); } catch (error) { stopObservation(error); }
      }
      const result = original.apply(this, args);
      if (this === wave && owner.isCurrent() && tracks.get(trackId)?.media !== wave.getMediaElement()) {
        try {
          releaseTrack(tracks.get(trackId));
          tracks.delete(trackId);
          bindTrack(wave, trackId);
        } catch (error) { stopObservation(error); }
      }
      return result;
    };
    Object.defineProperty(wave, 'setMediaElement', { configurable: true, writable: true, value: wrapped });
    patches.push(() => {
      if (wave.setMediaElement !== wrapped) return;
      if (descriptor) Object.defineProperty(wave, 'setMediaElement', descriptor);
      else delete wave.setMediaElement;
    });
  }
  function dispose() {
    if (!active) return;
    try { flush(); }
    finally {
      active = false;
      cancelPublish(); cancelSave();
      for (const track of tracks.values()) releaseTrack(track);
      for (const restore of patches.reverse()) restore();
      if (storeOwners.get(store) === owner) storeOwners.delete(store);
    }
  }
  try {
    patch('buildSnapshot', () => index.snapshot());
    patch('publish', () => publishNow());
    patch('getSnapshot', () => {
      // No audio sampling during React's snapshot consistency checks: reads must stay referentially stable.
      if (active) publishNow(false);
      return originalGetSnapshot();
    });
    patch('save', changed);
    patch('flush', () => flush());
    const originalMergeSaved = store.mergeSaved;
    patch('mergeSaved', function(...args) {
      const result = originalMergeSaved.apply(this, args);
      // Native cross-tab merges add bins to the existing Sets rather than replacing them.
      index.rebuild();
      return result;
    });
    const originalLoad = store.load;
    patch('load', function(...args) {
      flush();
      for (const track of tracks.values()) track.reset();
      const result = originalLoad.apply(this, args);
      index.ensure();
      return result;
    });
    const originalNextGap = store.nextGapStart;
    patch('nextGapStart', function(...args) { flush(true, false); return originalNextGap.apply(this, args); });
    recordTimePatch = function(trackId, time, duration, audible) {
      if (!owner.isCurrent() || !Number.isFinite(time) || !(duration > 0)) return;
      const track = tracks.get(trackId);
      if (!track) return; // A callback from a replaced native source cannot authorize this source.
      track.sample();
    };
    patch('recordTime', recordTimePatch);
    for (const { wave, trackId } of binding.playback.waveTracks) {
      if (typeof trackId !== 'string' || !trackId || tracks.has(trackId)) throw new Error('Native listening recording identity is ambiguous');
      bindTrack(wave, trackId);
      observeMediaReplacement(wave, trackId);
    }
    publishNow();
    return { dispose, flush, store, binding, status() {
      return { active, error: stopError instanceof Error ? stopError.message : stopError === null ? null : String(stopError),
        tracks: [...tracks].map(([trackId, track]) => ({ trackId, mediaIsCurrent: active && track.wave.getMediaElement() === track.media })) };
    } };
  } catch (error) { dispose(); throw error; }
}

/** Install once on a mounted editor. Root commits are the only rediscovery signal. */
export function installNativeCoveragePerformance() {
  const documentRef = document, windowRef = window;
  let disposed = false, current = null, releaseCommit = null, stopError = null;
  // A stopped observer keeps its failure visible until a new installation replaces it.
  const statusLease = { read() {
    if (stopError !== null) return { status: 'stopped', error: stopError, tracks: [] };
    const attached = current?.status();
    if (!attached) return { status: 'idle', tracks: [] };
    if (!attached.active) return { status: 'stopped', error: attached.error ?? 'Listening observation was released', tracks: attached.tracks };
    return { status: 'attached', reviewActionId: current.binding.taskId, tracks: attached.tracks };
  } };
  windowRef[STATUS_KEY] = statusLease;
  function fail(error) { stopError = error instanceof Error ? error.message : String(error); }
  function reconcile() {
    if (disposed) return;
    if (current?.binding.isCurrent()) return;
    current?.dispose(); current = null;
    const binding = readNativeCoverageBinding(documentRef);
    if (binding) current = attachNativeCoverage(binding, windowRef);
  }
  function flush() { current?.flush(); }
  function snapshotBeforeAction() { current?.flush(true, false); }
  function hidden() { if (documentRef.hidden) flush(); }
  function dispose() {
    if (disposed) return;
    disposed = true;
    releaseCommit?.();
    releaseCommit = null;
    documentRef.removeEventListener('visibilitychange', hidden);
    documentRef.removeEventListener('click', snapshotBeforeAction, true);
    documentRef.removeEventListener('submit', flush, true);
    documentRef.removeEventListener('keydown', onKey, true);
    windowRef.removeEventListener('pagehide', flush);
    current?.dispose(); current = null;
    if (stopError === null && windowRef[STATUS_KEY] === statusLease) delete windowRef[STATUS_KEY];
  }
  function onKey(event) { if (event.key === 'Enter') snapshotBeforeAction(); }
  function onCommit() {
    try { reconcile(); }
    catch (error) { fail(error); dispose(); console.error('[Babel Helper] Native listening coverage stopped:', error); }
  }
  try {
    releaseCommit = subscribeBabelEditorCommits(onCommit, documentRef);
    reconcile();
    documentRef.addEventListener('visibilitychange', hidden);
    documentRef.addEventListener('click', snapshotBeforeAction, true);
    documentRef.addEventListener('submit', flush, true);
    documentRef.addEventListener('keydown', onKey, true);
    windowRef.addEventListener('pagehide', flush);
    return dispose;
  } catch (error) { fail(error); dispose(); throw error; }
}
