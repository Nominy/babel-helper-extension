/**
 * The transcriber's appeal against a review ("Разбор проверки L2"): the reviewer's changes taken
 * from Babel's own comparison, the text of the form's comment, and the link that opens the form
 * filled in. Pure: no DOM, no network.
 */

/** A row of the page in Babel's ID order: the ID column shows index + 1 (All Tracks). */
export type AppealRow = { id: string; trackId: string; start: number; end: number };

export type AppealKind = 'text' | 'segmentation' | 'timestamp';

export type AppealChange = {
  key: string;
  kind: AppealKind;
  /** Babel's comparison speaker (`processedRecordingId` of the speaker diff). */
  speaker: string;
  /** Babel's IDs of the page's rows this change touches; empty when the page has no such row. */
  ids: number[];
  /** Annotation ids of those rows. */
  rowIds: string[];
  /** Where the change is, in seconds, on the page's version when it has the segment. */
  startSeconds: number | null;
  /** The transcriber's version and the reviewer's. */
  before: string;
  after: string;
  /** What changed, for a person and for the model: counts for segmentation, shifts for timestamps. */
  detail: string;
};

type Segment = { annotationId: string; start: number | null; end: number | null };
type Side = 'reference' | 'current';

/** Timestamp shifts below this are not listed. */
export const APPEAL_MIN_SHIFT_MS = 20;
/** The form accepts a task only from this word error rate (its first question). */
export const APPEAL_MIN_WER = 0.02;

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const finite = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;
const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim();

/**
 * Babel's row order (its `tU`): transcription annotations that have a recording and both bounds,
 * by start time. The ID column numbers this list from 1.
 */
export function babelAppealRows(annotations: readonly unknown[]): AppealRow[] {
  return annotations.map(record)
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && entry!.type === 'transcription' &&
      typeof entry!.id === 'string' && typeof entry!.processedRecordingId === 'string' &&
      finite(entry!.startTimeInSeconds) !== null && finite(entry!.endTimeInSeconds) !== null)
    .map(entry => ({ id: entry.id as string, trackId: entry.processedRecordingId as string,
      start: entry.startTimeInSeconds as number, end: entry.endTimeInSeconds as number }))
    .sort((left, right) => left.start - right.start);
}

function segments(value: unknown): Segment[] {
  return list(value).map(record).filter((entry): entry is Record<string, unknown> => Boolean(entry)).map(entry => ({
    annotationId: text(entry.annotationId), start: finite(entry.startTimeInSeconds), end: finite(entry.endTimeInSeconds)
  }));
}

function shift(milliseconds: number): string {
  const rounded = Math.round(milliseconds);
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${Math.abs(rounded)} мс`;
}

function segmentationDetail(before: number, after: number, relationship: string): string {
  if (!before && after) return after === 1 ? 'проверяющий добавил сегмент' : `проверяющий добавил сегменты: ${after}`;
  if (before && !after) return before === 1 ? 'проверяющий удалил сегмент' : `проверяющий удалил сегменты: ${before}`;
  if (before > after) return `проверяющий объединил сегменты: ${before} → ${after}`;
  if (before < after) return `проверяющий разделил сегмент: ${before} → ${after}`;
  return `сегментация изменена (${relationship})`;
}

/**
 * The reviewer's changes in Babel's comparison `payload`, as separately disputable items: text
 * and segmentation per segment mapping, a timestamp shift per segment pair. `pageActionId` names
 * the version whose rows the page shows; IDs are given for that version only.
 */
export function buildAppealChanges(payload: unknown, rows: readonly AppealRow[], pageActionId: string): AppealChange[] {
  const diff = record(payload);
  if (!diff) return [];
  const referenceLevel = finite(diff.referenceLevel), currentLevel = finite(diff.currentLevel);
  // The transcriber's version is the lower level; Babel's reference when a level is unknown.
  const mine: Side = referenceLevel !== null && currentLevel !== null && currentLevel < referenceLevel ? 'current' : 'reference';
  const theirs: Side = mine === 'reference' ? 'current' : 'reference';
  const page: Side | null = text(diff.currentReviewActionId) === pageActionId ? 'current'
    : text(diff.referenceReviewActionId) === pageActionId ? 'reference' : null;
  const idByRow = new Map(rows.map((row, index) => [row.id, index + 1]));
  const changes: AppealChange[] = [];

  list(diff.speakerDiffs).map(record).forEach((speaker, speakerIndex) => {
    if (!speaker) return;
    const speakerId = text(speaker.processedRecordingId);
    list(speaker.segmentMappings).map(record).forEach((mapping, mappingIndex) => {
      if (!mapping) return;
      const sides = { reference: segments(mapping.segmentsA), current: segments(mapping.segmentsB) };
      const texts = { reference: text(mapping.referenceText), current: text(mapping.hypothesisText) };
      const relationship = text(mapping.relationship) || 'modified';
      const onPage = page ? sides[page].filter(segment => idByRow.has(segment.annotationId)) : [];
      const located = (page ? sides[page] : []).concat(sides[mine], sides[theirs]).find(segment => segment.start !== null);
      const base = {
        speaker: speakerId, ids: onPage.map(segment => idByRow.get(segment.annotationId)!),
        rowIds: onPage.map(segment => segment.annotationId), startSeconds: located?.start ?? null,
        before: collapse(texts[mine]), after: collapse(texts[theirs])
      };
      const sameCount = sides.reference.length === sides.current.length;
      const structural = !sameCount || (relationship !== 'modified' && relationship !== 'unchanged');
      if (structural) {
        changes.push({ ...base, key: `segmentation:${speakerIndex}:${mappingIndex}`, kind: 'segmentation',
          detail: segmentationDetail(sides[mine].length, sides[theirs].length, relationship) });
        return;
      }
      if (base.before !== base.after) {
        changes.push({ ...base, key: `text:${speakerIndex}:${mappingIndex}`, kind: 'text', detail: '' });
      }
      sides[mine].forEach((segment, segmentIndex) => {
        const other = sides[theirs][segmentIndex];
        if (segment.start === null || segment.end === null || other.start === null || other.end === null) return;
        const startShift = (other.start - segment.start) * 1000, endShift = (other.end - segment.end) * 1000;
        if (Math.abs(startShift) < APPEAL_MIN_SHIFT_MS && Math.abs(endShift) < APPEAL_MIN_SHIFT_MS) return;
        const row = page ? sides[page][segmentIndex] : null;
        const id = row ? idByRow.get(row.annotationId) : undefined;
        changes.push({
          key: `timestamp:${speakerIndex}:${mappingIndex}:${segmentIndex}`, kind: 'timestamp', speaker: speakerId,
          ids: id ? [id] : [], rowIds: id ? [row!.annotationId] : [], startSeconds: row?.start ?? segment.start,
          before: base.before, after: base.after,
          detail: `начало ${shift(startShift)}, конец ${shift(endShift)}`
        });
      });
    });
  });
  return changes.sort((left, right) =>
    (left.ids[0] ?? Infinity) - (right.ids[0] ?? Infinity) || (left.startSeconds ?? 0) - (right.startSeconds ?? 0));
}

export type AppealEntry = { ids: number[]; startSeconds: number | null; point: string | null; note: string };

function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}

/**
 * The form's comment, one line per rule and wording as in its own example
 * (`ID 34, 78, 105 — п. 6.3.1: добавлен тег протяжной речи.`). A change without a row on the page
 * is named by its time.
 */
export function formatAppealComment(entries: readonly AppealEntry[]): string {
  const lines = new Map<string, { ids: Set<number>; times: Set<string>; point: string | null; note: string }>();
  for (const entry of entries) {
    const note = collapse(entry.note).replace(/[.\s]+$/, '');
    const key = `${entry.point ?? ''}\n${note}`;
    const line = lines.get(key) ?? { ids: new Set<number>(), times: new Set<string>(), point: entry.point, note };
    for (const id of entry.ids) line.ids.add(id);
    if (!entry.ids.length && entry.startSeconds !== null) line.times.add(clock(entry.startSeconds));
    lines.set(key, line);
  }
  const first = (line: { ids: Set<number> }) => line.ids.size ? Math.min(...line.ids) : Infinity;
  return [...lines.values()].sort((left, right) => first(left) - first(right)).map(line => {
    const where = [
      line.ids.size ? `ID ${[...line.ids].sort((left, right) => left - right).join(', ')}` : '',
      line.times.size ? `сегмент на ${[...line.times].join(', ')}` : ''
    ].filter(Boolean).join('; ');
    const what = [line.point ? `п. ${line.point}` : '', line.note].filter(Boolean).join(': ');
    return `${where || 'Задание'} — ${what}.`;
  }).join('\n');
}

/** Google Forms' own prefill link: the form opens with these answers and the person sends it. */
function prefilled(formId: string, answers: Record<string, string>): string {
  const query = new URLSearchParams({ usp: 'pp_url' });
  for (const [entry, value] of Object.entries(answers)) query.set(`entry.${entry}`, value);
  return `https://docs.google.com/forms/d/e/${formId}/viewform?${query}`;
}

/**
 * "Разбор проверки L2" (Library → Гугл-формы обратной связи), fields as of 2026-11-20: the WER
 * question, the task ID, the comment and the transcriber's e-mail. Google collects the sender's
 * own address when the form is sent.
 */
export function appealFormUrl(answer: { taskId: string; comment: string; email: string }): string {
  return prefilled('1FAIpQLSc5jKE5FqHt7xpUa2majhTsaFuyOTOOyZsGPZoQ489I-aWu8A', {
    429012551: 'Да', 276418039: answer.taskId, 499255013: answer.comment, 211820237: answer.email
  });
}
