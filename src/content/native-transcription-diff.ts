// @ts-nocheck
import { findBabelEditorFiber, readBabelTranscriptBindings } from '@nominy/babel-babel-runtime';

/**
 * Babel's transcription comparison (diff) toolbar and query, resolved from the
 * committed React tree. MAIN only. Shared by the recovered-editor bridge
 * (extended diff view) and its startup compatibility check.
 */

export const TRANSCRIPTION_DIFF_PROCEDURE = 'transcriptions.getTranscriptionDiff';

export function getRootFiber() {
  let current = findBabelEditorFiber();
  while (current?.return) current = current.return;
  return current?.stateNode?.current || null;
}

/** The comparison toolbar's props: its review-action list, mode switch and compare picker. */
function isTranscriptionDiffToolbarProps(props) {
  return Array.isArray(props.availableReviewActions) &&
    typeof props.onToggleDiffMode === 'function' &&
    typeof props.onSelectCompareAction === 'function' &&
    ('diffResult' in props || 'referenceLabel' in props || 'hypothesisLabel' in props);
}

export function getTranscriptionDiffToolbarProps() {
  const root = getRootFiber();
  const stack = root ? [root] : [], seen = new Set();
  while (stack.length) {
    const fiber = stack.pop();
    if (!fiber || seen.has(fiber)) continue;
    seen.add(fiber);
    const props = fiber.memoizedProps;
    if (props && typeof props === 'object' && isTranscriptionDiffToolbarProps(props)) return props;
    if (fiber.child) stack.push(fiber.child);
    if (fiber.sibling) stack.push(fiber.sibling);
  }
  return null;
}

/** Whether a diff result or query input compares the current task with `actionId`, in either direction. */
function comparesTask(ids, actionId, reviewActionId) {
  return (ids.referenceReviewActionId === actionId && ids.currentReviewActionId === reviewActionId) ||
    (ids.currentReviewActionId === actionId && ids.referenceReviewActionId === reviewActionId);
}

export function matchesCurrentTranscriptionDiffResult(data, action, reviewActionId = readBabelTranscriptBindings()?.reviewActionId) {
  if (!data || !Array.isArray(data.speakerDiffs) || !reviewActionId || !action?.id) return false;
  return comparesTask(data, action.id, reviewActionId);
}

/**
 * The current task's recordings with Babel's speaker numbers, which its comparison names speakers
 * by (`babelComparisonTracks`); null when an entry lacks a recording ID or a known speaker shape.
 */
export function readComparisonRecordings() {
  const recordings = findBabelEditorFiber()?.memoizedProps?.transcriptionChunkProcessedRecordings;
  if (!Array.isArray(recordings) || !recordings.every(row => typeof row?.processedRecordingId === 'string' &&
      row.processedRecordingId && (row.speaker === null || typeof row.speaker === 'number'))) return null;
  return recordings.map(({ processedRecordingId, speaker }) => ({ processedRecordingId, speaker }));
}

/** tRPC procedure path of a query key (`[['transcriptions','getTranscriptionDiff'], {input}]`). */
export function queryKeyProcedure(key) {
  return Array.isArray(key) && Array.isArray(key[0]) ? key[0].join('.') : '';
}

function matchesTranscriptionDiffQuery(key, action) {
  if (!action?.id || queryKeyProcedure(key) !== TRANSCRIPTION_DIFF_PROCEDURE) return false;
  const input = key[1]?.input;
  const reviewActionId = readBabelTranscriptBindings()?.reviewActionId;
  return Boolean(reviewActionId && input && comparesTask(input, action.id, reviewActionId));
}

export function readQueryObserverKey(observer) {
  return observer.options?.queryKey || observer.getCurrentQuery()?.queryKey;
}

/** First TanStack QueryObserver in the editor subtree's hooks that satisfies `matches`. */
export function findEditorQueryObserver(matches) {
  const root = findBabelEditorFiber();
  const stack = root ? [root] : [], seen = new Set();
  while (stack.length) {
    const fiber = stack.pop();
    if (!fiber || seen.has(fiber)) continue;
    seen.add(fiber);
    // The depth bound also ends a (never-native) cyclic hook list.
    for (let hook = fiber.memoizedState, depth = 0; hook && typeof hook === 'object' && depth < 700; hook = hook.next, depth++) {
      const state = hook.memoizedState;
      if (typeof state?.getCurrentResult === 'function' && typeof state.getCurrentQuery === 'function' &&
          typeof state.refetch === 'function' && matches(state)) return state;
    }
    if (fiber.child) stack.push(fiber.child);
    if (fiber !== root && fiber.sibling) stack.push(fiber.sibling);
  }
  return null;
}

export function findCurrentTranscriptionDiffObserver(action) {
  return findEditorQueryObserver(observer =>
    matchesCurrentTranscriptionDiffResult(observer.getCurrentResult()?.data, action) ||
    matchesTranscriptionDiffQuery(readQueryObserverKey(observer), action));
}
