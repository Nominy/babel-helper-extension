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
 * - `text`: the caret is in a text field of a task page (a segment's text first of all). The text
 *   owns the keys that type a character: no shortcut of another context takes one from it.
 * - `preview`: an editable task with a timeline selection on screen. It sits inside `session`:
 *   a key bound in both goes to `preview` while the selection is there.
 * - `session`: a task that is open for editing.
 * - `task`: a task page, also one Babel shows read-only.
 * - `page`: any dashboard page.
 * A dialog, the audio-strength control and other surfaces with their own keys are no context at
 * all: no shortcut acts there.
 */
export type ShortcutContext = 'lookup' | 'text' | 'preview' | 'session' | 'task' | 'page';
export const SHORTCUT_CONTEXT_LABELS: Record<ShortcutContext, string> = {
  lookup: 'In the lookup panel', text: 'While the caret is in text', preview: 'While a timeline selection is open',
  session: 'In a task you can edit', task: 'On a task page, also a read-only one', page: 'On any dashboard page'
};
export interface ShortcutAction {
  id: string;
  label: string;
  defaults: ShortcutBinding[];
  context: ShortcutContext;
}

const MODIFIERS: ShortcutModifier[] = ['ctrlKey', 'altKey', 'shiftKey', 'metaKey'];
function binding(code: string, modifiers: Partial<ShortcutBinding> = {}): ShortcutBinding {
  return { code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...modifiers };
}
function action(
  id: string, label: string, code: string, modifiers: Partial<ShortcutBinding> = {},
  context: ShortcutContext = 'session', also: ShortcutBinding[] = []
): ShortcutAction {
  return { id, label, defaults: [binding(code, modifiers), ...also], context };
}
export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  action('appearance.toggle', 'Toggle Website Appearance', 'KeyP', { altKey: true, shiftKey: true }, 'page'),
  action('focus.toggle', 'Pause and leave editor', 'Escape', { key: 'Escape', ignoreModifiers: MODIFIERS }),
  action('ghost.lane', 'Switch ghost cursor lane', 'Tab', {}, 'task'),
  action('row.delete', 'Delete current segment', 'KeyD'),
  action('row.mergePrevious', 'Merge with previous segment', 'ArrowUp', { key: 'ArrowUp', altKey: true, shiftKey: true }),
  action('row.mergeNext', 'Merge with next segment', 'ArrowDown', { key: 'ArrowDown', altKey: true, shiftKey: true }),
  action('row.previous', 'Focus previous segment', 'ArrowLeft', { key: 'ArrowLeft', shiftKey: true, rightShift: true }, 'task'),
  action('row.next', 'Focus next segment', 'ArrowRight', { key: 'ArrowRight', shiftKey: true, rightShift: true }, 'task'),
  action('playback.rewind', 'Rewind playback', 'KeyX', { altKey: true }),
  // Shift with a digit types a character, so the text keeps it; the second key acts while typing too.
  action('playback.faster', 'Increase playback speed', 'Digit1', { shiftKey: true }, 'session', [binding('Period', { altKey: true })]),
  action('playback.slower', 'Decrease playback speed', 'Digit2', { shiftKey: true }, 'session', [binding('Comma', { altKey: true })]),
  ...Array.from({ length: 9 }, (_, index) =>
    action(`speaker.${index + 1}`, `Switch to Speaker ${index + 1}`, `Digit${index + 1}`, { altKey: true })),
  action('speaker.reset', 'Reset speaker lanes', 'Backquote', { altKey: true, ignoreModifiers: ['shiftKey'] }),
  action('tiling.rotate', 'Rotate speakers between tiling panes', 'KeyI', { ctrlKey: true }),
  action('text.previous', 'Move text to previous segment', 'BracketLeft', { altKey: true }, 'text'),
  action('text.next', 'Move text to next segment', 'BracketRight', { altKey: true }, 'text'),
  action('number.convert', 'Convert selected number to words', 'KeyA', { altKey: true, ignoreModifiers: ['ctrlKey'] }, 'text'),
  action('lookup.selection', 'Look up selected word', 'KeyQ', { altKey: true }, 'text'),
  action('commas.fix', 'Fix commas in current segment (AI)', 'KeyZ', { altKey: true }, 'text'),
  action('lint.current', 'Fix lint in current segment', 'KeyF', { altKey: true }),
  action('lint.all', 'Fix lint in all segments', 'KeyF', { altKey: true, shiftKey: true }),
  action('warnings.acceptAll', 'Accept all linter warnings', 'KeyA', { altKey: true, shiftKey: true }),
  action('timeline.insert', 'Insert segment at caret', 'KeyC', { altKey: true }),
  action('timeline.autoSegment', 'Auto-segment visible silences', 'KeyS', { altKey: true, shiftKey: true }),
  action('timeline.transcribe', 'Transcribe current segment', 'KeyG', { altKey: true, shiftKey: true }),
  action('timeline.trimCurrent', 'Trim current segment to audio', 'KeyR', { altKey: true }),
  action('timeline.trimAll', 'Trim all segments to audio', 'KeyR', { altKey: true, shiftKey: true }),
  action('preview.cancel', 'Cancel timeline selection', 'Escape', { key: 'Escape', ignoreModifiers: MODIFIERS }, 'preview'),
  action('preview.commitLeft', 'Smart split timeline selection', 'KeyS', {}, 'preview'),
  action('preview.commit', 'Commit timeline selection', 'KeyS', { shiftKey: true }, 'preview'),
  action('preview.loop', 'Loop timeline selection', 'KeyL', {}, 'preview'),
  action('lookup.confirm', 'Lookup: use the highlighted suggestion', 'Enter', { key: 'Enter' }, 'lookup'),
  action('lookup.next', 'Lookup: next suggestion', 'Tab', { key: 'Tab' }, 'lookup', [binding('ArrowDown', { key: 'ArrowDown' })]),
  action('lookup.previous', 'Lookup: previous suggestion', 'Tab', { key: 'Tab', shiftKey: true }, 'lookup', [binding('ArrowUp', { key: 'ArrowUp' })]),
  action('lookup.cancel', 'Lookup: close the panel', 'Escape', { key: 'Escape' }, 'lookup')
];

/**
 * What is true of one key press. `contexts`: the surface and the task it happened in, from the
 * innermost, empty where no shortcut acts. `typing`: the caret is in a text field, which is the
 * `text` context; it is kept apart because finding it out asks the editor, and most key presses
 * match no shortcut.
 */
export interface KeySituation {
  readonly contexts: readonly Exclude<ShortcutContext, 'text'>[];
  readonly typing: boolean;
}

/**
 * The contexts of a key press from the facts of the page. `surface`: where it came from, when that
 * is the lookup panel or a foreign surface with its own keys (a dialog, the audio-strength control).
 * `task`: Helper's task runtime is listening; `session`: the task is open for editing.
 */
export function keyContexts(facts: { surface: 'lookup' | 'foreign' | null; task: boolean; session: boolean; preview: boolean }): KeySituation['contexts'] {
  if (facts.surface === 'lookup') return ['lookup'];
  if (facts.surface === 'foreign') return [];
  const session = facts.task && facts.session;
  return [...(session && facts.preview ? ['preview' as const] : []), ...(session ? ['session' as const] : []), ...(facts.task ? ['task' as const] : []), 'page'];
}

const CHARACTER_CODE = /^(?:Key[A-Z]|Digit[0-9]|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal|Equal|Comma)|Space|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|IntlBackslash|IntlRo|IntlYen|Semicolon|Quote|Comma|Period|Slash)$/;
/** The key press (or binding) types a character into a text field: a character key without Ctrl, Alt or Meta. */
export function typesCharacter(press: Pick<ShortcutBinding, 'code' | 'ctrlKey' | 'altKey' | 'metaKey'>): boolean {
  return !press.ctrlKey && !press.altKey && !press.metaKey && CHARACTER_CODE.test(press.code);
}

/** With the caret in text this shortcut never acts: every key it is bound to types a character there. */
export function leftToText(settings: ShortcutSettings | undefined, id: string): boolean {
  const item = ACTIONS[id], bindings = resolveBindings(settings, id);
  return Boolean(item && item.context !== 'text' && item.context !== 'lookup' && bindings?.length && bindings.every(typesCharacter));
}

/**
 * The action may act on this key press (its key bindings aside): its context is the situation's,
 * and the key is not one the text owns. A `text` shortcut needs the caret in text on a task page.
 */
export function shortcutApplies(id: string, situation: KeySituation, press: Pick<ShortcutBinding, 'code' | 'ctrlKey' | 'altKey' | 'metaKey'>): boolean {
  const item = ACTIONS[id];
  if (!item) return false;
  if (item.context === 'text') return situation.contexts.includes('task') && situation.typing;
  if (!situation.contexts.includes(item.context)) return false;
  return item.context === 'lookup' || !(typesCharacter(press) && situation.typing);
}

/** The action's entry in the table; an unknown id is a programming error. */
export function shortcutAction(id: string): ShortcutAction {
  const item = ACTIONS[id];
  if (!item) throw new Error(`Unknown shortcut action: ${id}`);
  return item;
}

/** The pairs of bindings some key press satisfies both of. */
function overlappingBindings(left: readonly ShortcutBinding[], right: readonly ShortcutBinding[]): [ShortcutBinding, ShortcutBinding][] {
  return left.flatMap(a => right.filter(b =>
    (a.key && b.key ? a.key === b.key : a.code === b.code) &&
    MODIFIERS.every(modifier => a.ignoreModifiers?.includes(modifier) || b.ignoreModifiers?.includes(modifier) || a[modifier] === b[modifier])
  ).map((b): [ShortcutBinding, ShortcutBinding] => [a, b]));
}

/** Some key press satisfies both bindings without typing a character: with Ctrl, Alt or Meta, or on a key that types nothing. */
function meetOutsideTyping([a, b]: [ShortcutBinding, ShortcutBinding]): boolean {
  const held = (item: ShortcutBinding, modifier: ShortcutModifier) => item[modifier] || Boolean(item.ignoreModifiers?.includes(modifier));
  return !CHARACTER_CODE.test(a.code) ||
    (['ctrlKey', 'altKey', 'metaKey'] as const).some(modifier => held(a, modifier) && held(b, modifier));
}

/**
 * How one shortcut's keys meet another's:
 * - `conflict`: one key press can mean both at once;
 * - `overrides` / `overridden`: both are bound to a key, and inside the inner context (a timeline
 *   selection within a task) the inner action takes it.
 */
export type ShortcutClash = 'conflict' | 'overrides' | 'overridden';

/** How `id` meets `other` under these settings; null when they never meet (different keys, the lookup panel against the rest, a key the text owns). */
export function shortcutClash(settings: ShortcutSettings | undefined, id: string, other: string): ShortcutClash | null {
  const a = ACTIONS[id], b = ACTIONS[other];
  if (!a || !b || a === b) return null;
  const shared = overlappingBindings(resolveBindings(settings, id) ?? [], resolveBindings(settings, other) ?? []);
  if (!shared.length) return null;
  if (a.context === b.context) return 'conflict';
  if (a.context === 'lookup' || b.context === 'lookup') return null;
  // A text shortcut acts only with the caret in text, and there a key that types a character is
  // never an outside shortcut's: on such a key the two never meet.
  if (a.context === 'text' || b.context === 'text') return shared.some(meetOutsideTyping) ? 'conflict' : null;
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
