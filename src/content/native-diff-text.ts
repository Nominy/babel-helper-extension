// @ts-nocheck
import { diffWordOffsets } from '../core/diff-text-offsets';

/*
 * Diff View replaces a turn's editor with a line of compared words (Babel's editor: `it` with its
 * word list `r8`; Classic, from the September 5 editor: `tg` with `tm`). Both are found by their
 * props, not by markup:
 *  - the word list: a component whose props have `wordDiffs`; its element has one child element
 *    per word, in `wordDiffs` order;
 *  - the diff text: the nearest component above it with a `diffInfo` prop and the turn's
 *    `content`; `diffInfo` is null for a turn the other version does not have, which shows plain
 *    text;
 *  - which status marks the other version's words: the diff text's `otherSideStatus` (Babel's
 *    editor) or else the transcript's `diffOtherSide` above it (Classic's text has no such prop).
 */
function fiberOf(node) {
  const key = node && Object.getOwnPropertyNames(node).find(name => name.startsWith('__reactFiber$'));
  return key ? node[key] : null;
}

function hostElement(fiber) {
  for (let child = fiber?.child; child; child = child.child) {
    if (child.stateNode instanceof Element) return child.stateNode;
  }
  return null;
}

/** Offset of the point in `element`'s text, or null when the point is not in it. */
function textOffsetAtPoint(element, x, y) {
  const point = document.caretPositionFromPoint?.(x, y);
  const range = point ? null : document.caretRangeFromPoint?.(x, y);
  const node = point?.offsetNode ?? range?.startContainer;
  if (!node || !element.contains(node)) return null;
  const before = document.createRange();
  before.selectNodeContents(element);
  before.setEnd(node, point ? point.offset : range.startOffset);
  return before.toString().length;
}

/**
 * The position in the turn's text of the Diff View word at a point of `row`, as Babel's own
 * Alt-press on that word computes it; null when the point is not on Diff View text.
 */
export function diffTextOffsetAtPoint(row, x, y) {
  const target = document.elementFromPoint(x, y);
  if (!target || !row.contains(target)) return null;
  let list = null, diff = null, otherSide = null;
  for (let fiber = fiberOf(target); fiber; fiber = fiber.return) {
    const props = fiber.memoizedProps;
    if (props && typeof props === 'object') {
      if (!diff && !list && Array.isArray(props.wordDiffs) && typeof fiber.type === 'function') list = fiber;
      else if (!diff && 'diffInfo' in props && typeof props.content === 'string') {
        diff = props;
        if (typeof props.otherSideStatus === 'string') { otherSide = props.otherSideStatus; break; }
      } else if (diff && typeof props.diffOtherSide === 'string') { otherSide = props.diffOtherSide; break; }
    }
    // Diff View text sits inside the row; only the transcript's `diffOtherSide` is above it.
    if (fiber.stateNode === row && !diff) return null;
  }
  if (!diff || !otherSide) return null;
  if (!diff.diffInfo) {
    // A turn only this version has: its text as it is, not the badge beside it.
    const text = target.closest('[data-turn-diff-text]') ?? target;
    if (text.textContent !== diff.content) return null;
    const offset = textOffsetAtPoint(text, x, y);
    return offset === null ? null : { offset, text: diff.content };
  }
  if (!list || list.memoizedProps.wordDiffs !== diff.diffInfo.wordDiffs) return null;
  const words = hostElement(list);
  const index = words ? Array.from(words.children).findIndex(word => word.contains(target)) : -1;
  if (index === -1) return null;
  const offset = diffWordOffsets(diff.diffInfo.wordDiffs, otherSide, diff.content)[index];
  return offset === undefined ? null : { offset, text: diff.content };
}
