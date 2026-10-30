import {
  AUDIO_ENHANCEMENT_ACTIVE_REQUEST, AUDIO_ENHANCEMENT_ACTIVE_RESPONSE,
  AUDIO_ENHANCEMENT_PROTOCOL_VERSION, AUDIO_ENHANCEMENT_STATE_ATTRIBUTE, AUDIO_ENHANCEMENT_STATE_EVENT,
  findBabelEditorFiber, isAudioEnhancementProgress, isAudioEnhancementStrength, parseBabelRoute, readBabelEditorState, readBabelSessionState, readAudioEnhancementState, subscribeBabelEditorCommits,
  type ActiveAudioResponse, type AudioEnhancementState
} from '@nominy/babel-babel-runtime';
import type { BabelModsHost } from '../mod-platform/page-host';
import type { ServiceRegistry } from '../mod-platform/service-registry';
import {
  AUDIO_ENHANCEMENT_COMMAND_SOURCE, AUDIO_ENHANCEMENT_EVENT_SOURCE, audioSha256,
  validateEnhancementWav, isEnhancementInstalledTrack, isEnhancementCacheMetadata,
  type EnhancementCacheMetadata, type EnhancementSourceTrack
} from '../services/audio-enhancement-stream';
import { readSourceWavHeader } from './audio-enhancement-mix';
import { AudioEnhancementWorkerClient } from './audio-enhancement-worker-client';
import { acquireNativeSourceReadiness, acquireNativeZoomReadiness, type NativeSourceReadiness } from './native-waveform-readiness';
import { readNativeStreamingSource, waitForNativeStreamingDownload, type NativeStreamingSource } from './native-streaming-source';

interface NativeRegionOptions {
  id: string;
  start: number;
  end: number;
  content?: string | HTMLElement;
  color?: string;
  drag?: boolean;
  resize?: boolean;
  resizeStart?: boolean;
  resizeEnd?: boolean;
  contentEditable?: boolean;
  channelIdx?: number;
  minLength?: number;
  maxLength?: number;
  data?: unknown;
}
interface NativeRegion extends NativeRegionOptions {
  setOptions(options: NativeRegionOptions): void;
  remove(): void;
  element?: HTMLElement | null;
}
interface NativeRegionsPlugin {
  getRegions(): NativeRegion[];
  addRegion(options: NativeRegionOptions): NativeRegion;
}
interface NativeWave {
  load(url: string, peaks?: (Float32Array | number[])[], duration?: number): Promise<void> | void;
  loadBlob(blob: Blob, peaks?: (Float32Array | number[])[], duration?: number): Promise<void> | void;
  getDecodedData(): AudioBuffer | null;
  getCurrentTime(): number;
  getPlaybackRate(): number;
  isPlaying(): boolean;
  pause(): void;
  play(start?: number, end?: number): Promise<void> | void;
  setTime(seconds: number): void;
  setPlaybackRate(rate: number): void;
  getMediaElement?(): HTMLMediaElement;
  getActivePlugins?(): unknown[];
  getVolume?(): number;
  getMuted?(): boolean;
  getScroll?(): number;
  setVolume?(volume: number): void;
  setMuted?(muted: boolean): void;
  setScroll?(scroll: number): void;
  on?(event: string, listener: (...args: unknown[]) => void): (() => void) | void;
  once?(event: string, listener: (...args: unknown[]) => void): (() => void) | void;
  stopAtPosition?: number | null;
  abortController?: AbortController;
}
interface NativeEditorHook {
  memoizedState?: unknown;
  next?: unknown;
  queue?: { dispatch?: unknown } | null;
}
interface NativeEditorFiber {
  memoizedState?: unknown;
}
interface AudioEnhancementFacade {
  getState(): AudioEnhancementState;
  getActiveAudio(requestId: string, taskId: string, selection?: string): ActiveAudioResponse;
  generate(): Promise<void>;
  selectStrength(strength: number): Promise<void>;
  setEnabled(enabled: boolean): Promise<void>;
  dispose(): Promise<void>;
}
declare global {
  interface Window {
    __babelHelperAudioEnhancementBridge?: AudioEnhancementFacade;
    __babelHelperAudioEnhancementRevision?: number;
  }
}
interface EnhancementBridgeMessage {
  type?: unknown;
  source?: unknown;
  version?: unknown;
  requestId?: unknown;
  taskId?: unknown;
  sessionId?: unknown;
  selection?: unknown;
  strength?: unknown;
  message?: unknown;
  tracks?: unknown;
  variantKey?: unknown;
  model?: unknown;
  progress?: unknown;
  cacheStatus?: unknown;
  cacheMessage?: unknown;
}

function isNativeWave(value: unknown): value is NativeWave {
  if (typeof value !== 'object' || value === null) return false;
  const wave = value as Partial<NativeWave>;
  return typeof wave.load === 'function' && typeof wave.loadBlob === 'function' &&
    typeof wave.getDecodedData === 'function' && typeof wave.getCurrentTime === 'function' &&
    typeof wave.getPlaybackRate === 'function' && typeof wave.isPlaying === 'function' &&
    typeof wave.pause === 'function' && typeof wave.play === 'function' &&
    typeof wave.setTime === 'function' && typeof wave.setPlaybackRate === 'function';
}

function isRegionsPlugin(value: unknown): value is NativeRegionsPlugin {
  if (typeof value !== 'object' || value === null) return false;
  const plugin = value as Partial<NativeRegionsPlugin>;
  return typeof plugin.getRegions === 'function' && typeof plugin.addRegion === 'function';
}
type NativeSelectionState = Record<string, { activeRegionId: string | null; [key: string]: unknown }>;
type NativeSnapshot = {
  taskId: string; key: string;
  readOnly: boolean | null;
  tracks: { id: string; label: string; audioUrl: string; wave: NativeWave | null }[];
  selection?: NativeSelectionState;
};
type RetainedTrack = EnhancementSourceTrack & {
  audioUrl: string; original: ArrayBuffer; originalBlob: Blob;
  enhanced?: ArrayBuffer; enhancedBlob?: Blob;
};
type WavePatch = {
  wave: NativeWave; trackId: string; load: NativeWave['load']; loadBlob: NativeWave['loadBlob'];
  wrappedLoad: NativeWave['load']; wrappedLoadBlob: NativeWave['loadBlob'];
  decoded: AudioBuffer | null; strength: number | null; unbind: (() => void)[];
  activeAbort: AbortController | null;
  media: HTMLMediaElement | undefined;
  stream: NativeStreamingSource | null;
};
type SourcePair = {
  strength: number; variantKey: string; tracks: { bytes: ArrayBuffer; blob: Blob }[];
};
type Session = {
  id: string; key: string; taskId: string; tracks: RetainedTrack[]; capturing: boolean; captureAbort: AbortController;
  model: string; variantKey: string; sourceNotice: string; patches: Map<NativeWave, WavePatch>; switching: boolean;
  requested: boolean;
  selected?: SourcePair;
  worker?: AudioEnhancementWorkerClient;
  queuedSwitch?: { nativeReplay: boolean; originalUrl: boolean; promise: Promise<void> };
  cache?: EnhancementCacheMetadata;
  regionAddPatches: Map<NativeRegionsPlugin, { add: NativeRegionsPlugin['addRegion']; wrapped: NativeRegionsPlugin['addRegion'] }>;
};

function nativeSnapshot(restoringOriginal = false, includeSelection = false): NativeSnapshot | null {
  const route = parseBabelRoute();
  if (!route.isTranscriptionRoute) return null;
  const state = readBabelEditorState();
  const bindings = readBabelSessionState();
  // New audio work requires known native editability. Owned Original cleanup
  // remains safe on the same workbench even while its transcript is unmounted.
  if (!restoringOriginal && (!bindings || bindings.readOnly)) return null;
  if (!state?.reviewActionId || state.tracks.length !== 2 ||
      (bindings && bindings.reviewActionId !== state.reviewActionId) ||
      (route.reviewActionId && route.reviewActionId !== state.reviewActionId) ||
      state.tracks.some(track => !track.id || !track.audioUrl) || new Set(state.tracks.map(track => track.id)).size !== 2) return null;
  const fiber = findBabelEditorFiber() as NativeEditorFiber | null;
  const waves = new Map<string, NativeWave>();
  let selection: NativeSnapshot['selection'];
  for (let value: unknown = fiber?.memoizedState; typeof value === 'object' && value !== null;) {
    const hook = value as NativeEditorHook;
    const hookState = hook.memoizedState;
    const registry = typeof hookState === 'object' && hookState !== null && 'current' in hookState ? hookState.current : null;
    if (typeof registry === 'object' && registry !== null) {
      for (const track of state.tracks) {
        if (!(track.id in registry)) continue;
        const entry: unknown = Reflect.get(registry, track.id);
        if (typeof entry !== 'object' || entry === null || !('wavesurfer' in entry)) continue;
        if (isNativeWave(entry.wavesurfer)) waves.set(track.id, entry.wavesurfer);
      }
    }
    const selected = hook.memoizedState;
    if (includeSelection && typeof selected === 'object' && selected !== null && typeof hook.queue?.dispatch === 'function' &&
        state.tracks.every(track => {
          const entry: unknown = Reflect.get(selected, track.id);
          return typeof entry === 'object' && entry !== null && 'activeRegionId' in entry &&
            (entry.activeRegionId === null || typeof entry.activeRegionId === 'string');
        })) {
      selection = selected as NativeSelectionState;
    }
    if (!includeSelection && waves.size === state.tracks.length) break;
    value = hook.next;
  }
  return {
    taskId: state.reviewActionId,
    readOnly: bindings?.readOnly ?? null,
    key: JSON.stringify([state.reviewActionId, state.tracks.map(track => [track.id, track.audioUrl])]),
    tracks: state.tracks.map(track => ({ ...track, wave: waves.get(track.id) ?? null })),
    selection
  };
}

function sourceWavTiming(bytes: ArrayBuffer): { sampleRate: number; frameCount: number } {
  const { sampleRate, frameCount } = readSourceWavHeader(bytes);
  return { sampleRate, frameCount };
}

export function initAudioEnhancementBridge(workerUrl = document.currentScript?.getAttribute('data-audio-worker-url') || ''): void {
  const page = window;
  if (page.__babelHelperAudioEnhancementBridge) return;
  let enabled = false;
  let disposed = false;
  let disposing = false;
  let disposal: Promise<void> | null = null;
  let restorationFailed = false;
  let facade: AudioEnhancementFacade | null = null;
  let session: Session | null = null;
  let tail: Promise<void> = Promise.resolve();
  let revision = Number(page.__babelHelperAudioEnhancementRevision) || 0;
  revision = Math.max(revision, readAudioEnhancementState()?.revision || 0);
  let state: AudioEnhancementState = {
    version: AUDIO_ENHANCEMENT_PROTOCOL_VERSION, taskId: '', status: 'idle',
    strength: 0, desiredStrength: 0, revision, variantKey: ''
  };
  const nativeFetch = window.fetch;
  let fetchInstalled = false;
  let stopNativeCommits: (() => void) | null = null;
  let nativeObservationGeneration = 0;
  let nativeReconcileQueued = false;
  let lastNativeSnapshot: NativeSnapshot | null = null;
  const nativeWaveObservers = new Map<NativeWave, { dispose: (() => void)[]; decoded: AudioBuffer | null }>();

  function ownsBridge(): boolean {
    return facade !== null && page.__babelHelperAudioEnhancementBridge === facade;
  }

  function getState(): AudioEnhancementState {
    // A rollback within the writer drain is not a terminal shutdown result.
    // Keep consumers pending until Original is verified or the drain fails.
    if (disposing && !restorationFailed && session) return {
      ...state, status: 'switching', desiredStrength: 0, progress: undefined,
      message: 'Restoring Original audio before disabling enhancement…'
    };
    return { ...state };
  }

  function publish(changes: Partial<AudioEnhancementState> = {}): void {
    state = { ...state, ...changes, revision: ++revision };
    if (session?.variantKey && session.taskId === state.taskId) state.pairedVariantKey = session.variantKey;
    else delete state.pairedVariantKey;
    if (state.status === 'idle' || state.status === 'ready' || state.status === 'error') delete state.progress;
    if (!disposed && ownsBridge()) {
      page.__babelHelperAudioEnhancementRevision = revision;
      const published = getState();
      document.documentElement.setAttribute(AUDIO_ENHANCEMENT_STATE_ATTRIBUTE, JSON.stringify(published));
      window.dispatchEvent(new CustomEvent(AUDIO_ENHANCEMENT_STATE_EVENT, { detail: published }));
      window.postMessage({ source: AUDIO_ENHANCEMENT_EVENT_SOURCE, type: 'state', state: published, sessionId: session?.id || '' }, window.location.origin);
    }
  }

  function current(target: Session, snapshot = nativeSnapshot(!enabled)): boolean {
    return !disposed && ownsBridge() && session === target && snapshot?.key === target.key;
  }

  function selectionNotice(target: Session, strength: number): string {
    let selection = strength === 100 ? 'Enhanced audio selected.' : strength === 0
      ? 'Original audio selected.' : `${strength}% Enhanced / ${100 - strength}% Original audio selected.`;
    if (strength > 0 && target.cache?.cacheStatus === 'hit') {
      selection += ' Reusing the locally cached pair.';
    } else if (strength > 0 && target.cache?.cacheStatus === 'stored') {
      selection += ' Pair saved in the local cache.';
    }
    const warning = target.cache?.cacheStatus === 'unavailable'
      ? `Local audio cache unavailable: ${target.cache.cacheMessage || 'The enhanced pair could not be retained for reuse.'}` : '';
    return [selection, target.sourceNotice, warning].filter(Boolean).join(' ');
  }

  function release(target: Session): void {
    target.captureAbort.abort();
    target.worker?.dispose();
    target.queuedSwitch = undefined;
    for (const [plugin, patch] of target.regionAddPatches) {
      if (plugin.addRegion === patch.wrapped) plugin.addRegion = patch.add;
    }
    target.regionAddPatches.clear();
    for (const patch of target.patches.values()) {
      if (patch.activeAbort && patch.wave.abortController === patch.activeAbort) patch.activeAbort.abort();
      if (patch.wave.load === patch.wrappedLoad) patch.wave.load = patch.load;
      if (patch.wave.loadBlob === patch.wrappedLoadBlob) patch.wave.loadBlob = patch.loadBlob;
      for (const unbind of patch.unbind) unbind();
    }
    target.patches.clear();
    target.selected = undefined;
    target.tracks.length = 0;
  }

  function worker(target: Session): AudioEnhancementWorkerClient {
    return target.worker ??= new AudioEnhancementWorkerClient(workerUrl);
  }

  const selectedFetch: typeof fetch = async (input, init) => {
    // A foreign wrapper may retain this function after it stops being topmost.
    // Original URL restoration must not wait on its own pending switch queue.
    if (!enabled || disposing || disposed || !ownsBridge()) return nativeFetch.call(window, input, init);
    const target = session;
    const url = input instanceof Request ? input.url : new URL(String(input), window.location.href).href;
    const track = target && current(target)
      ? target.tracks.find(item => new URL(item.audioUrl, window.location.href).href === url) : null;
    const method = init?.method || (input instanceof Request ? input.method : 'GET');
    if (track && method.toUpperCase() === 'GET') {
      if (target?.switching) await tail;
      if (!enabled || disposing || disposed || !ownsBridge() || !target || !current(target)) return nativeFetch.call(window, input, init);
      if (init?.signal?.aborted || (input instanceof Request && input.signal.aborted)) throw new DOMException('Aborted', 'AbortError');
      const blob = target.selected?.tracks[target.tracks.indexOf(track)]?.blob;
      if (blob) {
        const headers = new Headers({ 'Content-Type': 'audio/wav', 'Content-Length': String(blob.size), 'Accept-Ranges': 'bytes' });
        const range = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get('Range');
        if (!range) return new Response(blob, { status: 200, headers });
        // The streaming PCM reader seeks with byte ranges, not whole WAVs.
        const match = /^bytes=(\d+)-(\d*)$/.exec(range);
        const start = match ? Number(match[1]) : NaN;
        const end = match?.[2] ? Math.min(Number(match[2]), blob.size - 1) : blob.size - 1;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= blob.size || end < start) {
          headers.set('Content-Range', `bytes */${blob.size}`);
          headers.set('Content-Length', '0');
          return new Response(null, { status: 416, headers });
        }
        headers.set('Content-Range', `bytes ${start}-${end}/${blob.size}`);
        headers.set('Content-Length', String(end - start + 1));
        return new Response(blob.slice(start, end + 1), { status: 206, headers });
      }
    }
    return nativeFetch.call(window, input, init);
  };

  function patchWave(target: Session, track: RetainedTrack, wave: NativeWave,
    stream?: NativeStreamingSource | null): WavePatch {
    const existing = target.patches.get(wave);
    if (existing) {
      const media = wave.getMediaElement?.();
      if (existing.media !== media) {
        existing.stream = readNativeStreamingSource(wave);
        existing.media = media;
        existing.strength = null;
        existing.decoded = null;
      }
      return existing;
    }
    if (typeof wave.load !== 'function' || typeof wave.loadBlob !== 'function') throw new Error('Native audio player does not support source replacement.');
    const patch: WavePatch = {
      wave, trackId: track.trackId, load: wave.load, loadBlob: wave.loadBlob,
      wrappedLoad: wave.load, wrappedLoadBlob: wave.loadBlob,
      decoded: null, strength: null, unbind: [], activeAbort: null, media: wave.getMediaElement?.(),
      stream: stream === undefined ? readNativeStreamingSource(wave) : stream
    };
    const releaseZoom = acquireNativeZoomReadiness(wave);
    if (releaseZoom) patch.unbind.push(releaseZoom);
    // A native rerender may replay its old URL/peaks. Keep all native loaders on
    // the selected WAV instead of supplying stale precomputed renderer peaks.
    patch.wrappedLoad = (...args: Parameters<NativeWave['load']>) => {
      if (!current(target)) return patch.load.apply(wave, args);
      if (args[0] !== track.audioUrl) patch.strength = null;
      return queueSwitch(target, true);
    };
    patch.wrappedLoadBlob = (...args: Parameters<NativeWave['loadBlob']>) => {
      if (!current(target)) return patch.loadBlob.apply(wave, args);
      if (args[0] !== target.selected?.tracks[target.tracks.indexOf(track)]?.blob) patch.strength = null;
      return queueSwitch(target, true);
    };
    wave.load = patch.wrappedLoad;
    wave.loadBlob = patch.wrappedLoadBlob;
    if (typeof wave.on === 'function') {
      const unbind = wave.on('ready', () => {
        if (current(target) && !target.switching) void queueSwitch(target, true);
      });
      if (typeof unbind === 'function') patch.unbind.push(unbind);
    }
    target.patches.set(wave, patch);
    return patch;
  }

  function requestedStrength(target: Session): number {
    return enabled && target.variantKey ? state.desiredStrength : 0;
  }

  async function sourcePair(target: Session, strength: number, latest: () => number): Promise<SourcePair> {
    if (target.selected?.strength === strength) return target.selected;
    const variantKey = strength === 0 ? '' : strength === 100 ? target.variantKey
      : await audioSha256(new TextEncoder().encode(JSON.stringify(['zip-linear-pcm16-v1', target.variantKey, strength])).buffer);
    // Hashing yields: discard an obsolete request before allocating either mix.
    if (!current(target) || strength !== latest()) throw new Error('Audio strength request was superseded.');
    const tracks = strength === 0
      ? target.tracks.map(track => ({ bytes: track.original, blob: track.originalBlob }))
      : strength === 100
        ? target.tracks.map(track => {
          if (!track.enhanced || !track.enhancedBlob) throw new Error('Enhanced audio is unavailable.');
          return { bytes: track.enhanced, blob: track.enhancedBlob };
        })
        : await worker(target).mix(target.tracks.map(track => {
          if (!track.enhancedBlob) throw new Error('Enhanced audio is unavailable.');
          return { original: track.originalBlob, enhanced: track.enhancedBlob };
        }), strength);
    if (!current(target) || strength !== latest()) throw new Error('Audio strength request was superseded.');
    return { strength, variantKey, tracks };
  }

  async function replaceSources(target: Session, strength: number, originalUrl = false, followDesired = true): Promise<void> {
    const loading = nativeSnapshot(!enabled);
    if (!current(target, loading) || !loading?.tracks.every(track => track.wave)) return;
    // A remounted streaming player starts its Original download again; switch
    // only once Babel reports the complete PCM, never against a partial stream.
    await waitForNativeStreamingDownload(loading.tracks.map(track => track.wave!));
    const snapshot = nativeSnapshot(!enabled);
    if (!current(target, snapshot) || !snapshot?.tracks.every(track => track.wave)) return;
    const latestStrength = () => followDesired ? requestedStrength(target) : strength;
    const entries = target.tracks.map(track => {
      const wave = snapshot.tracks.find(item => item.id === track.trackId)?.wave;
      if (!wave) throw new Error('A native audio player was replaced before source switching.');
      const patch = patchWave(target, track, wave);
      return { track, patch, wave };
    });
    for (const { patch } of entries) patch.stream?.assertCurrent();
    if (entries.every(entry => entry.patch.strength === strength && entry.patch.decoded === entry.wave.getDecodedData())) {
      if (target.variantKey && state.status === 'processing') publish({
        strength, variantKey: target.selected?.variantKey || '', status: 'ready', message: selectionNotice(target, strength)
      });
      return;
    }
    if (strength > 0 && entries.some(entry => !entry.track.enhancedBlob)) return;
    const priorPair = target.selected;
    if (!priorPair) return;
    const priorStatus = state.status;
    const priorMessage = state.message || '';
    const priorStreams = entries.map(({ patch }) => patch.stream?.current ?? null);
    const stillSameWaves = () => {
      const fresh = nativeSnapshot(!enabled);
      return current(target, fresh) && entries.every(entry => fresh?.tracks.find(track => track.id === entry.track.trackId)?.wave === entry.wave);
    };
    target.switching = true;
    publish({ status: 'switching', message: strength > 0 ? 'Preparing selected audio for native players…' : 'Restoring original audio…' });
    let preparedPair: SourcePair | undefined;
    try {
      while (stillSameWaves()) {
        const requested = latestStrength();
        try {
          preparedPair = await sourcePair(target, requested, latestStrength);
          break;
        } catch (error) {
          if (!stillSameWaves()) break;
          if (requested !== latestStrength()) continue;
          throw error;
        }
      }
    } catch (error) {
      target.switching = false;
      throw error;
    }
    if (!preparedPair || !stillSameWaves()) { target.switching = false; return; }
    if (preparedPair === priorPair && entries.every(entry =>
      entry.patch.strength === priorPair.strength && entry.patch.decoded === entry.wave.getDecodedData())) {
      target.switching = false;
      publish({
        strength: priorPair.strength, variantKey: priorPair.variantKey,
        status: !followDesired && priorStatus === 'error' ? 'error' : target.variantKey ? 'ready' : priorStatus,
        message: !followDesired && priorStatus === 'error' ? priorMessage : target.variantKey
          ? selectionNotice(target, priorPair.strength) : priorMessage
      });
      return;
    }
    // Worker preparation leaves the committed native audio playing. Snapshot
    // regions and playback only now so edits made during preparation stay native.
    const transport = entries.map(({ wave }) => {
      const plugins = (wave.getActivePlugins?.() || []).filter(isRegionsPlugin);
      return {
        playing: wave.isPlaying(),
        end: wave.stopAtPosition ?? null,
        pendingPlay: undefined as Promise<void> | void,
        // Native ready callbacks rebuild annotation regions. Let those callbacks
        // register real DOM/editing listeners, but retain the current annotation
        // membership, metadata and options rather than an old ready closure.
        plugins: plugins.map(plugin => ({ plugin, regions: plugin.getRegions().map(region => ({ options: {
          id: region.id, start: region.start, end: region.end, content: region.content,
          color: region.color, drag: region.drag, resize: region.resize,
          resizeStart: region.resizeStart, resizeEnd: region.resizeEnd, contentEditable: region.contentEditable,
          channelIdx: region.channelIdx, minLength: region.minLength, maxLength: region.maxLength, data: region.data
        } })) }))
      };
    });
    if (transport.some((saved, index) => saved.plugins.length && typeof entries[index].wave.once !== 'function')) {
      target.switching = false;
      throw new Error('Native region editing requires ready notifications for audio source replacement.');
    }
    let ownPlaybackCommand = false;
    const playbackCleanups = entries.map(({ wave, patch }, index) => {
      const play = wave.play, pause = wave.pause, setTime = wave.setTime;
      const group = patch.stream
        ? entries.flatMap((entry, lane) => entry.patch.stream?.clock === patch.stream!.clock ? [transport[lane]] : [])
        : [transport[index]];
      let playInvocation = 0;
      const wrappedPlay: NativeWave['play'] = function(this: NativeWave, start, end) {
        if (!ownPlaybackCommand) {
          for (const intent of group) {
            intent.playing = true;
            if (start != null) intent.end = null;
            if (end != null) intent.end = end;
          }
        }
        let pending: Promise<void> | void;
        playInvocation++;
        try { pending = play.call(this, start, end); }
        finally { playInvocation--; }
        transport[index].pendingPlay = pending;
        return pending;
      };
      const wrappedPause: NativeWave['pause'] = function(this: NativeWave) {
        if (!ownPlaybackCommand) {
          for (const intent of group) { intent.playing = false; intent.end = null; }
        }
        return pause.call(this);
      };
      const wrappedSetTime: NativeWave['setTime'] = function(this: NativeWave, seconds) {
        if (!ownPlaybackCommand && !playInvocation) for (const intent of group) intent.end = null;
        return setTime.call(this, seconds);
      };
      wave.play = wrappedPlay;
      wave.pause = wrappedPause;
      wave.setTime = wrappedSetTime;
      return () => {
        if (wave.play === wrappedPlay) wave.play = play;
        if (wave.pause === wrappedPause) wave.pause = pause;
        if (wave.setTime === wrappedSetTime) wave.setTime = setTime;
      };
    });
    function pauseForSwitch(): void {
      ownPlaybackCommand = true;
      try { for (const { wave } of entries) wave.pause(); }
      finally { ownPlaybackCommand = false; }
    }
    for (const saved of transport) {
      for (const savedPlugin of saved.plugins) {
        const { plugin } = savedPlugin;
        const optionsById = new Map(savedPlugin.regions.map(item => [item.options.id, item.options]));
        const add = plugin.addRegion;
        const wrapped: NativeRegionsPlugin['addRegion'] = options => add.call(plugin, optionsById.get(options.id) ?? options);
        target.regionAddPatches.set(plugin, { add, wrapped });
        plugin.addRegion = wrapped;
      }
    }
    function restoreRegions(): void {
      if (!stillSameWaves()) return;
      for (const saved of transport) {
        for (const { plugin, regions } of saved.plugins) {
          const retained = new Map(regions.map(item => [item.options.id, item.options]));
          const present = new Map<string, NativeRegion>();
          for (const region of plugin.getRegions()) {
            if (!retained.has(region.id) || present.has(region.id)) region.remove();
            else present.set(region.id, region);
          }
          for (const [id, options] of retained) {
            const region = present.get(id) ?? plugin.addRegion(options);
            region.setOptions(options);
            region.data = options.data;
          }
        }
      }
    }
    async function load(pair: SourcePair, followDesired = false): Promise<boolean> {
      // Streaming players own an immutable URL and a shared native clock.
      // Decode both lanes before interrupting playback, then commit their PCM
      // together. Never clear src: that releases a stream and aborts its reader.
      const streams = await Promise.all(entries.map(async ({ patch }, index) => {
        const stream = patch.stream;
        if (!stream) return null;
        stream.assertCurrent();
        if (pair === priorPair) return priorStreams[index];
        return stream.prepare(pair.tracks[index].bytes);
      }));
      if (!stillSameWaves()) throw new Error('The native task or audio players changed during source preparation.');
      if (followDesired && latestStrength() !== pair.strength) return false;
      for (const { patch } of entries) patch.stream?.assertCurrent();
      pauseForSwitch();
      const undo: (() => void)[] = [];
      try {
        entries.forEach(({ patch }, index) => {
          if (patch.stream) undo.push(patch.stream.apply(streams[index]!));
        });
      } catch (error) {
        for (const restore of undo.reverse()) restore();
        throw error;
      }
      // Native ready callbacks synchronize zoom across lanes. Keep the other
      // lane decoded until this load finishes; a failed lane is restored first.
      const missingIndex = entries.findIndex(({ wave }) => !wave.getDecodedData());
      const firstIndex = Math.max(0, missingIndex);
      for (let index = 0; index < entries.length; index += 1) {
        const entryIndex = (firstIndex + index) % entries.length;
        const { track, patch, wave } = entries[entryIndex];
        if (!stillSameWaves()) throw new Error('The native task or audio players changed during source switching.');
        const { promise, resolve, reject } = Promise.withResolvers<void>();
        let settled = false;
        const unbind: (() => void)[] = [];
        let completion: Promise<void> | null = null;
        let waveReady = false;
        let sourceReadiness: NativeSourceReadiness | null = null;
        const finish = (error?: unknown) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeout);
          for (const cleanup of unbind) cleanup();
          patch.activeAbort = null;
          if (error) reject(error); else resolve();
        };
        const finishWhenPlayable = () => {
          try {
            if (waveReady && (!sourceReadiness || sourceReadiness.isReady())) finish();
          } catch (error) { finish(error); }
        };
        const timeout = window.setTimeout(() => {
          if (wave.abortController === patch.activeAbort) patch.activeAbort?.abort();
          finish(new Error('Native audio source loading timed out.'));
        }, 120000);
        try {
          sourceReadiness = acquireNativeSourceReadiness(wave, finishWhenPlayable, track.frameCount / track.sampleRate);
          if (sourceReadiness) unbind.push(sourceReadiness.release);
          if (typeof wave.once === 'function') {
            // Run synchronously after native ready/rebuild handlers, while their
            // annotation-sync guard is still active. Never suppress region-created:
            // it owns native split, selection, tooltip and edit registration.
            const ready = wave.once('ready', () => { restoreRegions(); waveReady = true; finishWhenPlayable(); });
            const failed = wave.once('error', (error: unknown) => finish(error || new Error('Native audio decoding failed.')));
            if (typeof ready === 'function') unbind.push(ready);
            if (typeof failed === 'function') unbind.push(failed);
          }
          const blob = pair.tracks[entryIndex]?.blob;
          if (!blob) throw new Error('The requested native audio source is unavailable.');
          let pending: Promise<void> | void;
          ownPlaybackCommand = true;
          try {
            pending = patch.stream
              ? patch.load.call(wave, patch.stream.src, streams[entryIndex]!.peaks, streams[entryIndex]!.duration)
              : originalUrl && pair.strength === 0
                ? patch.load.call(wave, track.audioUrl) : patch.loadBlob.call(wave, blob);
          } finally { ownPlaybackCommand = false; }
          patch.activeAbort = wave.abortController instanceof AbortController ? wave.abortController : null;
          if (pending && typeof pending.then === 'function') {
            completion = pending;
            pending.then(() => { waveReady = true; finishWhenPlayable(); }, finish);
          }
          else if (typeof wave.once !== 'function') finish(new Error('Native audio player does not expose load completion.'));
        } catch (error) { finish(error); }
        await promise;
        if (completion) await completion;
        if (typeof wave.once !== 'function') restoreRegions();
        if (followDesired && latestStrength() !== pair.strength) return false;
      }
      if (!stillSameWaves()) throw new Error('The native task or audio players changed during source switching.');
      entries.forEach(({ wave, track, patch }) => {
        const audio = wave.getDecodedData();
        if (!audio || Math.abs(audio.duration - track.frameCount / track.sampleRate) > 1 / audio.sampleRate + 0.000001) {
          throw new Error('Native player decoded an incorrectly timed audio source.');
        }
        patch.decoded = audio;
        patch.strength = pair.strength;
      });
      return true;
    }
    async function restoreTransport(): Promise<void> {
      if (!stillSameWaves()) return;
      // Pitch-preserving media retains current seek, gain, mute and rate intent;
      // replaying a pre-decode position would overwrite newer user input.
      // Restore only region DOM styles and our temporary playback interruption.
      // A user may have started the previous source during decoding. Rebind
      // playback to the newly decoded pair without changing the latest intent.
      pauseForSwitch();
      const selection = nativeSnapshot(!enabled, true)?.selection;
      for (let index = 0; index < entries.length; index += 1) {
        const activeRegionId = selection?.[entries[index].track.trackId]?.activeRegionId;
        if (activeRegionId === undefined) continue;
        for (const { plugin } of transport[index].plugins) for (const region of plugin.getRegions()) {
          if (region.element) region.element.style.filter = region.id === activeRegionId ? 'brightness(0.8)' : '';
        }
      }
      const playing: Promise<void>[] = [];
      ownPlaybackCommand = true;
      try {
        for (let index = 0; index < entries.length; index += 1) {
          if (transport[index].playing) {
            if (!entries[index].wave.isPlaying()) entries[index].wave.play(undefined, transport[index].end ?? undefined);
            const pending = transport[index].pendingPlay;
            if (pending) playing.push(pending);
          }
        }
      } finally { ownPlaybackCommand = false; }
      await Promise.all(playing);
    }
    try {
      let appliedPair: SourcePair | undefined = preparedPair;
      preparedPair = undefined;
      while (stillSameWaves()) {
        const requested = latestStrength();
        try {
          if (appliedPair?.strength !== requested) {
            appliedPair = undefined;
            appliedPair = await sourcePair(target, requested, latestStrength);
          }
        } catch (error) {
          if (!stillSameWaves()) return;
          if (requested !== latestStrength()) continue;
          throw error;
        }
        if (!stillSameWaves()) return;
        if (appliedPair.strength !== latestStrength()) continue;
        if (!await load(appliedPair, true)) continue;
        await restoreTransport();
        if (latestStrength() === appliedPair.strength) break;
        pauseForSwitch();
      }
      if (stillSameWaves() && appliedPair) {
        target.selected = appliedPair;
        publish({
          strength: appliedPair.strength, variantKey: appliedPair.variantKey,
          status: !followDesired && priorStatus === 'error' ? 'error' : target.variantKey ? 'ready'
            : state.status === 'error' || priorStatus === 'error' ? 'error' : 'processing',
          message: !followDesired && priorStatus === 'error' ? priorMessage : target.variantKey
            ? selectionNotice(target, appliedPair.strength) : state.status === 'error' ? state.message : priorMessage || target.sourceNotice
        });
      }
    } catch (error) {
      if (stillSameWaves()) {
        try {
          await load(priorPair);
          await restoreTransport();
          publish({ strength: priorPair.strength, variantKey: priorPair.variantKey, status: 'error',
            message: `Audio switch failed; previous source restored. ${error instanceof Error ? error.message : String(error)}` });
        } catch (rollbackError) {
          // Playback stays paused; mismatched decoded buffers remain unavailable.
          pauseForSwitch();
          publish({ strength: priorPair.strength, variantKey: priorPair.variantKey, status: 'error',
            message: `Native audio restoration failed: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}` });
        }
      }
    } finally {
      for (const cleanup of playbackCleanups) cleanup();
      for (const [plugin, patch] of target.regionAddPatches) {
        if (plugin.addRegion === patch.wrapped) plugin.addRegion = patch.add;
      }
      target.regionAddPatches.clear();
      target.switching = false;
    }
  }

  function queueSwitch(target: Session, nativeReplay = false, originalUrl = false): Promise<void> {
    if (target.queuedSwitch?.nativeReplay === nativeReplay && target.queuedSwitch.originalUrl === originalUrl) {
      return target.queuedSwitch.promise;
    }
    const operation = tail.then(async () => {
      if (target.queuedSwitch?.promise === queued.promise) target.queuedSwitch = undefined;
      if (!current(target) || !target.tracks.length) return;
      const retainCommitted = nativeReplay && enabled && state.status === 'error';
      await replaceSources(target, retainCommitted ? state.strength : requestedStrength(target), originalUrl, !retainCommitted);
    });
    tail = operation.catch(error => {
      if (current(target)) publish({ status: 'error', message: error instanceof Error ? error.message : String(error) });
    });
    const queued = { nativeReplay, originalUrl, promise: tail };
    target.queuedSwitch = queued;
    return tail;
  }

  async function drainSwitches(): Promise<void> {
    let pending: Promise<void>;
    do {
      pending = tail;
      await pending;
    } while (pending !== tail);
  }

  async function capture(target: Session, snapshot: NativeSnapshot): Promise<void> {
    if (!target.requested || target.capturing || target.tracks.length || !snapshot.tracks.every(track => (track.wave?.getDecodedData()?.length || 0) > 0)) return;
    target.capturing = true;
    try {
      await waitForNativeStreamingDownload(snapshot.tracks.map(native => native.wave!), target.captureAbort.signal,
        () => publish({ status: 'processing', message: 'Waiting for Babel to finish downloading the task audio…' }));
      if (!enabled || !current(target)) return;
      // Preflight the complete pair before installing loaders or requesting
      // enhancement. A native streaming waveform contains preview peaks, not
      // the full PCM, so it must never become the Original capture fallback.
      const streams = snapshot.tracks.map(native => readNativeStreamingSource(native.wave!));
      const tracks = await Promise.all(snapshot.tracks.map(async (native, index): Promise<RetainedTrack> => {
        const audio = native.wave?.getDecodedData();
        if (!audio) throw new Error('The native source audio was replaced during capture.');
        let bytes: ArrayBuffer;
        let timing: { sampleRate: number; frameCount: number };
        try {
          const response = await nativeFetch.call(window, native.audioUrl, { signal: target.captureAbort.signal });
          if (!response.ok) throw new Error(`Source download returned HTTP ${response.status}.`);
          bytes = await response.arrayBuffer();
          timing = sourceWavTiming(bytes);
        } catch (error) {
          if (target.captureAbort.signal.aborted || !current(target)) throw error;
          if (streams[index]) throw error;
          bytes = await worker(target).encode(audio);
          timing = { sampleRate: audio.sampleRate, frameCount: audio.length };
          target.sourceNotice = 'Original source WAV could not be read; preserving the native decoded audio as float32 WAV.';
        }
        if (Math.abs(timing.frameCount / timing.sampleRate - audio.duration) > 1 / audio.sampleRate + 0.000001) {
          throw new Error('Source WAV duration does not match the loaded native player.');
        }
        const stream = streams[index];
        stream?.assertCurrent();
        if (stream && (timing.sampleRate !== stream.context.sampleRate || timing.frameCount !== stream.pcm.totalFrames)) {
          throw new Error('Source WAV duration does not match the loaded native player.');
        }
        return {
          trackId: native.id, speakerKey: native.id, trackLabel: native.label, audioUrl: native.audioUrl,
          ...timing, sourceSha256: await audioSha256(bytes),
          original: bytes, originalBlob: new Blob([bytes], { type: 'audio/wav' })
        };
      }));
      if (!enabled || !current(target)) return;
      target.tracks = tracks;
      target.selected = { strength: 0, variantKey: '', tracks: tracks.map(track => ({ bytes: track.original, blob: track.originalBlob })) };
      for (const track of tracks) {
        const wave = snapshot.tracks.find(item => item.id === track.trackId)?.wave;
        if (!wave) throw new Error('The native source player was replaced during capture.');
        const patch = patchWave(target, track, wave, streams[snapshot.tracks.findIndex(item => item.id === track.trackId)]);
        patch.strength = 0; patch.decoded = wave.getDecodedData();
      }
      dispatchSources(target);
    } catch (error) {
      if (enabled && current(target)) publish({ status: 'error', message: error instanceof Error ? error.message : String(error) });
    } finally {
      target.capturing = false;
    }
  }

  function dispatchSources(target: Session): void {
    publish({ status: 'processing', message: `Preparing ZipEnhancer for both tracks… ${target.sourceNotice}`.trim() });
    window.postMessage({ source: AUDIO_ENHANCEMENT_EVENT_SOURCE, type: 'sources-ready',
      sessionId: target.id, taskId: target.taskId,
      tracks: target.tracks.map(({ trackId, speakerKey, trackLabel, sourceSha256, sampleRate, frameCount }) =>
        ({ trackId, speakerKey, trackLabel, sourceSha256, sampleRate, frameCount })) }, window.location.origin);
  }

  function reconcileNativeAudio(snapshot: NativeSnapshot | null): void {
    if (disposed || !enabled) return;
    if (!snapshot) {
      const owned = session && nativeSnapshot(true);
      if (owned && session && owned.key === session.key) {
        // Unknown metadata keeps the enabled owner and its Originals intact.
        // Confirmed readonly uses the existing serialized cleanup path.
        if (owned.readOnly === true) void setEnabled(false);
        return;
      }
      if (session) { release(session); session = null; publish({ taskId: '', strength: 0, desiredStrength: 0, status: 'idle', variantKey: '', message: '' }); }
      if (window.fetch === selectedFetch) window.fetch = nativeFetch;
      fetchInstalled = false;
      return;
    }
    if (!session || session.key !== snapshot.key) {
      if (session) release(session);
      session = { id: crypto.randomUUID(), key: snapshot.key, taskId: snapshot.taskId,
        tracks: [], capturing: false, captureAbort: new AbortController(), model: '', variantKey: '', sourceNotice: '',
        patches: new Map(), regionAddPatches: new Map(), switching: false, requested: false };
      if (window.fetch === selectedFetch) window.fetch = nativeFetch;
      fetchInstalled = false;
      publish({ taskId: session.taskId, strength: 0, desiredStrength: 0, status: 'idle', variantKey: '', model: '', message: 'Original audio selected. Generate to enhance both tracks; remote processing uploads Original audio.' });
    }
    const target = session;
    if (!target.requested) return;
    if (!target.tracks.length && state.status !== 'error') { void capture(target, snapshot); return; }
    if (target.switching || !target.tracks.length) return;
    const live = new Set(snapshot.tracks.map(track => track.wave));
    for (const [wave, patch] of target.patches) {
      if (!live.has(wave)) {
        if (wave.load === patch.wrappedLoad) wave.load = patch.load;
        if (wave.loadBlob === patch.wrappedLoadBlob) wave.loadBlob = patch.loadBlob;
        for (const unbind of patch.unbind) unbind();
        target.patches.delete(wave);
      }
    }
    for (const track of target.tracks) {
      const wave = snapshot.tracks.find(item => item.id === track.trackId)?.wave;
      if (!wave) continue;
      const patch = patchWave(target, track, wave);
      if (wave.getDecodedData()?.length && (patch.strength !== state.strength || patch.decoded !== wave.getDecodedData())) {
        // Retained originals are never replaced by a remounted enhanced buffer.
        void queueSwitch(target, true);
        break;
      }
    }
  }

  function stopNativeObservation(): void {
    nativeObservationGeneration += 1;
    nativeReconcileQueued = false;
    stopNativeCommits?.();
    stopNativeCommits = null;
    for (const binding of nativeWaveObservers.values()) {
      for (const dispose of binding.dispose) dispose();
    }
    nativeWaveObservers.clear();
    lastNativeSnapshot = null;
  }

  function failNativeObservation(error: unknown): void {
    const message = `Native audio observation failed: ${error instanceof Error ? error.message : String(error)}. Enhancement observation has stopped; disable and re-enable it after correcting the native error.`;
    stopNativeObservation();
    console.error('[Babel Helper]', message);
    // Keep the existing serialized Original restoration and its truthful failure
    // state. A missing event source must never create a polling replacement.
    void setEnabled(false).then(() => {
      publish({ status: 'error', message: state.strength === 0 ? message : `${message} ${state.message || ''}` });
    }).catch(restoreError => {
      publish({ status: 'error', message: `${message} Original restoration failed: ${String(restoreError)}` });
    });
  }

  function queueNativeReconcile(): void {
    if (disposed || !enabled || nativeReconcileQueued) return;
    nativeReconcileQueued = true;
    const generation = nativeObservationGeneration;
    queueMicrotask(() => {
      if (generation !== nativeObservationGeneration || disposed || !enabled) return;
      nativeReconcileQueued = false;
      try {
        const snapshot = nativeSnapshot(true);
        if (!snapshot && parseBabelRoute().isTranscriptionRoute && readBabelSessionState()?.readOnly === false) {
          throw new Error('The native editor did not expose the required two-track source bindings');
        }
        let changed = snapshot?.key !== lastNativeSnapshot?.key ||
          snapshot?.readOnly !== lastNativeSnapshot?.readOnly;
        for (const [wave, binding] of nativeWaveObservers) {
          if (!snapshot?.tracks.some(track => track.wave === wave)) {
            for (const dispose of binding.dispose) dispose();
            nativeWaveObservers.delete(wave);
            changed = true;
          }
        }
        for (const track of snapshot?.tracks || []) {
          const wave = track.wave;
          if (!wave) continue;
          let binding = nativeWaveObservers.get(wave);
          if (!binding) {
            if (typeof wave.on !== 'function') throw new Error('The native player has no event subscription API');
            binding = { dispose: [], decoded: null };
            nativeWaveObservers.set(wave, binding);
            const releaseZoom = acquireNativeZoomReadiness(wave);
            if (releaseZoom) binding.dispose.push(releaseZoom);
            for (const event of ['ready', 'destroy', 'error']) {
              const owned = binding;
              const dispose = wave.on(event, (...args: unknown[]) => {
                if (!enabled || nativeWaveObservers.get(wave) !== owned) return;
                if (event === 'error') {
                  // Owned source writes already surface their rejected load and
                  // serialize Original restoration; do not start a second writer.
                  if (!session?.switching) failNativeObservation(args[0] || new Error('Native audio loading failed'));
                } else if (event === 'destroy' || !session?.patches.has(wave)) queueNativeReconcile();
              });
              if (typeof dispose !== 'function') throw new Error(`The native ${event} subscription has no disposer`);
              binding.dispose.push(dispose);
            }
            changed = true;
          }
          const decoded = wave.getDecodedData();
          if (binding.decoded !== decoded) {
            binding.decoded = decoded;
            changed = true;
          }
        }
        lastNativeSnapshot = snapshot;
        if (changed) reconcileNativeAudio(snapshot?.readOnly === false ? snapshot : null);
      } catch (error) {
        failNativeObservation(error);
      }
    });
  }

  function handleNativeSessionChange(event: Event): void {
    if (!enabled || disposed) return;
    const detail = (event as CustomEvent<unknown>).detail;
    if (typeof detail !== 'string') return;
    let status: { href?: string; status?: string; error?: string };
    try { status = JSON.parse(detail); } catch { return; }
    if (!status || typeof status !== 'object' || status.href !== window.location.href ||
        !['ready', 'unmounted', 'error'].includes(status.status || '')) return;
    if (status.status === 'error') {
      failNativeObservation(new Error(status.error || 'Native session observation failed'));
      return;
    }
    stopNativeObservation();
    if (status.status !== 'ready') {
      reconcileNativeAudio(null);
      return;
    }
    try {
      stopNativeCommits = subscribeBabelEditorCommits(queueNativeReconcile);
      queueNativeReconcile();
    } catch (error) {
      failNativeObservation(error);
    }
  }

  async function setEnabled(value: boolean): Promise<void> {
    if (disposed || value && disposing) return;
    if (value && restorationFailed) {
      // A fresh activation may explicitly retry a failed Original restoration.
      // Never recapture still-enhanced native buffers as a new Original pair.
      const key = nativeSnapshot()?.key;
      await dispose();
      if (!disposed || nativeSnapshot()?.key !== key) return;
      initAudioEnhancementBridge(workerUrl);
      const next = page.__babelHelperAudioEnhancementBridge;
      if (next && next !== facade) await next.setEnabled(true);
      return;
    }
    enabled = value;
    if (value) {
      try {
        if (!stopNativeCommits) stopNativeCommits = subscribeBabelEditorCommits(queueNativeReconcile);
        queueNativeReconcile();
      } catch (error) {
        failNativeObservation(error);
      }
      return;
    }
    stopNativeObservation();
    const target = session;
    target?.captureAbort.abort();
    if (target) target.requested = false;
    target?.worker?.cancelMix();
    if (window.fetch === selectedFetch) window.fetch = nativeFetch;
    fetchInstalled = false;
    if (target && current(target)) {
      publish({ desiredStrength: 0, progress: undefined });
      await queueSwitch(target);
      await drainSwitches();
    }
    if (target && current(target)) {
      const snapshot = nativeSnapshot(true);
      const restored = state.strength === 0 && snapshot?.tracks.every(native => {
        const patch = native.wave ? target.patches.get(native.wave) : undefined;
        return patch?.strength === 0 && patch.decoded === native.wave?.getDecodedData();
      });
      if (!restored && target.tracks.length) {
        // Native load listeners can enqueue replays. The URL fallback owns no
        // separate writer: it must share the same region-wrapper scope queue.
        await queueSwitch(target, false, true);
        await drainSwitches();
      }
      const finalSnapshot = nativeSnapshot(true);
      const originalLoaded = state.strength === 0 && finalSnapshot?.tracks.every(native => {
        const patch = native.wave ? target.patches.get(native.wave) : undefined;
        return patch?.strength === 0 && patch.decoded === native.wave?.getDecodedData();
      });
      if (target.tracks.length && !originalLoaded) {
        for (const native of finalSnapshot?.tracks || []) native.wave?.pause?.();
        publish({ status: 'error', desiredStrength: 0, message: 'Original audio restoration failed. Playback remains paused and the last committed selection is retained.' });
        return;
      }
    }
    if (session === target) {
      if (target) release(target);
      session = null;
      publish({ taskId: nativeSnapshot(true)?.taskId || '', strength: 0, desiredStrength: 0, status: 'idle', variantKey: '', message: '' });
    }
  }

  async function generate(): Promise<void> {
    if (!enabled || disposing || disposed) return;
    const target = session;
    const snapshot = nativeSnapshot();
    if (!target || !snapshot || !current(target, snapshot) ||
        target.capturing || target.switching || target.requested && state.status !== 'error') return;
    target.requested = true;
    target.captureAbort = new AbortController();
    if (!fetchInstalled) { window.fetch = selectedFetch; fetchInstalled = true; }
    publish({ desiredStrength: 90, status: 'processing', message: 'Waiting for both native source tracks…' });
    if (target.variantKey) await queueSwitch(target);
    else if (target.tracks.length === 2) dispatchSources(target);
    else await capture(target, snapshot);
  }

  function selectStrength(strength: number): Promise<void> {
    if (!enabled || disposing || disposed) return Promise.resolve();
    if (!isAudioEnhancementStrength(strength)) return Promise.reject(new Error('Invalid audio strength.'));
    if (!session?.requested || state.status === 'error' && !session.variantKey) return Promise.resolve();
    if (strength === state.desiredStrength && state.status !== 'error') return tail;
    session.worker?.cancelMix();
    publish({ desiredStrength: strength });
    return session ? queueSwitch(session) : Promise.resolve();
  }

  function getActiveAudio(requestId: string, taskId: string, selection = 'active'): ActiveAudioResponse {
    const target = session;
    const strength = selection === 'original' ? 0 : state.strength;
    const snapshot = nativeSnapshot();
    const available = Boolean(!disposing && !disposed && target && current(target, snapshot) && target.taskId === taskId && target.tracks.length === 2 &&
      (selection === 'original' || (!target.switching && (state.desiredStrength === state.strength || state.status === 'error') &&
        target.selected?.strength === state.strength && snapshot?.tracks.every(native => {
          const patch = native.wave ? target.patches.get(native.wave) : undefined;
          return patch?.strength === state.strength && patch.decoded === native.wave?.getDecodedData();
        }))));
    return {
      type: AUDIO_ENHANCEMENT_ACTIVE_RESPONSE, version: AUDIO_ENHANCEMENT_PROTOCOL_VERSION,
      requestId, taskId, available, strength, variantKey: selection === 'original' ? '' : state.variantKey,
      tracks: available && target ? target.tracks.map((track, index) => ({ trackId: track.trackId, speakerKey: track.speakerKey,
        trackLabel: track.trackLabel, mimeType: 'audio/wav', bytes: (selection === 'original' ? track.original : target.selected!.tracks[index].bytes).slice(0) })) : []
    };
  }

  async function handleCommand(event: MessageEvent<unknown>): Promise<void> {
    if (disposed || !ownsBridge()) return;
    if (event.source !== window || event.origin !== window.location.origin || typeof event.data !== 'object' || event.data === null) return;
    const data = event.data as EnhancementBridgeMessage;
    if (data.type === AUDIO_ENHANCEMENT_ACTIVE_REQUEST && data.version === AUDIO_ENHANCEMENT_PROTOCOL_VERSION &&
        typeof data.requestId === 'string' && typeof data.taskId === 'string') {
      const response = getActiveAudio(data.requestId, data.taskId, data.selection === 'original' ? 'original' : 'active');
      window.postMessage(response, window.location.origin, response.tracks.map(track => track.bytes));
      return;
    }
    if (data.source !== AUDIO_ENHANCEMENT_COMMAND_SOURCE) return;
    if (data.type === 'dispose') {
      try { await dispose(); }
      finally {
        window.postMessage({ source: AUDIO_ENHANCEMENT_EVENT_SOURCE, type: 'disabled', requestId: data.requestId }, window.location.origin);
      }
      return;
    }
    // Repeated disposal requests above share the same writer drain and each
    // receive their own acknowledgement. Earlier queued enables are stale.
    if (disposing) return;
    if (data.type === 'enable') { await setEnabled(true); return; }
    const target = session;
    if (!target || data.sessionId !== target.id || data.taskId !== target.taskId || !current(target)) return;
    if (data.type === 'select-strength' && isAudioEnhancementStrength(data.strength)) { await selectStrength(data.strength); return; }
    if (!enabled) return;
    if (data.type === 'generate') { await generate(); return; }
    if (!target.requested) return;
    if (data.type === 'progress' && !target.variantKey && state.status !== 'error') {
      if ((data.message !== undefined && typeof data.message !== 'string') ||
          (data.progress !== undefined && (!isAudioEnhancementProgress(data.progress) ||
            data.progress.trackCount !== target.tracks.length ||
            target.tracks[data.progress.trackIndex]?.trackId !== data.progress.trackId))) {
        publish({ status: 'error', message: 'Gold Drafting returned invalid native enhancement progress.' });
        return;
      }
      publish({ status: target.switching ? 'switching' : 'processing',
        ...(data.progress !== undefined ? { progress: data.progress } : {}),
        message: data.message || 'Enhancing audio locally…' });
      return;
    }
    if (data.type === 'error' && !target.variantKey) {
      publish({ status: 'error', message: typeof data.message === 'string' && data.message
        ? data.message : 'Audio enhancement failed; original audio remains selected.' });
      return;
    }
    if (state.status === 'error' || target.variantKey || data.type !== 'install' || !Array.isArray(data.tracks) || data.tracks.length !== 2 ||
        typeof data.variantKey !== 'string' || !/^[a-f0-9]{64}$/.test(data.variantKey)) return;
    publish({ status: 'processing', message: 'Verifying transferred enhanced audio before native loading…' });
    try {
      if (!isEnhancementCacheMetadata(data)) throw new Error('Enhanced output cache metadata is invalid.');
      const tracks: unknown[] = data.tracks;
      if (!tracks.every(isEnhancementInstalledTrack)) throw new Error('Enhanced output metadata is invalid.');
      if (new Set(tracks.map(track => track.trackId)).size !== 2) throw new Error('Enhanced track IDs are duplicated.');
      for (const source of target.tracks) {
        const output = tracks.find(track => track.trackId === source.trackId);
        if (!output || !(output.bytes instanceof ArrayBuffer) || output.sourceSha256 !== source.sourceSha256 ||
            output.sampleRate !== source.sampleRate || output.frameCount !== source.frameCount) throw new Error('Enhanced output does not match the native source tracks.');
        validateEnhancementWav(output.bytes, source.sampleRate, source.frameCount);
        if (await audioSha256(output.bytes) !== output.wavSha256) throw new Error('Enhanced output checksum mismatch.');
      }
      if (!enabled || !current(target)) return;
      for (const source of target.tracks) {
        const output = tracks.find(track => track.trackId === source.trackId)!;
        source.enhanced = output.bytes; source.enhancedBlob = new Blob([output.bytes], { type: 'audio/wav' });
      }
      target.variantKey = data.variantKey; target.model = String(data.model || 'ZipEnhancer');
      target.cache = { cacheStatus: data.cacheStatus, cacheMessage: data.cacheMessage };
      publish({ status: 'processing', model: target.model, message: state.desiredStrength > 0
        ? 'Preparing selected audio for native players…' : 'Enhanced audio available; retaining original selection…' });
      await queueSwitch(target);
    } catch (error) {
      if (enabled && current(target)) publish({ status: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  }

  // BabelMods is installed by the MAIN-world host before this service is injected.
  const hostPage = page as Window & { BabelMods?: BabelModsHost };
  const serviceValue = hostPage.BabelMods?.unsafe?.services;
  if (!serviceValue || typeof serviceValue !== 'object' || !('provide' in serviceValue) ||
      typeof serviceValue.provide !== 'function') throw new Error('BabelMods page service registry is unavailable');
  // The host exposes its concrete service registry through a generic unsafe namespace.
  const registry = serviceValue as ServiceRegistry<Record<string, object>>;
  const registrationOptions: { owner: string; priority?: number } = { owner: 'builtin:audio-enhancement' };
  const provider = registry.provide('page.audio-enhancement', {
    getState, getActiveAudio, generate, selectStrength, setEnabled
  }, registrationOptions);
  function dispose(): Promise<void> {
    if (disposal) return disposal;
    disposing = true;
    restorationFailed = false;
    disposal = Promise.resolve().then(async () => {
      try {
        await setEnabled(false);
        if (session && current(session) && session.tracks.length) {
          // setEnabled(false) retains the last committed pair on a restoration
          // failure. Keep its Original bytes, owner and error state for retry.
          restorationFailed = true;
          publish();
          return;
        }
        if (session) release(session);
        session = null;
        provider.dispose();
        if (window.fetch === selectedFetch) window.fetch = nativeFetch;
        window.removeEventListener('message', listener);
        window.removeEventListener('babel-helper:native-session-change', handleNativeSessionChange, true);
        window.removeEventListener('babel-helper-bridge-teardown', teardown);
        if (ownsBridge()) {
          delete page.__babelHelperAudioEnhancementBridge;
          delete page.__babelHelperAudioEnhancementRevision;
          document.documentElement.removeAttribute(AUDIO_ENHANCEMENT_STATE_ATTRIBUTE);
        }
        disposed = true;
      } catch (error) {
        restorationFailed = true;
        publish({ status: 'error', desiredStrength: 0,
          message: `Audio enhancement could not finish disabling. ${error instanceof Error ? error.message : String(error)}` });
      } finally {
        disposing = false;
        if (restorationFailed) disposal = null;
      }
    });
    publish({ status: 'switching', desiredStrength: 0, progress: undefined,
      message: 'Restoring Original audio before disabling enhancement…' });
    return disposal;
  }
  const listener = (event: MessageEvent<unknown>) => { void handleCommand(event).catch(error => {
    if (session) publish({ status: 'error', message: error instanceof Error ? error.message : String(error) });
  }); };
  const teardown = () => { if (!restorationFailed) void dispose(); };
  facade = { getState, getActiveAudio, generate, selectStrength, setEnabled, dispose };
  page.__babelHelperAudioEnhancementBridge = facade;
  window.addEventListener('message', listener);
  window.addEventListener('babel-helper:native-session-change', handleNativeSessionChange, true);
  window.addEventListener('babel-helper-bridge-teardown', teardown);
}

// A cancelled, removed injection must not leave a late MAIN-world bridge behind.
if (document.currentScript?.isConnected) initAudioEnhancementBridge();
