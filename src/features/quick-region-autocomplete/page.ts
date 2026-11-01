import { themeRoot } from '@nominy/babel-extension-frontend';
import {
  getAngleTagPartBackspaceEdit,
  shouldHandleAngleTagPartBackspaceEvent
} from '../../content/tag-part-backspace';
import { type EditorControl, isEditorControl, getEditorControlFromTarget } from '../../site/editor-control';
import {
  QUICK_REGION_TEXTAREA_SELECTOR,
  STYLE_TAG_CONTEXT,
  readQuickRegionVocabulary,
  type QuickRegionTagContext,
  type QuickRegionVocabulary
} from './vocabulary';
import { BRIDGE_TEARDOWN_EVENT } from '../../core/window-bridge';
import { QUICK_REGION_AUTOCOMPLETE_TOGGLE_EVENT } from '../quick-region-autocomplete-feature';

type TextControl = HTMLTextAreaElement | EditorControl;
type Suggestion = { label: string; insertText: string; type: string };
type WrapSelection = {
  textarea: TextControl;
  fullText: string;
  selectionStart: number;
  selectionEnd: number;
  selectedText: string;
};
type SuggestionContext = {
  owner: TextControl;
  route: string;
  context: QuickRegionTagContext;
  partial: string;
  triggerIndex: number;
  cursorPosition: number;
  fullText: string;
  wrapSelection: WrapSelection | null;
};

const controlElement = (control: TextControl): HTMLElement =>
  control instanceof HTMLTextAreaElement ? control : control.element || control.row;
const sameControl = (left: TextControl, right: TextControl): boolean =>
  left === right || (isEditorControl(left) && isEditorControl(right) && left.row === right.row);
const consume = (event: Event) => {
  event.preventDefault();
  event.stopPropagation();
};

(function quickRegionAutocompleteBridge() {
  if ((window as any).__babelHelperQuickRegionAutocompleteBridge) {
    return;
  }

  const SERVICE_ID = 'page.quickRegionAutocomplete';
  const LISTBOX_ATTR = 'data-babel-helper-quick-region-listbox';
  const OPTION_SELECTOR = `[${LISTBOX_ATTR}="true"] [role="option"]`;
  const DISMISS_DELAY_MS = 150;
  const MAX_SUGGESTIONS = 100;
  /** Animation frames a deferred controlled commit may take to land. */
  const SELECTION_RESTORE_FRAMES = 5;
  const SELECTION_RESTORE_INTENT_EVENTS = [
    'keydown', 'pointerdown', 'mousedown', 'beforeinput', 'input', 'focusin', 'focusout'
  ] as const;
  const MIRROR_STYLE_PROPS = [
    'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'textTransform', 'wordSpacing',
    'textIndent', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth',
    'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'lineHeight', 'whiteSpace', 'wordWrap',
    'overflowWrap', 'direction'
  ] as const;

  let enabled = false;
  let bound = false;
  let dismissTimer = 0;
  let serviceRegistry: any = null;
  let serviceProviderHandle: { dispose(): void } | null = null;
  let cancelSelectionRestore: (() => void) | null = null;
  let listboxRoot: HTMLUListElement | null = null;

  const state = {
    isOpen: false,
    suggestions: [] as Suggestion[],
    highlightedIndex: 0,
    position: null as null | { top: number; left: number }
  };
  const contextState = { current: null as SuggestionContext | null };
  const pendingWrapSelection = { current: null as WrapSelection | null };

  const currentRoute = () => window.location.pathname + window.location.search;

  function isQuickTextarea(target: EventTarget | null): target is HTMLTextAreaElement {
    return target instanceof HTMLTextAreaElement && target.matches(QUICK_REGION_TEXTAREA_SELECTOR);
  }

  function editableQuickTextarea(target: EventTarget | null): HTMLTextAreaElement | null {
    return isQuickTextarea(target) && !target.disabled && !target.readOnly ? target : null;
  }

  function getSupportedControl(target: EventTarget | null): TextControl | null {
    if (isQuickTextarea(target)) return editableQuickTextarea(target);
    const control = getEditorControlFromTarget(target);
    return control && !control.readOnly ? control : null;
  }

  /** Index of the suggestion option under `target`; null when outside the listbox options. */
  function findOptionIndex(target: EventTarget | null): number | null {
    const option = (target as Element | null)?.closest?.(OPTION_SELECTOR);
    return option instanceof HTMLElement ? Number(option.dataset.quickRegionSuggestionIndex || '-1') : null;
  }

  function setTextareaSelection(textarea: TextControl, start: number, end: number) {
    try {
      textarea.setSelectionRange(start, end, 'none');
    } catch {
      // Ignore selection failures while Babel is re-rendering the controlled textarea.
    }
  }

  /** Writes `value` and places the selection; false when the control refused the write. */
  function applyEdit(textarea: TextControl, value: string, start: number, end: number, inputType: string): boolean {
    if (!textarea.isConnected || textarea.readOnly) return false;
    if (isEditorControl(textarea)) return textarea.replaceValue(value, { start, end, focus: true });
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) {
      setter.call(textarea, value);
    } else {
      textarea.value = value;
    }
    textarea.focus({ preventScroll: true });
    setTextareaSelection(textarea, start, end);
    textarea.dispatchEvent(
      typeof InputEvent === 'function'
        ? new InputEvent('input', { bubbles: true, cancelable: false, data: null, inputType })
        : new Event('input', { bubbles: true, cancelable: false })
    );
    restoreSelectionStably(textarea, start, end, value);
    return true;
  }

  function copyTextWithTemporaryTextarea(text: string, restoreTarget: TextControl, start: number, end: number) {
    const activeElement = document.activeElement;
    const scratch = document.createElement('textarea');
    scratch.value = text;
    scratch.tabIndex = -1;
    scratch.setAttribute('aria-hidden', 'true');
    Object.assign(scratch.style, { position: 'fixed', left: '-9999px', top: '0', opacity: '0' });

    document.body.appendChild(scratch);
    try {
      scratch.focus({ preventScroll: true });
      scratch.select();
      document.execCommand('copy');
    } catch {
      // Clipboard writes are best-effort in page-world script contexts.
    } finally {
      scratch.remove();
      if (restoreTarget.isConnected) {
        restoreTarget.focus({ preventScroll: true });
        setTextareaSelection(restoreTarget, start, end);
      } else if (activeElement instanceof HTMLElement) {
        activeElement.focus({ preventScroll: true });
      }
    }
  }

  function writeRemovedTagPartToClipboard(text: string, textarea: TextControl, start: number, end: number) {
    if (typeof navigator.clipboard?.writeText !== 'function') {
      copyTextWithTemporaryTextarea(text, textarea, start, end);
      return;
    }
    void navigator.clipboard.writeText(text).catch(() => {
      if (textarea.isConnected && !textarea.readOnly &&
          document.activeElement === controlElement(textarea) &&
          textarea.selectionStart === start && textarea.selectionEnd === end) {
        copyTextWithTemporaryTextarea(text, textarea, start, end);
      }
    });
  }

  function removeAngleTagPartOnBackspace(textarea: TextControl, event: KeyboardEvent) {
    if (!shouldHandleAngleTagPartBackspaceEvent(event)) return false;
    const edit = getAngleTagPartBackspaceEdit(textarea.value, textarea.selectionStart, textarea.selectionEnd, {
      skipAdjacentSuffix: event.ctrlKey
    });
    if (!edit) return false;

    consume(event);
    if (!applyEdit(textarea, edit.nextValue, edit.selectionStart, edit.selectionEnd, 'deleteContentBackward')) {
      return false;
    }
    writeRemovedTagPartToClipboard(edit.removedText, textarea, edit.selectionStart, edit.selectionEnd);
    dismiss();
    return true;
  }

  function restoreSelectionStably(textarea: HTMLTextAreaElement, start: number, end: number, expectedValue: string) {
    cancelSelectionRestore?.();
    if (!textarea.isConnected || document.activeElement !== textarea) {
      return;
    }

    // The input dispatch may synchronously commit a controlled value and move
    // the caret. Correct that commit, but never reclaim focus from another edit.
    setTextareaSelection(textarea, start, end);
    const { value, selectionStart, selectionEnd, selectionDirection } = textarea;
    if (value === expectedValue) {
      return;
    }

    let remaining = SELECTION_RESTORE_FRAMES;
    let frame = 0;
    const canRestore = () => {
      if (!textarea.isConnected || document.activeElement !== textarea) {
        return false;
      }
      if (textarea.value !== value) {
        // A deferred controlled commit sets the intended value and collapses
        // selection at its end. An intervening input event cancels this first.
        return textarea.value === expectedValue &&
          textarea.selectionStart === expectedValue.length &&
          textarea.selectionEnd === expectedValue.length;
      }
      return textarea.selectionStart === selectionStart &&
        textarea.selectionEnd === selectionEnd &&
        textarea.selectionDirection === selectionDirection;
    };
    const onSelectionChange = () => {
      // Selection events are queued, including our own setSelectionRange calls.
      // Compare the live range, not event trust or a timeout-based suppression.
      if (!canRestore()) {
        cancel();
      }
    };
    const cancel = () => {
      window.cancelAnimationFrame(frame);
      for (const [type, listener] of listeners) {
        document.removeEventListener(type, listener, true);
      }
      if (cancelSelectionRestore === cancel) {
        cancelSelectionRestore = null;
      }
    };
    const listeners: Array<[string, () => void]> = [
      ...SELECTION_RESTORE_INTENT_EVENTS.map((type): [string, () => void] => [type, cancel]),
      ['select', onSelectionChange],
      ['selectionchange', onSelectionChange]
    ];
    const apply = () => {
      if (cancelSelectionRestore !== cancel) {
        return;
      }
      // Check before writing too: select-all may precede its selection event.
      if (!canRestore()) {
        cancel();
      } else if (textarea.value !== value) {
        cancel();
        setTextareaSelection(textarea, start, end);
      } else if (--remaining > 0) {
        frame = window.requestAnimationFrame(apply);
      } else {
        cancel();
      }
    };

    cancelSelectionRestore = cancel;
    for (const [type, listener] of listeners) {
      document.addEventListener(type, listener, true);
    }
    frame = window.requestAnimationFrame(apply);
  }

  function clearDismissTimer() {
    window.clearTimeout(dismissTimer);
    dismissTimer = 0;
  }

  function dismiss() {
    clearDismissTimer();
    state.isOpen = false;
    state.suggestions = [];
    state.highlightedIndex = 0;
    state.position = null;
    contextState.current = null;
    renderListbox();
  }

  function scheduleDismiss() {
    clearDismissTimer();
    dismissTimer = window.setTimeout(() => {
      dismissTimer = 0;
      dismiss();
    }, DISMISS_DELAY_MS);
  }

  function getCaretPosition(textarea: TextControl, index: number, suggestionCount: number) {
    const popupHeight = 28 * Math.min(suggestionCount, 5) + 8;
    if (isEditorControl(textarea)) {
      const rect = textarea.getCaretRect(index) || controlElement(textarea).getBoundingClientRect();
      return {
        top: Math.max(10, rect.bottom + popupHeight > window.innerHeight ? rect.top - popupHeight : rect.bottom),
        left: Math.max(10, Math.min(rect.left, window.innerWidth - 190))
      };
    }

    const mirror = document.createElement('div');
    try {
      const computed = window.getComputedStyle(textarea);
      Object.assign(mirror.style, {
        position: 'absolute',
        visibility: 'hidden',
        overflow: 'hidden',
        width: `${textarea.clientWidth}px`
      });
      for (const prop of MIRROR_STYLE_PROPS) {
        mirror.style[prop] = computed[prop];
      }
      if ((textarea.dir || document.documentElement.dir || '').toLowerCase() === 'rtl') {
        mirror.style.direction = 'rtl';
        mirror.style.textAlign = 'right';
      }

      mirror.appendChild(document.createTextNode(textarea.value.substring(0, index)));
      const marker = document.createElement('span');
      marker.textContent = '\u200b';
      mirror.appendChild(marker);
      document.body.appendChild(mirror);

      const textareaRect = textarea.getBoundingClientRect();
      const mirrorRect = mirror.getBoundingClientRect();
      const markerRect = marker.getBoundingClientRect();
      const top = textareaRect.top + (markerRect.top - mirrorRect.top) - textarea.scrollTop;
      const left = textareaRect.left + (markerRect.left - mirrorRect.left) - textarea.scrollLeft;
      return {
        top: Math.max(10, top + 14 + popupHeight > window.innerHeight ? top - 2 - popupHeight : top + 14),
        left: Math.max(10, left + 180 > window.innerWidth ? window.innerWidth - 190 : left)
      };
    } finally {
      mirror.remove();
    }
  }

  function getSuggestions(context: QuickRegionTagContext, partial: string, data: QuickRegionVocabulary): Suggestion[] {
    const query = partial.toLowerCase();
    const matching = (values: string[]) => values
      .filter((value) => value.toLowerCase().startsWith(query))
      .sort((left, right) => left.localeCompare(right))
      .slice(0, MAX_SUGGESTIONS);

    switch (context.type) {
      case 'bracket':
        return matching(data.bracketTags).map((label) => ({
          label,
          insertText: `${context.open}${label}${context.close}`,
          type: 'bracket'
        }));
      case 'style':
        return matching(data.styleTags).map((label) => ({
          label,
          insertText: `<${label}> </${label}>`,
          type: 'style'
        }));
      case 'curly':
        return matching(data.curlyTags).map((label) => ({
          label: label.trim(),
          insertText: `{${label}}`,
          type: label.trim() === 'PRO:' ? 'pro' : 'mis'
        }));
      default:
        return [];
    }
  }

  function findTriggerContext(textBeforeCursor: string, { openMap, stopSet }: QuickRegionVocabulary) {
    for (let index = textBeforeCursor.length - 1; index >= 0; index -= 1) {
      const char = textBeforeCursor[index];
      const context = openMap.get(char);
      if (context) {
        const partial = textBeforeCursor.slice(index + 1);
        if (partial.includes(context.close) || (context.type === 'style' && partial.includes('/'))) {
          return null;
        }
        return { context, partial };
      }

      if (stopSet.has(char)) {
        break;
      }
    }

    return null;
  }

  function renderListbox(textarea = getSupportedControl(document.activeElement)) {
    if (!state.isOpen || !state.position || !state.suggestions.length || !textarea) {
      listboxRoot?.remove();
      listboxRoot = null;
      document.removeEventListener('mousemove', mouseMoveListener, true);
      return;
    }

    const root = ensureListboxRoot(textarea);
    const host = root.parentElement;
    let { top, left } = state.position;
    if (host && host !== document.body) {
      // Native dialogs are translated (and animate with scale), so their
      // absolute children use local padding-box rather than viewport coordinates.
      const rect = host.getBoundingClientRect();
      const scaleX = host.offsetWidth ? rect.width / host.offsetWidth : 1;
      const scaleY = host.offsetHeight ? rect.height / host.offsetHeight : 1;
      left = (left - rect.left) / (scaleX || 1) + host.scrollLeft - host.clientLeft;
      top = (top - rect.top) / (scaleY || 1) + host.scrollTop - host.clientTop;
    }

    document.addEventListener('mousemove', mouseMoveListener, true);
    Object.assign(root.style, { display: 'block', top: `${top}px`, left: `${left}px` });

    const fragment = document.createDocumentFragment();
    state.suggestions.forEach((suggestion, index) => {
      const item = document.createElement('li');
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', index === state.highlightedIndex ? 'true' : 'false');
      item.dataset.quickRegionSuggestionIndex = String(index);
      item.className = 'bui-menu-item';

      const label = document.createElement('span');
      label.className = 'bui-code';
      label.textContent = suggestion.label;
      item.appendChild(label);
      fragment.appendChild(item);
    });

    root.replaceChildren(fragment);
  }

  function ensureListboxRoot(textarea: TextControl | null = null) {
    const host = textarea ? controlElement(textarea).closest<HTMLElement>('[role="dialog"], dialog') ?? document.body : document.body;
    if (listboxRoot?.parentElement === host && listboxRoot.isConnected) {
      return listboxRoot;
    }
    // A body-hosted root may have been hidden by the native modal manager.
    // Recreate it in the new owner instead of carrying aria-hidden across hosts.
    listboxRoot?.remove();

    const root = document.createElement('ul');
    root.setAttribute('role', 'listbox');
    root.setAttribute(LISTBOX_ATTR, 'true');
    root.className = 'bui-menu';
    themeRoot(root, 'white');
    Object.assign(root.style, {
      display: 'none',
      position: host === document.body ? 'fixed' : 'absolute',
      pointerEvents: 'auto',
      zIndex: '2147483647',
      maxHeight: '140px',
      minWidth: '180px',
      overflowY: 'auto'
    });
    host.appendChild(root);
    listboxRoot = root;
    return root;
  }

  function showSuggestions(textarea: TextControl, suggestions: Suggestion[], context: SuggestionContext) {
    clearDismissTimer();
    state.isOpen = true;
    state.suggestions = suggestions;
    state.highlightedIndex = 0;
    state.position = getCaretPosition(textarea, context.cursorPosition, suggestions.length);
    contextState.current = context;
    renderListbox(textarea);
  }

  function beginStyleWrap(textarea: TextControl): boolean {
    const nativeState = isEditorControl(textarea) ? textarea.state : null;
    const selectionStart = nativeState?.start ?? textarea.selectionStart;
    const selectionEnd = nativeState?.end ?? textarea.selectionEnd;
    if (selectionStart === selectionEnd) return false;
    const fullText = nativeState?.text ?? textarea.value;
    const wrapSelection = {
      textarea, fullText, selectionStart, selectionEnd,
      selectedText: fullText.slice(selectionStart, selectionEnd)
    };
    const data = readQuickRegionVocabulary();
    const suggestions = data ? getSuggestions(STYLE_TAG_CONTEXT, '', data) : [];
    if (!suggestions.length) {
      dismiss();
      return false;
    }

    showSuggestions(textarea, suggestions, {
      owner: textarea,
      route: currentRoute(),
      context: STYLE_TAG_CONTEXT,
      partial: '',
      triggerIndex: selectionStart,
      cursorPosition: selectionStart,
      fullText,
      wrapSelection
    });
    pendingWrapSelection.current = wrapSelection;
    textarea.setSelectionRange(selectionStart, selectionStart);
    return true;
  }

  function openForTextarea(textarea: TextControl) {
    const data = textarea.readOnly || !textarea.isConnected ? null : readQuickRegionVocabulary();
    if (!data) {
      dismiss();
      return;
    }

    const cursorPosition = textarea.selectionStart;
    const textBeforeCursor = textarea.value.substring(0, cursorPosition);
    const trigger = findTriggerContext(textBeforeCursor, data);
    const suggestions = trigger ? getSuggestions(trigger.context, trigger.partial, data) : [];
    if (!trigger || !suggestions.length) {
      dismiss();
      return;
    }

    const triggerIndex = textBeforeCursor.length - trigger.partial.length - 1;
    const isStyle = trigger.context.type === 'style';
    const pending = pendingWrapSelection.current;
    showSuggestions(textarea, suggestions, {
      owner: textarea,
      route: currentRoute(),
      context: trigger.context,
      partial: trigger.partial,
      triggerIndex,
      cursorPosition,
      fullText: textarea.value,
      // The pending wrap snapshot is reused only while the text around the trigger is unchanged.
      wrapSelection: isStyle && pending && sameControl(pending.textarea, textarea) &&
        pending.selectionStart === triggerIndex &&
        textarea.value.slice(0, triggerIndex) + textarea.value.slice(cursorPosition) === pending.fullText ? pending : null
    });
    if (!isStyle) {
      pendingWrapSelection.current = null;
    }
  }

  function insertSuggestion(textarea: TextControl, suggestionIndex: number) {
    const suggestion = state.suggestions[suggestionIndex];
    const context = contextState.current;
    if (!suggestion || !context || !sameControl(context.owner, textarea) || context.route !== currentRoute() ||
        textarea.readOnly || !textarea.isConnected || textarea.value !== context.fullText) {
      return false;
    }

    const { wrapSelection, triggerIndex } = context;
    const type = context.context.type;
    const before = wrapSelection
      ? wrapSelection.fullText.substring(0, wrapSelection.selectionStart)
      : context.fullText.substring(0, triggerIndex);
    const after = wrapSelection
      ? wrapSelection.fullText.substring(wrapSelection.selectionEnd)
      : context.fullText.substring(context.cursorPosition);
    const insertText = type === 'style' && wrapSelection
      ? `<${suggestion.label}> ${wrapSelection.selectedText} </${suggestion.label}>`
      : suggestion.insertText;
    // Style tags leave the caret inside "<label> |"; curly tags before the closing brace.
    const caret = type === 'style'
      ? (wrapSelection ? before.length + insertText.length : triggerIndex + suggestion.label.length + 3)
      : triggerIndex + insertText.length - (type === 'curly' ? 1 : 0);

    const applied = applyEdit(textarea, `${before}${insertText}${after}`, caret, caret, 'insertText');
    if (applied) {
      pendingWrapSelection.current = null;
    }
    dismiss();
    return applied;
  }

  function onBeforeInput(event: InputEvent) {
    const textarea = getSupportedControl(event.target);
    if (!textarea) {
      return;
    }

    if (event.inputType === 'insertText' && event.data === '<' && beginStyleWrap(textarea)) {
      consume(event);
      return;
    }

    if (
      pendingWrapSelection.current &&
      sameControl(pendingWrapSelection.current.textarea, textarea) &&
      event.inputType !== 'insertText' &&
      event.inputType !== 'insertCompositionText'
    ) {
      pendingWrapSelection.current = null;
    }
  }

  function onInput(event: Event) {
    // Ordinary turn completion belongs to Slate's native tag picker. Only the
    // separate quick-region dialog lacks that picker; do not render two menus.
    const textarea = editableQuickTextarea(event.target);
    if (textarea) {
      openForTextarea(textarea);
    }
  }

  function onClick(event: MouseEvent) {
    const quickTextarea = editableQuickTextarea(event.target);
    if (quickTextarea) {
      openForTextarea(quickTextarea);
      return;
    }

    const textarea = getSupportedControl(document.activeElement);
    const index = textarea ? findOptionIndex(event.target) : null;
    if (!textarea || index === null) {
      dismiss();
      return;
    }

    consume(event);
    if (index >= 0) {
      insertSuggestion(textarea, index);
    }
  }

  function onMouseDown(event: MouseEvent) {
    if (findOptionIndex(event.target) !== null) {
      clearDismissTimer();
      consume(event);
    }
  }

  function onMouseMove(event: MouseEvent) {
    const index = findOptionIndex(event.target);
    if (index === null || index < 0 || index === state.highlightedIndex) {
      return;
    }

    state.highlightedIndex = index;
    renderListbox();
  }

  function onKeyDown(event: KeyboardEvent) {
    const textarea = getSupportedControl(event.target);
    if (!textarea || event.isComposing || removeAngleTagPartOnBackspace(textarea, event)) {
      return;
    }

    // Slate consumes selected "<" on keydown and prevents beforeinput entirely.
    // Capture only selection wrapping; collapsed typing stays with its native picker.
    if (isEditorControl(textarea) && event.key === '<' &&
        !event.ctrlKey && !event.metaKey && !event.altKey && beginStyleWrap(textarea)) {
      consume(event);
      return;
    }

    const count = state.suggestions.length;
    if (!state.isOpen || !count) {
      return;
    }

    let step = 0;
    switch (event.key) {
      case 'ArrowDown':
        step = 1;
        break;
      case 'ArrowUp':
        step = count - 1;
        break;
      case 'Enter':
      case 'Tab':
      case 'Escape':
        break;
      default:
        return;
    }

    // A popup left behind by a caret move or another control no longer owns these keys.
    const context = contextState.current;
    if (event.key !== 'Escape' && (!context || !sameControl(context.owner, textarea) ||
        textarea.selectionStart !== context.cursorPosition || textarea.selectionEnd !== context.cursorPosition)) {
      dismiss();
      return;
    }

    consume(event);
    if (event.key === 'Escape') {
      dismiss();
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      insertSuggestion(textarea, state.highlightedIndex);
    } else {
      state.highlightedIndex = (state.highlightedIndex + step) % count;
      renderListbox();
    }
  }

  function onFocusOut(event: FocusEvent) {
    const nextTarget = event.relatedTarget;
    if (getSupportedControl(event.target) &&
        !(nextTarget instanceof Element && nextTarget.closest(`[${LISTBOX_ATTR}="true"]`))) {
      scheduleDismiss();
    }
  }

  function bind() {
    if (bound) {
      return;
    }

    ensureListboxRoot();
    for (const [type, listener] of documentListeners) {
      document.addEventListener(type, listener, true);
    }
    bound = true;
  }

  function unbind() {
    cancelSelectionRestore?.();
    if (!bound) {
      return;
    }

    for (const [type, listener] of documentListeners) {
      document.removeEventListener(type, listener, true);
    }
    bound = false;
    pendingWrapSelection.current = null;
    // Closing the listbox also drops its mousemove listener.
    dismiss();
  }

  function setEnabled(nextEnabled: boolean) {
    enabled = Boolean(nextEnabled);
    if (enabled) {
      bind();
    } else {
      unbind();
    }
    return enabled;
  }

  const rawImplementation = {
    setEnabled,
    isEnabled: () => enabled,
    bind,
    unbind,
    dismiss,
    openForTextarea,
    insertSuggestion,
    onBeforeInput,
    onInput,
    onClick,
    onMouseDown,
    onMouseMove,
    onKeyDown,
    onFocusOut,
    state,
    contextState,
    pendingWrapSelection
  };
  const implementation = {
    setEnabled,
    isEnabled: rawImplementation.isEnabled,
    handleBeforeInput: onBeforeInput,
    handleInput: onInput,
    handleClick: onClick,
    handleMouseDown: onMouseDown,
    handleMouseMove: onMouseMove,
    handleKeyDown: onKeyDown,
    handleFocusOut: onFocusOut,
    raw: rawImplementation
  };

  function ensureServiceProvider() {
    const registry = (window as any).BabelMods?.unsafe?.services;
    if (typeof registry?.invoke !== 'function' || typeof registry.provide !== 'function') {
      return null;
    }

    if (serviceRegistry !== registry || !serviceProviderHandle) {
      serviceProviderHandle?.dispose();
      serviceRegistry = registry;
      serviceProviderHandle = registry.provide(SERVICE_ID, implementation, {
        owner: 'builtin:quick-region-autocomplete'
      });
    }
    return registry;
  }

  function invokeService(method: string, ...args: unknown[]) {
    const registry = ensureServiceProvider();
    if (registry) {
      return registry.invoke(SERVICE_ID, method, ...args);
    }

    const operation = (implementation as Record<string, unknown>)[method];
    if (typeof operation !== 'function') {
      throw new TypeError(`Unknown ${SERVICE_ID} operation: ${String(method)}`);
    }
    return operation.apply(implementation, args);
  }

  // DOM listeners resolve the live (possibly replaced or decorated) service on every event.
  const documentListeners = Object.entries({
    beforeinput: 'handleBeforeInput',
    input: 'handleInput',
    click: 'handleClick',
    mousedown: 'handleMouseDown',
    keydown: 'handleKeyDown',
    focusout: 'handleFocusOut'
  }).map(([type, method]): [string, (event: Event) => unknown] => [type, (event) => invokeService(method, event)]);
  const mouseMoveListener = (event: Event) => invokeService('handleMouseMove', event);

  function handleToggle(event: Event) {
    const detail = (event as CustomEvent<{ enabled?: boolean }>).detail || {};
    invokeService('setEnabled', Boolean(detail.enabled));
  }

  function dispose() {
    unbind();
    serviceProviderHandle?.dispose();
    serviceProviderHandle = null;
    serviceRegistry = null;
    listboxRoot?.remove();
    listboxRoot = null;
    window.removeEventListener(QUICK_REGION_AUTOCOMPLETE_TOGGLE_EVENT, handleToggle, true);
    window.removeEventListener(BRIDGE_TEARDOWN_EVENT, dispose, true);
    delete (window as any).__babelHelperQuickRegionAutocompleteBridge;
  }

  ensureServiceProvider();
  window.addEventListener(QUICK_REGION_AUTOCOMPLETE_TOGGLE_EVENT, handleToggle, true);
  window.addEventListener(BRIDGE_TEARDOWN_EVENT, dispose, true);
  (window as any).__babelHelperQuickRegionAutocompleteBridge = {
    setEnabled: (nextEnabled: boolean) => invokeService('setEnabled', nextEnabled),
    isEnabled: () => invokeService('isEnabled'),
    implementation: rawImplementation,
    dispose
  };
})();
