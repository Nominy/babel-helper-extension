// @ts-nocheck
import { onShortcut } from '../core/shortcut-hooks';
import type { EditorHooks } from '../core/editor-hooks';
import type { EditorInputState } from './editor-input';
import { autoConvertSelectedNumberText, convertSelectionWithDigit, isTextControl } from '../hooks/selected-number-to-skaz';
import { getEditorControlFromTarget, readNativeProjectKind } from '../site/editor-control';

export function registerSelectedNumberInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled } = input;

  /**
   * The task row editor a conversion would write, as it is now; null for other text fields.
   * Resolved like the conversion: the shortcut falls back to the focused editor.
   */
  function readRowFacts(target, fallbackToFocus) {
    const editor = getEditorControlFromTarget(target) ??
      (fallbackToFocus && !isTextControl(target) ? getEditorControlFromTarget(document.activeElement) : null);
    const id = editor ? helper.getRowIdentity(editor.row)?.annotationId : null;
    return id ? { id, text: editor.value } : null;
  }

  /** Called only after the conversion wrote the selection; `before` is the task row it changed. */
  function record(analyticsEvent, details, before) {
    helper.analytics?.record(analyticsEvent, details);
    if (before && helper.skillEvents?.listening) {
      helper.skillEvents.emit('skaz:converted', {
        via: analyticsEvent === 'hotkey:number-entry-immediate' ? 'digit' : 'shortcut',
        change: { before: [before], created: [] }
      });
    }
  }
  const listening = () => helper.skillEvents?.listening === true;
  /** Babel's emotion projects write the pronounced text in braces of its own: {30} {СКАЗ: тридцать}. */
  const writesPairedNote = () => readNativeProjectKind() !== null;

  // Not a shortcut of the table: any digit typed over a non-blank selection in a text control
  // wraps it as a СКАЗ note. A digit that converts nothing is typed as usual.
  hooks.on('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229 || !isFeatureEnabled('selectedNumberToSkaz')) return false;
    if (!event.code.startsWith('Digit') || event.ctrlKey || event.altKey || event.metaKey) return false;
    const before = listening() ? readRowFacts(event.target, false) : null;
    if (!convertSelectionWithDigit(event.target, event.key, writesPairedNote)) return false;
    event.preventDefault();
    event.stopPropagation();
    record('hotkey:number-entry-immediate', { key: event.key }, before);
    return true;
  }, 80);

  onShortcut(helper, hooks, input, 'number.convert', (event) => {
    const before = listening() ? readRowFacts(event.target, true) : null;
    if (!autoConvertSelectedNumberText(event.target, writesPairedNote)) return false;
    record('hotkey:selected-number-auto-convert', { ctrlKey: event.ctrlKey }, before);
    return true;
  }, { features: ['selectedNumberToSkaz'], skipComposing: true });
}
