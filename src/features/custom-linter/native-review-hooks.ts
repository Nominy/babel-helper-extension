// @ts-nocheck
import { readBabelTranscriptBindings, isNativeText, nativeText } from '@nominy/babel-babel-runtime';

/**
 * Babel's committed lint state on the editor fiber: the annotations useState,
 * then `dirty` (boolean), `issues` (array) and `version` (number) states and the
 * annotations ref. MAIN only. The custom linter merges its issues through the
 * `issues` dispatch; its startup compatibility check resolves the same hooks.
 */
export function getNativeReviewHooks(fiber) {
  const binding = readBabelTranscriptBindings();
  if (!fiber || !binding || fiber.memoizedProps?.reviewActionId !== binding.reviewActionId) return null;
  let hook = fiber.memoizedState;
  let index = 0;
  const seen = new Set();
  while (hook && !seen.has(hook)) {
    seen.add(hook);
    // The committed panel's annotations prove ownership. Babel's annotations ref is
    // written in a passive effect (`useEffect(() => { ref.current = annotations })`),
    // so between a commit and its effects it still holds the previous array: match
    // its shape, never its identity, or a sync in that window looks incompatible.
    // The controller's incidental memo storage is not part of this contract:
    // current Babel can expose the same state without that controller memo.
    const dirty = hook.next, issues = dirty?.next, version = issues?.next, ref = version?.next;
    if (hook.memoizedState === binding.annotations && typeof hook.queue?.dispatch === 'function' &&
        typeof dirty?.memoizedState === 'boolean' && typeof dirty.queue?.dispatch === 'function' &&
        Array.isArray(issues?.memoizedState) && typeof issues.queue?.dispatch === 'function' &&
        typeof version?.memoizedState === 'number' &&
        !ref?.queue && Array.isArray(ref?.memoizedState?.current)) {
      return { annotationHook: { hook, index }, lintHook: { hook: issues, index: index + 2 },
        reviewActionId: binding.reviewActionId };
    }
    hook = hook.next;
    index += 1;
  }
  return null;
}

/** Babel's lint issue shape; anything else is dropped when Helper merges its own issues in. */
export function isLintIssueLike(value) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    typeof value.annotationId === 'string' &&
    typeof value.reason === 'string' &&
    typeof value.severity === 'string',
  );
}

/** Native annotation fields the linter reads, in priority order. */
export const LINT_ANNOTATION_ID_KEYS = ['annotationId', 'id'];
const LINT_ANNOTATION_TEXT_KEYS = ['text', 'content', 'value', 'segmentText'];

/** First non-empty string among `keys`, or null. */
export function readStringProp(source, keys) {
  for (const key of keys) {
    const value = source && typeof source === 'object' ? source[key] : null;
    if (typeof value === 'string' && value) {
      return value;
    }
  }

  return null;
}

// Babel delivers an annotation's digit-only `content` as a JSON number (11 is "11").
function annotationTextValue(source, key) {
  const value = source && typeof source === 'object' ? source[key] : null;
  if (typeof value === 'string') return value;
  return key === 'content' && typeof value === 'number' && isNativeText(value) ? nativeText(value) : null;
}

/** An annotation's first non-empty segment text among LINT_ANNOTATION_TEXT_KEYS, or null. */
export function readAnnotationText(source) {
  for (const key of LINT_ANNOTATION_TEXT_KEYS) {
    const text = annotationTextValue(source, key);
    if (text) return text;
  }
  return null;
}

/** Whether the annotation carries segment text (possibly empty) the linter can read. */
export function hasAnnotationText(source) {
  return LINT_ANNOTATION_TEXT_KEYS.some(key => annotationTextValue(source, key) !== null);
}
