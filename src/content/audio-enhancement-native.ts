import {
  findBabelEditorFiber, parseBabelRoute, readBabelEditorState, readBabelSessionState, type BabelNativeSessionState
} from '@nominy/babel-babel-runtime';
import type { NativeStreamingSource } from './native-streaming-source';
import { AUDIO_ENHANCEMENT_MAX_TRACKS } from './audio-enhancement-worker-protocol';

/**
 * Babel contract of Helper's denoising, shared by the MAIN bridge and its startup probes.
 * Side-effect free: the bridge module initializes itself on load, so probes import this one.
 */

export interface NativeRegionOptions {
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
export interface NativeRegion extends NativeRegionOptions {
  setOptions(options: NativeRegionOptions): void;
  remove(): void;
  element?: HTMLElement | null;
}
export interface NativeRegionsPlugin {
  getRegions(): NativeRegion[];
  addRegion(options: NativeRegionOptions): NativeRegion;
}
export interface NativeWave {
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
export type NativeSelectionState = Record<string, { activeRegionId: string | null; [key: string]: unknown }>;
export type NativeSnapshot = {
  taskId: string; key: string;
  readOnly: boolean | null;
  tracks: { id: string; label: string; audioUrl: string; wave: NativeWave | null }[];
  selection?: NativeSelectionState;
};

/** Player methods denoising calls on every Babel waveform. */
export const NATIVE_WAVE_METHODS = [
  'load', 'loadBlob', 'getDecodedData', 'getCurrentTime', 'getPlaybackRate',
  'isPlaying', 'pause', 'play', 'setTime', 'setPlaybackRate'
] as const;

function isNativeWave(value: unknown): value is NativeWave {
  if (typeof value !== 'object' || value === null) return false;
  for (const name of NATIVE_WAVE_METHODS) if (typeof Reflect.get(value, name) !== 'function') return false;
  return true;
}

export function isRegionsPlugin(value: unknown): value is NativeRegionsPlugin {
  if (typeof value !== 'object' || value === null) return false;
  const plugin = value as Partial<NativeRegionsPlugin>;
  return typeof plugin.getRegions === 'function' && typeof plugin.addRegion === 'function';
}

/** Why denoising cannot bind this page's tracks; '' when it can. */
export type NativeTracksIssue = '' | 'route' | 'editor' | 'read-only' | 'no-tracks' | 'too-many-tracks' | 'task' | 'track-source';

/** The parts of Babel's editor state that decide denoising's track binding on a transcription route. */
interface TracksEditorState { reviewActionId: string; tracks: { id: string; audioUrl: string }[] }

function nativeTracksIssue(
  routeTaskId: string, state: TracksEditorState | null,
  bindings: BabelNativeSessionState | null, restoringOriginal: boolean
): NativeTracksIssue {
  // New audio work requires known native editability. Owned Original cleanup
  // remains safe on the same workbench even while its transcript is unmounted.
  if (!restoringOriginal && !bindings) return 'editor';
  if (!restoringOriginal && bindings?.readOnly) return 'read-only';
  if (!state?.reviewActionId) return 'editor';
  if (!state.tracks.length) return 'no-tracks';
  // Every lane is bound by its native track id; a task beyond the cap is refused, never truncated.
  if (state.tracks.length > AUDIO_ENHANCEMENT_MAX_TRACKS) return 'too-many-tracks';
  if ((bindings && bindings.reviewActionId !== state.reviewActionId) ||
      (routeTaskId && routeTaskId !== state.reviewActionId)) return 'task';
  if (state.tracks.some(track => !track.id || !track.audioUrl) ||
      new Set(state.tracks.map(track => track.id)).size !== state.tracks.length) return 'track-source';
  return '';
}

/** The reason `nativeSnapshot(restoringOriginal)` is null right now; '' when it is not. */
export function readNativeTracksIssue(restoringOriginal = false): NativeTracksIssue {
  const route = parseBabelRoute();
  if (!route.isTranscriptionRoute) return 'route';
  return nativeTracksIssue(route.reviewActionId, readBabelEditorState(), readBabelSessionState(), restoringOriginal);
}

export function nativeSnapshot(restoringOriginal = false, includeSelection = false): NativeSnapshot | null {
  const route = parseBabelRoute();
  if (!route.isTranscriptionRoute) return null;
  const state = readBabelEditorState();
  const bindings = readBabelSessionState();
  if (!state || nativeTracksIssue(route.reviewActionId, state, bindings, restoringOriginal)) return null;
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
    if (includeSelection && typeof hookState === 'object' && hookState !== null && typeof hook.queue?.dispatch === 'function' &&
        state.tracks.every(track => {
          const entry: unknown = Reflect.get(hookState, track.id);
          return typeof entry === 'object' && entry !== null && 'activeRegionId' in entry &&
            (entry.activeRegionId === null || typeof entry.activeRegionId === 'string');
        })) {
      selection = hookState as NativeSelectionState;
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

/** Capture's guard: the downloaded Original must time exactly like Babel's loaded player and stream. */
export function assertCapturedSourceTiming(
  timing: { sampleRate: number; frameCount: number }, audio: AudioBuffer, stream: NativeStreamingSource | null
): void {
  if (Math.abs(timing.frameCount / timing.sampleRate - audio.duration) > 1 / audio.sampleRate + 0.000001) {
    throw new Error('Source WAV duration does not match the loaded native player.');
  }
  stream?.assertCurrent();
  if (stream && (timing.sampleRate !== stream.context.sampleRate || timing.frameCount !== stream.pcm.totalFrames)) {
    throw new Error('Source WAV duration does not match the loaded native player.');
  }
}

/** The selected WAV answering Babel's request for a track URL; the streaming reader seeks with byte ranges. */
export function serveSelectedAudio(blob: Blob, input: RequestInfo | URL, init?: RequestInit): Response {
  const headers = new Headers({ 'Content-Type': 'audio/wav', 'Content-Length': String(blob.size), 'Accept-Ranges': 'bytes' });
  const range = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get('Range');
  if (!range) return new Response(blob, { status: 200, headers });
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

/** Babel's player toolbar that holds the denoising panel: next to Helper's or Gold's button there, or Babel's play-all button. */
export function findAudioEnhancementToolbar(documentRef: Document = document): HTMLElement | null {
  const anchor = documentRef.querySelector('[data-babel-helper-appearance-button]') ??
    documentRef.querySelector('#babel-gold-drafting-magic-button') ??
    documentRef.querySelector('[aria-label="Play all tracks"], [aria-label="Pause all tracks"]');
  return anchor?.parentElement ?? null;
}
