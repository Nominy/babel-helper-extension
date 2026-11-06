// @ts-nocheck
import { parseBabelRoute } from '@nominy/babel-babel-runtime';
import { errorMessage } from './error-message';
import { NATIVE_ROUTE_EVENT, NATIVE_SESSION_ATTRIBUTE, NATIVE_SESSION_EVENT, parseNativeSessionPublication } from './native-session';
import { createEditorInput } from '../features/editor-input';
import { registerPlaybackRowTracking } from '../features/playback-row-tracking';
import { readNativeSessionState } from '../site/editor-control';
import { reportCompatibilityFailure } from '../ui/native-automation-failure';

const HOTKEYS_DIALOG_SELECTOR = '[role="dialog"], [data-radix-popper-content-wrapper], [data-radix-portal]';

export function registerLifecycle(helper: any) {
  const state = helper.state;
  state.sessionLifecycleRevision = 0;

  const input = createEditorInput(helper);
  helper.runtime.editorHooks = input.hooks;
  registerPlaybackRowTracking(helper);

  let disposed = false;
  let listenersBound = false;
  let sessionAccessInFlight = null;
  let sessionBindPromise = null;
  let onLoadedRevision = -1;
  let onLoadedInFlightRevision = -1;
  let lastNativeSession = '';
  let sessionFailure = '';
  let lastHref = window.location.href;
  let routeRefreshQueued = false;
  let hotkeysFrame = 0;
  let hotkeysObservedBody: HTMLElement | null = null;

  const isFeatureEnabled = featureKey => helper.isFeatureEnabled(featureKey);

  function isTranscriptionRoute() {
    return parseBabelRoute(window.location.href).isTranscriptionRoute;
  }

  function requestNativeSessionAccess() {
    if (disposed || sessionAccessInFlight || sessionFailure) return;
    const href = window.location.href;
    const revision = state.sessionLifecycleRevision;
    const isCurrent = () => !disposed && href === window.location.href && revision === state.sessionLifecycleRevision;
    const request = Promise.resolve().then(async () => {
      if (!isCurrent()) return;
      await helper.refreshEditorSnapshot?.('native-session-access');
      if (!isCurrent()) return;
      if (readNativeSessionState()) helper.runtime.scheduleRouteRefresh('native-session-ready');
      else if (hasTranscriptSurface() && !isAwaitingNativeCommit()) failSession('native-session-access',
        new Error(readSessionPublication()?.error || 'Native editor session subscription is unavailable.'));
    }).catch(error => {
      if (isCurrent()) failSession('native-session-access', error);
    }).finally(() => {
      if (sessionAccessInFlight === request) sessionAccessInFlight = null;
    });
    sessionAccessInFlight = request;
  }

  function readSessionPublication() {
    return parseNativeSessionPublication(document.documentElement.getAttribute(NATIVE_SESSION_ATTRIBUTE), window.location.href);
  }

  /** MAIN is subscribed and Babel has mounted the editor but not yet committed this task: its next commit publishes it. */
  function isAwaitingNativeCommit() {
    const publication = readSessionPublication();
    return publication?.status === 'unmounted' && !publication.error;
  }

  function hasTranscriptSurface() {
    // The native scroll surface also exists for empty and speaker-filtered tasks.
    return Boolean(document.querySelector('[data-transcript-scroll]'));
  }

  /** The native session state of a live, healthy transcription surface, or null. */
  function readLiveSession() {
    return !disposed && !sessionFailure && isTranscriptionRoute() && hasTranscriptSurface()
      ? readNativeSessionState()
      : null;
  }

  helper.runtime.isSessionInteractive = function isSessionInteractive() {
    return readLiveSession()?.readOnly === false;
  };

  function isCurrentSessionSurface(href, reviewActionId) {
    if (href !== window.location.href) return false;
    const status = readLiveSession();
    return status?.readOnly === false && status.reviewActionId === reviewActionId;
  }

  function stopHotkeys() {
    state.hotkeysObserver?.disconnect();
    state.hotkeysObserver = null;
    hotkeysObservedBody = null;
    if (hotkeysFrame) window.cancelAnimationFrame(hotkeysFrame);
    hotkeysFrame = 0;
  }

  function startHotkeysObserver() {
    if (state.hotkeysObserver && hotkeysObservedBody === document.body) return;
    stopHotkeys();
    if (!(document.body instanceof HTMLElement)) return;

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node instanceof HTMLElement &&
            (node.matches(HOTKEYS_DIALOG_SELECTOR) || node.querySelector(HOTKEYS_DIALOG_SELECTOR))) {
            if (isFeatureEnabled('hotkeysHelp') && !hotkeysFrame) {
              hotkeysFrame = window.requestAnimationFrame(() => {
                hotkeysFrame = 0;
                helper.enhanceHotkeysDialog();
              });
            }
            return;
          }
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    helper.perf?.count?.('observer.start', { name: 'hotkeys' });
    state.hotkeysObserver = observer;
    hotkeysObservedBody = document.body;
  }

  function syncHotkeysHelp() {
    if (isFeatureEnabled('hotkeysHelp')) {
      helper.enhanceHotkeysDialog?.();
      startHotkeysObserver();
    } else {
      stopHotkeys();
    }
  }

  function handleRouteEvent(reason) {
    if (disposed || lastHref === window.location.href) return;
    lastHref = window.location.href;
    sessionFailure = '';
    sessionAccessInFlight = null;
    lastNativeSession = '';
    clearSessionFeatures(reason);
    helper.runtime.scheduleRouteRefresh(reason);
    helper.analytics?.record('session:route-change', { reason, url: window.location.href });
  }

  const handleNavigation = () => handleRouteEvent('navigation');
  const listeners = [
    [window.navigation, 'currententrychange', handleNavigation, false],
    [window, NATIVE_ROUTE_EVENT, handleNavigation, true],
    // MAIN owns mount/root observation and publishes a generation even when
    // React replaces the root without changing this surface or the URL.
    [window, NATIVE_SESSION_EVENT, () => {
      if (!disposed) helper.runtime.scheduleRouteRefresh('native-session-change');
    }, true],
    [window, 'popstate', () => handleRouteEvent('popstate'), true],
    [window, 'hashchange', () => handleRouteEvent('hashchange'), true],
    [window, 'pageshow', () => {
      handleRouteEvent('pageshow');
      helper.runtime.scheduleRouteRefresh('pageshow');
    }, true],
    [window, 'keydown', input.handleKeyCapture, true],
    [window, 'keyup', input.handleGlobalKeyup, true],
    [window, 'blur', input.handleWindowBlur, true],
    [window, 'selectionchange', input.handleNativeSelectionChange, true],
    [window, 'pointerdown', input.handleNativePointerDown, true],
    [window, 'compositionstart', input.handleComposition, true],
    [window, 'compositionend', input.handleComposition, true],
    [document, 'keydown', input.handleKeydown, true],
    [document, 'keydown', input.handleKeyBubble, false],
    [document, 'beforeinput', input.handleNativeTextInput, true],
    [document, 'paste', input.handleNativeTextInput, true]
  ] as const;

  helper.runtime.disposeLifecycle = function disposeLifecycle(reason) {
    if (disposed) return;
    disposed = true;
    document.removeEventListener('DOMContentLoaded', helper.init, false);
    clearSessionFeatures(reason || 'lifecycle-dispose');
    if (listenersBound) {
      for (const [target, type, listener, capture] of listeners) target?.removeEventListener(type, listener, capture);
      listenersBound = false;
      state.rightShiftPressed = false;
    }
  };

  function hasSessionWork() {
    return Boolean(state.sessionActive || sessionBindPromise || onLoadedInFlightRevision !== -1);
  }

  function clearSessionFeatures(reason) {
    state.sessionLifecycleRevision += 1;
    state.nativeSessionAdmission = null;
    sessionBindPromise = null;
    onLoadedInFlightRevision = -1;
    stopHotkeys();
    void helper.runtime.deactivateFeature?.('session', reason);
    helper.unbindRowTracking();
    helper.disposeRowIndex?.();
    helper.resetCutState?.();
    helper.clearMagnifier?.();
    helper.unbindWaveformScaleUnlock?.();
    helper.unbindZoomPersistence?.();
    helper.setCurrentRow?.(null);

    if (state.sessionActive && helper.analytics) {
      helper.analytics.record('session:end', {
        url: window.location.href,
        summary: helper.analytics.getSummary()
      });
    }
    state.sessionActive = false;
  }

  function recordLifecycleError(stage, error) {
    helper.perf?.count?.('lifecycle.error', { stage, message: errorMessage(error) });
  }

  function failSession(stage, error) {
    if (disposed || sessionFailure) return;
    sessionFailure = errorMessage(error);
    recordLifecycleError(stage, error);
    clearSessionFeatures(stage);
    reportCompatibilityFailure('Helper', sessionFailure);
  }

  function runSessionOnLoaded(reason, bindHref, lifecycleRevision, reviewActionId) {
    const isCurrent = () => lifecycleRevision === state.sessionLifecycleRevision &&
      isCurrentSessionSurface(bindHref, reviewActionId);
    if (onLoadedRevision === lifecycleRevision || onLoadedInFlightRevision === lifecycleRevision || !isCurrent()) return;

    onLoadedInFlightRevision = lifecycleRevision;
    Promise.resolve()
      .then(() => isCurrent() ? helper.runtime.onLoaded(reason) : false)
      .then((activated) => {
        if (!isCurrent()) return;
        if (activated === false) {
          // The kernel is stopping or a newer session transition owns activation: not a failure.
          // Retire this admission; the next native session signal admits the task again.
          recordLifecycleError('on-loaded-superseded', new Error('Native session feature activation was superseded.'));
          clearSessionFeatures('on-loaded-superseded');
          return;
        }
        onLoadedRevision = lifecycleRevision;
      })
      .catch((error) => {
        if (lifecycleRevision === state.sessionLifecycleRevision) failSession('on-loaded-error', error);
      })
      .finally(() => {
        if (onLoadedInFlightRevision === lifecycleRevision) onLoadedInFlightRevision = -1;
      });
  }

  helper.runtime.reconcileSessionSettings = function reconcileSessionSettings() {
    if (!state.sessionActive || !helper.runtime.isSessionInteractive()) return;
    if (isFeatureEnabled('timelineSelection')) {
      helper.bindCutPreview?.();
    } else {
      helper.clearCutPreview?.();
      helper.unbindCutPreview?.();
    }
    if (isFeatureEnabled('disableNativeTimelineDoubleClick')) {
      helper.bindNativeTimelineDoubleClickBlocker?.();
    } else {
      helper.unbindNativeTimelineDoubleClickBlocker?.();
    }
    syncHotkeysHelp();
    if (isFeatureEnabled('waveformScaleUnlock')) {
      helper.bindWaveformScaleUnlock?.();
    } else {
      helper.unbindWaveformScaleUnlock?.();
    }
    if (isFeatureEnabled('timelineZoomDefaults')) {
      helper.bindZoomPersistence?.();
    } else {
      helper.unbindZoomPersistence?.();
    }
    if (!isFeatureEnabled('proportionalCursorRestore')) helper.stopGhostCursor?.();
  };

  /** Binds a fresh, inactive session; resolves false when a newer session transition superseded it. */
  async function bindSessionFeatures(reason, bindHref, lifecycleRevision, reviewActionId) {
    const ready = await helper.runtime.ensureSessionRuntime?.(reason);
    if (lifecycleRevision !== state.sessionLifecycleRevision || !isCurrentSessionSurface(bindHref, reviewActionId)) {
      return false;
    }
    if (ready === false) throw new Error('Native session runtime initialization was refused.');
    // This identity lease is published only after live task/permission validation.
    // Gold's DOM task marker can still describe the previous same-URL task.
    state.nativeSessionAdmission = { href: bindHref, reviewActionId, lifecycleRevision };

    helper.invalidateRowTimeCache?.();
    helper.bindRowTracking();
    if (isFeatureEnabled('timelineSelection')) helper.bindCutPreview?.();
    if (isFeatureEnabled('disableNativeTimelineDoubleClick')) helper.bindNativeTimelineDoubleClickBlocker?.();
    if (isFeatureEnabled('magnifier')) helper.bindMagnifier?.();
    syncHotkeysHelp();
    if (isFeatureEnabled('waveformScaleUnlock')) helper.bindWaveformScaleUnlock?.();
    if (isFeatureEnabled('timelineZoomDefaults')) {
      helper.bindZoomPersistence?.();
      helper.applySavedZoomDefault?.().catch((error) => recordLifecycleError('zoom-default', error));
    }

    state.sessionActive = true;
    helper.perf?.setPhase?.('session-ready', { reason });
    helper.analytics?.record('session:start', { url: window.location.href });
    return true;
  }

  helper.runtime.scheduleRouteRefresh = function scheduleRouteRefresh(reason) {
    if (disposed || routeRefreshQueued) return;
    routeRefreshQueued = true;
    queueMicrotask(() => {
      routeRefreshQueued = false;
      if (!disposed) helper.runtime.refreshRouteSession(reason || 'native-event');
    });
  };

  helper.runtime.refreshRouteSession = function refreshRouteSession(reason) {
    if (disposed) return false;
    const retire = (fallback) => {
      if (hasSessionWork()) clearSessionFeatures(reason || fallback);
      return false;
    };
    if (!isTranscriptionRoute()) return retire('route-exit');
    const publication = readSessionPublication();
    const status = hasTranscriptSurface() ? readNativeSessionState() : null;
    const key = status ? `${window.location.href}:${publication?.generation || 0}:${status.reviewActionId}:${status.readOnly}` : '';
    if (key && key !== lastNativeSession) {
      if (lastNativeSession) clearSessionFeatures('native-session-change');
      lastNativeSession = key;
      sessionFailure = '';
    }
    if (publication?.status === 'error') {
      failSession('native-session-hook', new Error(publication.error || 'Native editor commit subscription failed.'));
      return false;
    }
    if (sessionFailure) return false;
    if (!status) {
      retire('native-session-unavailable');
      // MAIN must be injected before the surface mounts; it owns the only mount observer.
      if (!publication || hasTranscriptSurface()) requestNativeSessionAccess();
      return false;
    }
    if (status.readOnly) return retire('native-read-only');
    if (state.sessionActive || sessionBindPromise) return true;

    const bindReason = reason || 'transcript-surface';
    const bindHref = window.location.href;
    const revision = state.sessionLifecycleRevision;
    const bindPromise = bindSessionFeatures(bindReason, bindHref, revision, status.reviewActionId).finally(() => {
      if (sessionBindPromise === bindPromise) sessionBindPromise = null;
    });
    sessionBindPromise = bindPromise;
    void bindPromise
      .then(bound => {
        if (bound) runSessionOnLoaded(bindReason, bindHref, revision, status.reviewActionId);
      })
      .catch(error => {
        if (!disposed && revision === state.sessionLifecycleRevision) failSession('session-bind-error', error);
      });
    return true;
  };

  helper.init = function init() {
    if (disposed || listenersBound) return;
    listenersBound = true;
    for (const [target, type, listener, capture] of listeners) target?.addEventListener(type, listener, capture);
    void helper.runtime.refreshRouteSession('init');
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', helper.init, { once: true });
  } else {
    helper.init();
  }
}
