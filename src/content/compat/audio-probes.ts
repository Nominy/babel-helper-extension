import { errorMessage } from '../../core/error-message';
import { findBabelEditorFiber, readBabelPlaybackBindings, readBabelTrackBindings, readBabelTranscriptBindings } from '@nominy/babel-babel-runtime';
import type { AUDIO_COMPAT_CHECKS } from '../../core/compat/audio';
import { readNativeCoverageBinding } from '../native-coverage-performance';
import { subscribeNativePlayback } from '../native-playback-events';
import { readNativeStreamingSource } from '../native-streaming-source';
import { nativeWaveClassKind } from '../native-wave-classes';
import {
  SelfTestFailure, readLiveStreamingClasses,
  runIsolatedAudioSwitch, runIsolatedListening, runIsolatedTransport
} from '../self-test-isolated';
import { assignable } from './assignable';
import { ENHANCEMENT_COMPAT_PROBES } from './enhancement-probes';
import { boundaryStates, readRenderLease } from './render-lease';
import { fail, pass, skip, type CompatProbe, type CompatProbeContext, type CompatProbeOutcome } from './types';
import { WAVEFORM_COMPAT_PROBES } from './waveform-probes';

/** Babel's players, bindings and fibers are untyped page objects. */
type Native = any;

const COVERAGE_STATUS = Symbol.for('babel-helper/native-coverage');
// Bounds for native completions that may never arrive.
const SAMPLE_DEADLINE = 5_000;
const SPEED_DEADLINE = 5_000;
const DOWNLOAD_DEADLINE = 180_000;
const LISTENING_DEADLINE = 30_000;
const REPLACED = 'The task reloaded during the check. Run it again.';
// Wave adapters bound when Babel creates each track (native-render-wave.ts).
const WAVE_BOUNDARIES = ['wave-pause-clock', 'wave-scroll', 'wave-regions-viewport', 'wave-regions-events', 'wave-active-query'];
const SPEAKER_LABEL = /^Speaker \d+$/;

const playbackOf = (context: CompatProbeContext): Native => context.playback;

/**
 * Babel's transport, track metadata, Helper's pitch-preserving speed patch and a real
 * playback subscription (`subscribeNativePlayback`, as row tracking, focus toggle and
 * speed commands use it): every player's event disposers, media rate listener, zoom
 * readiness and clock.
 */
async function probePlayback(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const playback = playbackOf(context);
  if (!playback.isCurrent()) return fail(REPLACED);
  const controls = [['togglePlayPause', 'play/pause'], ['seekToTime', 'seek'], ['setSpeed', 'speed']]
    .filter(([key]) => typeof playback[key] !== 'function').map(([, label]) => label);
  if (controls.length) return fail(`Helper can’t use ${controls.join(', ')}.`);
  if (!playback.recordingTracks.every((track: Native) => typeof track?.id === 'string' && typeof track.label === 'string')) {
    return fail('Helper couldn’t tell the audio tracks apart.', 'Recording tracks need a string id and label.');
  }
  if (!playback.waves.every((wave: Native) => assignable(wave, 'setPlaybackRate'))) {
    return fail('Helper can’t keep the pitch steady at other speeds.', 'wave.setPlaybackRate is not assignable.');
  }
  let error: unknown = null;
  let sample: Native = null;
  const outcome = await context.waitFor<Native>(() => error ? { error } : sample ? { sample } : undefined, SAMPLE_DEADLINE, () => null, wake => {
    try {
      return [subscribeNativePlayback((next: Native) => {
        if (!sample && (next.ok || next.fatal)) sample = next;
        wake();
      }, () => {}, { includeHidden: true })];
    } catch (caught) {
      error = caught;
      return [];
    }
  });
  if (!outcome) return fail('Babel’s players didn’t report their position.', `No playback sample within ${SAMPLE_DEADLINE / 1000} seconds.`);
  if (outcome.error) return fail('Helper couldn’t follow playback.', errorMessage(outcome.error));
  if (outcome.sample.fatal) return fail('Helper couldn’t follow playback.', outcome.sample.message);
  if (!playback.isCurrent()) return fail(REPLACED);
  // Samples read the first player's clock; every player must keep one in case Babel reorders them.
  const clocks = playback.waves.map((wave: Native) => wave.getCurrentTime());
  if (!clocks.every(Number.isFinite)) return fail('Babel’s players didn’t report their position.', `Clocks: ${clocks.join(', ')}`);
  return pass(`${playback.waves.length} audio tracks ready.`);
}

/** Every wave adapter Babel's track creation triggers reported `installed`, none `unsupported`. */
function probeWaveformHooks(context: CompatProbeContext): CompatProbeOutcome {
  const lease = readRenderLease(context.windowRef);
  if (!lease) return fail('Helper’s waveform hooks aren’t active on this page. Refresh the page.', 'Render lease missing.');
  const states = boundaryStates(lease);
  const broken = [...states].filter(([boundary, status]) => boundary.startsWith('wave-') && status.state === 'unsupported')
    .map(([boundary, status]) => `${boundary}${status.reason ? ` (${status.reason})` : ''}`);
  if (broken.length) return fail('Helper couldn’t connect to Babel’s waveform.', broken.join('; '));
  const playback = playbackOf(context);
  const plugins = playback.waves.flatMap((wave: Native) => typeof wave.getActivePlugins === 'function' ? wave.getActivePlugins() : []);
  const required = plugins.some((plugin: Native) => plugin && nativeWaveClassKind(Object.getPrototypeOf(plugin)) === 'timeline')
    ? [...WAVE_BOUNDARIES, 'wave-timeline'] : WAVE_BOUNDARIES;
  const missing = required.filter(name => states.get(name)?.state !== 'installed');
  if (missing.length) return fail('Helper didn’t recognize Babel’s waveform.', `Not installed: ${missing.join(', ')}`);
  return pass('Waveform ready.');
}

/**
 * Speed commands set Babel's speed select, then wait until its committed `speedValue`
 * and every player's rate agree (playback-bridge.ts setPlaybackSpeed).
 */
async function probePlaybackSpeed(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  if (typeof playbackOf(context).setSpeed !== 'function') return fail('Helper couldn’t find Babel’s speed control.');
  let last: Native = null;
  const synced = await context.waitFor<Native>(() => {
    const current: Native = last = readBabelPlaybackBindings(context.documentRef);
    if (current?.reviewActionId !== context.reviewActionId) throw new SelfTestFailure(REPLACED);
    if (Number.isFinite(current.speedValue) &&
        current.waves.every((wave: Native) => Math.abs(wave.getPlaybackRate() - current.speedValue) < 0.001)) return current;
  }, SPEED_DEADLINE, () => null, wake => playbackOf(context).waves.map((wave: Native) => {
    const media = wave.getMediaElement?.();
    media?.addEventListener?.('ratechange', wake);
    return () => media?.removeEventListener?.('ratechange', wake);
  }));
  if (synced) return pass(`Speed ${synced.speedValue}× ready.`);
  if (!Number.isFinite(last?.speedValue)) return fail('Helper can’t read Babel’s playback speed.', 'Toolbar speedValue is unavailable.');
  return fail('Babel’s speed setting doesn’t match its players.',
    `speedValue ${last.speedValue}; rates ${last.waves.map((wave: Native) => wave.getPlaybackRate()).join(', ')}`);
}

/** Option values of the transcript filter select whose `onValueChange` is `setFilter`. */
function readFilterOptions(documentRef: Document, setFilter: unknown): unknown[] | null {
  const pending = [findBabelEditorFiber(documentRef) as Native];
  for (let visited = 0; pending.length && visited < 20000; visited++) {
    const fiber = pending.pop();
    if (!fiber) continue;
    const props = fiber.memoizedProps;
    if (props?.onValueChange === setFilter && Array.isArray(props.children)) {
      // Babel lists "all" then `tracks.map(...)`, so options sit in nested arrays.
      const values: unknown[] = [];
      const collect = (node: Native): void => {
        if (Array.isArray(node)) { node.forEach(collect); return; }
        if (!node?.props) return;
        if ('value' in node.props) values.push(node.props.value);
        collect(node.props.children);
      };
      props.children.forEach((child: Native) => collect(child?.props?.children));
      return values;
    }
    pending.push(fiber.sibling, fiber.child);
  }
  return null;
}

/** Speaker shortcuts (speaker-workflow.ts setSpeakerWorkflow): lane toggles plus the transcript speaker filter. */
function probeSpeakerTracks(context: CompatProbeContext): CompatProbeOutcome {
  let bindings: Native;
  try { bindings = readBabelTrackBindings(context.documentRef); }
  catch (error) { return fail('Helper couldn’t find Babel’s speaker lanes.', errorMessage(error)); }
  if (!bindings) return fail('Helper couldn’t find Babel’s speaker lanes.', 'Lane collapse/mute controls not found.');
  if (bindings.reviewActionId !== context.reviewActionId || !bindings.isCurrent()) return fail(REPLACED);
  const broken = bindings.tracks.filter((track: Native) => typeof track.toggleCollapsed !== 'function' ||
    typeof track.toggleMuted !== 'function' || typeof track.collapsed !== 'boolean' || typeof track.muted !== 'boolean');
  if (broken.length) {
    return fail('Helper can’t show, hide or mute speaker lanes.', `Lane controls changed: ${broken.map((track: Native) => track.label).join(', ')}`);
  }
  if (typeof bindings.setFilter !== 'function' || typeof bindings.filterValue !== 'string') {
    // Babel shows no speaker filter where it hides timestamps (its emotion projects).
    if (readBabelTranscriptBindings(context.documentRef)?.panel?.hideTimestamps) {
      return skip('Babel shows no speaker filter in this project.');
    }
    return fail('Helper couldn’t find Babel’s speaker filter.', 'Transcript filter select not found.');
  }
  const lanes = bindings.tracks.filter((track: Native) => SPEAKER_LABEL.test(track.label));
  if (!lanes.length) return skip('This task doesn’t have speaker lanes.');
  const options = readFilterOptions(context.documentRef, bindings.setFilter);
  const unlisted = lanes.filter((lane: Native) => !options?.includes(lane.id)).map((lane: Native) => lane.label);
  if (unlisted.length) {
    return fail('Helper can’t filter the transcript by speaker.', `Filter has no option for ${unlisted.join(', ')}: ${JSON.stringify(options)}`);
  }
  return pass(`${lanes.length} speaker ${lanes.length === 1 ? 'lane' : 'lanes'} ready.`);
}

/** The download every streaming player reports, then Helper's streaming reader on each one. */
async function probeStreamingAudio(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const waves = context.waves as Native[];
  if (!waves.length) return skip('Not needed for this task.');
  const playback = playbackOf(context);
  const pcms = waves.map(wave => wave.getMediaElement().pcm);
  if (pcms.some(pcm => typeof pcm?.on !== 'function' || !(pcm.totalFrames > 0))) {
    return fail('Babel’s streaming audio no longer reports its download progress in a way Helper understands.');
  }
  const total = pcms.reduce((sum, pcm) => sum + pcm.totalFrames, 0);
  let percent = -1;
  // Download chunks are frequent; task identity can only change with an editor commit.
  let chunk = false;
  const complete = await context.waitFor(() => {
    if (!chunk && !playback.isCurrent()) throw new SelfTestFailure(REPLACED);
    chunk = false;
    if (waves.some((wave, index) => wave.getMediaElement()?.pcm !== pcms[index])) throw new SelfTestFailure(REPLACED);
    const failed = pcms.find(pcm => pcm.error !== null && pcm.error !== undefined);
    if (failed) throw new SelfTestFailure('Babel couldn’t download the audio.', errorMessage(failed.error));
    if (pcms.every(pcm => pcm.complete === true)) return true;
    const next = Math.floor(pcms.reduce((sum, pcm) => sum + pcm.framesAvailable, 0) / total * 100);
    if (next !== percent) { percent = next; context.progress(`Downloading audio… ${next}%`); }
  }, DOWNLOAD_DEADLINE, () => false, wake => pcms.flatMap(pcm => ['progress', 'complete', 'error']
    .map(name => pcm.on(name, () => { chunk = true; wake(); }))));
  if (!complete) {
    return fail(`Audio is still downloading (${Math.max(percent, 0)}%). Denoising needs all of it.`,
      `Not complete after ${DOWNLOAD_DEADLINE / 60000} minutes.`);
  }
  for (const wave of waves) {
    let source;
    try { source = readNativeStreamingSource(wave); }
    catch (error) { return fail('Helper couldn’t read the audio.', errorMessage(error)); }
    if (!source) return fail(REPLACED);
  }
  return pass('Audio downloaded.');
}

/** Helper's live listening observer attached to Babel's store and follows every player, including handoffs. */
async function probeListening(context: CompatProbeContext): Promise<CompatProbeOutcome> {
  const playback = playbackOf(context);
  let binding;
  try { binding = readNativeCoverageBinding(context.documentRef); }
  catch (error) { return fail('Helper couldn’t find Babel’s listening tracker.', errorMessage(error)); }
  if (!binding) return skip('No listening requirement here.');
  const read = () => {
    const lease = (context.windowRef as Native)[COVERAGE_STATUS];
    return typeof lease?.read === 'function' ? lease.read() : null;
  };
  const status = await context.waitFor(() => {
    const current = read();
    if (!current || current.status === 'stopped' ||
        (current.status === 'attached' && current.reviewActionId === context.reviewActionId)) return current;
  }, LISTENING_DEADLINE, read);
  if (!status) return fail('Listening tracking isn’t running.');
  if (status.status === 'stopped') return fail('Listening tracking stopped.', status.error);
  if (status.status !== 'attached' || status.reviewActionId !== context.reviewActionId) {
    return fail('Listening tracking didn’t start.', `Not attached within ${LISTENING_DEADLINE / 1000} seconds.`);
  }
  const label = (trackId: string) => playback.recordingTracks.find((track: Native) => track.id === trackId)?.label ?? trackId;
  const missing = playback.waveTracks.filter(({ trackId }: Native) =>
    !status.tracks.some((track: Native) => track.trackId === trackId && track.mediaIsCurrent));
  if (missing.length) return fail(`Not tracking ${missing.map(({ trackId }: Native) => label(trackId)).join(' and ')}.`);
  // Without it the observer cannot follow Babel's switch to another player (observeMediaReplacement).
  const fixed = playback.waveTracks.filter(({ wave }: Native) => typeof wave.setMediaElement !== 'function');
  if (fixed.length) {
    return fail('Listening tracking would stop when the audio switches.',
      `setMediaElement unavailable for ${fixed.map(({ trackId }: Native) => label(trackId)).join(', ')}`);
  }
  return pass(`Tracking all ${playback.waveTracks.length} audio tracks.`);
}

/** Isolated scenarios resolve `{ status, detail, debug? }` (self-test-isolated.ts). */
function isolated(scenario: (classes: Native, context: CompatProbeContext) => Promise<Native>): CompatProbe {
  return context => {
    const waves = context.waves as Native[];
    const classes = waves.length ? readLiveStreamingClasses(waves[0]) : null;
    if (!classes) return skip('Not needed for this task.');
    return scenario(classes, context);
  };
}

export const AUDIO_COMPAT_PROBES: Record<keyof typeof AUDIO_COMPAT_CHECKS, CompatProbe> = {
  playback: probePlayback,
  'waveform-hooks': probeWaveformHooks,
  'playback-speed': probePlaybackSpeed,
  'speaker-tracks': probeSpeakerTracks,
  'streaming-audio': probeStreamingAudio,
  'listening-progress': probeListening,
  'isolated-audio-switch': isolated(runIsolatedAudioSwitch),
  'isolated-transport': isolated(runIsolatedTransport),
  'isolated-listening': isolated((classes, context) => {
    let binding;
    try { binding = readNativeCoverageBinding(context.documentRef); }
    catch { return Promise.resolve(skip('Skipped: listening tracker not found.')); }
    if (!binding) return Promise.resolve(skip('No listening requirement here.'));
    return runIsolatedListening(classes, binding.store.constructor, context);
  }),
  ...WAVEFORM_COMPAT_PROBES,
  ...ENHANCEMENT_COMPAT_PROBES
};
