// @ts-nocheck
import { matchesShortcut } from '../core/shortcuts';
import type { EditorHooks } from '../core/editor-hooks';
import type { EditorInputState } from './editor-input';
import { autoConvertSelectedNumberText, convertSelectionWithDigit } from '../hooks/selected-number-to-skaz';

export function registerSelectedNumberInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled } = input;
  function consume(event, analyticsEvent, details) {
    event.preventDefault();
    event.stopPropagation();
    helper.analytics?.record(analyticsEvent, details);
  }

  hooks.on('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return false;
    if (!isFeatureEnabled('selectedNumberToSkaz')) return;
    // A digit typed over a non-blank selection in a text control wraps it as a СКАЗ note.
    if (
      event.code.startsWith('Digit') &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey &&
      convertSelectionWithDigit(event.target, event.key)
    ) {
      consume(event, 'hotkey:number-entry-immediate', { key: event.key });
      return true;
    }
    if (!matchesShortcut(helper.config?.shortcuts, 'number.convert', event, helper.state?.rightShiftPressed)) return;
    if (autoConvertSelectedNumberText(event.target)) {
      consume(event, 'hotkey:selected-number-auto-convert', { ctrlKey: event.ctrlKey });
    }
    return true;
  }, 80);
}
