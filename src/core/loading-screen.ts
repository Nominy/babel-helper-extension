/**
 * Helper's loading state for Babel's own loading screen. The startup gate (isolated world)
 * publishes it as JSON on `<html>` and announces each publication; the patched Babel loader
 * (MAIN world) renders it under Babel's animation. Dependency-free: both worlds import it.
 */
export const LOADING_SCREEN_ATTRIBUTE = 'data-babel-helper-loading';
/** Dispatched on window after each publication. */
export const LOADING_SCREEN_EVENT = 'babel-helper:loading-change';
/** Dispatched on window by the loading screen when the user presses "Continue now". */
export const LOADING_CONTINUE_EVENT = 'babel-helper:loading-continue';
/** On the loading screen's root element while Babel's patched loader is on the page. */
export const LOADING_SCREEN_MARK = 'data-babel-helper-loading-screen';
/**
 * The loading screen writes the text of a tip here, on `<html>`, once it has been on screen long
 * enough to be read, and dispatches the event on window: Helper remembers it as seen.
 */
export const LOADING_TIP_SHOWN_ATTRIBUTE = 'data-babel-helper-loading-tip-shown';
export const LOADING_TIP_SHOWN_EVENT = 'babel-helper:loading-tip-shown';

export type LoadingTipCategory = 'tip' | 'history' | 'fact' | 'humour';
export interface LoadingTip {
  category: LoadingTipCategory;
  text: string;
}
/** The category name shown above a tip. */
export const LOADING_TIP_LABELS: Record<LoadingTipCategory, string> = {
  tip: 'Совет', history: 'История', fact: 'Факт', humour: 'Юмор'
};

export interface LoadingScreenState {
  /** Helper holds the task: Babel's loader stays over the mounted editor. */
  holding: boolean;
  /** The one thing loading now; '' while only Babel is loading. */
  stage: string;
  /** Whole-task progress, 0–100; null while there is nothing to measure. */
  percent: number | null;
  /** In display order; the loading screen moves to the next one every few seconds. */
  tips: LoadingTip[];
}

/** The published state, or null when absent or not this contract. */
export function parseLoadingScreenState(raw: string | null): LoadingScreenState | null {
  if (!raw) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const { holding, stage, percent, tips } = value as Record<string, unknown>;
  if (typeof holding !== 'boolean' || typeof stage !== 'string' || !Array.isArray(tips) ||
      !(percent === null || (typeof percent === 'number' && Number.isFinite(percent)))) return null;
  const parsed: LoadingTip[] = [];
  for (const tip of tips as unknown[]) {
    if (!tip || typeof tip !== 'object') return null;
    const { category, text } = tip as Record<string, unknown>;
    if (typeof text !== 'string' || typeof category !== 'string' ||
        !Object.prototype.hasOwnProperty.call(LOADING_TIP_LABELS, category)) return null;
    parsed.push({ category: category as LoadingTipCategory, text });
  }
  return { holding, stage, percent, tips: parsed };
}
