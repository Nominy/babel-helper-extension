// @ts-nocheck
import { findRowByTimeLabels, findRowByTimeRange } from '../site/row-time';
import { captureL0TaskGuard } from '../services/l0-timing-identity';
import { createBridgeScriptLoader } from '../services/bridge-script-loader';

export function registerTimestampEditService(helper: any) {
  if (!helper || helper.__timestampEditRegistered) {
    return;
  }

  helper.__timestampEditRegistered = true;

  const BRIDGE_REQUEST_EVENT = 'babel-helper-timestamp-request';
  const BRIDGE_RESPONSE_EVENT = 'babel-helper-timestamp-response';
  const bridgeLoader = createBridgeScriptLoader(
    'dist/content/timestamp-bridge.js',
    () => Boolean(window.__babelHelperTimestampBridge)
  );
  // Let MAIN return its 1600ms operation deadline and exact command receipt.
  const BRIDGE_TIMEOUT_MS = 2000;
  // A replacement spans MAIN's flush window, a synchronous command run that
  // scales with the transcript, and one 1600ms commit window. This deadline only
  // detects a vanished MAIN world; it must never pre-empt the command receipts.
  const REPLACE_BRIDGE_TIMEOUT_MS = 30000;

  let bridgeRequestId = 0;

  const nonEmptyString = (value) => (typeof value === 'string' && value ? value : '');
  const historyGuard = (settings) => ({
    expectedReviewActionId: settings.expectedReviewActionId,
    expectedHistoryRevision: settings.expectedHistoryRevision,
    expectedHistoryToken: settings.expectedHistoryToken
  });

  function findRowNearBoundary(side, targetSeconds, speakerKey) {
    let bestRow = null;
    let bestScore = Infinity;

    for (const row of helper.getTranscriptRows()) {
      if (!(row instanceof HTMLElement)) {
        continue;
      }

      if (nonEmptyString(speakerKey) && helper.getRowSpeakerKey(row) !== speakerKey) {
        continue;
      }

      const range = helper.getRowTimeRange(row);
      if (!range) {
        continue;
      }

      const boundarySeconds = side === 'left' ? range.startSeconds : range.endSeconds;
      let score = Math.abs(boundarySeconds - targetSeconds);

      if (range.startSeconds <= targetSeconds && range.endSeconds >= targetSeconds) {
        score -= 2;
      }

      if (side === 'right') {
        if (range.startSeconds >= targetSeconds + 0.01) {
          score += 1000;
        } else if (range.endSeconds < targetSeconds - 5) {
          score += 25;
        }
      } else if (range.endSeconds <= targetSeconds - 0.01) {
        score += 1000;
      } else if (range.startSeconds > targetSeconds + 5) {
        score += 25;
      }

      if (score < bestScore) {
        bestScore = score;
        bestRow = row;
      }
    }

    return bestRow;
  }

  async function callTimestampBridge(operation, payload, isCurrentTask, timeoutMs = BRIDGE_TIMEOUT_MS) {
    if (isCurrentTask && !isCurrentTask()) return { ok: false, reason: 'stale-task', commandInvoked: false };
    const ready = await bridgeLoader.load();
    if (isCurrentTask && !isCurrentTask()) return { ok: false, reason: 'stale-task', commandInvoked: false };
    if (!ready) return { ok: false, reason: 'bridge-unavailable', commandInvoked: false };
    const { promise, resolve } = Promise.withResolvers();
    const id = 'timestamp-request-' + ++bridgeRequestId;
    let settled = false;
    let tornDown = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      window.removeEventListener(BRIDGE_RESPONSE_EVENT, handleResponse, true);
      window.removeEventListener('babel-helper-bridge-teardown', handleTeardown, true);
      window.clearTimeout(timeoutId);
      resolve(result && typeof result.ok === 'boolean' ? result : { ok: false, reason: 'invalid-bridge-response' });
    };
    const handleResponse = event => {
      if (event.detail?.id === id) finish(event.detail.result);
    };
    // MAIN resolves cancelled verification with its exact native receipt.
    // Do not discard that response by settling early in the teardown event.
    const handleTeardown = () => { tornDown = true; };
    const timeoutId = window.setTimeout(() => finish({
      ok: false, reason: tornDown ? 'bridge-disposed' : 'bridge-response-timeout'
    }), timeoutMs);
    window.addEventListener(BRIDGE_RESPONSE_EVENT, handleResponse, true);
    window.addEventListener('babel-helper-bridge-teardown', handleTeardown, true);
    window.dispatchEvent(new CustomEvent(BRIDGE_REQUEST_EVENT, {
      detail: { id, operation, payload: payload || {} }
    }));
    return promise;
  }

  async function invokeTimestampMutation(operation, backend, buildPayload, timeoutMs) {
    const isCurrentTask = captureL0TaskGuard();
    if (!isCurrentTask()) return { ok: false, reason: 'stale-task', commandInvoked: false, backend, verification: null };
    const result = await callTimestampBridge(operation, buildPayload(), isCurrentTask, timeoutMs);
    return {
      ...result,
      ...(!isCurrentTask() ? { ok: false, reason: 'stale-task' } : {}),
      backend: nonEmptyString(result.backend) || backend,
      verification: result
    };
  }

  // MAIN resolves an annotation ID exactly and reads row identity only for an
  // absent task, ID, recording or range. A payload carrying all of them needs
  // no DOM row or time-label lookup.
  function isIdBound(settings) {
    return Boolean(nonEmptyString(settings.annotationId) && nonEmptyString(settings.expectedReviewActionId) &&
      nonEmptyString(settings.processedRecordingId)) &&
      Number.isFinite(settings.startSeconds) && Number.isFinite(settings.endSeconds);
  }

  // A captured selection or a fully ID-bound payload skips the DOM row lookup;
  // otherwise the row is found by identity, then time labels, then `findNearbyRow`.
  function resolveRowMutationPayload(settings, findNearbyRow = () => findRowByTimeRange(
    helper, Number(settings.startSeconds), Number(settings.endSeconds), { speakerKey: settings.speakerKey }
  )) {
    const row = settings.selectionTarget || isIdBound(settings) ? null :
      (typeof helper.findRowByIdentity === 'function' && settings.rowIdentity
        ? helper.findRowByIdentity(settings.rowIdentity)
        : null) ||
      findRowByTimeLabels(helper, settings.startText, settings.endText, {
        speakerKey: settings.speakerKey
      }) ||
      findNearbyRow();
    const rowIdentity = row ? helper.getRowIdentity(row) : settings.rowIdentity || null;
    return {
      ...historyGuard(settings),
      processedRecordingId: settings.processedRecordingId,
      selectionTarget: settings.selectionTarget,
      startText: settings.startText,
      endText: settings.endText,
      startSeconds: settings.startSeconds,
      endSeconds: settings.endSeconds,
      speakerKey: settings.speakerKey,
      annotationId: nonEmptyString(settings.annotationId) || nonEmptyString(rowIdentity?.annotationId),
      rowIdentity
    };
  }

  helper.snapshotTranscriptWithNativeBridge =
    async function snapshotTranscriptWithNativeBridge() {
      return callTimestampBridge('flush-transcript', {});
    };
  helper.undoTranscriptWithNativeBridge = async function undoTranscriptWithNativeBridge(options) {
    return callTimestampBridge('undo-transcript', options, captureL0TaskGuard());
  };
  helper.setSegmentBoundaryTime = async function setSegmentBoundaryTime(options) {
    const settings = options || {};
    const side = settings.side === 'left' ? 'left' : 'right';
    const targetSeconds = Number(settings.targetSeconds);
    const backend = 'page-react-row-time-change';
    if (!Number.isFinite(targetSeconds)) {
      return { ok: false, backend, reason: 'invalid-target' };
    }

    return invokeTimestampMutation('set-boundary-time', backend, () => {
      const payload = {
        ...resolveRowMutationPayload(settings, () => findRowNearBoundary(side, targetSeconds, settings.speakerKey)),
        side,
        targetSeconds
      };
      // MAIN treats any present selectionTarget, even null, as a captured selection.
      if (!settings.selectionTarget) delete payload.selectionTarget;
      return payload;
    });
  };

  helper.splitSegmentAtTime = async function splitSegmentAtTime(options) {
    const settings = options || {};
    const splitSeconds = Number(settings.splitSeconds);
    const backend = 'page-react-split-annotation';
    if (!Number.isFinite(splitSeconds)) {
      return { ok: false, backend, reason: 'invalid-split' };
    }

    return invokeTimestampMutation('split-segment-at-time', backend, () => {
      const payload = { ...resolveRowMutationPayload(settings), splitSeconds };
      if (settings.sourceText !== undefined) payload.sourceText = settings.sourceText;
      if (settings.texts !== undefined) payload.texts = settings.texts;
      return payload;
    });
  };

  helper.mergeSegmentWithNativeAction = async function mergeSegmentWithNativeAction(options) {
    const settings = options || {};
    const direction = settings.direction === 'below' ? 'below' : 'above';
    return invokeTimestampMutation('merge-segment', 'page-react-row-action', () => ({
      ...resolveRowMutationPayload(settings),
      direction
    }));
  };

  helper.createSegmentWithNativeAction = async function createSegmentWithNativeAction(options) {
    const settings = options || {};
    const startSeconds = Number(settings.startSeconds);
    const endSeconds = Number(settings.endSeconds);
    const backend = 'page-react-create-annotation';
    if (!nonEmptyString(settings.processedRecordingId) || !Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) ||
        endSeconds <= startSeconds) {
      return { ok: false, backend, reason: 'invalid-segment' };
    }

    return invokeTimestampMutation('create-segment', backend, () => ({
      ...historyGuard(settings),
      annotationId: nonEmptyString(settings.annotationId),
      processedRecordingId: settings.processedRecordingId,
      speakerKey: settings.speakerKey,
      text: typeof settings.text === 'string' ? settings.text : '',
      startSeconds,
      endSeconds
    }));
  };

  helper.deleteSegmentWithNativeAction = async function deleteSegmentWithNativeAction(options) {
    return invokeTimestampMutation('delete-segment', 'page-react-row-action', () =>
      resolveRowMutationPayload(options || {})
    );
  };

  helper.replaceTranscriptWithNativeBridge = async function replaceTranscriptWithNativeBridge(options) {
    const settings = options || {};
    return invokeTimestampMutation('replace-transcript', 'page-react-replace-transcript', () => ({
      ...historyGuard(settings),
      deleteAnnotationIds: settings.deleteAnnotationIds,
      creates: settings.creates
    }), REPLACE_BRIDGE_TIMEOUT_MS);
  };
}
