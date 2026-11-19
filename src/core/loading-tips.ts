import bundled from '../community/loading-tips.json';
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

/** A shuffled order of `count` lines, drawn once per set so later publications keep it. */
export function shuffleLoadingTips(count: number, random: () => number = Math.random): number[] {
  const order = Array.from({ length: count }, (_, index) => index);
  for (let index = order.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [order[index], order[other]] = [order[other], order[index]];
  }
  return order;
}

/** `tips` in `order` with the user's key bindings; lines naming a disabled or unknown action are dropped. */
export function resolveLoadingTips(
  tips: readonly LoadingTip[], order: readonly number[], shortcuts: ShortcutSettings | undefined
): LoadingTip[] {
  const resolved: LoadingTip[] = [];
  for (const index of order) {
    const tip = tips[index];
    let disabled = false;
    const text = tip.text.replace(PLACEHOLDER, (_, id: string) => {
      const keys = formatShortcut(shortcuts, id);
      if (keys === 'Disabled') disabled = true;
      return keys;
    });
    if (!disabled) resolved.push({ category: tip.category, text });
  }
  return resolved;
}
