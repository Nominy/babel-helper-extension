// @ts-nocheck
import { BABEL_EDITOR_CONTRACT_VERSION } from '../core/babel-editor-contract';
import { RECOVERED_EDITOR_BRIDGE_EVENTS, requestWindowBridge } from '../core/window-bridge';
import { readNativeSessionState } from '../site/editor-control';
import { createNativeFindReplaceClient } from './native-find-replace-client';
import { createNativeBaselineResetClient } from './native-baseline-reset-client';
import { createBridgeScriptLoader } from './bridge-script-loader';

export function registerRecoveredEditorSnapshotService(helper: any) {
  if (!helper || helper.__recoveredEditorSnapshotRegistered) {
    return;
  }

  helper.__recoveredEditorSnapshotRegistered = true;

  const BRIDGE_TIMEOUT_MS = 700;
  const SNAPSHOT_MAX_AGE_MS = 750;

  const bridgeLoader = createBridgeScriptLoader(
    'dist/content/recovered-editor-bridge.js',
    () => Boolean(window.__babelHelperRecoveredEditorBridge),
    'data-babel-helper-recovered-editor-bridge'
  );
  let bridgeRequestId = 0;
  let snapshotInFlight = null;

  async function callRecoveredEditorBridge(operation, payload, timeoutMs = BRIDGE_TIMEOUT_MS) {
    const revision = helper.state.sessionLifecycleRevision;
    const ready = await bridgeLoader.load();
    if (!ready) {
      return null;
    }
    if (operation === 'accept-all-warnings' &&
        (helper.state.sessionLifecycleRevision !== revision ||
          readNativeSessionState()?.reviewActionId !== payload?.reviewActionId ||
          !helper.runtime.isSessionInteractive() || !helper.isFeatureEnabled('rowActions'))) {
      return { ok: false, error: 'The native warning acknowledgement session changed', outcome: 'changed', acceptedCount: 0 };
    }

    const id = `recovered-editor-request-${++bridgeRequestId}`;
    const result = await requestWindowBridge(RECOVERED_EDITOR_BRIDGE_EVENTS, id, operation, payload || {}, timeoutMs, () => {
      bridgeLoader.reset();
      return null;
    });
    return result || null;
  }

  function isCurrentSnapshot(snapshot) {
    const session = readNativeSessionState();
    return snapshot?.contractVersion === BABEL_EDITOR_CONTRACT_VERSION &&
      snapshot.routeKey === `${window.location.pathname || ''}${window.location.search || ''}` &&
      Boolean(session && snapshot.reviewActionId === session.reviewActionId);
  }

  function isFreshSnapshot(snapshot) {
    return Boolean(
      isCurrentSnapshot(snapshot) &&
        Number.isFinite(Number(snapshot.capturedAt)) &&
        Date.now() - Number(snapshot.capturedAt) <= SNAPSHOT_MAX_AGE_MS
    );
  }

  helper.refreshEditorSnapshot = async function refreshEditorSnapshot(reason) {
    const revision = helper.state.sessionLifecycleRevision;
    // Only a refresh of the same session is shared: a retired one resolves null by design.
    if (snapshotInFlight?.revision === revision) {
      return snapshotInFlight.promise;
    }

    const request = { revision, promise: (async () => {
      const result = await callRecoveredEditorBridge('snapshot');
      const snapshot = result && result.ok && result.snapshot ? result.snapshot : null;
      if (isCurrentSnapshot(snapshot) && revision === helper.state.sessionLifecycleRevision) {
        helper.state.editorSnapshot = snapshot;
        helper.perf?.count?.('editor-snapshot.refresh', {
          rows: Array.isArray(snapshot.rows) ? snapshot.rows.length : 0,
          reason: reason || 'refresh'
        });
        return snapshot;
      }
      return null;
    })() };
    snapshotInFlight = request;

    try {
      return await request.promise;
    } finally {
      if (snapshotInFlight === request) snapshotInFlight = null;
    }
  };

  helper.getEditorSnapshot = function getEditorSnapshot() {
    const snapshot = helper.state.editorSnapshot || null;
    if (isFreshSnapshot(snapshot)) {
      return snapshot;
    }

    void helper.refreshEditorSnapshot('stale-read');
    return isCurrentSnapshot(snapshot) ? snapshot : null;
  };

  helper.readExtendedDiffState = async function readExtendedDiffState() {
    return callRecoveredEditorBridge('read-extended-diff-state');
  };

  helper.applyRecoveredEditorDiffState = async function applyRecoveredEditorDiffState(payload) {
    return callRecoveredEditorBridge('apply-extended-diff-state', payload || {});
  };

  helper.clearRecoveredEditorDiffState = async function clearRecoveredEditorDiffState() {
    return callRecoveredEditorBridge('clear-extended-diff-state');
  };

  helper.acceptAllNativeWarnings = async function acceptAllNativeWarnings(payload) {
    return callRecoveredEditorBridge('accept-all-warnings', payload, 31_000);
  };

  Object.assign(helper, createNativeFindReplaceClient(callRecoveredEditorBridge));
  Object.assign(helper, createNativeBaselineResetClient(callRecoveredEditorBridge));
}
