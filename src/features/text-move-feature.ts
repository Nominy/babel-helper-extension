// @ts-nocheck
import { matchesHelperShortcut } from '../core/shortcuts';
import type { EditorHooks } from '../core/editor-hooks';
import type { EditorInputState } from './editor-input';
import { replaceClassicEditorValues } from '../site/editor-control';

export function registerTextMove(helper: any) {
  helper.joinSegmentText = function joinSegmentText(left, right) {
    const before = String(left ?? '');
    const after = String(right ?? '');
    if (!before || !after || /\s$/.test(before) || /^\s/.test(after)) return before + after;
    return before + ' ' + after;
  };

  /** Moves the text before the caret (offset < 0) or after it to the adjacent same-speaker segment. */
  helper.moveTextToAdjacentSegment = function moveTextToAdjacentSegment(offset) {
    const textarea = helper.getActiveRowEditor();
    if (!textarea || textarea.readOnly) return false;
    const row = textarea.row;
    if (!(row instanceof HTMLElement) || !helper.getTranscriptRows().includes(row)) return false;
    const targetRow = helper.findAdjacentRowBySpeaker(row, offset);
    if (!(targetRow instanceof HTMLElement)) return false;
    const targetTextarea = helper.getRowEditor(targetRow);
    if (!targetTextarea || targetTextarea.readOnly) return false;

    const backward = offset < 0;
    const currentValue = textarea.value || '';
    const targetValue = targetTextarea.value || '';
    const selectionStart = typeof textarea.selectionStart === 'number' ? textarea.selectionStart : currentValue.length;
    const selectionEnd = typeof textarea.selectionEnd === 'number' ? textarea.selectionEnd : selectionStart;
    const splitIndex = Math.max(0, Math.min(currentValue.length, backward ? selectionStart : selectionEnd));
    const head = currentValue.slice(0, splitIndex);
    const tail = currentValue.slice(splitIndex);
    const movedText = (backward ? head : tail).trim();
    if (!movedText) return false;

    const nextCurrentValue = backward ? tail.trimStart() : head.trimEnd();
    const nextTargetValue = backward ? helper.joinSegmentText(targetValue, movedText) : helper.joinSegmentText(movedText, targetValue);
    const current = { control: textarea, text: nextCurrentValue };
    const target = { control: targetTextarea, text: nextTargetValue };
    const before = helper.skillEvents?.listening
      ? [{ id: helper.getRowIdentity(row)?.annotationId, text: currentValue },
        { id: helper.getRowIdentity(targetRow)?.annotationId, text: targetValue }]
      : null;
    // Write in document order so the earlier segment always commits first.
    const writes = backward ? [target, current] : [current, target];
    const classic = replaceClassicEditorValues(writes);
    if (classic === false || (classic === null && !writes.every(write => helper.setEditableValue(write.control, write.text)))) return false;

    const caret = backward ? 0 : nextCurrentValue.length;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(caret, caret);
    helper.setCurrentRow(row);
    helper.analytics?.record(backward ? 'text:move-left' : 'text:move-right', {
      movedLength: movedText.length,
      splitIndex,
      remainingLength: nextCurrentValue.length,
      targetLength: nextTargetValue.length
    });
    if (before?.every(fact => fact.id) && helper.skillEvents?.listening) {
      helper.skillEvents.emit('text:moved', { direction: backward ? 'previous' : 'next', change: { before, created: [] } });
    }
    return true;
  };
}

const TEXT_MOVE_SHORTCUTS = [['text.previous', -1, 'left'], ['text.next', 1, 'right']] as const;

export function registerTextMoveInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled } = input;
  TEXT_MOVE_SHORTCUTS.forEach(([shortcut, offset, direction], index) => hooks.on('keydown', (event) => {
    if (!isFeatureEnabled('textMove') || !matchesHelperShortcut(helper, shortcut, event) ||
        !helper.moveTextToAdjacentSegment(offset)) return false;
    helper.analytics?.record('hotkey:text-move', { direction });
    event.preventDefault();
    event.stopPropagation();
    return true;
  }, 93 + index));
}
