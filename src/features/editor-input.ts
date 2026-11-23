import { createEditorHooks } from '../core/editor-hooks';
import { keyContexts, type KeySituation } from '../core/shortcuts';
import { isTextControl } from '../hooks/selected-number-to-skaz';
import { getEditorControlFromTarget } from '../site/editor-control';
import { BABEL_ROW_EDITOR_SELECTOR } from '../core/babel-editor-contract';
import { registerTimelineInput } from './timeline-selection-feature';
import { registerPlaybackSpeedInput } from './playback-speed-hotkeys';
import { registerGhostCursorInput } from './ghost-cursor';
import { registerFocusInput } from './focus-toggle-feature';
import { registerRowActionInput } from './row-actions-feature';
import { registerPlaybackRewindInput } from './playback-rewind';
import { registerSelectedNumberInput } from './selected-number-feature';
import { registerLookupInput } from './lookup-input';
import { registerCommaFixInput } from './comma-fix-input';
import { registerSpeakerInput } from './speaker-workflow';
import { registerTextMoveInput } from './text-move-feature';
import { registerLinterInput } from './custom-linter/feature';
import { LOOKUP_PANEL_ATTRIBUTE } from '../ui/lookup-panel';
import { registerNativeArrowInput } from './native-arrow-navigation';

const SELECTION_NAVIGATION_KEYS: Readonly<Record<string, true>> = {
  ArrowLeft: true, ArrowRight: true, ArrowUp: true, ArrowDown: true,
  Home: true, End: true, PageUp: true, PageDown: true
};

export interface EditorInputState {
  isFeatureEnabled(key: string): boolean;
  isTypingInTextControl(event: KeyboardEvent): boolean;
  /** Where this key press happens and whether the caret is in a text field: one answer per event. */
  situation(event: KeyboardEvent): KeySituation;
}

// Surfaces with their own keys: no transcript shortcut acts on an event from inside one. Nonmodal
// notices are not among them; only an actual dialog is.
const FOREIGN_SURFACES = '[role="dialog"], [role="alertdialog"], dialog[open], [data-babel-helper-audio-enhancement]';

// Only shared event eligibility belongs here: which surface a key press came from, whether the
// session takes input, and the situation shortcuts ask about. Shortcuts are owned by their feature
// modules, which register them with `onShortcut` (src/core/shortcut-hooks.ts).
export function createEditorInput(helper: any) {
  let composing = false;
  function isFeatureEnabled(featureKey: string) {
    return typeof helper.isFeatureEnabled === 'function' ? helper.isFeatureEnabled(featureKey) : true;
  }
  function isEditableTextTarget(element: EventTarget | null) {
    return Boolean(
      getEditorControlFromTarget(element) ||
      isTextControl(element) ||
      (typeof helper.isEditable === 'function' && helper.isEditable(element))
    );
  }
  function readTyping(event: KeyboardEvent) {
    return isEditableTextTarget(event.target instanceof HTMLElement ? event.target : null) ||
      isEditableTextTarget(document.activeElement);
  }
  function updateRightShiftState(event: KeyboardEvent) {
    if (event.code === 'ShiftRight') {
      helper.state.rightShiftPressed = event.type === 'keydown';
      return;
    }

    if (!event.shiftKey) {
      helper.state.rightShiftPressed = false;
    }
  }
  /** The lookup panel or a foreign surface (a dialog, the audio-strength control) the event came from, if any. */
  function surfaceOf(event: Event): 'lookup' | 'foreign' | null {
    const path = event.composedPath();
    if (path.some(node => node instanceof HTMLElement && node.matches(`[${LOOKUP_PANEL_ATTRIBUTE}]`))) return 'lookup';
    return path.some(node => node instanceof HTMLElement && node.matches(FOREIGN_SURFACES)) ? 'foreign' : null;
  }
  /** Events from a surface with its own keys are not transcript input. */
  const isForeignEvent = (event: Event) => surfaceOf(event) !== null;
  // One situation per event, shared by its capture, keydown and bubble passes. Each part is read
  // from the page only when a shortcut asks for it: most key presses match no binding.
  const situations = new WeakMap<Event, KeySituation>();
  function situation(event: KeyboardEvent): KeySituation {
    const known = situations.get(event);
    if (known) return known;
    let contexts: KeySituation['contexts'] | null = null, typing: boolean | null = null;
    const read: KeySituation = {
      get contexts() {
        return contexts ??= keyContexts({
          // These hooks listen only while a task page is up.
          surface: surfaceOf(event), task: true, session: helper.runtime.isSessionInteractive(), preview: Boolean(helper.state.cutPreview)
        });
      },
      get typing() { return typing ??= readTyping(event); }
    };
    situations.set(event, read);
    return read;
  }
  function isComposingKey(event: KeyboardEvent) {
    return composing || event.isComposing || event.keyCode === 229;
  }
  function hasIndependentArrowControl(event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return false;
    const control = event.composedPath().find((node): node is HTMLElement =>
      node instanceof HTMLElement && node.matches(
        'input, textarea, select, [contenteditable="true"], [role="slider"], [role="spinbutton"], [role="combobox"], [role="listbox"], [role="menu"], [role="tablist"], [role="tree"], [role="grid"]'
      ));
    return Boolean(control && !control.matches(helper.config.rowEditorSelector));
  }
  const hooks = createEditorHooks();
  // One answer per key press, however many shortcuts ask.
  const isTypingInTextControl = (event: KeyboardEvent) => situation(event).typing;
  const input = { isFeatureEnabled, isTypingInTextControl, situation };
  hooks.on('keydown', event => event.defaultPrevented, 20);
  registerTimelineInput(helper, hooks, input);
  registerPlaybackSpeedInput(helper, hooks, input);
  registerGhostCursorInput(helper, hooks, input);
  registerFocusInput(helper, hooks, input);
  registerRowActionInput(helper, hooks, input);
  registerPlaybackRewindInput(helper, hooks, input);
  registerSelectedNumberInput(helper, hooks, input);
  registerLookupInput(helper, hooks, input);
  registerCommaFixInput(helper, hooks, input);
  registerSpeakerInput(helper, hooks, input);
  registerTextMoveInput(helper, hooks, input);
  registerLinterInput(helper, hooks, input);
  registerNativeArrowInput(helper, hooks, input);
  return {
    hooks,
    situation,
    handleKeydown(event: KeyboardEvent) {
      if (!helper.runtime.isSessionInteractive() || isForeignEvent(event)) {
        return;
      }
      if (!event.defaultPrevented && !isComposingKey(event)) {
        const editor = getEditorControlFromTarget(event.target);
        const ownsFocus = () => editor && editor.element === document.activeElement &&
          editor.element?.matches(BABEL_ROW_EDITOR_SELECTOR);
        if ((event.key === 'PageDown' || event.key === 'PageUp') &&
            !event.altKey && !event.ctrlKey && !event.metaKey && ownsFocus() &&
            editor!.pageSelection(event.key === 'PageDown' ? 'down' : 'up', event.shiftKey)) {
          // Own only focused native paging: browser default reveals every
          // scroll ancestor, while this command moves the caret and transcript.
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (event.code === 'KeyA' && (event.ctrlKey !== event.metaKey) &&
            !event.altKey && !event.shiftKey && ownsFocus()) {
          // Select-all is an explicit native command, not a delayed DOM range
          // notification. Commit its known range before native render effects.
          if (editor!.selectAll()) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }
        // Slate can defer selectionchange past a modifier-triggered render.
        // Commit the actual browser selection before native shortcuts render it.
        if (SELECTION_NAVIGATION_KEYS[event.key] !== true) editor?.synchronizeSelection();
      }
      hooks.dispatch('keydown', event);
    },
    handleNativeTextInput(event: InputEvent | ClipboardEvent) {
      if (event.defaultPrevented || composing || ('isComposing' in event && event.isComposing) ||
          !helper.runtime.isSessionInteractive() || isForeignEvent(event)) return;
      // Paste and browser text replacement can select DOM containers without
      // a preceding keydown. Slate must see that range before its own handler.
      getEditorControlFromTarget(event.target)?.synchronizeSelection();
    },
    handleNativeSelectionChange() {
      if (composing || !helper.runtime.isSessionInteractive()) return;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !active.isConnected ||
          !active.matches(BABEL_ROW_EDITOR_SELECTOR)) return;
      const selection = document.getSelection();
      if (!(active instanceof HTMLTextAreaElement) &&
          (!selection || !active.contains(selection.anchorNode) || !active.contains(selection.focusNode))) return;
      // Native Slate throttles selectionchange. Its next render must not
      // overwrite a newer browser selection before keydown/beforeinput arrives.
      getEditorControlFromTarget(active)?.synchronizeSelection('selectionchange');
    },
    handleNativePointerDown(event: PointerEvent) {
      if (event.defaultPrevented || composing || !helper.runtime.isSessionInteractive() ||
          isForeignEvent(event)) return;
      // A new pointer gesture supersedes an explicit focus/selection command;
      // it has not produced its final DOM range yet, so release ownership only.
      getEditorControlFromTarget(event.target)?.synchronizeSelection('intent');
    },
    handleComposition(event: CompositionEvent) {
      composing = event.type === 'compositionstart';
    },
    handleKeyCapture(event: KeyboardEvent) {
      updateRightShiftState(event);
      if (isForeignEvent(event)) return;
      if (!event.defaultPrevented && !isComposingKey(event) && helper.runtime.isSessionInteractive() && SELECTION_NAVIGATION_KEYS[event.key] === true) {
        getEditorControlFromTarget(event.target)?.synchronizeSelection('intent');
      }
      if (hasIndependentArrowControl(event)) return;
      hooks.dispatch('capture', event);
    },
    handleKeyBubble(event: KeyboardEvent) {
      if (!helper.runtime.isSessionInteractive() || isForeignEvent(event) ||
          hasIndependentArrowControl(event)) return;
      hooks.dispatch('bubble', event);
    },
    handleGlobalKeyup(event: KeyboardEvent) {
      updateRightShiftState(event);
      if (!isForeignEvent(event)) hooks.dispatch('keyup', event);
    },
    handleWindowBlur() { helper.state.rightShiftPressed = false; composing = false; }
  };
}
