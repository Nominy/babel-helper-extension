/**
 * The recovered-editor bridge (MAIN) publishes Babel's editor session for the current URL as
 * JSON on `<html>` and announces each publication; isolated features read it from there.
 */
export const NATIVE_SESSION_ATTRIBUTE = 'data-babel-helper-native-session';
/** Dispatched on window after each publication; `detail` is the published JSON. */
export const NATIVE_SESSION_EVENT = 'babel-helper:native-session-change';
/** Dispatched on window when MAIN observes a same-document navigation. */
export const NATIVE_ROUTE_EVENT = 'babel-helper:native-route-change';

export interface NativeSessionPublication {
  status: 'ready' | 'unmounted' | 'error';
  reviewActionId: string;
  /** Babel blocks editing. */
  readOnly: boolean | null;
  /** Babel's "Read-only: edits are not saved" review page: editable, and nothing is saved. */
  localEdits: boolean | null;
  error: string;
  /** MAIN's session generation, bumped on each editor (re)subscription. */
  generation: number;
}

/** The publication for `href`, or null when absent, unreadable, or published for another URL. */
export function parseNativeSessionPublication(raw: string | null, href: string): NativeSessionPublication | null {
  if (!raw) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const { href: publishedHref, status, reviewActionId, readOnly, localEdits, error, generation } = value as Record<string, unknown>;
  if (publishedHref !== href || (status !== 'ready' && status !== 'unmounted' && status !== 'error')) return null;
  return {
    status,
    reviewActionId: typeof reviewActionId === 'string' ? reviewActionId : '',
    readOnly: typeof readOnly === 'boolean' ? readOnly : null,
    localEdits: typeof localEdits === 'boolean' ? localEdits : null,
    error: typeof error === 'string' ? error : '',
    generation: typeof generation === 'number' ? generation : 0
  };
}
