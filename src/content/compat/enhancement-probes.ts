import { errorMessage } from '../../core/error-message';
import { subscribeBabelEditorCommits } from '@nominy/babel-babel-runtime';
import type { ENHANCEMENT_COMPAT_CHECKS } from '../../core/compat/enhancement';
import { readSourceWavHeader, type SourceWavHeader } from '../audio-enhancement-mix';
import {
  assertCapturedSourceTiming, findAudioEnhancementToolbar, isRegionsPlugin, NATIVE_WAVE_METHODS, nativeSnapshot,
  readNativeTracksIssue, serveSelectedAudio, type NativeSnapshot, type NativeTracksIssue, type NativeWave
} from '../audio-enhancement-native';
import { AudioEnhancementWorkerClient } from '../audio-enhancement-worker-client';
import { AUDIO_ENHANCEMENT_MAX_TRACKS } from '../audio-enhancement-worker-protocol';
import { acquireNativeSourceReadiness, acquireNativeZoomReadiness } from '../native-waveform-readiness';
import { readNativeStreamingSource, waitForNativeStreamingDownload, type NativeStreamingSource } from '../native-streaming-source';
import { assignable } from './assignable';
import { fail, pass, skip, type CompatProbe, type CompatProbeContext, type CompatProbeOutcome } from './types';

// Bounds for native completions that may never arrive.
const DECODE_DEADLINE = 60_000;
const DOWNLOAD_DEADLINE = 180_000;
const FETCH_DEADLINE = 30_000;
const SERVE_DEADLINE = 5_000;
const WORKER_DEADLINE = 15_000;
const TOOLBAR_DEADLINE = 30_000;
const SESSION_ATTRIBUTE = 'data-babel-helper-native-session';
// Babel's streaming reader requires the WAV data chunk within the first 64 KB.
const HEAD_BYTES = 65_536;
const REPLACED = 'The task reloaded during the check. Run it again.';
const PLAYER_CHANGED = 'Babel’s audio player changed, so Helper can’t switch its audio.';
// Methods the bridge replaces on each player (patchWave, replaceSources) and puts back.
const PATCHED_METHODS = ['load', 'loadBlob', 'play', 'pause', 'setTime'] as const;
// Events the bridge observes on each player (queueNativeReconcile).
const OBSERVED_EVENTS = ['ready', 'destroy', 'error'] as const;

const ignore = (): void => {};

const TRACK_ISSUES: Record<Exclude<NativeTracksIssue, ''>, CompatProbeOutcome> = {
  route: skip('Denoising works only on transcription tasks.'),
  'read-only': skip('Denoising is off for read-only tasks.'),
  'no-tracks': fail('Babel didn’t list any speaker audio for this task.'),
  'too-many-tracks': fail(`Denoising supports up to ${AUDIO_ENHANCEMENT_MAX_TRACKS} speakers.`),
  editor: fail('Helper couldn’t read this task’s speakers from Babel’s editor.'),
  task: fail('The editor is showing a different task. Reload the page.'),
  'track-source': fail('Babel didn’t give Helper an audio address for each speaker.')
};

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** `work`'s outcome, or null at the deadline; the run's cancellation rejects. */
function settle<T>(context: CompatProbeContext, work: Promise<T>, deadlineMs: number): Promise<Settled<T> | null> {
  let settled: Settled<T> | undefined;
  const done = work.then(value => { settled = { ok: true, value }; }, (error: unknown) => { settled = { ok: false, error }; });
  return context.waitFor<Settled<T> | null>(() => settled, deadlineMs, () => null, wake => {
    void done.then(wake);
    return [];
  });
}

/** Every speaker exactly as the bridge binds them (nativeSnapshot), or why it can't. */
function readTracks(): NativeSnapshot | CompatProbeOutcome {
  const snapshot = nativeSnapshot();
  if (snapshot) return snapshot;
  const issue = readNativeTracksIssue();
  return issue ? TRACK_ISSUES[issue] : fail(REPLACED, 'Track binding changed while checking.');
}

/** Each speaker's player from Babel's player registry; a missing one failed `isNativeWave`. */
function readWaves(context: CompatProbeContext, snapshot: NativeSnapshot): NativeWave[] | CompatProbeOutcome {
  const waves: NativeWave[] = [];
  for (const track of snapshot.tracks) {
    if (track.wave) { waves.push(track.wave); continue; }
    const waveTracks: unknown = context.playback && Reflect.get(context.playback, 'waveTracks');
    const live: unknown = Array.isArray(waveTracks)
      ? waveTracks.find(entry => entry?.trackId === track.id)?.wave : null;
    return fail(PLAYER_CHANGED, typeof live === 'object' && live !== null
      ? `${track.label}: player lacks ${NATIVE_WAVE_METHODS.filter(name => typeof Reflect.get(live, name) !== 'function').join(', ')}.`
      : `${track.label}: no player in Babel’s player registry.`);
  }
  return waves;
}

function listen(wave: NativeWave, events: readonly string[], listener: () => void): Array<() => void> {
  const releases: Array<() => void> = [];
  for (const event of events) {
    const release = wave.on?.(event, listener);
    if (typeof release === 'function') releases.push(release);
  }
  return releases;
}

/**
 * Everything the bridge does to one player, done and undone synchronously so nothing native runs
 * in between: method replacement, event disposers, zoom and source readiness leases, regions.
 */
function playerIssue(wave: NativeWave): string {
  const fixed = PATCHED_METHODS.filter(name => !assignable(wave, name));
  if (fixed.length) return `${fixed.join(', ')} can’t be replaced.`;
  if (typeof wave.on !== 'function') return 'The player has no event subscription API.';
  for (const event of OBSERVED_EVENTS) {
    const dispose = wave.on(event, ignore);
    if (typeof dispose !== 'function') {
      Reflect.get(wave, 'un')?.call(wave, event, ignore);
      return `The ${event} subscription has no disposer.`;
    }
    dispose();
  }
  try {
    acquireNativeZoomReadiness(wave)?.();
    // Any positive duration: the lease only installs the duration guard, released right away.
    acquireNativeSourceReadiness(wave, ignore, 1)?.release();
  } catch (error) {
    return errorMessage(error);
  }
  const plugins = (wave.getActivePlugins?.() || []).filter(isRegionsPlugin);
  // Region restoration after a source switch runs from `once('ready')` (replaceSources).
  if (plugins.length && typeof wave.once !== 'function') return 'Regions without ready notifications (once).';
  for (const plugin of plugins) {
    if (!assignable(plugin, 'addRegion')) return 'Regions addRegion can’t be replaced.';
    if (!plugin.getRegions().every(region => typeof region?.setOptions === 'function' && typeof region.remove === 'function')) {
      return 'Regions lack setOptions or remove.';
    }
  }
  return '';
}

function sessionError(context: CompatProbeContext): string | null {
  let session: { href?: unknown; status?: unknown; error?: unknown } | null;
  try { session = JSON.parse(context.documentRef.documentElement.getAttribute(SESSION_ATTRIBUTE) || 'null'); }
  catch { return null; }
  return session?.href === context.windowRef.location.href && session.status === 'error'
    ? String(session.error || 'Native session observation failed.') : null;
}

/**
 * The bridge's binding of every speaker: their registry players (`isNativeWave`), everything it
 * patches and observes on them, Babel's editor commits and Helper's session publication.
 */
function probePlayers(context: CompatProbeContext): CompatProbeOutcome {
  const snapshot = readTracks();
  if (!('tracks' in snapshot)) return snapshot;
  const waves = readWaves(context, snapshot);
  if (!Array.isArray(waves)) return waves;
  for (const [index, wave] of waves.entries()) {
    const issue = playerIssue(wave);
    if (issue) return fail(PLAYER_CHANGED, `${snapshot.tracks[index].label}: ${issue}`);
  }
  try { subscribeBabelEditorCommits(ignore)(); }
  catch (error) { return fail('Helper can’t follow Babel’s editor, so denoising would stop.', errorMessage(error)); }
  const error = sessionError(context);
  if (error) return fail('Helper lost track of Babel’s editor, so denoising would stop.', error);
  return pass('Denoising can switch every speaker’s audio.');
}

/** End of the data chunk (with its pad byte) when it starts within `bytes`. */
function wavDataEnd(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = view.getUint32(offset + 4, true);
    const next = offset + 8 + size + (size & 1);
    if (view.getUint32(offset, false) === 0x64617461) return next;
    offset = next;
  }
  return null;
}

/**
 * Capture's download and WAV check (readSourceWavHeader) on this track's real file, without
 * downloading it twice: the header and anything after the PCM, at their offsets in a
 * zero-filled buffer of the file's size. A server that ignores ranges sends the whole file.
 */
async function readSourceTiming(context: CompatProbeContext, url: string): Promise<Settled<SourceWavHeader>> {
  const controller = new AbortController();
  const request = async (range: string) => {
    const response = await context.windowRef.fetch(url, { signal: controller.signal, headers: { Range: range } });
    if (!response.ok) throw new Error(`Source download returned HTTP ${response.status}.`);
    return response;
  };
  const work = (async () => {
    const head = await request(`bytes=0-${HEAD_BYTES - 1}`);
    if (head.status !== 206) return readSourceWavHeader(await head.arrayBuffer());
    const total = Number(/\/(\d+)$/.exec(head.headers.get('Content-Range') ?? '')?.[1]);
    if (!Number.isSafeInteger(total) || total <= 0) throw new Error('Source range response has no total size.');
    const headBytes = new Uint8Array(await head.arrayBuffer());
    const file = new Uint8Array(total);
    file.set(headBytes.subarray(0, total));
    const dataEnd = wavDataEnd(headBytes);
    if (dataEnd !== null && dataEnd < total) {
      const tail = await request(`bytes=${dataEnd}-`);
      if (tail.status !== 206) throw new Error(`Source range request returned HTTP ${tail.status}.`);
      file.set(new Uint8Array(await tail.arrayBuffer()).subarray(0, total - dataEnd), dataEnd);
    }
    return readSourceWavHeader(file.buffer);
  })();
  try {
    return await settle(context, work, FETCH_DEADLINE) ??
      { ok: false, error: new Error(`No response within ${FETCH_DEADLINE / 1000} seconds.`) };
  } finally {
    controller.abort();
  }
}

/** Babel's streaming reader requests (open, then a seek-ahead range) answered by Helper's fetch replacement. */
async function servedAudioIssue(url: string): Promise<string> {
  const bytes = Uint8Array.from({ length: 64 }, (_, index) => index);
  const blob = new Blob([bytes], { type: 'audio/wav' });
  const init = { mode: 'cors', credentials: 'omit', signal: new AbortController().signal } as const;
  const same = (buffer: ArrayBuffer, expected: Uint8Array) => {
    const actual = new Uint8Array(buffer);
    return actual.length === expected.length && actual.every((value, index) => value === expected[index]);
  };
  const open = serveSelectedAudio(blob, url, init);
  if (!open.ok || !open.body || Number(open.headers.get('content-length')) !== blob.size ||
      !same(await open.arrayBuffer(), bytes)) return `Full request: HTTP ${open.status}.`;
  const from = 44;
  const ahead = serveSelectedAudio(blob, url, { ...init, headers: { Range: `bytes=${from}-` } });
  if (ahead.status !== 206 || !ahead.body || ahead.headers.get('content-range') !== `bytes ${from}-${blob.size - 1}/${blob.size}` ||
      !same(await ahead.arrayBuffer(), bytes.subarray(from))) return `Range request: HTTP ${ahead.status}.`;
  const past = serveSelectedAudio(blob, url, { ...init, headers: { Range: `bytes=${blob.size}-` } });
  if (past.status !== 416) return `Range past the end: HTTP ${past.status}.`;
  return '';
}

/**
 * Capture (audio-enhancement-bridge.ts capture): every player decoded, Babel's download complete,
 * the streaming reader, each track's file reachable and timed like its player and stream; and
 * Helper's fetch replacement serving Babel's reader.
 */
async function probeSource(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const snapshot = readTracks();
  if (!('tracks' in snapshot)) return snapshot;
  const waves = readWaves(context, snapshot);
  if (!Array.isArray(waves)) return waves;
  // Capture starts only once every player holds decoded audio.
  const decoded = await context.waitFor(() => waves.every(wave => (wave.getDecodedData()?.length || 0) > 0) || undefined,
    DECODE_DEADLINE, () => false, wake => waves.flatMap(wave => listen(wave, ['ready', 'decode'], wake)));
  if (!decoded) return fail('Babel’s players didn’t finish loading the audio.', `No decoded audio within ${DECODE_DEADLINE / 1000} seconds.`);
  const download = new AbortController();
  let downloaded: Settled<void> | null;
  try {
    downloaded = await settle(context, waitForNativeStreamingDownload(waves, download.signal,
      () => context.progress('Waiting for Babel to finish downloading…')), DOWNLOAD_DEADLINE);
  } finally {
    download.abort();
  }
  if (!downloaded) return fail('Audio is still downloading. Denoising needs all of it.', `Not complete after ${DOWNLOAD_DEADLINE / 60000} minutes.`);
  if (!downloaded.ok) return fail('Babel couldn’t download the audio.', errorMessage(downloaded.error));
  if (nativeSnapshot()?.key !== snapshot.key) return fail(REPLACED);
  let streams: (NativeStreamingSource | null)[];
  try { streams = waves.map(wave => readNativeStreamingSource(wave)); }
  catch (error) { return fail('Helper couldn’t read Babel’s streaming audio.', errorMessage(error)); }
  context.progress('Checking the audio files…');
  for (const [index, track] of snapshot.tracks.entries()) {
    const audio = waves[index].getDecodedData();
    if (!audio) return fail(REPLACED);
    const source = await readSourceTiming(context, track.audioUrl);
    if (!source.ok) {
      // Players that don't stream fall back to their decoded audio (worker encode, see denoise-mix).
      if (!streams[index]) continue;
      return fail('Helper couldn’t read this task’s audio file for denoising.', `${track.label}: ${errorMessage(source.error)}`);
    }
    try { assertCapturedSourceTiming(source.value, audio, streams[index]); }
    catch (error) {
      return fail('This task’s audio file doesn’t match what Babel plays, so denoising would fail.', `${track.label}: ${errorMessage(error)}`);
    }
  }
  const served = await settle(context, servedAudioIssue(snapshot.tracks[0].audioUrl), SERVE_DEADLINE);
  if (!served?.ok || served.value) {
    return fail('Helper couldn’t hand denoised audio to Babel’s player.',
      !served ? 'No response.' : served.ok ? served.value : errorMessage(served.error));
  }
  if (nativeSnapshot()?.key !== snapshot.key) return fail(REPLACED);
  return pass('Every speaker’s audio is ready for denoising.');
}

function pcm16Wav(sample: number, frames: number, sampleRate: number): ArrayBuffer {
  const bytes = new ArrayBuffer(44 + frames * 2), view = new DataView(bytes);
  view.setUint32(0, 0x52494646, false); view.setUint32(4, bytes.byteLength - 8, true);
  view.setUint32(8, 0x57415645, false); view.setUint32(12, 0x666d7420, false); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  view.setUint32(36, 0x64617461, false); view.setUint32(40, frames * 2, true);
  for (let frame = 0; frame < frames; frame++) view.setInt16(44 + frame * 2, sample, true);
  return bytes;
}

/** A private copy of the bridge's packaged worker (page CSP, packaged script) mixing two tiny lanes and encoding one. */
async function runPrivateWorker(workerUrl: string): Promise<void> {
  const frames = 4, sampleRate = 8000;
  const client = new AudioEnhancementWorkerClient(workerUrl);
  try {
    const lane = () => ({
      original: new Blob([pcm16Wav(8192, frames, sampleRate)], { type: 'audio/wav' }),
      enhanced: new Blob([pcm16Wav(24576, frames, sampleRate)], { type: 'audio/wav' })
    });
    const mixed = await client.mix([lane(), lane()], 50);
    for (const track of mixed) {
      const header = readSourceWavHeader(track.bytes);
      const view = new DataView(track.bytes);
      if (header.frameCount !== frames || header.sampleRate !== sampleRate || view.getInt16(header.dataOffset, true) !== 16384) {
        throw new Error('The worker returned a wrong 50% mix.');
      }
    }
    const samples = new Float32Array(frames).fill(0.5);
    const encoded = await client.encode({
      sampleRate, numberOfChannels: 1, length: frames, duration: frames / sampleRate, getChannelData: () => samples
    } as unknown as AudioBuffer);
    const header = readSourceWavHeader(encoded);
    if (header.frameCount !== frames || header.sampleRate !== sampleRate) throw new Error('The worker returned a wrong encoding.');
  } finally {
    client.dispose();
  }
}

/** Mixed strengths (default 90%) and the non-streaming capture fallback run on the bridge's worker. */
async function probeMix(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const bridge = context.windowRef.__babelHelperAudioEnhancementBridge;
  if (!bridge) return fail('Denoising isn’t running on this page.', 'window.__babelHelperAudioEnhancementBridge is missing.');
  if (typeof bridge.workerUrl !== 'string' || !bridge.workerUrl) {
    return fail('Helper couldn’t find its audio processing worker.', 'The bridge has no worker URL.');
  }
  const result = await settle(context, runPrivateWorker(bridge.workerUrl), WORKER_DEADLINE);
  if (!result) return fail('Helper’s audio processing didn’t respond.', `No result within ${WORKER_DEADLINE / 1000} seconds.`);
  if (!result.ok) return fail('Helper’s audio processing can’t run on this page.', errorMessage(result.error));
  return pass('Denoising levels can be mixed.');
}

/** The feature's panel joins the toolbar its anchor sits in (audio-enhancement-feature.ts render). */
async function probeControls(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const toolbar = await context.waitFor(() => findAudioEnhancementToolbar(context.documentRef) ?? undefined,
    TOOLBAR_DEADLINE, () => null);
  return toolbar ? pass('The denoising panel has its place in the toolbar.')
    : fail('Helper couldn’t find Babel’s player toolbar for the denoising panel.',
      'No [data-babel-helper-appearance-button], #babel-gold-drafting-magic-button or [aria-label="Play all tracks"/"Pause all tracks"] with a parent.');
}

export const ENHANCEMENT_COMPAT_PROBES: Record<keyof typeof ENHANCEMENT_COMPAT_CHECKS, CompatProbe> = {
  'denoise-players': probePlayers,
  'denoise-source': probeSource,
  'denoise-mix': probeMix,
  'denoise-controls': probeControls
};
