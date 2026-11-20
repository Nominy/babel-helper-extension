/**
 * A task reported as faulty ("Брак в задании"): what the worker marked while working, kept until
 * the task is done, and the link that opens Babel's form filled in. Pure: no DOM, no network.
 */

/** MAIN → isolated: a row's menu asked to mark the task. `detail` is the JSON of a `FaultRequest`. */
export const FAULT_REQUEST_EVENT = 'babel-helper:fault-request';
/** On `document.documentElement` while the feature is on; the row menu shows its item only then. */
export const FAULT_REPORT_ATTRIBUTE = 'data-babel-helper-fault-report';

export type FaultRequest = {
  reviewActionId: string;
  /** Babel's review level of the task: 1 for a transcriber, 2 for a reviewer; null when Babel names none. */
  level: number | null;
  /** The row the worker pointed at: Babel's ID, its speaker and start. */
  rowId: number | null;
  speaker: string;
  startSeconds: number | null;
};

export type FaultMark = FaultRequest & {
  reason: string;
  markedAt: number;
};

/** Causes the project's rules name for a faulty task; the worker may write any other. */
export const FAULT_REASONS = ['утечка канала', 'обрыв записи', 'техническая проблема'] as const;

export function parseFaultRequest(detail: unknown): FaultRequest | null {
  let value: unknown;
  try { value = typeof detail === 'string' ? JSON.parse(detail) : null; } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const request = value as Record<string, unknown>;
  if (typeof request.reviewActionId !== 'string' || !request.reviewActionId) return null;
  const number = (entry: unknown) => typeof entry === 'number' && Number.isFinite(entry) ? entry : null;
  return {
    reviewActionId: request.reviewActionId, level: number(request.level), rowId: number(request.rowId),
    speaker: typeof request.speaker === 'string' ? request.speaker : '', startSeconds: number(request.startSeconds)
  };
}

/** Where in the task the fault is: `ID 12, Speaker 1, 01:23`. */
export function faultPlace(mark: Pick<FaultRequest, 'rowId' | 'speaker' | 'startSeconds'>): string {
  const seconds = mark.startSeconds === null ? null : Math.max(0, Math.floor(mark.startSeconds));
  return [
    mark.rowId === null ? '' : `ID ${mark.rowId}`,
    mark.speaker,
    seconds === null ? '' : `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
  ].filter(Boolean).join(', ');
}

/**
 * "Брак в задании" (Library → Гугл-формы обратной связи), fields as of 2026-11-20: the review
 * level, the cause, the task ID and the confirmation that the task was worked through. Google's
 * own prefill link; the form's e-mail checkbox cannot be prefilled.
 */
export function faultFormUrl(mark: FaultMark): string {
  const place = faultPlace(mark);
  const query = new URLSearchParams({ usp: 'pp_url' });
  if (mark.level === 1 || mark.level === 2) query.set('entry.273116006', `L${mark.level}`);
  query.set('entry.289213621', place ? `${mark.reason} (${place})` : mark.reason);
  query.set('entry.1943736684', mark.reviewActionId);
  query.set('entry.1634785409', 'Да.');
  return `https://docs.google.com/forms/d/e/1FAIpQLSeIfvj3-lRI2frEcrZkOboudVeks24Xppa96bu1yULnLeOb5g/viewform?${query}`;
}
