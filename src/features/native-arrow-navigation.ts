// @ts-nocheck
import type { EditorHooks } from '../core/editor-hooks';
import type { EditorInputState } from './editor-input';

/**
 * Suppression stops propagation at document, so it holds only while Babel's
 * playback hotkeys stay a bubbling window keydown listener that seeks on
 * ArrowLeft/ArrowRight. Both parts are read from Babel's editor source.
 */
export function hasNativeArrowSeekContract(source: string): boolean {
  return /window\.addEventListener\("keydown",\w+\)/.test(source) &&
    /"ArrowLeft"===\w+\?\(\w+\.preventDefault\(\),\w+\(\)\):"ArrowRight"===\w+\?\(\w+\.preventDefault\(\),\w+\(\)\)/.test(source);
}

export function registerNativeArrowInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled } = input;
  hooks.on('bubble', (event) => {
    if (
      !isFeatureEnabled('disableNativeArrowSeek') ||
      event.defaultPrevented ||
      event.altKey ||
      (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') ||
      (event.shiftKey && !event.ctrlKey && !event.metaKey)
    ) {
      return false;
    }
    // Native Slate must receive the event first. Only prevent propagation from
    // document to Babel's outer window listener, not native caret handling.
    event.stopPropagation();
    helper.analytics?.record('hotkey:arrow-suppressed', { key: event.key, ctrlKey: event.ctrlKey });
    return true;
  }, 40);
}
