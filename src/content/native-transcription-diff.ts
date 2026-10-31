// @ts-nocheck
import { findBabelEditorFiber, readBabelTranscriptBindings } from '@nominy/babel-babel-runtime';

/**
 * Babel's transcription comparison (diff) toolbar and query, resolved from the
 * committed React tree. MAIN only. Shared by the recovered-editor bridge
 * (extended diff view) and its startup compatibility check.
 */

export const TRANSCRIPTION_DIFF_PROCEDURE = 'transcriptions.getTranscriptionDiff';
export const REVIEW_ACTIONS_PROCEDURE = 'transcriptions.getReviewActionsForChunk';

export function getRootFiber() {
  let current = findBabelEditorFiber();
  while (current?.return) current = current.return;
  return current?.stateNode?.current || null;
}

export function findFiberProps(predicate) {
  const root = getRootFiber();
  if (!root) {
    return null;
  }

  const stack = [root];
  const seen = new Set();
  while (stack.length) {
    const fiber = stack.pop();
    if (!fiber || seen.has(fiber)) {
      continue;
    }
    seen.add(fiber);

    const props = fiber.memoizedProps;
    if (props && typeof props === 'object' && predicate(props)) {
      return props;
    }

    if (fiber.child) stack.push(fiber.child);
    if (fiber.sibling) stack.push(fiber.sibling);
  }
  return null;
}

/** The comparison toolbar's props: its review-action list, mode switch and compare picker. */
export function isTranscriptionDiffToolbarProps(props) {
  return Array.isArray(props.availableReviewActions) &&
    typeof props.onToggleDiffMode === 'function' &&
    typeof props.onSelectCompareAction === 'function' &&
    ('diffResult' in props || 'referenceLabel' in props || 'hypothesisLabel' in props);
}

export function getTranscriptionDiffToolbarProps() {
  return findFiberProps(isTranscriptionDiffToolbarProps);
}

export function matchesCurrentTranscriptionDiffResult(data, action, reviewActionId = readBabelTranscriptBindings()?.reviewActionId) {
  if (!data || !Array.isArray(data.speakerDiffs) || !reviewActionId || !action?.id) return false;
  return (data.referenceReviewActionId === action.id && data.currentReviewActionId === reviewActionId) ||
    (data.currentReviewActionId === action.id && data.referenceReviewActionId === reviewActionId);
}

/** tRPC procedure path of a query key (`[['transcriptions','getTranscriptionDiff'], {input}]`). */
export function queryKeyProcedure(key) {
  return Array.isArray(key) && Array.isArray(key[0]) ? key[0].join('.') : '';
}

export function matchesTranscriptionDiffQuery(key, action) {
  if (!Array.isArray(key) || !action?.id) return false;
  if (queryKeyProcedure(key) !== TRANSCRIPTION_DIFF_PROCEDURE) return false;
  const input = key[1]?.input;
  const reviewActionId = readBabelTranscriptBindings()?.reviewActionId;
  return Boolean(reviewActionId && input &&
    ((input.referenceReviewActionId === reviewActionId && input.currentReviewActionId === action.id) ||
     (input.currentReviewActionId === reviewActionId && input.referenceReviewActionId === action.id)));
}

export function readQueryObserverKey(observer) {
  return observer.options?.queryKey || observer.getCurrentQuery()?.queryKey;
}

/** First TanStack QueryObserver in the editor subtree's hooks that satisfies `matches`. */
export function findEditorQueryObserver(matches) {
  const root = findBabelEditorFiber();
  if (!root) {
    return null;
  }

  const stack = [root];
  const seenFibers = new Set();
  while (stack.length) {
    const fiber = stack.pop();
    if (!fiber || seenFibers.has(fiber)) {
      continue;
    }
    seenFibers.add(fiber);

    let hook = fiber.memoizedState;
    const seenHooks = new Set();
    let depth = 0;
    while (hook && typeof hook === 'object' && !seenHooks.has(hook) && depth < 700) {
      seenHooks.add(hook);
      const memoizedState = hook.memoizedState;
      if (typeof memoizedState?.getCurrentResult === 'function' &&
          typeof memoizedState.getCurrentQuery === 'function' &&
          typeof memoizedState.refetch === 'function' &&
          matches(memoizedState)) {
        return memoizedState;
      }

      hook = hook.next;
      depth += 1;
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
