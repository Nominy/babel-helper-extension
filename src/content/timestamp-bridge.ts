// @ts-nocheck
import { findBabelEditorFiber, readBabelTranscriptBindings, subscribeBabelEditorCommits, flushBabelClassicInputs, nativeText } from '@nominy/babel-babel-runtime';
import { formatTimeLabel, parseTimeValue } from '../hooks/parsing';
import { invokeNativeSameLaneMerge, readSameLaneMerge } from './native-merge-policy';
import { BRIDGE_TEARDOWN_EVENT, TIMESTAMP_BRIDGE_EVENTS, respondWindowBridge } from '../core/window-bridge';

export function initTimestampBridge() {
  const SERVICE_ID = 'page.timestamp';
  window.__babelHelperTimestampBridge?.dispose();
  let disposed = false;
  const routeKey = () => `${location.pathname}${location.search}`;
  const sameRoot = (a, b) => a && b && (a === b || a.alternate === b || b.alternate === a);
  const isTurn = annotation => annotation.type === 'transcription';
  const turns = binding => binding.annotations.filter(isTurn)
    .sort((a, b) => (a.startTimeInSeconds ?? 0) - (b.startTimeInSeconds ?? 0));
  // Flush and command verification are order-insensitive; only snapshots,
  // lane adjacency and time-label resolution need start-time order.
  const unorderedTurns = binding => binding.annotations.filter(isTurn);
  const countTurns = binding => {
    let count = 0;
    for (const annotation of binding.annotations) if (isTurn(annotation)) count++;
    return count;
  };
  // Array.find semantics: a duplicated ID resolves to its first annotation.
  const firstById = annotations => {
    const byId = new Map();
    for (const annotation of annotations) if (!byId.has(annotation.id)) byId.set(annotation.id, annotation);
    return byId;
  };
  // The rows a command changed or removed, exactly as they were right before it (skill quests
  // verify undo against these). Commands run only without pending text: `content` is the text.
  const rowsBeforeCommand = (command, ids) => {
    const byId = firstById(command.annotationsBefore);
    return ids.flatMap(id => {
      const annotation = byId.get(id);
      return annotation ? [{ id, text: nativeText(annotation.content), start: annotation.startTimeInSeconds,
        end: annotation.endTimeInSeconds }] : [];
    });
  };
  const failure = (backend, reason) => ({ ok: false, backend, reason });
  const isLocked = binding => binding.transcript?.lockSegments || binding.panel?.lockSegments;
  const isReadOnly = binding => binding.readOnly || binding.panel?.readOnly || binding.transcript?.readOnly;
  const hasPendingText = binding => Object.keys(binding.pendingTextById || {}).length > 0;
  const historyEpoch = crypto.randomUUID();
  const commandIds = new WeakMap();
  let nextCommandId = 0;
  const pendingVerifications = new Set();

  function historyToken(binding, depth = binding?.history?.undoStack.length) {
    const history = binding?.history;
    if (!history || !Number.isInteger(depth) || depth < 0 || depth > history.undoStack.length) return null;
    const command = depth ? history.undoStack[depth - 1] : history.undo;
    if (!command || (typeof command !== 'object' && typeof command !== 'function')) return null;
    let id = commandIds.get(command);
    if (!id) { id = ++nextCommandId; commandIds.set(command, id); }
    return `${historyEpoch}:${binding.reviewActionId}:${depth}:${id}`;
  }

  function matchesExpectedHistory(binding, payload) {
    return Number.isInteger(payload?.expectedHistoryRevision) && payload.expectedHistoryRevision >= 0 &&
      payload.expectedHistoryRevision === binding?.history?.undoStack.length &&
      typeof payload.expectedHistoryToken === 'string' &&
      payload.expectedHistoryToken === historyToken(binding);
  }

  function validateSelection(context, binding) {
    const target = context.payload?.selectionTarget;
    if (target === undefined) return null;
    let result;
    try {
      result = window.BabelMods?.unsafe?.services?.invoke('page.magnifier', 'validateSelectionTarget', target);
    } catch {
      return failure(context.backend, 'selection-target-unavailable');
    }
    if (!result?.ok) return failure(context.backend, result?.reason || 'selection-target-unavailable');
    if (result.processedRecordingId !== target.processedRecordingId ||
        result.reviewActionId !== binding.reviewActionId ||
        context.payload.processedRecordingId !== target.processedRecordingId) {
      return failure(context.backend, 'stale-selection-source');
    }
    const source = context.selectionTurn;
    if (source) {
      const currentTurn = binding.annotations.find(turn => turn.id === source.id);
      if (!currentTurn || currentTurn.processedRecordingId !== target.processedRecordingId ||
          currentTurn.startTimeInSeconds !== source.startTimeInSeconds ||
          currentTurn.endTimeInSeconds !== source.endTimeInSeconds ||
          (context.payload.startSeconds !== undefined && currentTurn.startTimeInSeconds !== context.payload.startSeconds) ||
          (context.payload.endSeconds !== undefined && currentTurn.endTimeInSeconds !== context.payload.endSeconds)) {
        return failure(context.backend, 'stale-transcript');
      }
    }
    return null;
  }

  function admitNativeCommand(context) {
    const binding = current(context);
    if (!binding) return { error: failure(context.backend, 'stale-task') };
    const selectionError = validateSelection(context, binding);
    if (selectionError) return { error: selectionError };
    if (context.requiresUnlocked && isLocked(binding)) {
      return { error: failure(context.backend, 'segments-locked') };
    }
    if (context.sources?.length) {
      const byId = firstById(binding.annotations);
      for (const source of context.sources) {
        const turn = byId.get(source.id);
        if (!turn || turn.type !== source.type || turn.processedRecordingId !== source.processedRecordingId ||
            turn.startTimeInSeconds !== source.startTimeInSeconds || turn.endTimeInSeconds !== source.endTimeInSeconds ||
            nativeText(turn.content) !== source.text ||
            (binding.pendingTextById?.[source.id] !== undefined && nativeText(binding.pendingTextById[source.id]) !== source.text)) {
          return { error: failure(context.backend, 'stale-transcript') };
        }
      }
    }
    if (context.merge) {
      const pair = readSameLaneMerge(binding, context.merge.id, context.merge.direction);
      if (pair.reason) return { error: failure(context.backend, pair.reason) };
      if (pair.neighbor.id !== context.merge.neighborId) return { error: failure(context.backend, 'stale-transcript') };
    }
    if (context.createTrackId !== undefined && !binding.tracks.some(track => track.id === context.createTrackId)) {
      return { error: failure(context.backend, 'stale-transcript') };
    }
    if (context.createAnnotationId !== undefined && binding.annotations.some(turn => turn.id === context.createAnnotationId)) {
      return { error: failure(context.backend, 'duplicate-annotation') };
    }
    // Commit verification rejects any local-only draft, so a command issued
    // beside an unrelated row's draft could only mutate and then fail.
    if ((context.guarded && !matchesExpectedHistory(binding, context.payload)) || hasPendingText(binding)) {
      return { error: failure(context.backend, 'history-conflict') };
    }
    return { binding };
  }

  function invokeNativeCommand(context, invoke) {
    const admitted = admitNativeCommand(context);
    if (admitted.error) return admitted;
    const { binding } = admitted;
    const previousHistoryToken = historyToken(binding);
    if (!previousHistoryToken) return { error: failure(context.backend, 'history-unavailable') };
    const receipt = { previousHistoryRevision: binding.history.undoStack.length, previousHistoryToken,
      historyRevision: null, historyToken: null };
    context.execution.receipt = receipt;
    let value;
    try {
      value = invoke(binding);
    } finally {
      // Native Zustand history updates synchronously. Capture this command's
      // identity now, never a possibly unrelated head after awaiting React.
      const after = current(context);
      receipt.historyRevision = after?.history?.undoStack.length ?? null;
      receipt.historyToken = historyToken(after);
    }
    if (!receipt.historyToken) return { error: failure(context.backend, 'history-unavailable') };
    return { value, receipt, annotationsBefore: binding.annotations };
  }

  function snapshotRow(annotation, index, binding) {
    const trackLabel = binding.tracks.find(track => track.id === annotation.processedRecordingId)?.label || '';
    return { index, annotationId: annotation.id, processedRecordingId: annotation.processedRecordingId,
      trackLabel, speakerKey: annotation.processedRecordingId || trackLabel, lane: trackLabel,
      startText: formatTimeLabel(annotation.startTimeInSeconds), endText: formatTimeLabel(annotation.endTimeInSeconds),
      startSeconds: annotation.startTimeInSeconds, endSeconds: annotation.endTimeInSeconds,
      text: nativeText(binding.pendingTextById?.[annotation.id] ?? annotation.content) };
  }

  function snapshotTranscript() {
    const binding = readBabelTranscriptBindings();
    const backend = 'page-react-transcript-snapshot';
    if (!binding) return failure(backend, 'binding-not-found');
    return { ok: true, backend, reviewActionId: binding.reviewActionId, readOnly: binding.readOnly,
      historyRevision: binding.history?.undoStack.length ?? null,
      historyToken: historyToken(binding),
      rows: turns(binding).map((turn, index) => snapshotRow(turn, index, binding)),
      lanes: binding.tracks.map(track => ({ processedRecordingId: track.id, speakerKey: track.id,
        trackLabel: track.label, lane: track.label })) };
  }

  function begin(payload, backend, execution) {
    const binding = readBabelTranscriptBindings(), root = findBabelEditorFiber();
    if (!root || !binding || disposed) return { error: failure(backend, 'binding-not-found') };
    if (isReadOnly(binding)) return { error: failure(backend, 'read-only') };
    const taskId = payload?.expectedReviewActionId || payload?.reviewActionId || payload?.rowIdentity?.reviewActionId;
    if ((taskId && taskId !== binding.reviewActionId) || (payload?.routeKey && payload.routeKey !== routeKey())) {
      return { error: failure(backend, 'stale-task') };
    }
    const guarded = payload?.expectedHistoryRevision !== undefined || payload?.expectedHistoryToken !== undefined;
    if (guarded && (!matchesExpectedHistory(binding, payload) || hasPendingText(binding))) {
      return { error: failure(backend, 'history-conflict') };
    }
    const context = { binding, root, href: location.href, taskId: binding.reviewActionId, route: routeKey(), backend, guarded, payload, execution,
      deadline: Date.now() + 1600 };
    const selectionError = validateSelection(context, binding);
    return selectionError ? { error: selectionError } : context;
  }

  function current(context) {
    const binding = readBabelTranscriptBindings(), root = findBabelEditorFiber();
    return !disposed && sameRoot(root, context.root) && location.href === context.href &&
      routeKey() === context.route && binding?.reviewActionId === context.taskId &&
      !isReadOnly(binding) ? binding : null;
  }

  function settle(context, predicate, command = null) {
    const inspect = () => {
      const binding = current(context);
      if (!binding) return { error: failure(context.backend, 'stale-task') };
      if (command && (historyToken(binding) !== command.receipt.historyToken ||
          hasPendingText(binding))) {
        return { error: failure(context.backend, 'history-conflict') };
      }
      const value = (!command || binding.annotations !== command.annotationsBefore) && predicate(binding);
      return value ? { binding, value } : null;
    };
    const immediate = inspect();
    if (immediate) return Promise.resolve(immediate);
    const { promise, resolve } = Promise.withResolvers();
    let finished = false;
    let unsubscribe = null;
    let deadline = null;
    const finish = result => {
      if (finished) return;
      finished = true;
      window.clearTimeout(deadline);
      unsubscribe?.();
      pendingVerifications.delete(cancel);
      resolve(result);
    };
    const cancel = () => finish({ error: failure(context.backend, 'bridge-disposed') });
    const verify = () => {
      try {
        const result = inspect();
        if (result) finish(result);
      } catch (error) {
        finish({ error: { ...failure(context.backend, 'native-commit-verification-failed'), message: String(error) } });
      }
    };
    pendingVerifications.add(cancel);
    deadline = window.setTimeout(() => finish({ error: failure(context.backend, 'verify-timeout') }),
      Math.max(0, context.deadline - Date.now()));
    try {
      unsubscribe = subscribeBabelEditorCommits(verify);
    } catch (error) {
      finish({ error: { ...failure(context.backend, 'native-commit-subscription-failed'), message: String(error) } });
      return promise;
    }
    // Close the read/subscribe window once; subsequent verification belongs
    // exclusively to actual native commits, never interval polling.
    verify();
    return promise;
  }

  function resolveTurn(binding, payload, boundary = null) {
    if (payload?.selectionTarget !== undefined) {
      const target = payload.selectionTarget;
      const id = payload.annotationId;
      return typeof id === 'string' && id && target?.processedRecordingId === payload.processedRecordingId
        ? turns(binding).find(turn => turn.id === id && turn.processedRecordingId === target.processedRecordingId) || null
        : null;
    }
    const id = payload?.annotationId || payload?.rowIdentity?.annotationId;
    if (id) return turns(binding).find(turn => turn.id === id) || null;
    const lane = payload?.processedRecordingId || payload?.speakerKey;
    const candidates = turns(binding).filter(turn => !lane || turn.processedRecordingId === lane ||
      binding.tracks.find(track => track.id === turn.processedRecordingId)?.label === lane);
    const start = payload?.startSeconds == null ? parseTimeValue(payload?.startText || '') : Number(payload.startSeconds);
    const end = payload?.endSeconds == null ? parseTimeValue(payload?.endText || '') : Number(payload.endSeconds);
    if (!boundary && (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)) return null;
    let best = null;
    let score = Infinity;
    for (const turn of candidates) {
      const left = turn.startTimeInSeconds, right = turn.endTimeInSeconds;
      if (!Number.isFinite(left) || !Number.isFinite(right)) continue;
      const next = boundary ? Math.abs((boundary.side === 'left' ? left : right) - boundary.time)
        : Math.abs(left - start) + Math.abs(right - end) - 100 * Math.max(0, Math.min(end, right) - Math.max(start, left));
      if (next < score) { best = turn; score = next; }
    }
    return best;
  }

  async function flushEdits(context, annotations) {
    const expected = annotations.map(turn => ({
      id: turn.id, type: turn.type, processedRecordingId: turn.processedRecordingId,
      startTimeInSeconds: turn.startTimeInSeconds, endTimeInSeconds: turn.endTimeInSeconds,
      committedText: nativeText(turn.content), text: nativeText(context.binding.pendingTextById?.[turn.id] ?? turn.content)
    }));
    context.sources = expected;
    if (!current(context)) return failure(context.backend, 'stale-task');
    if (!flushBabelClassicInputs()) return failure(context.backend, 'native-input-pending');
    let changed = false;
    const result = await settle(context, latest => {
      const byId = new Map(latest.annotations.map(turn => [turn.id, turn]));
      let committed = true;
      for (const turn of expected) {
        const annotation = byId.get(turn.id);
        const pending = latest.pendingTextById?.[turn.id];
        if (!annotation || annotation.type !== turn.type || annotation.processedRecordingId !== turn.processedRecordingId ||
            annotation.startTimeInSeconds !== turn.startTimeInSeconds || annotation.endTimeInSeconds !== turn.endTimeInSeconds ||
            (pending !== undefined && nativeText(pending) !== turn.text) ||
            (nativeText(annotation.content) !== turn.committedText && nativeText(annotation.content) !== turn.text)) {
          changed = true;
          return true;
        }
        if (nativeText(annotation.content) !== turn.text) committed = false;
      }
      return committed;
    });
    return changed ? failure(context.backend, 'stale-transcript') : result.error || null;
  }

  async function flushTranscript(payload, execution) {
    const binding = readBabelTranscriptBindings();
    if (binding?.readOnly) return snapshotTranscript();
    const context = begin(payload, 'page-react-transcript-snapshot', execution);
    if (context.error) return context.error;
    const error = await flushEdits(context, unorderedTurns(context.binding));
    return error || snapshotTranscript();
  }

  async function createSegment(payload, execution) {
    const backend = 'page-react-create-annotation';
    const context = begin(payload, backend, execution);
    if (context.error) return context.error;
    context.requiresUnlocked = true;
    if (isLocked(context.binding)) return failure(backend, 'segments-locked');
    const start = Number(payload?.startSeconds), end = Number(payload?.endSeconds);
    const trackId = payload?.processedRecordingId;
    if (!context.binding.tracks.some(track => track.id === trackId) || !Number.isFinite(start) ||
        !Number.isFinite(end) || start < 0 || end <= start) return failure(backend, 'invalid-segment');
    const annotationId = payload?.annotationId || crypto.randomUUID();
    if (context.binding.annotations.some(turn => turn.id === annotationId)) return failure(backend, 'duplicate-annotation');
    context.createTrackId = trackId;
    context.createAnnotationId = annotationId;
    if (typeof context.binding.panel.onCreateAnnotation !== 'function') return failure(backend, 'binding-not-found');
    // A fresh Classic draft is a separate native history command. Commit it
    // before creation so verification cannot mistake it for a competing edit
    // after the new segment has already been inserted.
    const flushed = await flushEdits(context, unorderedTurns(context.binding));
    if (flushed) return flushed;
    const rowCountBefore = countTurns(context.binding);
    const command = invokeNativeCommand(context, latest => latest.panel.onCreateAnnotation({
      id: annotationId, type: 'transcription', content: payload?.text || '',
      processedRecordingId: trackId, startTimeInSeconds: start, endTimeInSeconds: end, intensity: null }));
    if (command.error) return command.error;
    const result = await settle(context, latest => latest.annotations.find(turn => turn.id === annotationId), command);
    if (result.error) return result.error;
    return { ok: true, backend, ...snapshotRow(result.value, 0, result.binding), rowCountBefore,
      rowCountAfter: countTurns(result.binding) };
  }

  async function deleteSegment(payload, execution) {
    const backend = 'page-react-row-action';
    const context = begin(payload, backend, execution);
    if (context.error) return context.error;
    const turn = resolveTurn(context.binding, payload);
    if (!turn) return failure(backend, 'row-not-found');
    context.selectionTurn = turn;
    context.requiresUnlocked = true;
    if (isLocked(context.binding)) return failure(backend, 'segments-locked');
    const flushed = await flushEdits(context, [turn]);
    if (flushed) return flushed;
    const binding = current(context);
    if (!binding) return failure(backend, 'stale-task');
    if (typeof binding.panel.onDeleteAnnotation !== 'function') return failure(backend, 'binding-not-found');
    const rowCountBefore = countTurns(binding);
    const command = invokeNativeCommand(context, latest => latest.panel.onDeleteAnnotation(turn.id));
    if (command.error) return command.error;
    const result = await settle(context, latest => !latest.annotations.some(item => item.id === turn.id), command);
    if (result.error) return result.error;
    return { ok: true, backend, annotationId: turn.id, rowCountBefore, rowCountAfter: countTurns(result.binding),
      rowsBefore: rowsBeforeCommand(command, [turn.id]) };
  }

  // Gold L0 replacement: one guarded flush, every native delete then create in
  // one synchronous run, and one commit verification. Each native command is a
  // separate functional-update history entry; delete resolves its target from
  // rendered annotations, which keep every untouched original until React
  // commits. Nothing interleaves a synchronous run, so the per-command receipts
  // prove exact ownership of every history entry for a later rollback.
  async function replaceTranscript(payload, execution) {
    const backend = 'page-react-replace-transcript';
    const deleteIds = payload?.deleteAnnotationIds, creates = payload?.creates;
    if (!Array.isArray(deleteIds) || !Array.isArray(creates) || deleteIds.length + creates.length === 0 ||
        deleteIds.some(id => typeof id !== 'string' || !id) || new Set(deleteIds).size !== deleteIds.length) {
      return failure(backend, 'invalid-replacement');
    }
    const context = begin(payload, backend, execution);
    if (context.error) return context.error;
    // Rollback depends on an exact starting history identity.
    if (!context.guarded) return failure(backend, 'invalid-replacement');
    context.requiresUnlocked = true;
    const { binding } = context;
    if (isLocked(binding)) return failure(backend, 'segments-locked');
    if (typeof binding.panel.onDeleteAnnotation !== 'function' || typeof binding.panel.onCreateAnnotation !== 'function') {
      return failure(backend, 'binding-not-found');
    }
    const byId = new Map(), duplicated = new Set();
    for (const annotation of binding.annotations) {
      if (byId.has(annotation.id)) duplicated.add(annotation.id);
      else byId.set(annotation.id, annotation);
    }
    for (const id of deleteIds) {
      if (!byId.has(id) || !isTurn(byId.get(id))) return failure(backend, 'row-not-found');
      if (duplicated.has(id)) return failure(backend, 'duplicate-annotation');
    }
    const trackIds = new Set(binding.tracks.map(track => track.id));
    const planned = [];
    for (const create of creates) {
      const start = Number(create?.startSeconds), end = Number(create?.endSeconds);
      if (!trackIds.has(create?.processedRecordingId) || !Number.isFinite(start) || !Number.isFinite(end) ||
          start < 0 || end <= start || typeof create.text !== 'string') return failure(backend, 'invalid-segment');
      const annotation = { id: crypto.randomUUID(), type: 'transcription', content: create.text,
        processedRecordingId: create.processedRecordingId, startTimeInSeconds: start, endTimeInSeconds: end, intensity: null };
      if (byId.has(annotation.id)) return failure(backend, 'duplicate-annotation');
      byId.set(annotation.id, annotation);
      planned.push(annotation);
    }
    const flushed = await flushEdits(context, unorderedTurns(binding));
    if (flushed) return flushed;
    const admitted = admitNativeCommand(context);
    if (admitted.error) return admitted.error;
    let latest = admitted.binding;
    const latestTrackIds = new Set(latest.tracks.map(track => track.id));
    if (planned.some(annotation => !latestTrackIds.has(annotation.processedRecordingId))) {
      return failure(backend, 'stale-transcript');
    }
    const previousHistoryToken = historyToken(latest);
    if (!previousHistoryToken) return failure(backend, 'history-unavailable');
    const rowCountBefore = countTurns(latest);
    const receipt = { previousHistoryRevision: latest.history.undoStack.length, previousHistoryToken,
      historyRevision: null, historyToken: null };
    const commands = [];
    execution.receipt = receipt;
    execution.commands = commands;
    const steps = [
      ...deleteIds.map(id => ({ kind: 'delete', annotationId: id, run: target => target.panel.onDeleteAnnotation(id) })),
      ...planned.map(annotation => ({ kind: 'create', annotationId: annotation.id,
        run: target => target.panel.onCreateAnnotation(annotation) }))
    ];
    for (const step of steps) {
      const command = { kind: step.kind, annotationId: step.annotationId,
        previousHistoryRevision: latest.history.undoStack.length, previousHistoryToken: historyToken(latest),
        historyRevision: null, historyToken: null };
      commands.push(command);
      let after = null;
      try {
        step.run(latest);
      } catch (error) {
        return { ...failure(backend, 'apply-threw'), message: String(error) };
      } finally {
        // Zustand history is synchronous: this head is exactly this command.
        after = current(context);
        command.historyRevision = receipt.historyRevision = after?.history?.undoStack.length ?? null;
        command.historyToken = receipt.historyToken = historyToken(after);
      }
      if (!command.historyToken) return failure(backend, 'history-unavailable');
      if (command.historyRevision !== command.previousHistoryRevision + 1 ||
          command.historyToken === command.previousHistoryToken) {
        return failure(backend, 'native-command-rejected');
      }
      latest = after;
    }
    // One commit window for the whole run, opened once its commands are issued.
    context.deadline = Date.now() + 1600;
    const result = await settle(context, verified => {
      const byId = firstById(verified.annotations);
      return deleteIds.every(id => !byId.has(id)) && planned.every(annotation => {
        const actual = byId.get(annotation.id);
        return actual && actual.type === annotation.type && actual.processedRecordingId === annotation.processedRecordingId &&
          actual.startTimeInSeconds === annotation.startTimeInSeconds && actual.endTimeInSeconds === annotation.endTimeInSeconds &&
          nativeText(actual.content) === annotation.content;
      });
    }, { receipt, annotationsBefore: admitted.binding.annotations });
    if (result.error) return result.error;
    return { ok: true, backend, rowCountBefore, rowCountAfter: countTurns(result.binding) };
  }

  async function mergeSegment(payload, execution) {
    const backend = 'page-react-row-action';
    const context = begin(payload, backend, execution);
    if (context.error) return context.error;
    const direction = payload?.direction === 'below' ? 'below' : 'above';
    const turn = resolveTurn(context.binding, payload);
    if (!turn) return failure(backend, 'row-not-found');
    context.requiresUnlocked = true;
    if (isLocked(context.binding)) return failure(backend, 'segments-locked');
    const lane = turns(context.binding).filter(item => item.processedRecordingId === turn.processedRecordingId);
    const adjacent = lane[lane.findIndex(item => item.id === turn.id) + (direction === 'below' ? 1 : -1)];
    if (!adjacent) return failure(backend, 'merge-disabled');
    context.merge = { id: turn.id, direction, neighborId: adjacent.id };
    const flushed = await flushEdits(context, [turn, adjacent]);
    if (flushed) return flushed;
    const binding = current(context);
    if (!binding) return failure(backend, 'stale-task');
    if (!binding.annotations.some(item => item.id === adjacent.id) || !binding.annotations.some(item => item.id === turn.id)) {
      return failure(backend, 'row-not-found');
    }
    if (typeof binding.panel.onMergeAnnotations !== 'function') return failure(backend, 'binding-not-found');
    const rowCountBefore = countTurns(binding);
    const command = invokeNativeCommand(context, latest => invokeNativeSameLaneMerge(latest, turn.id, direction));
    if (command.error) return command.error;
    const result = await settle(context, latest => !latest.annotations.some(item => item.id === adjacent.id), command);
    if (result.error) return result.error;
    return { ok: true, backend, annotationId: turn.id, direction, rowCountBefore, rowCountAfter: countTurns(result.binding),
      rowsBefore: rowsBeforeCommand(command, [turn.id, adjacent.id]) };
  }

  async function setBoundaryTime(payload, execution) {
    const backend = 'page-react-row-time-change';
    const target = Number(payload?.targetSeconds), side = payload?.side === 'left' ? 'left' : 'right';
    if (!Number.isFinite(target) || target < 0) return failure(backend, 'invalid-target');
    const context = begin(payload, backend, execution);
    if (context.error) return context.error;
    const turn = resolveTurn(context.binding, payload, { side, time: target });
    if (!turn) return failure(backend, 'row-not-found');
    context.selectionTurn = turn;
    const range = { start: side === 'left' ? target : turn.startTimeInSeconds,
      end: side === 'right' ? target : turn.endTimeInSeconds };
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.end <= range.start) return failure(backend, 'next-range-invalid');
    const flushed = await flushEdits(context, [turn]);
    if (flushed) return flushed;
    const binding = current(context);
    if (!binding) return failure(backend, 'stale-task');
    if (typeof binding.panel.onChangeAnnotationTime !== 'function') return failure(backend, 'binding-not-found');
    const command = invokeNativeCommand(context, latest => latest.panel.onChangeAnnotationTime(turn.id, range));
    if (command.error) return command.error;
    const result = await settle(context, latest => {
      const updated = latest.annotations.find(item => item.id === turn.id);
      return updated && Math.abs((side === 'left' ? updated.startTimeInSeconds : updated.endTimeInSeconds) - target) < 0.001 && updated;
    }, command);
    if (result.error) return result.error;
    return { ok: true, backend, ...snapshotRow(result.value, 0, result.binding), side, targetSeconds: target,
      rowsBefore: rowsBeforeCommand(command, [turn.id]) };
  }

  async function splitSegmentAtTime(payload, execution) {
    const backend = 'page-react-split-annotation';
    const time = Number(payload?.splitSeconds);
    const texts = payload?.texts;
    if ((payload?.sourceText !== undefined && typeof payload.sourceText !== 'string') ||
        (texts !== undefined && (!Array.isArray(texts) || texts.length !== 2 ||
          typeof texts[0] !== 'string' || typeof texts[1] !== 'string' || typeof payload?.sourceText !== 'string'))) {
      return failure(backend, 'invalid-split');
    }
    if (!Number.isFinite(time)) return failure(backend, 'invalid-split');
    const context = begin(payload, backend, execution);
    if (context.error) return context.error;
    const turn = resolveTurn(context.binding, payload);
    if (!turn) return failure(backend, 'row-not-found');
    context.requiresUnlocked = true;
    context.selectionTurn = turn;
    const expectedTrack = payload?.processedRecordingId || payload?.rowIdentity?.processedRecordingId;
    const expectedStart = payload?.startSeconds ?? payload?.rowIdentity?.startSeconds;
    const expectedEnd = payload?.endSeconds ?? payload?.rowIdentity?.endSeconds;
    if ((expectedTrack && turn.processedRecordingId !== expectedTrack) ||
        (expectedStart !== undefined && turn.startTimeInSeconds !== expectedStart) ||
        (expectedEnd !== undefined && turn.endTimeInSeconds !== expectedEnd)) {
      return failure(backend, 'stale-transcript');
    }
    if (isLocked(context.binding)) return failure(backend, 'segments-locked');
    if (!Number.isFinite(turn.startTimeInSeconds) || !Number.isFinite(turn.endTimeInSeconds) ||
        time <= turn.startTimeInSeconds + 0.1 || time >= turn.endTimeInSeconds - 0.1) {
      return failure(backend, 'split-out-of-range');
    }
    if (payload.sourceText !== undefined && nativeText(context.binding.pendingTextById?.[turn.id] ?? turn.content) !== payload.sourceText) {
      return failure(backend, 'stale-transcript');
    }
    const flushed = await flushEdits(context, [turn]);
    if (flushed) return flushed;
    const binding = current(context);
    if (!binding) return failure(backend, 'stale-task');
    if (binding.transcript?.lockSegments) return failure(backend, 'segments-locked');
    const currentTurn = binding.annotations.find(item => item.id === turn.id);
    if (!currentTurn || currentTurn.processedRecordingId !== turn.processedRecordingId ||
        currentTurn.startTimeInSeconds !== turn.startTimeInSeconds || currentTurn.endTimeInSeconds !== turn.endTimeInSeconds ||
        (payload.sourceText !== undefined &&
          nativeText(binding.pendingTextById?.[turn.id] ?? currentTurn.content) !== payload.sourceText)) {
      return failure(backend, 'stale-transcript');
    }
    if (typeof binding.controller?.split !== 'function') return failure(backend, 'binding-not-found');
    const command = invokeNativeCommand(context, latest => latest.controller.split(turn.id, time, texts, payload.sourceText));
    if (command.error) return command.error;
    const ids = command.value;
    if (!Array.isArray(ids) || ids.length !== 2 ||
        ids.some(id => typeof id !== 'string' || !id || binding.annotations.some(item => item.id === id)) ||
        ids[0] === ids[1]) return failure(backend, 'split-rejected');
    const result = await settle(context, latest => {
      const left = latest.annotations.find(item => item.id === ids[0]);
      const right = latest.annotations.find(item => item.id === ids[1]);
      // Native owns the inner gap. Verify its identities and preserved outer
      // bounds, not an inferred offset around the requested split time.
      return { left, right, valid: Boolean(left && right &&
        !latest.annotations.some(item => item.id === turn.id) &&
        left.type === 'transcription' && right.type === 'transcription' &&
        left.processedRecordingId === turn.processedRecordingId &&
        right.processedRecordingId === turn.processedRecordingId &&
        nativeText(left.content) === (texts ? texts[0] : nativeText(currentTurn.content)) &&
        nativeText(right.content) === (texts ? texts[1] : nativeText(currentTurn.content)) &&
        left.startTimeInSeconds === turn.startTimeInSeconds &&
        right.endTimeInSeconds === turn.endTimeInSeconds &&
        Number.isFinite(left.endTimeInSeconds) && Number.isFinite(right.startTimeInSeconds) &&
        left.endTimeInSeconds > left.startTimeInSeconds && left.endTimeInSeconds <= time &&
        right.startTimeInSeconds >= time && right.startTimeInSeconds < right.endTimeInSeconds) };
    }, command);
    if (result.error) return result.error;
    if (!result.value.valid) return failure(backend, 'split-postcondition-failed');
    const left = snapshotRow(result.value.left, 0, result.binding);
    const right = snapshotRow(result.value.right, 0, result.binding);
    return { ok: true, backend, annotationId: turn.id, splitSeconds: time,
      leftAnnotationId: ids[0], rightAnnotationId: ids[1], leftStartText: left.startText, leftEndText: left.endText,
      rightStartText: right.startText, rightEndText: right.endText, leftStartSeconds: left.startSeconds,
      leftEndSeconds: left.endSeconds, rightStartSeconds: right.startSeconds, rightEndSeconds: right.endSeconds,
      rowsBefore: rowsBeforeCommand(command, [turn.id]) };
  }

  async function undoTranscript(payload, execution) {
    const backend = 'page-react-transcript-undo';
    const context = begin(payload, backend, execution);
    if (context.error) return context.error;
    const history = context.binding.history;
    // Undo is always guarded; depth without native command identity is unsafe.
    if (!matchesExpectedHistory(context.binding, payload) || hasPendingText(context.binding)) {
      return failure(backend, 'history-conflict');
    }
    if (!history?.undoStack.length || typeof history.undo !== 'function') return failure(backend, 'history-unavailable');
    const expectedAfter = historyToken(context.binding, history.undoStack.length - 1);
    const command = invokeNativeCommand(context, latest => latest.history.undo());
    if (command.error) return command.error;
    if (command.receipt.historyToken !== expectedAfter) return failure(backend, 'history-conflict');
    const result = await settle(context, () => true, command);
    return result.error || { ok: true, backend };
  }

  const nativeService = { snapshotTranscript };
  // Include receipts on failures as well: a callback may mutate native history
  // before a later commit timeout. Callers must not recreate approximate rows.
  for (const [name, operation] of Object.entries({ createSegment, deleteSegment, replaceTranscript, mergeSegment,
    setBoundaryTime, splitSegmentAtTime, undoTranscript, flushTranscript })) {
    nativeService[name] = async payload => {
      const before = readBabelTranscriptBindings();
      const beforeRoot = findBabelEditorFiber();
      const execution = { receipt: null, commands: null };
      const previousHistoryRevision = before?.history?.undoStack.length ?? null;
      const previousHistoryToken = historyToken(before);
      let result;
      try { result = await operation(payload, execution); }
      catch (error) { result = { ok: false, reason: 'apply-threw', message: String(error) }; }
      const after = readBabelTranscriptBindings();
      const sameTask = before && after?.reviewActionId === before.reviewActionId && sameRoot(findBabelEditorFiber(), beforeRoot);
      const receipt = execution.receipt || { previousHistoryRevision, previousHistoryToken,
        historyRevision: sameTask ? after.history?.undoStack.length ?? null : null,
        historyToken: sameTask ? historyToken(after) : null };
      if (!execution.receipt && name !== 'flushTranscript' && sameTask &&
          receipt.historyToken !== previousHistoryToken) {
        // No Helper command ran: a user commit during the wait is not a
        // transaction receipt and must never become an authorized rollback.
        result = { ...result, ok: false, reason: 'history-conflict' };
      }
      // Observing a changed history while flushing is not ownership of that
      // typing command. Only an invoked native command's receipt authorizes rollback.
      // A replacement reports every invoked command, including on failure.
      return { ...receipt, ...result, ...(execution.commands ? { commands: execution.commands } : {}),
        commandInvoked: Boolean(execution.receipt) };
    };
  }
  const services = window.BabelMods?.unsafe?.services;
  if (!services?.provide || !services?.invoke) throw new Error('BabelMods page service registry is unavailable');
  const provider = services.provide(SERVICE_ID, nativeService, { owner: 'builtin:timestamp' });
  const operations = { 'snapshot-transcript': 'snapshotTranscript', 'flush-transcript': 'flushTranscript', 'set-boundary-time': 'setBoundaryTime',
    'split-segment-at-time': 'splitSegmentAtTime', 'merge-segment': 'mergeSegment',
    'create-segment': 'createSegment', 'delete-segment': 'deleteSegment', 'replace-transcript': 'replaceTranscript',
    'undo-transcript': 'undoTranscript' };
  function handleRequest(event) {
    const { id, operation, payload = {} } = event.detail || {};
    if (!id) return;
    Promise.resolve().then(() => operations[operation]
      ? services.invoke(SERVICE_ID, operations[operation], payload) : failure('page-react-transcript', 'unknown-operation'))
      .then(result => respondWindowBridge(TIMESTAMP_BRIDGE_EVENTS, id, result),
        error => respondWindowBridge(TIMESTAMP_BRIDGE_EVENTS, id, { ok: false, reason: 'bridge-error', message: String(error) }));
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const cancel of Array.from(pendingVerifications)) cancel();
    window.removeEventListener(TIMESTAMP_BRIDGE_EVENTS.request, handleRequest, true);
    window.removeEventListener(BRIDGE_TEARDOWN_EVENT, dispose, true);
    provider.dispose();
    if (window.__babelHelperTimestampBridge === facade) delete window.__babelHelperTimestampBridge;
  }
  const facade = { dispose };
  for (const method of Object.keys(nativeService)) facade[method] = (...args) => services.invoke(SERVICE_ID, method, ...args);
  window.addEventListener(TIMESTAMP_BRIDGE_EVENTS.request, handleRequest, true);
  window.addEventListener(BRIDGE_TEARDOWN_EVENT, dispose, true);
  window.__babelHelperTimestampBridge = facade;
}

initTimestampBridge();
