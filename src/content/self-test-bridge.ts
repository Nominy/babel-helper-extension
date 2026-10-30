// @ts-nocheck
import { readBabelPlaybackBindings, readBabelSessionState, readBabelTranscriptBindings, subscribeBabelEditorCommits } from '@nominy/babel-babel-runtime';
import { readNativeCoverageBinding } from './native-coverage-performance';
import { readNativeStreamingSource } from './native-streaming-source';
import {
  SelfTestCancelled, SelfTestFailure, errorText, readLiveStreamingClasses,
  runIsolatedAudioSwitch, runIsolatedListening, runIsolatedTransport
} from './self-test-isolated';

const REQUEST_EVENT = 'babel-helper:self-test-request';
const RESULT_EVENT = 'babel-helper:self-test-result';
const CANCEL_EVENT = 'babel-helper:self-test-cancel';
const TEARDOWN_EVENT = 'babel-helper-bridge-teardown';
const SESSION_EVENT = 'babel-helper:native-session-change';
const RENDER_LEASE = Symbol.for('babel-helper/native-render-performance');
const COVERAGE_STATUS = Symbol.for('babel-helper/native-coverage');
// Bounds for native completions that may never arrive.
const EDITOR_DEADLINE = 30_000;
const PLAYER_DEADLINE = 60_000;
const DOWNLOAD_DEADLINE = 180_000;
const LISTENING_DEADLINE = 30_000;
const REPLACED = 'The task reloaded during the check. Run it again.';

const CHECKS = [
  ['native-editor', 'Editor',
    'Helper’s editing tools and shortcuts may not work.'],
  ['transcript', 'Transcript editing',
    'Find and replace, linting, split/merge and Undo may not work.'],
  ['playback', 'Playback',
    'Play, seek and speed shortcuts may not work.'],
  ['streaming-audio', 'Audio download',
    'Denoising won’t work on this task.'],
  ['listening-progress', 'Listening progress',
    'Babel tracks listening on its own, which can be slower.'],
  ['helper-bridges', 'Helper connection',
    'Shortcuts, transcript tools and denoising may not respond.'],
  ['isolated-audio-switch', 'Audio switching',
    'Switching to denoised audio may fail.'],
  ['isolated-transport', 'Speaker sync',
    'The two speaker tracks may play out of sync.'],
  ['isolated-listening', 'Listening credit',
    'Babel may not count all the audio you listen to.']
];
const AUDIO_CHECKS = ['streaming-audio', 'listening-progress', 'isolated-audio-switch', 'isolated-transport', 'isolated-listening'];
const ISOLATED_CHECKS = ['isolated-audio-switch', 'isolated-transport', 'isolated-listening'];

function createRun(request, windowRef) {
  const checks = new Map(CHECKS.map(([id, title, impact]) => [id, { id, title, status: 'pending', detail: 'Waiting…', impact }]));
  const run = {
    requestId: request.requestId, reviewActionId: request.reviewActionId,
    features: { audioEnhancement: request.features?.audioEnhancement === true },
    cancelled: false, observeError: null, cancels: new Set(),
    publish(done = false) {
      if (run.cancelled) return;
      windowRef.dispatchEvent(new CustomEvent(RESULT_EVENT, { detail: JSON.stringify({
        requestId: run.requestId, reviewActionId: run.reviewActionId, done, checks: [...checks.values()]
      }) }));
    },
    set(id, status, detail, debug = undefined) {
      const check = checks.get(id);
      if (check.status === status && check.detail === detail && check.debug === debug) return;
      check.status = status;
      check.detail = detail;
      if (debug === undefined) delete check.debug;
      else check.debug = debug;
      run.publish();
    },
    pending: id => checks.get(id).status === 'pending',
    cancel() {
      if (run.cancelled) return;
      run.cancelled = true;
      for (const cancel of [...run.cancels]) cancel();
    }
  };
  return run;
}

/** Native editor commits plus Helper's session publication (mount/unmount) as wake signals. */
function editorChanges(run, documentRef, windowRef, wake) {
  let release = null;
  const subscribe = () => {
    release?.();
    release = null;
    try { release = subscribeBabelEditorCommits(wake, documentRef); run.observeError = null; }
    // Unmounted editor: the next native session publication subscribes again.
    catch (error) { run.observeError = errorText(error); }
  };
  const onSession = () => { subscribe(); wake(); };
  subscribe();
  windowRef.addEventListener(SESSION_EVENT, onSession, true);
  return [() => windowRef.removeEventListener(SESSION_EVENT, onSession, true), () => release?.()];
}

/** Resolves the first defined evaluation after each wake signal, or `timeout()` at the deadline. */
function watch(run, deadline, evaluate, timeout, attach) {
  const { promise, resolve, reject } = Promise.withResolvers();
  let settled = false;
  const releases = [];
  const finish = action => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    run.cancels.delete(cancel);
    for (const release of releases) release();
    action();
  };
  const wake = () => {
    if (settled) return;
    let value;
    try { value = evaluate(); }
    catch (error) { finish(() => reject(error)); return; }
    if (value !== undefined) finish(() => resolve(value));
  };
  const cancel = () => finish(() => reject(new SelfTestCancelled('Self-test cancelled')));
  run.cancels.add(cancel);
  const timer = setTimeout(() => finish(() => { try { resolve(timeout()); } catch (error) { reject(error); } }), deadline);
  try { releases.push(...attach(wake)); }
  catch (error) { finish(() => reject(error)); return promise; }
  wake();
  return promise;
}

const failureText = error => error instanceof SelfTestFailure ? error.message : 'Something went wrong.';
const failureDebug = error => error instanceof SelfTestFailure ? error.debug : errorText(error);

function checkEditorHooks(run, session, windowRef) {
  const lease = windowRef[RENDER_LEASE];
  if (typeof lease?.status !== 'function') {
    run.set('native-editor', 'fail', 'Helper\'s editor hooks are not active on this page. This happens when Helper was installed, ' +
      'updated or reloaded after the page was opened, so refresh the page. If it keeps happening, this Helper version may not support the current Babel editor.');
    return;
  }
  const statuses = Object.entries(lease.status());
  const broken = statuses.filter(([, status]) => status.state === 'unsupported')
    .map(([key, status]) => `${key.slice(key.indexOf(':') + 1).replace(/-/g, ' ')}${status.reason ? ` (${status.reason})` : ''}`);
  if (broken.length) {
    run.set('native-editor', 'fail', 'Helper couldn’t connect to Babel’s editor.', broken.join('; '));
  } else if (!statuses.some(([key, status]) => key.endsWith(':editor-imports') && status.state === 'installed')) {
    run.set('native-editor', 'fail', 'Helper didn’t recognize Babel’s editor.');
  } else {
    run.set('native-editor', 'pass', session.readOnly ? 'Editor ready (read-only).' : 'Editor ready.');
  }
}

function checkBridges(run, windowRef) {
  const required = [['__babelHelperPlaybackBridge', 'playback controls'], ['__babelHelperRecoveredEditorBridge', 'transcript editor']];
  if (run.features.audioEnhancement) required.push(['__babelHelperAudioEnhancementBridge', 'audio enhancement']);
  const missing = required.filter(([key]) => !windowRef[key]).map(([, label]) => label);
  if (missing.length) {
    run.set('helper-bridges', 'fail', 'Helper isn’t fully connected. Reload the page.', missing.join(', '));
  } else {
    run.set('helper-bridges', 'pass', 'Connected.');
  }
}

function checkTranscript(run, documentRef) {
  let bindings;
  try { bindings = readBabelTranscriptBindings(documentRef); }
  catch (error) { run.set('transcript', 'fail', 'Helper couldn’t read the transcript.', errorText(error)); return; }
  if (!bindings) { run.set('transcript', 'fail', 'Helper couldn’t find the transcript.'); return; }
  if (bindings.reviewActionId !== run.reviewActionId) {
    run.set('transcript', 'fail', 'The transcript is from a different task. Reload the page.');
    return;
  }
  if (bindings.readOnly) { run.set('transcript', 'skip', 'Read-only task.'); return; }
  const missing = [];
  if (!Array.isArray(bindings.annotations)) missing.push('segments');
  if (!bindings.controller) missing.push('editing controls');
  if (!bindings.history) missing.push('Undo history');
  if (missing.length) { run.set('transcript', 'fail', `Helper couldn’t reach ${missing.join(' and ')}.`); return; }
  run.set('transcript', 'pass', `${bindings.annotations.length} segments ready.`);
}

async function checkPlayback(run, documentRef, windowRef) {
  run.set('playback', 'pending', 'Loading audio…');
  let last = null;
  let playback;
  try {
    playback = await watch(run, PLAYER_DEADLINE, () => {
      const current = last = readBabelPlaybackBindings(documentRef);
      if (current?.reviewActionId === run.reviewActionId && current.recordingTracks.length > 0 &&
          current.waves.length === current.recordingTracks.length && current.waveTracks.length === current.waves.length) return current;
    }, () => null, wake => editorChanges(run, documentRef, windowRef, wake));
  } catch (error) {
    if (error instanceof SelfTestCancelled) throw error;
    run.set('playback', 'fail', 'Helper couldn’t reach the audio players.', errorText(error));
    return null;
  }
  if (!playback) {
    run.set('playback', 'fail', !last ? 'Helper couldn’t find the audio players.'
      : last.reviewActionId !== run.reviewActionId ? 'The audio is from a different task. Reload the page.'
        : `Only ${last.waves.length} of ${last.recordingTracks.length} audio tracks loaded.`);
    return null;
  }
  const controls = [['togglePlayPause', 'play/pause'], ['seekToTime', 'seek'], ['setSpeed', 'speed']]
    .filter(([key]) => typeof playback[key] !== 'function').map(([, label]) => label);
  if (!playback.isCurrent()) run.set('playback', 'fail', REPLACED);
  else if (controls.length) run.set('playback', 'fail', `Helper can’t use ${controls.join(', ')}.`);
  else run.set('playback', 'pass', `${playback.waves.length} audio tracks ready.`);
  return playback.isCurrent() ? playback : null;
}

function isStreaming(wave) {
  const media = wave.getMediaElement?.();
  return Boolean(media) && ('pcm' in media || 'onTransportReset' in media);
}

/** Streaming waves once every player is either streaming or decoded; null when they never loaded. */
async function waitForAudio(run, playback, documentRef, windowRef) {
  run.set('streaming-audio', 'pending', 'Loading audio…');
  return watch(run, PLAYER_DEADLINE, () => {
    if (!playback.isCurrent()) throw new SelfTestFailure(REPLACED);
    if (playback.waves.every(wave => isStreaming(wave) || wave.getDecodedData?.())) return playback.waves.filter(isStreaming);
  }, () => null, wake => [...editorChanges(run, documentRef, windowRef, wake),
    ...playback.waves.flatMap(wave => ['load', 'ready'].map(name => wave.on(name, wake)))]);
}

async function checkDownload(run, playback, waves, documentRef, windowRef) {
  const pcms = waves.map(wave => wave.getMediaElement().pcm);
  if (pcms.some(pcm => typeof pcm?.on !== 'function' || !(pcm.totalFrames > 0))) {
    run.set('streaming-audio', 'fail', 'Babel\'s streaming audio no longer reports its download progress in a way Helper understands.');
    return;
  }
  const total = pcms.reduce((sum, pcm) => sum + pcm.totalFrames, 0);
  let percent = -1;
  // Download chunks are frequent; task identity can only change with an editor commit.
  let committed = true;
  const complete = await watch(run, DOWNLOAD_DEADLINE, () => {
    if (committed && !playback.isCurrent()) throw new SelfTestFailure(REPLACED);
    committed = false;
    if (waves.some((wave, index) => wave.getMediaElement()?.pcm !== pcms[index])) throw new SelfTestFailure(REPLACED);
    const failed = pcms.find(pcm => pcm.error !== null && pcm.error !== undefined);
    if (failed) throw new SelfTestFailure('Babel couldn’t download the audio.', errorText(failed.error));
    if (pcms.every(pcm => pcm.complete === true)) return true;
    const next = Math.floor(pcms.reduce((sum, pcm) => sum + pcm.framesAvailable, 0) / total * 100);
    if (next !== percent) { percent = next; run.set('streaming-audio', 'pending', `Downloading audio… ${next}%`); }
  }, () => false, wake => [...editorChanges(run, documentRef, windowRef, () => { committed = true; wake(); }),
    ...pcms.flatMap(pcm => ['progress', 'complete', 'error'].map(name => pcm.on(name, wake)))]);
  if (!complete) {
    run.set('streaming-audio', 'fail', `Audio is still downloading (${Math.max(percent, 0)}%). Denoising needs all of it.`,
      `Not complete after ${DOWNLOAD_DEADLINE / 60000} minutes.`);
    return;
  }
  for (const wave of waves) {
    let source;
    try { source = readNativeStreamingSource(wave); }
    catch (error) { run.set('streaming-audio', 'fail', 'Helper couldn’t read the audio.', errorText(error)); return; }
    if (!source) { run.set('streaming-audio', 'fail', REPLACED); return; }
  }
  run.set('streaming-audio', 'pass', 'Audio downloaded.');
}

async function checkListening(run, playback, streaming, documentRef, windowRef) {
  run.set('listening-progress', 'pending', 'Checking…');
  let binding;
  try { binding = readNativeCoverageBinding(documentRef); }
  catch (error) { run.set('listening-progress', 'fail', 'Helper couldn’t find Babel’s listening tracker.', errorText(error)); return; }
  if (!binding) {
    run.set('listening-progress', 'skip', 'No listening requirement here.');
    return;
  }
  const read = () => {
    const lease = windowRef[COVERAGE_STATUS];
    return typeof lease?.read === 'function' ? lease.read() : null;
  };
  const status = await watch(run, LISTENING_DEADLINE, () => {
    const current = read();
    if (!current || current.status === 'stopped' || (current.status === 'attached' && current.reviewActionId === run.reviewActionId)) return current;
  }, read, wake => editorChanges(run, documentRef, windowRef, wake));
  if (!status) { run.set('listening-progress', 'fail', 'Listening tracking isn’t running.'); return; }
  if (status.status === 'stopped') { run.set('listening-progress', 'fail', 'Listening tracking stopped.', status.error); return; }
  if (status.status !== 'attached' || status.reviewActionId !== run.reviewActionId) {
    run.set('listening-progress', 'fail', 'Listening tracking didn’t start.', `Not attached within ${LISTENING_DEADLINE / 1000} seconds.`);
    return;
  }
  const missing = playback.waveTracks.filter(({ trackId }) => !status.tracks.some(track => track.trackId === trackId && track.mediaIsCurrent))
    .map(({ trackId }) => playback.recordingTracks.find(track => track.id === trackId)?.label ?? trackId);
  if (missing.length) {
    run.set('listening-progress', 'fail', `Not tracking ${missing.join(' and ')}.`);
    return;
  }
  run.set('listening-progress', 'pass', `Tracking all ${playback.waveTracks.length} audio tracks.`);
}

async function checkIsolated(run, waves, documentRef) {
  let classes;
  try { classes = readLiveStreamingClasses(waves[0]); }
  catch (error) { for (const id of ISOLATED_CHECKS) run.set(id, 'fail', failureText(error)); return; }
  const scenarios = [
    ['isolated-audio-switch', () => runIsolatedAudioSwitch(classes, documentRef, run)],
    ['isolated-transport', () => runIsolatedTransport(classes, documentRef, run)],
    ['isolated-listening', () => {
      let binding;
      try { binding = readNativeCoverageBinding(documentRef); }
      catch { return { status: 'skip', detail: 'Skipped: listening tracker not found.' }; }
      if (!binding) return { status: 'skip', detail: 'No listening requirement here.' };
      return runIsolatedListening(classes, binding.store.constructor, documentRef, run);
    }]
  ];
  for (const [id, scenario] of scenarios) {
    run.set(id, 'pending', 'Testing silently…');
    const result = await scenario();
    run.set(id, result.status, result.detail, result.debug);
  }
}

async function execute(run, documentRef, windowRef) {
  run.set('native-editor', 'pending', 'Loading the editor…');
  const session = await watch(run, EDITOR_DEADLINE, () => {
    const state = readBabelSessionState(documentRef);
    if (state?.reviewActionId === run.reviewActionId) return state;
  }, () => readBabelSessionState(documentRef) ?? false, wake => editorChanges(run, documentRef, windowRef, wake));
  if (!session || session.reviewActionId !== run.reviewActionId) {
    run.set('native-editor', 'fail', session ? 'The editor is showing a different task. Reload the page.'
      : 'Babel’s editor didn’t finish loading.', run.observeError || undefined);
    for (const [id] of CHECKS) if (run.pending(id)) run.set(id, 'skip', 'Skipped: the editor isn’t ready.');
    return;
  }
  checkEditorHooks(run, session, windowRef);
  checkBridges(run, windowRef);
  checkTranscript(run, documentRef);
  const playback = await checkPlayback(run, documentRef, windowRef);
  if (!playback) {
    for (const id of AUDIO_CHECKS) run.set(id, 'skip', 'Skipped: no audio.');
    return;
  }
  let waves;
  try { waves = await waitForAudio(run, playback, documentRef, windowRef); }
  catch (error) {
    if (error instanceof SelfTestCancelled) throw error;
    run.set('streaming-audio', 'fail', failureText(error), failureDebug(error));
    waves = null;
  }
  if (waves === null && run.pending('streaming-audio')) {
    run.set('streaming-audio', 'fail', 'Audio didn’t finish loading.');
  }
  if (!waves?.length) {
    if (waves) run.set('streaming-audio', 'skip', 'Not needed for this task.');
    const reason = waves ? 'Not needed for this task.' : 'Skipped: audio didn’t load.';
    for (const id of ISOLATED_CHECKS) run.set(id, 'skip', reason);
    await checkListening(run, playback, false, documentRef, windowRef);
    return;
  }
  await Promise.all([
    (async () => {
      try { await checkDownload(run, playback, waves, documentRef, windowRef); }
      catch (error) {
        if (error instanceof SelfTestCancelled) throw error;
        run.set('streaming-audio', 'fail', failureText(error), failureDebug(error));
      }
      await checkListening(run, playback, true, documentRef, windowRef);
    })(),
    checkIsolated(run, waves, documentRef)
  ]);
}

export function initSelfTestBridge() {
  window.__babelHelperSelfTestBridge?.dispose();
  const windowRef = window, documentRef = document;
  let active = null;
  let disposed = false;
  function parse(detail) {
    try {
      const value = JSON.parse(detail);
      return value && typeof value === 'object' ? value : null;
    } catch { return null; }
  }
  function handleRequest(event) {
    const request = parse(event.detail);
    if (typeof request?.requestId !== 'string' || !request.requestId) return;
    active?.cancel();
    const run = active = createRun(request, windowRef);
    if (typeof request.reviewActionId !== 'string' || !request.reviewActionId) {
      for (const [id] of CHECKS) run.set(id, 'fail', 'No task to check.');
      run.publish(true);
      active = null;
      return;
    }
    run.publish();
    execute(run, documentRef, windowRef).then(() => {
      for (const [id] of CHECKS) if (run.pending(id)) run.set(id, 'fail', 'Didn’t finish.');
    }, error => {
      if (error instanceof SelfTestCancelled) return;
      console.error('[Babel Helper] Self-test failed:', error);
      for (const [id] of CHECKS) if (run.pending(id)) run.set(id, 'fail', failureText(error));
    }).finally(() => {
      run.publish(true);
      if (active === run) active = null;
    });
  }
  function handleCancel(event) {
    if (active && parse(event.detail)?.requestId === active.requestId) {
      active.cancel();
      active = null;
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    active?.cancel();
    active = null;
    windowRef.removeEventListener(REQUEST_EVENT, handleRequest, true);
    windowRef.removeEventListener(CANCEL_EVENT, handleCancel, true);
    windowRef.removeEventListener(TEARDOWN_EVENT, dispose, true);
    if (windowRef.__babelHelperSelfTestBridge === facade) delete windowRef.__babelHelperSelfTestBridge;
  }
  const facade = { dispose };
  windowRef.addEventListener(REQUEST_EVENT, handleRequest, true);
  windowRef.addEventListener(CANCEL_EVENT, handleCancel, true);
  windowRef.addEventListener(TEARDOWN_EVENT, dispose, true);
  windowRef.__babelHelperSelfTestBridge = facade;
}

initSelfTestBridge();
