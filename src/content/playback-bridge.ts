// @ts-nocheck
import { readBabelPlaybackBindings, subscribeBabelEditorCommits } from '@nominy/babel-babel-runtime';
import { setSpeakerWorkflow } from '../features/speaker-workflow';
import { installNativeSpeedFix } from '../features/playback-speed-hotkeys';
import { readNativePlaybackState, samePlaybackBindings, subscribeNativePlayback } from './native-playback-events';
import { BRIDGE_TEARDOWN_EVENT, NATIVE_RATE_CHANGE_EVENT, PLAYBACK_BRIDGE_EVENTS, PLAYBACK_SAMPLE_EVENT, respondWindowBridge } from '../core/window-bridge';

export function initPlaybackBridge() {
  if (window.__babelHelperPlaybackBridge) {
    return;
  }

  const SERVICE_ID = 'page.playback';
  const DEFAULT_PLAYBACK_SPEED_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2];

  const speedFix = installNativeSpeedFix();
  const subscriptions = new Map();
  const pendingCommands = new Set();

  const respond = (id, result) => respondWindowBridge(PLAYBACK_BRIDGE_EVENTS, id, result);

  function normalizePlaybackSpeed(value) {
    const speed = Number(value);
    return Number.isFinite(speed) && speed > 0 && speed <= 4 ? speed : null;
  }

  function getPlaybackState() {
    return readNativePlaybackState(readBabelPlaybackBindings());
  }

  /**
   * One native command, settled by `finish`, its deadline or bridge disposal. `start`
   * receives `finish` and `own(release)` for its subscriptions; a throw settles with `failure`.
   */
  function nativeCommand(deadlineMs, timeout, failure, start) {
    const { promise, resolve } = Promise.withResolvers();
    const releases = [];
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      window.clearTimeout(deadline);
      for (const release of releases) release();
      pendingCommands.delete(finish);
      resolve(result);
    };
    const own = release => { if (settled) release(); else releases.push(release); };
    const deadline = window.setTimeout(() => finish(timeout), deadlineMs);
    pendingCommands.add(finish);
    try {
      start(finish, own);
    } catch (error) {
      finish({ ...failure, message: String(error) });
    }
    return promise;
  }

  function seekPlaybackBySeconds(deltaSeconds) {
    const delta = Number(deltaSeconds);
    if (!Number.isFinite(delta) || delta === 0) return { ok: false, reason: 'invalid-delta' };
    const bindings = readBabelPlaybackBindings();
    const before = readNativePlaybackState(bindings);
    if (!before.ok || !bindings?.seekToTime) return { ok: false, reason: 'playback-unavailable' };
    const nextTime = Math.max(0, Math.min(before.duration > 0 ? before.duration : Infinity, before.currentTime + delta));
    bindings.seekToTime(nextTime);
    const after = readNativePlaybackState(bindings);
    return { ...after, ok: after.ok && Math.abs(after.currentTime - nextTime) < 0.1, previousTime: before.currentTime };
  }

  // Babel's shared streaming clock shows the audible position while playing
  // (playhead minus output latency) but pauses at its scheduled stop time, ahead
  // by that latency (about 0.2 s on some outputs). Pause each playing clock where
  // the user heard and saw it, so no listener ever observes the later stop time
  // (the playhead and followers jumped there before a corrective seek pulled them
  // back) and resuming never skips forward. Babel's toggle pauses synchronously.
  function pauseAtAudiblePosition(waves, toggle) {
    const held = new Set();
    for (const wave of waves) {
      const clock = wave.getMediaElement?.()?.clock;
      if (!clock || held.has(clock) || clock.paused !== false || !(clock.members instanceof Set) ||
          Object.hasOwn(clock, 'stopTime') || typeof clock.stopTime !== 'number') continue;
      const audible = clock.currentTime;
      if (!Number.isFinite(audible) || audible > clock.stopTime) continue;
      Object.defineProperty(clock, 'stopTime', { configurable: true, get: () => audible });
      held.add(clock);
    }
    try { toggle(); } finally { for (const clock of held) delete clock.stopTime; }
  }

  async function setPlaybackPaused(paused) {
    const desired = Boolean(paused);
    const bindings = readBabelPlaybackBindings();
    const before = readNativePlaybackState(bindings);
    if (!before.ok || !bindings?.togglePlayPause) return { ok: false, reason: 'playback-unavailable' };
    if (before.paused === desired) return { ...before, changed: false, previousPaused: before.paused, via: 'noop' };
    return nativeCommand(500, { ok: false, reason: 'native-playback-timeout', paused: null },
      { ok: false, reason: 'native-playback-subscription-failed', paused: null }, (finish, own) => {
      own(subscribeNativePlayback(sample => {
        const current = readBabelPlaybackBindings();
        if (!samePlaybackBindings(bindings, current)) {
          finish({ ok: false, reason: current?.reviewActionId !== bindings.reviewActionId ? 'stale-task' : 'playback-replaced', paused: null });
        } else if (sample.fatal) {
          finish(sample);
        } else if (sample.ok && sample.paused === desired) {
          finish({ ...sample, changed: true, previousPaused: before.paused, via: 'native-event' });
        }
      }, speedFix.patchNativeSpeed, { includeHidden: true }));
      // Subscribe before the one native toggle, including synchronous pause.
      if (desired) pauseAtAudiblePosition(bindings.waves, () => bindings.togglePlayPause());
      else bindings.togglePlayPause();
    });
  }

  async function setPlaybackSpeed(speed) {
    const targetSpeed = normalizePlaybackSpeed(speed);
    if (targetSpeed == null) return { ok: false, reason: 'invalid-speed' };
    speedFix.patchNativeSpeed();
    const bindings = readBabelPlaybackBindings();
    const before = readNativePlaybackState(bindings);
    if (!before.ok || !bindings?.setSpeed) return { ok: false, reason: 'playback-unavailable' };
    const inspect = finish => {
      const current = readBabelPlaybackBindings();
      if (!bindings.isCurrent()) {
        finish({ ok: false, reason: current?.reviewActionId !== bindings.reviewActionId ? 'stale-task' : 'playback-replaced' });
        return;
      }
      // Native SoundTouch registration is asynchronous and both toolbar wrappers
      // discard its Promise. Confirm committed UI intent and every actual player,
      // never an optimistic dropdown update or the first lane alone.
      if (current.speedValue !== targetSpeed ||
          !current.waves.every(wave => Math.abs(wave.getPlaybackRate() - targetSpeed) < 0.001)) return;
      const after = readNativePlaybackState(current);
      if (after.ok) finish({ ...after, previousSpeed: before.playbackRate, nextSpeed: targetSpeed,
        changed: before.playbackRate !== targetSpeed, reactUpdated: true });
    };
    return nativeCommand(10000, { ok: false, reason: 'native-speed-timeout' }, { ok: false, reason: 'native-speed-failed' },
      (finish, own) => {
        own(subscribeBabelEditorCommits(() => inspect(finish)));
        own(subscribeNativePlayback(sample => {
          if (sample.fatal) finish(sample);
          else inspect(finish);
        }, speedFix.patchNativeSpeed, { includeHidden: true }));
        const announce = phase => window.dispatchEvent(new CustomEvent(NATIVE_RATE_CHANGE_EVENT, {
          detail: { phase, reviewActionId: bindings.reviewActionId }
        }));
        announce('start');
        own(() => announce('end'));
        bindings.setSpeed(String(targetSpeed));
        inspect(finish);
      });
  }

  async function adjustPlaybackSpeed(direction, steps) {
    const current = getPlaybackState();
    if (!current.ok) return current;
    const values = [...new Set((Array.isArray(steps) && steps.length ? steps : DEFAULT_PLAYBACK_SPEED_STEPS)
      .map(normalizePlaybackSpeed).filter(value => value != null))].sort((a, b) => a - b);
    if (!values.length) return { ok: false, reason: 'invalid-speed-steps' };
    const nextSpeed = Number(direction) > 0
      ? values.find(value => value > current.playbackRate + 0.001) ?? values.at(-1)
      : values.slice().reverse().find(value => value < current.playbackRate - 0.001) ?? values[0];
    return { ...await setPlaybackSpeed(nextSpeed), direction: Number(direction) > 0 ? 1 : -1 };
  }

  const nativeService = {
    setSpeakerWorkflow,
    adjustPlaybackSpeed,
    getPlaybackState,
    seekPlaybackBySeconds,
    setPlaybackPaused,
    setPlaybackSpeed
  };
  const serviceRegistry = window.BabelMods?.unsafe?.services;
  if (
    !serviceRegistry ||
    typeof serviceRegistry.provide !== 'function' ||
    typeof serviceRegistry.invoke !== 'function'
  ) {
    throw new Error('BabelMods page service registry is unavailable');
  }
  const provider = serviceRegistry.provide(SERVICE_ID, nativeService, {
    owner: 'builtin:playback'
  });

  function invokeService(method, ...args) {
    return serviceRegistry.invoke(SERVICE_ID, method, ...args);
  }

  const COMMANDS = {
    'set-paused': payload => invokeService('setPlaybackPaused', payload.paused),
    'speaker-workflow': payload => invokeService('setSpeakerWorkflow', payload.targetLabel),
    'adjust-speed': payload => invokeService('adjustPlaybackSpeed', payload.direction, payload.steps),
    'set-speed': payload => invokeService('setPlaybackSpeed', payload.speed)
  };

  function handleRequest(event) {
    const detail = event.detail || {};
    const id = detail.id;
    const operation = detail.operation;
    const payload = detail.payload || {};
    if (!id) {
      return;
    }
    if (operation === 'unsubscribe') {
      subscriptions.get(payload.subscriptionId)?.();
      subscriptions.delete(payload.subscriptionId);
      respond(id, { ok: true });
      return;
    }
    if (operation === 'subscribe') {
      const subscriptionId = payload.subscriptionId;
      if (typeof subscriptionId !== 'string' || !subscriptionId) {
        respond(id, { ok: false, reason: 'invalid-subscription' });
        return;
      }
      subscriptions.get(subscriptionId)?.();
      try {
        const release = subscribeNativePlayback(sample => {
          if (disposed || subscriptions.get(subscriptionId) !== release) return;
          window.dispatchEvent(new CustomEvent(PLAYBACK_SAMPLE_EVENT, {
            detail: { subscriptionId, lifecycleRevision: payload.lifecycleRevision, href: payload.href, sample }
          }));
          if (sample.fatal) subscriptions.delete(subscriptionId);
        }, speedFix.patchNativeSpeed);
        subscriptions.set(subscriptionId, release);
        respond(id, { ok: true });
      } catch (error) {
        respond(id, { ok: false, reason: 'native-playback-subscription-failed', message: String(error) });
      }
      return;
    }
    if (operation !== 'state' && payload.reviewActionId &&
        payload.reviewActionId !== readBabelPlaybackBindings()?.reviewActionId) {
      respond(id, { ok: false, reason: 'stale-task' });
      return;
    }

    if (operation === 'seek') {
      respond(id, invokeService('seekPlaybackBySeconds', payload.deltaSeconds));
      return;
    }

    if (operation === 'state') {
      respond(id, invokeService('getPlaybackState'));
      return;
    }

    const command = Object.hasOwn(COMMANDS, operation) ? COMMANDS[operation] : null;
    if (command) {
      Promise.resolve(command(payload)).then(
        result => respond(id, result),
        error => respond(id, { ok: false, reason: 'native-playback-failed', message: String(error) })
      );
      return;
    }

    respond(id, { ok: false, reason: 'unknown-operation' });
  }

  let disposed = false;
  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    for (const release of subscriptions.values()) release();
    subscriptions.clear();
    for (const finish of pendingCommands) finish({ ok: false, reason: 'playback-disposed', paused: null });
    speedFix.dispose();
    window.removeEventListener(PLAYBACK_BRIDGE_EVENTS.request, handleRequest, true);
    window.removeEventListener(BRIDGE_TEARDOWN_EVENT, dispose, true);
    provider.dispose();
    if (window.__babelHelperPlaybackBridge === facade) {
      delete window.__babelHelperPlaybackBridge;
    }
  }

  window.addEventListener(PLAYBACK_BRIDGE_EVENTS.request, handleRequest, true);
  window.addEventListener(BRIDGE_TEARDOWN_EVENT, dispose, true);

  const facade = { dispose };
  for (const method of Object.keys(nativeService)) facade[method] = (...args) => invokeService(method, ...args);
  window.__babelHelperPlaybackBridge = facade;
}

initPlaybackBridge();
