export type ShortcutModifier = 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey';
export interface ShortcutBinding {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  rightShift?: boolean;
  /** Original bindings sometimes accepted extra modifiers or matched logical keys. */
  ignoreModifiers?: ShortcutModifier[];
  key?: string;
}
export type ShortcutSettings = Record<string, ShortcutBinding[] | null>;

/**
 * Where a key press happens. A shortcut belongs to one context and acts only there:
 * - `lookup`: inside the word lookup panel. Exclusive: nothing else of Helper's acts on its keys.
 * - `preview`: an editable task with a timeline selection on screen. It sits inside `session`:
 *   a key bound in both goes to `preview` while the selection is there.
 * - `session`: a task that is open for editing.
 * - `task`: a task page, also one Babel shows read-only.
 * - `page`: any dashboard page.
 * A dialog, the audio-strength control and other surfaces with their own keys are no context at
 * all: no shortcut acts there.
 */
export type ShortcutContext = 'lookup' | 'preview' | 'session' | 'task' | 'page';
/** Whether the shortcut acts while the caret is in a text field: either way, never, or only then. */
export type ShortcutTyping = 'any' | 'never' | 'only';
export const SHORTCUT_CONTEXT_LABELS: Record<ShortcutContext, string> = {
  lookup: 'In the lookup panel', preview: 'While a timeline selection is open', session: 'In a task you can edit',
  task: 'On a task page, also a read-only one', page: 'On any dashboard page'
};
export interface ShortcutAction {
  id: string;
  label: string;
  defaults: ShortcutBinding[];
  context: ShortcutContext;
  typing: ShortcutTyping;
}

const MODIFIERS: ShortcutModifier[] = ['ctrlKey', 'altKey', 'shiftKey', 'metaKey'];
function binding(code: string, modifiers: Partial<ShortcutBinding> = {}): ShortcutBinding {
  return { code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...modifiers };
}
function action(
  id: string, label: string, code: string, modifiers: Partial<ShortcutBinding> = {},
  where: { context?: ShortcutContext; typing?: ShortcutTyping; also?: ShortcutBinding[] } = {}
): ShortcutAction {
  return { id, label, defaults: [binding(code, modifiers), ...(where.also ?? [])], context: where.context ?? 'session', typing: where.typing ?? 'any' };
}
const NOT_TYPING = { typing: 'never' } as const, TYPING = { typing: 'only' } as const;
const PREVIEW = { context: 'preview' } as const, LOOKUP = { context: 'lookup' } as const;
export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  action('appearance.toggle', 'Toggle Website Appearance', 'KeyP', { altKey: true, shiftKey: true }, { context: 'page' }),
  action('focus.toggle', 'Pause and leave editor', 'Escape', { key: 'Escape', ignoreModifiers: MODIFIERS }),
  action('ghost.lane', 'Switch ghost cursor lane', 'Tab', {}, { context: 'task' }),
  action('row.delete', 'Delete current segment', 'KeyD', {}, NOT_TYPING),
  action('row.mergePrevious', 'Merge with previous segment', 'ArrowUp', { key: 'ArrowUp', altKey: true, shiftKey: true }),
  action('row.mergeNext', 'Merge with next segment', 'ArrowDown', { key: 'ArrowDown', altKey: true, shiftKey: true }),
  action('row.previous', 'Focus previous segment', 'ArrowLeft', { key: 'ArrowLeft', shiftKey: true, rightShift: true }, { context: 'task' }),
  action('row.next', 'Focus next segment', 'ArrowRight', { key: 'ArrowRight', shiftKey: true, rightShift: true }, { context: 'task' }),
  action('playback.rewind', 'Rewind playback', 'KeyX', { altKey: true }),
  action('playback.faster', 'Increase playback speed', 'Digit1', { shiftKey: true }, NOT_TYPING),
  action('playback.slower', 'Decrease playback speed', 'Digit2', { shiftKey: true }, NOT_TYPING),
  ...Array.from({ length: 9 }, (_, index) =>
    action(`speaker.${index + 1}`, `Switch to Speaker ${index + 1}`, `Digit${index + 1}`, { altKey: true })),
  action('speaker.reset', 'Reset speaker lanes', 'Backquote', { altKey: true, ignoreModifiers: ['shiftKey'] }),
  action('tiling.rotate', 'Rotate speakers between tiling panes', 'KeyI', { ctrlKey: true }),
  action('text.previous', 'Move text to previous segment', 'BracketLeft', { altKey: true }, TYPING),
  action('text.next', 'Move text to next segment', 'BracketRight', { altKey: true }, TYPING),
  action('number.convert', 'Convert selected number to words', 'KeyA', { altKey: true, ignoreModifiers: ['ctrlKey'] }, TYPING),
  action('lookup.selection', 'Look up selected word', 'KeyQ', { altKey: true }, TYPING),
  action('lint.current', 'Fix lint in current segment', 'KeyF', { altKey: true }),
  action('lint.all', 'Fix lint in all segments', 'KeyF', { altKey: true, shiftKey: true }),
  action('warnings.acceptAll', 'Accept all linter warnings', 'KeyA', { altKey: true, shiftKey: true }),
  action('timeline.insert', 'Insert segment at caret', 'KeyC', { altKey: true }),
  action('timeline.autoSegment', 'Auto-segment visible silences', 'KeyS', { altKey: true, shiftKey: true }),
  action('timeline.transcribe', 'Transcribe current segment', 'KeyG', { altKey: true, shiftKey: true }),
  action('timeline.trimCurrent', 'Trim current segment to audio', 'KeyR', { altKey: true }),
  action('timeline.trimAll', 'Trim all segments to audio', 'KeyR', { altKey: true, shiftKey: true }),
  action('preview.cancel', 'Cancel timeline selection', 'Escape', { key: 'Escape', ignoreModifiers: MODIFIERS }, PREVIEW),
  action('preview.commitLeft', 'Smart split timeline selection', 'KeyS', {}, { ...PREVIEW, ...NOT_TYPING }),
  action('preview.commit', 'Commit timeline selection', 'KeyS', { shiftKey: true }, { ...PREVIEW, ...NOT_TYPING }),
  action('preview.loop', 'Loop timeline selection', 'KeyL', {}, { ...PREVIEW, ...NOT_TYPING }),
  action('lookup.confirm', 'Lookup: use the highlighted suggestion', 'Enter', { key: 'Enter' }, LOOKUP),
  action('lookup.next', 'Lookup: next suggestion', 'Tab', { key: 'Tab' },
    { ...LOOKUP, also: [binding('ArrowDown', { key: 'ArrowDown' })] }),
  action('lookup.previous', 'Lookup: previous suggestion', 'Tab', { key: 'Tab', shiftKey: true },
    { ...LOOKUP, also: [binding('ArrowUp', { key: 'ArrowUp' })] }),
  action('lookup.cancel', 'Lookup: close the panel', 'Escape', { key: 'Escape' }, LOOKUP)
];

/** What is true of one key press; `contexts` from the innermost, empty where no shortcut acts. */
export interface KeySituation {
  readonly contexts: readonly ShortcutContext[];
  /** The caret is in a text field. */
  readonly typing: boolean;
}

/**
 * The contexts of a key press from the facts of the page. `surface`: where it came from, when that
 * is the lookup panel or a foreign surface with its own keys (a dialog, the audio-strength control).
 * `task`: Helper's task runtime is listening; `session`: the task is open for editing.
 */
export function keyContexts(facts: { surface: 'lookup' | 'foreign' | null; task: boolean; session: boolean; preview: boolean }): ShortcutContext[] {
  if (facts.surface === 'lookup') return ['lookup'];
  if (facts.surface === 'foreign') return [];
  const session = facts.task && facts.session;
  return [...(session && facts.preview ? ['preview' as const] : []), ...(session ? ['session' as const] : []), ...(facts.task ? ['task' as const] : []), 'page'];
}

/** The action may act in this situation (its key bindings aside). */
export function shortcutApplies(id: string, situation: KeySituation): boolean {
  const item = ACTIONS[id];
  return Boolean(item) && situation.contexts.includes(item.context) &&
    (item.typing === 'any' || (item.typing === 'only') === situation.typing);
}

/** The action's entry in the table; an unknown id is a programming error. */
export function shortcutAction(id: string): ShortcutAction {
  const item = ACTIONS[id];
  if (!item) throw new Error(`Unknown shortcut action: ${id}`);
  return item;
}

/** Two bindings some key press satisfies both of. */
function bindingsOverlap(left: readonly ShortcutBinding[], right: readonly ShortcutBinding[]): boolean {
  return left.some(a => right.some(b =>
    (a.key && b.key ? a.key === b.key : a.code === b.code) &&
    MODIFIERS.every(modifier => a.ignoreModifiers?.includes(modifier) || b.ignoreModifiers?.includes(modifier) || a[modifier] === b[modifier])
  ));
}

/**
 * How one shortcut's keys meet another's:
 * - `conflict`: one key press can mean both at once;
 * - `overrides` / `overridden`: both are bound to a key, and inside the inner context (a timeline
 *   selection within a task) the inner action takes it.
 */
export type ShortcutClash = 'conflict' | 'overrides' | 'overridden';

/** How `id` meets `other` under these settings; null when they never meet (different keys, the lookup panel against the page, typing against not typing). */
export function shortcutClash(settings: ShortcutSettings | undefined, id: string, other: string): ShortcutClash | null {
  const a = ACTIONS[id], b = ACTIONS[other];
  if (!a || !b || a === b || !bindingsOverlap(resolveBindings(settings, id) ?? [], resolveBindings(settings, other) ?? [])) return null;
  if ((a.typing === 'never' && b.typing === 'only') || (a.typing === 'only' && b.typing === 'never')) return null;
  if (a.context === b.context) return 'conflict';
  if (a.context === 'lookup' || b.context === 'lookup') return null;
  if (a.context === 'preview' && b.context === 'session') return 'overrides';
  if (a.context === 'session' && b.context === 'preview') return 'overridden';
  // Only a timeline selection inside its task has a set order. Elsewhere (the page against a
  // task, a read-only-capable key against an editing one) nothing promises which acts.
  return 'conflict';
}

const MODIFIER_CODES = /^(?:Control|Alt|Shift|Meta)(?:Left|Right)$/;
const VALID_CODE = /^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Arrow(?:Left|Right|Up|Down)|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal|Enter|Equal|Comma)|Escape|Tab|Space|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|IntlBackslash|IntlRo|IntlYen|Semicolon|Quote|Comma|Period|Slash|CapsLock|NumLock|ScrollLock|Pause|PrintScreen|ContextMenu)$/;
const ACTIONS: Record<string, ShortcutAction> = Object.fromEntries(SHORTCUT_ACTIONS.map(item => [item.id, item]));
/** Saved records of renamed actions keep applying to their successor unless it has its own record. */
const RENAMED_ACTIONS: Record<string, string> = {
  'speaker.1': 'speaker.first',
  'speaker.2': 'speaker.second',
  'tiling.rotate': 'split.swapPanes'
};
export function normalizeShortcutSettings(source: unknown): ShortcutSettings {
  const result: ShortcutSettings = {};
  if (!source || typeof source !== 'object') return result;
  const has = (key: string) => Object.prototype.hasOwnProperty.call(source, key);
  for (const { id } of SHORTCUT_ACTIONS) {
    const key = has(id) ? id : RENAMED_ACTIONS[id];
    if (!key || !has(key)) continue;
    const value = (source as Record<string, unknown>)[key];
    if (value === null || (Array.isArray(value) && value.length === 0)) {
      result[id] = null;
      continue;
    }
    if (!Array.isArray(value)) continue;
    const normalized: ShortcutBinding[] = [];
    for (const raw of value) {
      if (!raw || typeof raw !== 'object' || typeof raw.code !== 'string' || !VALID_CODE.test(raw.code) ||
          !MODIFIERS.every(modifier => typeof raw[modifier] === 'boolean')) continue;
      const next = binding(raw.code, Object.fromEntries(MODIFIERS.map(modifier => [modifier, raw[modifier]])));
      if (raw.rightShift === true && next.shiftKey) next.rightShift = true;
      if (raw.key === raw.code) next.key = raw.key;
      if (Array.isArray(raw.ignoreModifiers)) {
        next.ignoreModifiers = MODIFIERS.filter(modifier => raw.ignoreModifiers.includes(modifier));
      }
      normalized.push(next);
    }
    // Corrupt records must not silently remove an existing shortcut.
    if (normalized.length === value.length) result[id] = normalized;
  }
  return result;
}

/** The user's bindings for an action when it has a record (null = disabled), else its defaults. */
function resolveBindings(settings: ShortcutSettings | undefined, id: string) {
  return settings && Object.prototype.hasOwnProperty.call(settings, id) ? settings[id] : ACTIONS[id]?.defaults;
}

export function matchesShortcut(settings: ShortcutSettings | undefined, id: string, event: KeyboardEvent, rightShiftPressed = false): boolean {
  const bindings = resolveBindings(settings, id);
  return Boolean(bindings?.some(item =>
    (item.key ? event.key === item.key : event.code === item.code) &&
    (!item.rightShift || rightShiftPressed) &&
    MODIFIERS.every(modifier => item.ignoreModifiers?.includes(modifier) || item[modifier] === Boolean(event[modifier]))
  ));
}

/** What a shortcut is matched against: the user's bindings and the tracked Right Shift state. */
export interface ShortcutHelper {
  config?: { shortcuts?: ShortcutSettings };
  state?: { rightShiftPressed?: boolean };
}

/** Matches against the helper's configured bindings and its tracked Right Shift state. */
export function matchesHelperShortcut(helper: ShortcutHelper, id: string, event: KeyboardEvent): boolean {
  return matchesShortcut(helper.config?.shortcuts, id, event, helper.state?.rightShiftPressed);
}

export function shortcutBindingFromEvent(event: KeyboardEvent): ShortcutBinding | null {
  if (event.isComposing || MODIFIER_CODES.test(event.code) || !VALID_CODE.test(event.code)) return null;
  return binding(event.code, { ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey, metaKey: event.metaKey });
}

export function formatShortcut(settings: ShortcutSettings | undefined, id: string): string {
  const bindings = resolveBindings(settings, id);
  if (!bindings?.length) return 'Disabled';
  const names: Record<string, string> = { Backquote: '~', BracketLeft: '[', BracketRight: ']', Space: 'Space', Minus: '-', Equal: '=', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/' };
  return bindings.map(item => [item.ctrlKey && 'Ctrl', item.altKey && 'Alt', item.shiftKey && (item.rightShift ? 'Right Shift' : 'Shift'), item.metaKey && 'Meta', names[item.code] || item.code.replace(/^(Key|Digit)/, '')].filter(Boolean).join(' + ')).join(' / ');
}
