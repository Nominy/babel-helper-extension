import { errorMessage } from './error-message';
export type EditorMode = 'native' | 'classic' | 'tiling';

// The extension build sets this in every bundle; an unconfigured bundle has no Classic assets.
declare const __BABEL_HELPER_CLASSIC_AVAILABLE__: boolean;
export const CLASSIC_LAYOUTS_AVAILABLE = typeof __BABEL_HELPER_CLASSIC_AVAILABLE__ !== 'undefined' && __BABEL_HELPER_CLASSIC_AVAILABLE__;
export const CLASSIC_LAYOUTS_UNAVAILABLE = 'Classic and Tiling are unavailable in this build.';

export const SETTINGS_STORAGE_KEY = 'settings';
const EDITOR_MODE_RUNTIME_KEY = '__babelHelperEditorMode';
export const EDITOR_MODE_REGISTRATION_ID = 'babel-helper-editor-mode';
export const EDITOR_MODE_SYNC_MESSAGE = 'babel-helper:sync-editor-mode';

export function isEditorMode(value: unknown): value is EditorMode {
  return value === 'native' || value === 'classic' || value === 'tiling';
}

/** Normalize saved/imported preferences only; the former Split modes are never live aliases. */
export function normalizeEditorMode(value: unknown): EditorMode {
  if (value === 'split' || value === 'split-horizontal' || value === 'split-vertical') return 'tiling';
  return isEditorMode(value) ? value : 'native';
}

/** Keep the stored preference intact while using only layouts shipped in this build. */
export function availableEditorMode(mode: EditorMode): EditorMode {
  return CLASSIC_LAYOUTS_AVAILABLE ? mode : 'native';
}

/** The MAIN-world selection is fixed for this document, never a live storage preference. */
export function getActiveEditorMode(target: object = globalThis): EditorMode | null {
  const value = Object.getOwnPropertyDescriptor(target, EDITOR_MODE_RUNTIME_KEY)?.value;
  return isEditorMode(value) ? value : null;
}

export function publishActiveEditorMode(mode: EditorMode, target: object = globalThis): void {
  if (!isEditorMode(mode)) throw new Error('The active editor mode is invalid.');
  const current = Object.getOwnPropertyDescriptor(target, EDITOR_MODE_RUNTIME_KEY);
  if (current) {
    if (current.value !== mode) throw new Error('Editor mode is already selected. Refresh the page to change it.');
    return;
  }
  Object.defineProperty(target, EDITOR_MODE_RUNTIME_KEY, { value: mode });
}

type ModeSyncResponse = { ok: true; mode: EditorMode } | { ok: false; error: string };
type ModeMessagingRuntime = {
  lastError?: { message?: string };
  sendMessage(message: { type: string; mode: EditorMode }, callback: (response?: ModeSyncResponse) => void): void;
};
type ModeMessagingScope = { chrome?: { runtime?: ModeMessagingRuntime } };

/** Storage alone cannot acknowledge a document_start registration in another process. */
export async function confirmEditorModeRegistration(mode: EditorMode): Promise<void> {
  // Chrome supplies this extension-only API; the project does not include global Chrome typings.
  const scope = globalThis as ModeMessagingScope;
  const runtime = scope.chrome?.runtime;
  if (!runtime || typeof runtime.sendMessage !== 'function') {
    throw new Error('Editor startup could not be confirmed: extension messaging is unavailable.');
  }
  await new Promise<void>((resolve, reject) => {
    const fail = (reason: string) => reject(new Error(`Editor startup could not be confirmed: ${reason}`));
    try {
      runtime.sendMessage({ type: EDITOR_MODE_SYNC_MESSAGE, mode }, (response) => {
        if (runtime.lastError) {
          fail(runtime.lastError.message || 'The background service worker did not respond.');
        } else if (!response || response.ok !== true) {
          fail(response?.ok === false ? response.error : 'The background service worker did not acknowledge the registration.');
        } else if (response.mode !== mode) {
          fail('The saved editor mode changed in another window.');
        } else {
          resolve();
        }
      });
    } catch (error) {
      fail(errorMessage(error));
    }
  });
}
