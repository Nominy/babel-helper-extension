import type { SkillChange, SkillRowFacts } from '../core/skill-events';

/** A transcript row as the guide reads it from the native editor snapshot. */
export interface QuestRow {
  id: string;
  speakerKey: string;
  speakerLabel: string;
  start: number | null;
  end: number | null;
  text: string;
}

/** Babel stores times as float seconds; edits round-trip within a millisecond. */
const TIME_EPSILON = 0.002;
/** A practice change is a few rows; a bound keeps progress records small. */
const MAX_CHANGE_ROWS = 200;
const MAX_TEXT_LENGTH = 20_000;

function sameTime(value: number | null | undefined, expected: number): boolean {
  return typeof value === 'number' && Math.abs(value - expected) <= TIME_EPSILON;
}

export function matchesFacts(row: QuestRow, facts: SkillRowFacts): boolean {
  return (facts.text === undefined || row.text === facts.text) &&
    (facts.start === undefined || sameTime(row.start, facts.start)) &&
    (facts.end === undefined || sameTime(row.end, facts.end));
}

/**
 * Rows of `change` that are not back yet: changed or removed rows that differ from their
 * before-values, plus created rows that still exist. Zero means the change is fully undone.
 */
export function pendingRestore(change: SkillChange, rows: readonly QuestRow[]): number {
  const byId = new Map(rows.map(row => [row.id, row]));
  let pending = 0;
  for (const facts of change.before) {
    const row = byId.get(facts.id);
    if (!row || !matchesFacts(row, facts)) pending += 1;
  }
  for (const id of change.created) if (byId.has(id)) pending += 1;
  return pending;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseRowFacts(value: unknown): SkillRowFacts | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { id, text, start, end } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !id) return null;
  if (text !== undefined && (typeof text !== 'string' || text.length > MAX_TEXT_LENGTH)) return null;
  if ((start !== undefined && !isFiniteNumber(start)) || (end !== undefined && !isFiniteNumber(end))) return null;
  if (text === undefined && start === undefined && end === undefined) return null;
  return {
    id, ...(text !== undefined ? { text } : {}), ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {})
  };
}

/** A change from an event or stored progress; anything malformed or empty is null. */
export function parseSkillChange(value: unknown): SkillChange | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { before, created } = value as Record<string, unknown>;
  if (!Array.isArray(before) || !Array.isArray(created) || before.length + created.length === 0 ||
      before.length > MAX_CHANGE_ROWS || created.length > MAX_CHANGE_ROWS) return null;
  const rows: SkillRowFacts[] = [];
  const ids = new Set<string>();
  for (const item of before) {
    const facts = parseRowFacts(item);
    if (!facts || ids.has(facts.id)) return null;
    ids.add(facts.id);
    rows.push(facts);
  }
  const made: string[] = [];
  for (const id of created) {
    if (typeof id !== 'string' || !id || ids.has(id)) return null;
    ids.add(id);
    made.push(id);
  }
  return { before: rows, created: made };
}

/** Every id the change touched. */
export function changeIds(change: SkillChange): Set<string> {
  return new Set([...change.before.map(facts => facts.id), ...change.created]);
}

function fingerprint(rows: readonly QuestRow[], keep: (row: QuestRow) => boolean): string {
  let hash = 0x811c9dc5;
  for (const row of rows) {
    if (!keep(row)) continue;
    const part = `${row.id}\u0000${row.text}\u0000${row.start}\u0000${row.end}\u0001`;
    for (let index = 0; index < part.length; index += 1) {
      hash ^= part.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return (hash >>> 0).toString(36);
}

/** A cheap fingerprint of the rows the change did not touch, to notice an extra undo of other work. */
export function otherRowsSignature(rows: readonly QuestRow[], exclude: ReadonlySet<string>): string {
  return fingerprint(rows, row => !exclude.has(row.id));
}

/** A fingerprint of the rows the change touched, to notice partial progress of an undo. */
export function touchedRowsSignature(rows: readonly QuestRow[], ids: ReadonlySet<string>): string {
  return fingerprint(rows, row => ids.has(row.id));
}

/** The neighbouring row of the same speaker in time order, as Helper's row features pick it. */
export function sameSpeakerNeighbour(rows: readonly QuestRow[], id: string, direction: 'next' | 'previous'): QuestRow | null {
  const row = rows.find(candidate => candidate.id === id);
  if (!row) return null;
  const lane = rows.filter(candidate => candidate.speakerKey === row.speakerKey)
    .sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
  const index = lane.indexOf(row);
  return lane[direction === 'next' ? index + 1 : index - 1] ?? null;
}

/** A word of the task's text a practice replacement rule can safely target. */
export function practiceWord(rows: readonly QuestRow[]): string | null {
  const counts = new Map<string, number>();
  for (const row of rows) {
    // Tags like {СКАЗ: …} and [шум] stay out: a rule must only touch plain words.
    const plain = row.text.replace(/\{[^}]*\}|\[[^\]]*\]|<[^>]*>/g, ' ');
    for (const word of plain.match(/\p{L}{4,}/gu) ?? []) {
      if (word !== word.toLowerCase()) continue;
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  // The rarest word changes the fewest rows, so its undo is the easiest to check.
  let best: string | null = null, bestCount = Infinity;
  for (const [word, count] of counts) {
    if (count < bestCount) {
      best = word;
      bestCount = count;
    }
  }
  return best;
}
