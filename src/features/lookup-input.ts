// @ts-nocheck
import type { EditorHooks } from '../core/editor-hooks';
import { lookupRange, wordAt } from '../core/lookup';
import { matchesHelperShortcut } from '../core/shortcuts';
import { getEditorControlFromTarget } from '../site/editor-control';
import type { EditorInputState } from './editor-input';

/**
 * The lookup shortcut: on a selection in a segment's text (or on the word at the caret) it hands
 * that place to the lookup panel, which may replace it. The key is taken only when the panel
 * accepted the selection.
 */
export function registerLookupInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  hooks.on('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return false;
    if (!input.isFeatureEnabled('wordLookup') || !matchesHelperShortcut(helper, 'lookup.selection', event)) return;
    const editor = getEditorControlFromTarget(event.target) ?? getEditorControlFromTarget(document.activeElement);
    // One read of the editor: its text and selection as they are at the key press.
    const state = editor?.state;
    if (!editor || !state || state.readOnly !== false || typeof helper.lookupSelection !== 'function') return;
    const [start, end] = state.start === state.end
      ? wordAt(state.text, state.start)
      : [Math.min(state.start, state.end), Math.max(state.start, state.end)];
    const range = lookupRange(state.text, start, end);
    if (!range || !helper.lookupSelection({ editor, value: state.text, start: range[0], end: range[1] })) return;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }, 80);
}
