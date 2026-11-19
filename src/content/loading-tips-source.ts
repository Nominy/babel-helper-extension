import type { LoadingTip } from '../core/loading-screen';
import { BUNDLED_LOADING_TIPS, LOADING_TIPS_SCHEMA, LOADING_TIPS_URL, parseLoadingTips } from '../core/loading-tips';

/** The last set fetched from the review backend: `{ fetchedAt, document }`. */
export const LOADING_TIPS_STORAGE_KEY = 'babel-helper:loading-tips';
const REFRESH_MS = 6 * 60 * 60 * 1000;
const TIMEOUT_MS = 8000;

type StorageArea = {
  get(key: string, callback: (items: Record<string, unknown> | undefined) => void): void;
  set(items: Record<string, unknown>, callback: () => void): void;
};
type ChromeLike = { storage?: { local?: StorageArea }; runtime?: { lastError?: { message?: string } } };
type FetchLike = (url: string, init: { signal: AbortSignal; credentials: 'omit' }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

function chromeApi(): ChromeLike | undefined {
  return (globalThis as { chrome?: ChromeLike }).chrome;
}

/** A stored record's fetch time and usable lines, or null when it is not one. */
function readStored(value: unknown): { fetchedAt: number; tips: LoadingTip[] } | null {
  if (!value || typeof value !== 'object') return null;
  const { fetchedAt, document } = value as Record<string, unknown>;
  if (typeof fetchedAt !== 'number' || !Number.isFinite(fetchedAt)) return null;
  const tips = parseLoadingTips(document);
  return tips && { fetchedAt, tips };
}

export interface LoadingTipsSource {
  /** The set this page shows: the stored one once it is read, Helper's bundled set until then. */
  tips(): readonly LoadingTip[];
}

/**
 * Loading tips for this page. The loading screen is up before anything can be fetched, so a page
 * shows the set stored by an earlier page (or the bundled one) and never swaps sets mid-screen:
 * when the stored set is older than six hours, the current one is fetched and stored for the next
 * page. No user data is sent. Offline, blocked or invalid answers leave the stored set in place.
 */
export function createLoadingTipsSource(options: {
  chrome?: ChromeLike;
  fetch: FetchLike;
  now?: () => number;
  /** The stored set replaced the bundled one. */
  onChange(): void;
}): LoadingTipsSource {
  const now = options.now ?? Date.now;
  const chrome = options.chrome ?? chromeApi();
  const storage = chrome?.storage?.local;
  let tips: readonly LoadingTip[] = BUNDLED_LOADING_TIPS;

  async function refresh(): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let document: unknown = null;
    try {
      const response = await options.fetch(LOADING_TIPS_URL, { signal: controller.signal, credentials: 'omit' });
      if (response.ok) document = await response.json();
    } catch {
      // Offline, blocked, timed out or not JSON: the stored or bundled set stays the documented source.
      return;
    } finally {
      clearTimeout(timer);
    }
    // Only the lines Helper can show are kept, never the answer as received.
    const fetched = parseLoadingTips(document);
    if (!fetched) return;
    storage?.set({ [LOADING_TIPS_STORAGE_KEY]: { fetchedAt: now(), document: { schema: LOADING_TIPS_SCHEMA, tips: fetched } } }, () => {
      const error = chrome?.runtime?.lastError;
      if (error) console.error('[Babel Helper] Could not store the loading tips:', error.message);
    });
  }

  if (!storage) {
    console.error('[Babel Helper] Extension storage is unavailable; loading tips stay the bundled set.');
    return { tips: () => tips };
  }
  storage.get(LOADING_TIPS_STORAGE_KEY, items => {
    const error = chrome?.runtime?.lastError;
    if (error) {
      console.error('[Babel Helper] Could not read the stored loading tips:', error.message);
      return;
    }
    const stored = readStored(items?.[LOADING_TIPS_STORAGE_KEY]);
    if (stored) {
      tips = stored.tips;
      options.onChange();
    }
    if (!stored || now() - stored.fetchedAt >= REFRESH_MS) void refresh();
  });
  return { tips: () => tips };
}
