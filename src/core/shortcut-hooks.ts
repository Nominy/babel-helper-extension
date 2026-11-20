import type { EditorHooks } from './editor-hooks';
import { matchesHelperShortcut, shortcutAction, type KeySituation, type ShortcutHelper } from './shortcuts';

/** The part of the editor input a shortcut needs to know whether it applies. */
export interface ShortcutInput {
  isFeatureEnabled(key: string): boolean;
  isTypingInTextControl(event: KeyboardEvent): boolean;
  /** Asked by shortcuts of the capture pass only: see `onShortcut`. */
  situation(event: KeyboardEvent): KeySituation;
}

export interface ShortcutHookOptions {
  /** Settings that must all be on. */
  features?: readonly string[];
  /** Act in the window's capture pass, ahead of Babel's own key handlers. */
  capture?: boolean;
  /** Leave the key alone while an input method is composing. */
  skipComposing?: boolean;
  /** The key was pressed where the action's typing rule keeps it out (a letter key while typing). */
  refused?(event: KeyboardEvent, id: string): void;
}

// After the timeline's own hooks (10, 20) and the keydown pass's "already handled" guard (20).
// Among shortcuts the order is the order they were registered in.
const SHORTCUT_ORDER = 30;

/**
 * Runs `run` when one of `ids` is pressed where the action applies. Whether it applies comes from
 * the action table (`SHORTCUT_ACTIONS`): its key bindings, its typing rule and its context. `run`
 * returns true when it did the action; the key is then taken from Babel and the page. Returning
 * false leaves the key as it was.
 *
 * The keydown pass is entered only inside an editable session and outside surfaces with their own
 * keys (`createEditorInput`), which is the context of every shortcut registered for it. The
 * capture pass sees every key press of the page, so there the context is checked here.
 */
export function onShortcut(
  helper: ShortcutHelper,
  hooks: Pick<EditorHooks, 'on'>,
  input: ShortcutInput,
  ids: string | readonly string[],
  run: (event: KeyboardEvent, id: string) => unknown,
  options: ShortcutHookOptions = {}
): void {
  const actions = (typeof ids === 'string' ? [ids] : ids).map(shortcutAction);
  hooks.on(options.capture ? 'capture' : 'keydown', (event) => {
    if (options.features?.some(feature => !input.isFeatureEnabled(feature))) return false;
    const action = actions.find(item => matchesHelperShortcut(helper, item.id, event));
    if (!action) return false;
    if (options.skipComposing && (event.isComposing || event.keyCode === 229)) return false;
    if (options.capture && !input.situation(event).contexts.includes(action.context)) return false;
    if (action.typing !== 'any' && (action.typing === 'only') !== input.isTypingInTextControl(event)) {
      options.refused?.(event, action.id);
      return false;
    }
    if (!run(event, action.id)) return false;
    event.preventDefault();
    if (options.capture) event.stopImmediatePropagation();
    else event.stopPropagation();
    return true;
  }, SHORTCUT_ORDER);
}
