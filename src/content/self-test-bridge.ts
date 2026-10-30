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
const REPLACED = 'Babel replaced this task\'s audio players during the check (the task was reloaded or switched). Run the check again.';

const CHECKS = [
  ['native-editor', 'Babel editor connection',
    'Helper cannot work with this task\'s editor: its transcript tools, shortcuts and editor layouts may not work.'],
  ['transcript', 'Transcript editing',
    'Helper\'s transcript tools (find and replace, linting, timestamp edits, split/merge and Undo) may not work.'],
  ['playback', 'Playback controls',
    'Helper\'s play/pause, seek and speed shortcuts may not work.'],
  ['streaming-audio', 'Task audio download',
    'Audio enhancement (denoising) cannot switch this task\'s audio.'],
  ['listening-progress', 'Listening progress tracking',
    'Helper does not track what you listen to; Babel\'s own listening tracker stays in charge, which can be slower on long tasks.'],
  ['helper-bridges', 'Helper page connections',
    'Helper features that work inside the Babel page (playback shortcuts, transcript tools, audio enhancement) may not respond.'],
  ['isolated-audio-switch', 'Audio enhancement switching (test player)',
    'Switching between Original and enhanced (denoised) audio may fail or play the wrong audio.'],
  ['isolated-transport', 'Two-speaker playback sync (test player)',
    'Helper\'s play/pause, seek and speed controls may leave the two speaker tracks out of sync.'],
  ['isolated-listening', 'Listening tracking (test player)',
    'Helper may not credit the audio you listen to, so Babel\'s listening requirement may not fill as expected.']
];
const AUDIO_CHECKS = ['streaming-audio', 'listening-progress', 'isolated-audio-switch', 'isolated-transport', 'isolated-listening'];
const ISOLATED_CHECKS = ['isolated-audio-switch', 'isolated-transport', 'isolated-listening'];

function createRun(request, windowRef) {
  const checks = new Map(CHECKS.map(([id, title, impact]) => [id, { id, title, status: 'pending', detail: 'Waiting to start…', impact }]));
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
    set(id, status, detail) {
      const check = checks.get(id);
      if (check.status === status && check.detail === detail) return;
      check.status = status;
      check.detail = detail;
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

const failureText = error => error instanceof SelfTestFailure ? error.message : `Unexpected error: ${errorText(error)}`;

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
    run.set('native-editor', 'fail', `Helper could not connect to these parts of Babel's editor: ${broken.join('; ')}.`);
  } else if (!statuses.some(([key, status]) => key.endsWith(':editor-imports') && status.state === 'installed')) {
    run.set('native-editor', 'fail', 'Helper did not recognize Babel\'s editor code on this page, so its editor features are inactive.');
  } else {
    run.set('native-editor', 'pass', `Babel's editor for this task is loaded${session.readOnly ? ' (read-only)' : ''} and all of Helper's editor hooks are active.`);
  }
}

function checkBridges(run, windowRef) {
  const required = [['__babelHelperPlaybackBridge', 'playback controls'], ['__babelHelperRecoveredEditorBridge', 'transcript editor']];
  if (run.features.audioEnhancement) required.push(['__babelHelperAudioEnhancementBridge', 'audio enhancement']);
  const missing = required.filter(([key]) => !windowRef[key]).map(([, label]) => label);
  if (missing.length) {
    run.set('helper-bridges', 'fail', `Helper's page connection for ${missing.join(' and ')} is not running. ` +
      'Refresh the page; if it keeps happening, Helper may need an update.');
  } else {
    run.set('helper-bridges', 'pass', `Helper's page connections are running (${required.map(([, label]) => label).join(', ')}).`);
  }
}

function checkTranscript(run, documentRef) {
  let bindings;
  try { bindings = readBabelTranscriptBindings(documentRef); }
  catch (error) { run.set('transcript', 'fail', `Helper could not read the transcript: ${errorText(error)}`); return; }
  if (!bindings) { run.set('transcript', 'fail', 'Helper could not find the transcript in Babel\'s editor.'); return; }
  if (bindings.reviewActionId !== run.reviewActionId) {
    run.set('transcript', 'fail', 'Babel\'s transcript belongs to a different task than the one being checked.');
    return;
  }
  if (bindings.readOnly) { run.set('transcript', 'skip', 'This task is open read-only, so transcript editing does not apply.'); return; }
  const missing = [];
  if (!Array.isArray(bindings.annotations)) missing.push('segments');
  if (!bindings.controller) missing.push('editing controls');
  if (!bindings.history) missing.push('Undo history');
  if (missing.length) { run.set('transcript', 'fail', `Helper could not reach Babel's ${missing.join(' and ')}.`); return; }
  run.set('transcript', 'pass', `Helper can read the transcript (${bindings.annotations.length} segments) and reach Babel's editing and Undo controls.`);
}

async function checkPlayback(run, documentRef, windowRef) {
  run.set('playback', 'pending', 'Waiting for the audio players to load…');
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
    run.set('playback', 'fail', `Helper could not read Babel's audio players: ${errorText(error)}`);
    return null;
  }
  if (!playback) {
    run.set('playback', 'fail', !last ? 'Helper could not find Babel\'s audio players.'
      : last.reviewActionId !== run.reviewActionId ? 'Babel\'s audio players belong to a different task than the one being checked.'
        : `Only ${last.waves.length} of ${last.recordingTracks.length} audio players loaded within ${PLAYER_DEADLINE / 1000} seconds.`);
    return null;
  }
  const controls = [['togglePlayPause', 'play/pause'], ['seekToTime', 'seek'], ['setSpeed', 'speed']]
    .filter(([key]) => typeof playback[key] !== 'function').map(([, label]) => label);
  if (!playback.isCurrent()) run.set('playback', 'fail', REPLACED);
  else if (controls.length) run.set('playback', 'fail', `Babel's ${controls.join(', ')} control is not available to Helper.`);
  else run.set('playback', 'pass', `${playback.waves.length} audio players are loaded and Babel's play/pause, seek and speed controls are available.`);
  return playback.isCurrent() ? playback : null;
}

function isStreaming(wave) {
  const media = wave.getMediaElement?.();
  return Boolean(media) && ('pcm' in media || 'onTransportReset' in media);
}

/** Streaming waves once every player is either streaming or decoded; null when they never loaded. */
async function waitForAudio(run, playback, documentRef, windowRef) {
  run.set('streaming-audio', 'pending', 'Waiting for the task audio to load…');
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
    if (failed) throw new SelfTestFailure(`Babel could not download the task audio: ${errorText(failed.error)}`);
    if (pcms.every(pcm => pcm.complete === true)) return true;
    const next = Math.floor(pcms.reduce((sum, pcm) => sum + pcm.framesAvailable, 0) / total * 100);
    if (next !== percent) { percent = next; run.set('streaming-audio', 'pending', `Downloading the task audio… ${next}%`); }
  }, () => false, wake => [...editorChanges(run, documentRef, windowRef, () => { committed = true; wake(); }),
    ...pcms.flatMap(pcm => ['progress', 'complete', 'error'].map(name => pcm.on(name, wake)))]);
  if (!complete) {
    run.set('streaming-audio', 'fail', `The task audio has not finished downloading after ${DOWNLOAD_DEADLINE / 60000} minutes ` +
      `(${Math.max(percent, 0)}% received). Audio enhancement needs the full recording.`);
    return;
  }
  for (const wave of waves) {
    let source;
    try { source = readNativeStreamingSource(wave); }
    catch (error) { run.set('streaming-audio', 'fail', `Helper cannot use Babel's streaming audio: ${errorText(error)}`); return; }
    if (!source) { run.set('streaming-audio', 'fail', REPLACED); return; }
  }
  run.set('streaming-audio', 'pass', `The task audio finished downloading and Helper can read Babel's streaming player (${waves.length} recordings).`);
}

async function checkListening(run, playback, streaming, documentRef, windowRef) {
  run.set('listening-progress', 'pending', 'Checking Helper\'s listening tracker…');
  let binding;
  try { binding = readNativeCoverageBinding(documentRef); }
  catch (error) { run.set('listening-progress', 'fail', `Helper could not locate Babel's listening tracker: ${errorText(error)}`); return; }
  if (!binding) {
    run.set('listening-progress', 'skip', 'This view has no listening requirement (for example read-only, review or feedback views), so there is nothing to track.');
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
  if (!status) { run.set('listening-progress', 'fail', 'Helper\'s listening tracker is not running on this page.'); return; }
  if (status.status === 'stopped') { run.set('listening-progress', 'fail', `Helper's listening tracker stopped: ${status.error}`); return; }
  if (status.status !== 'attached' || status.reviewActionId !== run.reviewActionId) {
    run.set('listening-progress', 'fail', `Helper's listening tracker did not start for this task within ${LISTENING_DEADLINE / 1000} seconds.`);
    return;
  }
  const missing = playback.waveTracks.filter(({ trackId }) => !status.tracks.some(track => track.trackId === trackId && track.mediaIsCurrent))
    .map(({ trackId }) => playback.recordingTracks.find(track => track.id === trackId)?.label ?? trackId);
  if (missing.length) {
    run.set('listening-progress', 'fail', `Helper's listening tracker is not following the current audio player for ${missing.join(' and ')}.`);
    return;
  }
  run.set('listening-progress', 'pass', `Helper is tracking listening progress on all ${playback.waveTracks.length} recordings` +
    `${streaming ? ', including Babel\'s streaming player' : ''}.`);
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
      catch { return { status: 'skip', detail: 'Not checked: Babel\'s listening tracker could not be located (see Listening progress tracking).' }; }
      if (!binding) return { status: 'skip', detail: 'This view has no listening requirement, so there is no listening tracker to test.' };
      return runIsolatedListening(classes, binding.store.constructor, documentRef, run);
    }]
  ];
  for (const [id, scenario] of scenarios) {
    run.set(id, 'pending', 'Testing on a private, silent test player…');
    const result = await scenario();
    run.set(id, result.status, result.detail);
  }
}

async function execute(run, documentRef, windowRef) {
  run.set('native-editor', 'pending', 'Waiting for Babel\'s editor to load…');
  const session = await watch(run, EDITOR_DEADLINE, () => {
    const state = readBabelSessionState(documentRef);
    if (state?.reviewActionId === run.reviewActionId) return state;
  }, () => readBabelSessionState(documentRef) ?? false, wake => editorChanges(run, documentRef, windowRef, wake));
  if (!session || session.reviewActionId !== run.reviewActionId) {
    run.set('native-editor', 'fail', session ? 'Babel\'s editor is showing a different task than the one being checked.'
      : `Babel's editor did not finish loading within ${EDITOR_DEADLINE / 1000} seconds.${run.observeError ? ` (${run.observeError})` : ''}`);
    for (const [id] of CHECKS) if (run.pending(id)) run.set(id, 'skip', 'Not checked because Babel\'s editor is not ready for this task.');
    return;
  }
  checkEditorHooks(run, session, windowRef);
  checkBridges(run, windowRef);
  checkTranscript(run, documentRef);
  const playback = await checkPlayback(run, documentRef, windowRef);
  if (!playback) {
    for (const id of AUDIO_CHECKS) run.set(id, 'skip', 'Not checked because the task\'s audio players are not available.');
    return;
  }
  let waves;
  try { waves = await waitForAudio(run, playback, documentRef, windowRef); }
  catch (error) {
    if (error instanceof SelfTestCancelled) throw error;
    run.set('streaming-audio', 'fail', failureText(error));
    waves = null;
  }
  if (waves === null && run.pending('streaming-audio')) {
    run.set('streaming-audio', 'fail', `The task audio did not finish loading within ${PLAYER_DEADLINE / 1000} seconds.`);
  }
  if (!waves?.length) {
    if (waves) run.set('streaming-audio', 'skip', 'This task uses Babel\'s standard audio player rather than the streaming player, so there is no streaming download to check.');
    const reason = waves ? 'Babel is not using its streaming audio player on this task, so Helper\'s test player could not be built from it.'
      : 'Not checked because the task audio did not load.';
    for (const id of ISOLATED_CHECKS) run.set(id, 'skip', reason);
    await checkListening(run, playback, false, documentRef, windowRef);
    return;
  }
  await Promise.all([
    (async () => {
      try { await checkDownload(run, playback, waves, documentRef, windowRef); }
      catch (error) {
        if (error instanceof SelfTestCancelled) throw error;
        run.set('streaming-audio', 'fail', failureText(error));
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
      for (const [id] of CHECKS) run.set(id, 'fail', 'Helper received a self-test request without a task.');
      run.publish(true);
      active = null;
      return;
    }
    run.publish();
    execute(run, documentRef, windowRef).then(() => {
      for (const [id] of CHECKS) if (run.pending(id)) run.set(id, 'fail', 'This check did not complete.');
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
