// @ts-nocheck
import { readBabelPlaybackBindings, readBabelSessionState, subscribeBabelEditorCommits } from '@nominy/babel-babel-runtime';
import { COMPAT_CHECKS, isCompatCheckId } from '../core/compat';
import { isEditorMode } from '../core/editor-mode';
import { COMPAT_PROBES } from './compat';
import { SelfTestCancelled, SelfTestFailure, errorText } from './self-test-isolated';

const REQUEST_EVENT = 'babel-helper:self-test-request';
const RESULT_EVENT = 'babel-helper:self-test-result';
const CANCEL_EVENT = 'babel-helper:self-test-cancel';
const TEARDOWN_EVENT = 'babel-helper-bridge-teardown';
const SESSION_EVENT = 'babel-helper:native-session-change';
// Bounds for native completions that may never arrive.
const EDITOR_DEADLINE = 30_000;
const PLAYER_DEADLINE = 60_000;
const REPLACED = 'The task reloaded during the check. Run it again.';

/** One requested compatibility check with its spec; `group` is the feature it is listed under. */
function createRun(request, windowRef) {
  const checks = new Map(request.checks.map(({ id, group }) => {
    const spec = COMPAT_CHECKS[id];
    return [id, { id, group, title: spec.title, status: 'pending', detail: 'Waiting…', impact: spec.impact }];
  }));
  const run = {
    requestId: request.requestId, reviewActionId: request.reviewActionId,
    mode: request.mode, route: request.route,
    cancelled: false, observeError: null, cancels: new Set(),
    ids: phase => [...checks.keys()].filter(id => COMPAT_CHECKS[id].phase === phase),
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
    pendingIds: () => [...checks.keys()].filter(run.pending),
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

function probeContext(run, id, documentRef, windowRef, session, playback, waves) {
  return {
    reviewActionId: run.reviewActionId,
    readOnly: session.readOnly === true,
    mode: run.mode,
    route: run.route,
    documentRef,
    windowRef,
    session,
    playback,
    waves,
    waitFor(evaluate, deadlineMs, onTimeout, attach) {
      return watch(run, deadlineMs, evaluate, onTimeout,
        wake => [...editorChanges(run, documentRef, windowRef, wake), ...(attach?.(wake) ?? [])]);
    },
    progress(detail) { if (run.pending(id)) run.set(id, 'pending', detail); },
    get cancelled() { return run.cancelled; }
  };
}

async function runProbe(run, id, context) {
  run.set(id, 'pending', 'Checking…');
  let outcome;
  try { outcome = await COMPAT_PROBES[id](context); }
  catch (error) {
    if (error instanceof SelfTestCancelled) throw error;
    run.set(id, 'fail', failureText(error), failureDebug(error));
    return;
  }
  run.set(id, outcome.status, outcome.detail, outcome.debug);
}

function settle(run, ids, status, detail, debug = undefined) {
  for (const id of ids) if (run.pending(id)) run.set(id, status, detail, debug);
}

/** Players for this task, with every track loaded; null with a plain reason otherwise. */
async function loadPlayers(run, documentRef, windowRef) {
  let last = null;
  const playback = await watch(run, PLAYER_DEADLINE, () => {
    const current = last = readBabelPlaybackBindings(documentRef);
    if (current?.reviewActionId === run.reviewActionId && current.recordingTracks.length > 0 &&
        current.waves.length === current.recordingTracks.length && current.waveTracks.length === current.waves.length) return current;
  }, () => null, wake => editorChanges(run, documentRef, windowRef, wake));
  if (playback) return { playback, reason: '' };
  return { playback: null, reason: !last ? 'Helper couldn’t find the audio players.'
    : last.reviewActionId !== run.reviewActionId ? 'The audio is from a different task. Reload the page.'
      : `Only ${last.waves.length} of ${last.recordingTracks.length} audio tracks loaded.` };
}

function isStreaming(wave) {
  const media = wave.getMediaElement?.();
  return Boolean(media) && ('pcm' in media || 'onTransportReset' in media);
}

/** Streaming waves once every player is either streaming or decoded ([] when none stream); null when they never loaded. */
function loadWaves(run, playback, documentRef, windowRef) {
  return watch(run, PLAYER_DEADLINE, () => {
    if (!playback.isCurrent()) throw new SelfTestFailure(REPLACED);
    if (playback.waves.every(wave => isStreaming(wave) || wave.getDecodedData?.())) return playback.waves.filter(isStreaming);
  }, () => null, wake => [...editorChanges(run, documentRef, windowRef, wake),
    ...playback.waves.flatMap(wave => ['load', 'ready'].map(name => wave.on(name, wake)))]);
}

async function runAudioPhase(run, session, documentRef, windowRef) {
  const ids = run.ids('audio');
  if (!ids.length) return;
  let players;
  try { players = await loadPlayers(run, documentRef, windowRef); }
  catch (error) {
    if (error instanceof SelfTestCancelled) throw error;
    settle(run, ids, 'fail', 'Helper couldn’t reach the audio players.', errorText(error));
    return;
  }
  if (!players.playback) { settle(run, ids, 'fail', players.reason); return; }
  let waves;
  try { waves = await loadWaves(run, players.playback, documentRef, windowRef); }
  catch (error) {
    if (error instanceof SelfTestCancelled) throw error;
    settle(run, ids, 'fail', failureText(error), failureDebug(error));
    return;
  }
  if (!waves) { settle(run, ids, 'fail', 'Audio didn’t finish loading.'); return; }
  await Promise.all(ids.map(id =>
    runProbe(run, id, probeContext(run, id, documentRef, windowRef, session, players.playback, waves))));
}

async function execute(run, documentRef, windowRef) {
  const session = await watch(run, EDITOR_DEADLINE, () => {
    const state = readBabelSessionState(documentRef);
    if (state?.reviewActionId === run.reviewActionId) return state;
  }, () => readBabelSessionState(documentRef) ?? false, wake => editorChanges(run, documentRef, windowRef, wake));
  if (!session || session.reviewActionId !== run.reviewActionId) {
    const detail = session ? 'The editor is showing a different task. Reload the page.' : 'Babel’s editor didn’t finish loading.';
    settle(run, run.pendingIds(), 'fail', detail, run.observeError || undefined);
    return;
  }
  await Promise.all([
    ...run.ids('editor').map(id => runProbe(run, id, probeContext(run, id, documentRef, windowRef, session, null, null))),
    runAudioPhase(run, session, documentRef, windowRef)
  ]);
}

function parseRequest(detail) {
  let value;
  try { value = JSON.parse(detail); } catch { return null; }
  if (!value || typeof value !== 'object' || typeof value.requestId !== 'string' || !value.requestId) return null;
  const checks = Array.isArray(value.checks) ? value.checks.filter(item =>
    isCompatCheckId(item?.id) && typeof item.group === 'string') : [];
  return {
    requestId: value.requestId,
    reviewActionId: typeof value.reviewActionId === 'string' ? value.reviewActionId : '',
    mode: isEditorMode(value.mode) ? value.mode : 'native',
    route: value.route === 'review' ? 'review' : 'task',
    checks
  };
}

export function initSelfTestBridge() {
  window.__babelHelperSelfTestBridge?.dispose();
  const windowRef = window, documentRef = document;
  let active = null;
  let disposed = false;
  function handleRequest(event) {
    const request = parseRequest(event.detail);
    if (!request) return;
    active?.cancel();
    const run = active = createRun(request, windowRef);
    if (!request.reviewActionId || !request.checks.length) {
      settle(run, run.pendingIds(), 'fail', 'No task to check.');
      run.publish(true);
      active = null;
      return;
    }
    run.publish();
    execute(run, documentRef, windowRef).then(() => {
      settle(run, run.pendingIds(), 'fail', 'Didn’t finish.');
    }, error => {
      if (error instanceof SelfTestCancelled) return;
      console.error('[Babel Helper] Self-test failed:', error);
      settle(run, run.pendingIds(), 'fail', failureText(error), failureDebug(error));
    }).finally(() => {
      run.publish(true);
      if (active === run) active = null;
    });
  }
  function handleCancel(event) {
    let requestId = null;
    try { requestId = JSON.parse(event.detail)?.requestId; } catch { /* not ours */ }
    if (active && requestId === active.requestId) {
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
