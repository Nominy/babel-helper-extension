import { getActiveEditorMode, isEditorMode, publishActiveEditorMode, type EditorMode } from '../core/editor-mode';
import type { NativeRenderPerformanceOptions } from './native-render-performance';

export type EditorAdapterFactory = NonNullable<NativeRenderPerformanceOptions['adapterFactory']>;
const adapterRegistrationKey = Symbol.for('babel-helper/editor-adapter');
type EditorAdapterRegistration = Readonly<{ mode: EditorMode; factory: EditorAdapterFactory }>;

/** Preparation only: document_start entries finish before the page executes its editor module. */
export function registerEditorAdapter(mode: EditorMode, factory: EditorAdapterFactory, target: object = globalThis): void {
  if (!isEditorMode(mode) || typeof factory !== 'function') {
    throw new Error('The editor adapter registration is invalid.');
  }
  const current = Object.getOwnPropertyDescriptor(target, adapterRegistrationKey);
  if (current) {
    if (current.value.mode !== mode || current.value.factory !== factory) {
      throw new Error('Another editor adapter already owns this document.');
    }
    return;
  }
  if (getActiveEditorMode(target) !== null) {
    throw new Error('The editor has already started. Refresh the page to change its mode.');
  }
  const registration: EditorAdapterRegistration = Object.freeze({ mode, factory });
  Object.defineProperty(target, adapterRegistrationKey, { value: registration });
}

/** The static bootstrap calls this only when the genuine native editor module executes. */
export function selectEditorAdapterFactory(nativeFactory: EditorAdapterFactory, target: object = globalThis): EditorAdapterFactory {
  const registration: EditorAdapterRegistration | undefined = Object.getOwnPropertyDescriptor(target, adapterRegistrationKey)?.value;
  if (registration && (!isEditorMode(registration.mode) ||
      typeof registration.factory !== 'function')) {
    throw new Error('The registered editor adapter is invalid.');
  }
  publishActiveEditorMode(registration?.mode ?? 'native', target);
  return registration?.factory ?? nativeFactory;
}
