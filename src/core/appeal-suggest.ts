import type { AppealKind } from './appeal';

/**
 * The review backend's suggestion for disputed changes (`POST /api/helper/appeal/suggest`): the
 * guide point each change falls under and a one-line wording. It runs on the backend's own model
 * key with a daily limit per install; nothing is sent until the person picks a change.
 */
export const APPEAL_SUGGEST_URL = 'https://reviewgen.ovh/api/helper/appeal/suggest';
const TIMEOUT_MS = 45_000;

export type AppealSuggestItem = {
  key: string; kind: AppealKind; before: string; after: string; detail?: string;
  /** A point the person already chose, with its guide text: only the wording is asked for. */
  point?: string; excerpt?: string;
};
export type AppealSuggestRequest = {
  install: string;
  points: { id: string; title: string }[];
  items: AppealSuggestItem[];
};
export type AppealSuggestion = { key: string; point: string | null; note: string };
export type AppealSuggestOutcome =
  | { ok: true; items: AppealSuggestion[]; remaining: number | null }
  | { ok: false; reason: 'limit' | 'unconfigured' | 'upstream' | 'invalid' | 'network'; retryAfterSeconds?: number };

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
const clip = (value: string, length: number) => value.length > length ? value.slice(0, length) : value;

/** The request within the endpoint's limits; text beyond them is cut, never the item dropped. */
export function appealSuggestBody(request: AppealSuggestRequest): AppealSuggestRequest {
  return {
    install: request.install,
    points: request.points.slice(0, 400).map(point => ({ id: point.id, title: clip(point.title, 160) })),
    items: request.items.slice(0, 20).map(item => ({
      key: item.key, kind: item.kind, before: clip(item.before, 1200), after: clip(item.after, 1200),
      ...(item.detail ? { detail: clip(item.detail, 300) } : {}),
      ...(item.point ? { point: item.point, ...(item.excerpt ? { excerpt: clip(item.excerpt, 2500) } : {}) } : {})
    }))
  };
}

export async function requestAppealSuggestions(fetchFn: Fetch, request: AppealSuggestRequest): Promise<AppealSuggestOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchFn(APPEAL_SUGGEST_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(appealSuggestBody(request)),
      credentials: 'omit', cache: 'no-store', signal: controller.signal
    });
    const body = await response.json().catch(() => null);
    if (response.status === 429) {
      return { ok: false, reason: 'limit', retryAfterSeconds: typeof body?.retryAfterSeconds === 'number' ? body.retryAfterSeconds : undefined };
    }
    if (response.status === 503) return { ok: false, reason: 'unconfigured' };
    if (response.status === 400) return { ok: false, reason: 'invalid' };
    if (!response.ok || !Array.isArray(body?.items)) return { ok: false, reason: 'upstream' };
    const offered = new Set(request.points.map(point => point.id));
    const items: AppealSuggestion[] = [];
    for (const entry of body.items) {
      if (typeof entry?.key !== 'string' || typeof entry.note !== 'string') return { ok: false, reason: 'upstream' };
      // Only a point the guide has is ever shown, whatever the answer says.
      items.push({ key: entry.key, point: typeof entry.point === 'string' && offered.has(entry.point) ? entry.point : null, note: entry.note });
    }
    return { ok: true, items, remaining: typeof body.remaining === 'number' ? body.remaining : null };
  } catch {
    return { ok: false, reason: 'network' };
  } finally {
    clearTimeout(timer);
  }
}
