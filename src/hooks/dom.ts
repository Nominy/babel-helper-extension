import { sleep } from '@nominy/babel-babel-runtime';
import { isEditorControl, getEditorControlFromTarget } from '../site/editor-control';
import { BABEL_TRANSCRIPT_ROW_SELECTOR } from '../core/babel-editor-contract';

export function normalizeText(element: unknown) {
  if (!(element instanceof HTMLElement)) {
    return '';
  }

  return element.innerText.replace(/\s+/g, ' ').trim();
}

/** Writes through the native value setter so React's controlled inputs observe the change. */
export function setTextControlValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (typeof setter === 'function') {
    setter.call(element, value);
  } else {
    element.value = value;
  }
}

export function dispatchTextInput(element: HTMLElement) {
  element.dispatchEvent(
    typeof InputEvent === 'function'
      ? new InputEvent('input', { bubbles: true, cancelable: false, data: null, inputType: 'insertText' })
      : new Event('input', { bubbles: true, cancelable: false })
  );
}

export function setEditableValue(element: unknown, value: unknown) {
  if (isEditorControl(element)) return element.replaceValue(String(value ?? ''));
  const editor = element instanceof HTMLElement ? getEditorControlFromTarget(element) : null;
  if (editor) return editor.replaceValue(String(value ?? ''));
  if (!(element instanceof HTMLElement) || element.closest(BABEL_TRANSCRIPT_ROW_SELECTOR)) return false;

  const nextValue = typeof value === 'string' ? value : String(value ?? '');
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
    setTextControlValue(element, nextValue);
  } else if ('value' in element) {
    (element as { value: unknown }).value = nextValue;
  } else {
    return false;
  }

  dispatchTextInput(element);
  return true;
}

export async function waitFor<T>(getValue: () => T | null, timeoutMs?: number, intervalMs?: number) {
  const timeout = timeoutMs || 800;
  const interval = intervalMs || 50;
  const startedAt = Date.now();

  while (Date.now() - startedAt <= timeout) {
    const value = getValue();
    if (value) {
      return value;
    }

    await sleep(interval);
  }

  return null;
}
