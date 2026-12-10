import bundled from '../community/loading-tips.json';
import { CLASSIC_LAYOUTS_AVAILABLE } from './editor-mode';
import { LOADING_TIP_LABELS, type LoadingTip, type LoadingTipCategory } from './loading-screen';
import { formatShortcut, type ShortcutSettings } from './shortcuts';

/**
 * Lines shown under Babel's loading animation, one at a time (contract `babel-loading-tips-v1`).
 * The review backend serves the current set, edited in Template Lab; src/community/loading-tips.json
 * is the copy bundled with Helper (scripts/sync-community-feed.mjs copies it from the backend).
 * `{action.id}` in a line becomes the user's own key binding (src/core/shortcuts.ts); a line naming
 * a disabled or unknown action is left out.
 */
export const LOADING_TIPS_SCHEMA = 'babel-loading-tips-v1';
export const LOADING_TIPS_URL = 'https://reviewgen.ovh/community/loading-tips.json';
const MAX_TIPS = 300;
const MAX_TEXT_LENGTH = 300;
const PLACEHOLDER = /\{([a-z]+\.[A-Za-z0-9]+)\}/g;

/**
 * The document's usable lines, or null when it is not this contract or has none. A line that is
 * not one category and one line of text is dropped on its own; unknown fields are ignored.
 */
export function parseLoadingTips(value: unknown): LoadingTip[] | null {
  if (!value || typeof value !== 'object') return null;
  const { schema, tips } = value as Record<string, unknown>;
  if (schema !== LOADING_TIPS_SCHEMA || !Array.isArray(tips)) return null;
  const parsed: LoadingTip[] = [];
  for (const item of (tips as unknown[]).slice(0, MAX_TIPS)) {
    if (!item || typeof item !== 'object') continue;
    const { category, text } = item as Record<string, unknown>;
    if (typeof category !== 'string' || !Object.prototype.hasOwnProperty.call(LOADING_TIP_LABELS, category)) continue;
    if (typeof text !== 'string') continue;
    const line = text.trim();
    if (!line || line.length > MAX_TEXT_LENGTH || /[\r\n]/.test(line)) continue;
    parsed.push({ category: category as LoadingTipCategory, text: line });
  }
  return parsed.length ? parsed : null;
}

/** The set bundled with Helper, before the user's bindings are applied. A broken copy is a build defect. */
export const BUNDLED_LOADING_TIPS: readonly LoadingTip[] = (() => {
  const tips = parseLoadingTips(bundled);
  if (!tips) throw new Error('Helper’s bundled loading tips are damaged. Update Helper.');
  return tips;
})();

/** `indexes` in a random order (the array itself). */
function shuffled(indexes: number[], random: () => number): number[] {
  for (let index = indexes.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [indexes[index], indexes[other]] = [indexes[other], indexes[index]];
  }
  return indexes;
}

/**
 * What a line is remembered by once the user has seen it: its category and wording as written
 * (before key bindings), so an edited line counts as new and a rebound key does not.
 */
export function loadingTipId(tip: LoadingTip): string {
  let hash = 0x811c9dc5;
  for (const char of `${tip.category}\n${tip.text}`) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * The page's display order, drawn once per set: the lines the user has not seen yet, shuffled,
 * then the seen ones, shuffled, for a loading long enough to run out of new lines.
 */
export function orderLoadingTips(tips: readonly LoadingTip[], seen: ReadonlySet<string>, random: () => number = Math.random): number[] {
  const fresh: number[] = [], old: number[] = [];
  tips.forEach((tip, index) => (seen.has(loadingTipId(tip)) ? old : fresh).push(index));
  return [...shuffled(fresh, random), ...shuffled(old, random)];
}

/**
 * The seen lines after `id` was shown, among the lines that can be shown now (`showable`). When that
 * was the last unseen one the round is over: only `id` stays remembered, so the next round shows
 * every line again, in a new order, and does not open with the line just read.
 */
export function markLoadingTipSeen(seen: ReadonlySet<string>, id: string, showable: readonly string[]): string[] {
  const next = showable.filter(other => other === id || seen.has(other));
  return next.length === showable.length ? [id] : next;
}

/** `tip` with the user's key bindings, or null when it names a disabled or unknown action. */
export function resolveLoadingTip(tip: LoadingTip, shortcuts: ShortcutSettings | undefined): LoadingTip | null {
  if (!CLASSIC_LAYOUTS_AVAILABLE && /\{tiling\.[A-Za-z0-9]+\}/.test(tip.text)) return null;
  let disabled = false;
  const text = tip.text.replace(PLACEHOLDER, (_, id: string) => {
    const keys = formatShortcut(shortcuts, id);
    if (keys === 'Disabled') disabled = true;
    return keys;
  });
  return disabled ? null : { category: tip.category, text };
}

/** `tips` in `order` with the user's key bindings; lines naming a disabled or unknown action are dropped. */
export function resolveLoadingTips(
  tips: readonly LoadingTip[], order: readonly number[], shortcuts: ShortcutSettings | undefined
): LoadingTip[] {
  return order.map(index => resolveLoadingTip(tips[index], shortcuts)).filter((tip): tip is LoadingTip => tip !== null);
}
