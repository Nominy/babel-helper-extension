import { tokenizeTranscriptText } from '../custom-linter/linter/text-context';
import {
  computeL0TimedCharacterOffset,
  type L0WordTimingToken
} from '../../services/l0-word-timing-alignment';

type AutoSegmentTextSegment = {
  id: string;
  speakerKey: string;
  startSeconds: number;
  endSeconds: number;
};

type AutoSegmentTextGroup = {
  speakerKey: string;
  fullText: string;
  segments: AutoSegmentTextSegment[];
};

type AutoSegmentTextAllocation = {
  id: string;
  text: string;
};

type AutoSegmentTextReviewMove = {
  fromIndex: number;
  toIndex: number;
  sentenceCount: number;
};

type AllocationFailure = { ok: false; reason: string; allocations: AutoSegmentTextAllocation[] };

type AllocationResult = { ok: true; fullText: string; allocations: AutoSegmentTextAllocation[] } | AllocationFailure;

export function normalizeAutoSegmentText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function compactText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, '') : '';
}

function segmentDuration(segment: AutoSegmentTextSegment): number {
  const duration = Number(segment.endSeconds) - Number(segment.startSeconds);
  return Number.isFinite(duration) && duration > 0 ? duration : 0.001;
}

/** Returns the rejection reason, or `null` for a usable single-speaker group. */
function validateGroup(group: AutoSegmentTextGroup): string | null {
  const speakerKey = typeof group?.speakerKey === 'string' ? group.speakerKey.trim() : '';
  if (!speakerKey) {
    return 'missing-speaker-key';
  }

  const segments = Array.isArray(group?.segments) ? group.segments : [];
  if (!segments.length) {
    return 'missing-segments';
  }

  for (const segment of segments) {
    if (!segment || segment.speakerKey !== speakerKey) {
      return 'mixed-speaker-group';
    }
    if (
      typeof segment.id !== 'string' ||
      !segment.id ||
      !Number.isFinite(Number(segment.startSeconds)) ||
      !Number.isFinite(Number(segment.endSeconds)) ||
      Number(segment.endSeconds) <= Number(segment.startSeconds)
    ) {
      return 'invalid-segment';
    }
  }

  return null;
}

function splitSentenceUnits(text: string): string[] {
  const source = normalizeAutoSegmentText(text);
  const units: string[] = [];
  // A unit cannot start with punctuation, so a leading ellipsis and the period after a
  // trailing tag ("{tag}.") stay with the text they touch instead of being skipped.
  const pattern = /(?:^[.!?]+)?[^.!?]+[.!?]+(?:\s*\{[^}]+\}[.!?]*)?/gu;
  let match: RegExpExecArray | null = null;
  let consumedUntil = 0;

  while ((match = pattern.exec(source))) {
    units.push(normalizeAutoSegmentText(match[0]));
    consumedUntil = pattern.lastIndex;
  }

  const tail = normalizeAutoSegmentText(source.slice(consumedUntil));
  if (tail) {
    units.push(tail);
  }

  return units;
}

function durationCost(charCount: number, duration: number, charsPerSecond: number): number {
  const expected = duration * charsPerSecond;
  const normalized = (charCount - expected) / Math.max(12, expected);
  return normalized * normalized;
}

function nearestWordBoundary(text: string, index: number, minIndex: number, maxIndex: number): number {
  const isSpace = (at: number) => /\s/u.test(text[at] || '');
  const clamped = Math.max(minIndex, Math.min(maxIndex, Math.round(index)));
  if (isSpace(clamped)) {
    return clamped;
  }

  for (let offset = 1; offset <= 80; offset += 1) {
    if (clamped - offset >= minIndex && isSpace(clamped - offset)) {
      return clamped - offset;
    }
    if (clamped + offset <= maxIndex && isSpace(clamped + offset)) {
      return clamped + offset;
    }
  }

  return clamped;
}

function floorWordBoundary(text: string, index: number, minIndex: number, maxIndex: number): number {
  const clamped = Math.max(minIndex, Math.min(maxIndex, Math.floor(index)));
  if (clamped >= maxIndex) {
    return maxIndex;
  }
  let boundary = minIndex;
  for (const token of tokenizeTranscriptText(text)) {
    if (token.start > clamped) break;
    if (token.kind !== 'space') continue;
    const candidate = Math.min(clamped, token.end - 1);
    if (candidate >= minIndex) boundary = candidate;
  }
  return boundary;
}

/** Cuts `source` into `count` normalized chunks; each cut may depend on where the previous one ended. */
function sliceChunks(source: string, count: number, nextBoundary: (index: number, cursor: number) => number): string[] {
  const chunks: string[] = [];
  let cursor = 0;
  for (let index = 0; index < count - 1; index += 1) {
    const boundary = nextBoundary(index, cursor);
    chunks.push(normalizeAutoSegmentText(source.slice(cursor, boundary)));
    cursor = boundary;
  }
  chunks.push(normalizeAutoSegmentText(source.slice(cursor)));
  return chunks;
}

export function splitAutoSegmentTextAtFloorOffset(text: string, offset: number) {
  // Timing offsets refer to the captured raw string, including its whitespace.
  const source = typeof text === 'string' ? text : '';
  const boundary = floorWordBoundary(source, offset, 0, source.length);
  const firstText = source.slice(0, boundary).trim();
  const secondText = source.slice(boundary).trim();
  const splitCount = firstText ? firstText.split(/\s+/).length : 0;
  return {
    firstText,
    secondText,
    splitCount,
    wordCount: splitCount + (secondText ? secondText.split(/\s+/).length : 0),
    source: 'ghost-cursor-timing'
  };
}

/** Estimate only when no usable clock exists; keep tag payloads and raw spacing intact. */
export function splitAutoSegmentTextByWordRatio(text: string, ratio: number) {
  const source = typeof text === 'string' ? text : '';
  const starts: number[] = [];
  let inUnit = false;
  for (const token of tokenizeTranscriptText(source)) {
    if (token.kind === 'space') { inUnit = false; continue; }
    if (!inUnit) starts.push(token.start);
    inUnit = true;
  }
  const fraction = Math.max(0, Math.min(1, Number(ratio) || 0));
  let count = Math.round(starts.length * fraction);
  if (fraction > 0 && fraction < 1 && starts.length > 1) count = Math.max(1, Math.min(starts.length - 1, count));
  const offset = count <= 0 ? 0 : count >= starts.length ? source.length : starts[count];
  return { ...splitAutoSegmentTextAtFloorOffset(source, offset), source: 'word-ratio' };
}

export function createL0TimedAutoSegmentTextAllocations(
  group: AutoSegmentTextGroup,
  tokens: readonly L0WordTimingToken[],
  options: { boundaryMode?: 'nearest' | 'floor' } = {}
): AllocationResult {
  const invalidReason = validateGroup(group);
  if (invalidReason) {
    return { ok: false, reason: invalidReason, allocations: [] };
  }

  const source = normalizeAutoSegmentText(group.fullText);
  const segments = group.segments;
  const range = {
    startSeconds: segments[0].startSeconds,
    endSeconds: segments[segments.length - 1].endSeconds
  };
  const offsets: number[] = [];
  for (let index = 1; index < segments.length; index += 1) {
    const boundaryTime = (segments[index - 1].endSeconds + segments[index].startSeconds) / 2;
    const timedOffset = computeL0TimedCharacterOffset(source, tokens, range, boundaryTime);
    if (timedOffset === null) {
      return { ok: false, reason: 'missing-timing-anchors', allocations: [] };
    }
    offsets.push(timedOffset);
  }

  const wordBoundary = options.boundaryMode === 'floor' ? floorWordBoundary : nearestWordBoundary;
  const chunks = sliceChunks(source, segments.length, (index, cursor) =>
    wordBoundary(source, offsets[index], cursor, source.length)
  );
  const allocations = segments.map((segment, index) => ({ id: segment.id, text: chunks[index] }));
  if (!validateAutoSegmentTextAllocationsPreserveText(group, allocations)) {
    return { ok: false, reason: 'timed-allocation-lost-text', allocations: [] };
  }
  return { ok: true, fullText: source, allocations };
}

function chooseSentenceChunks(source: string, segments: AutoSegmentTextSegment[]): string[] {
  const units = splitSentenceUnits(source);
  const segmentCount = segments.length;
  const unitCount = units.length;
  const durations = segments.map(segmentDuration);
  const totalDuration = durations.reduce((sum, duration) => sum + duration, 0);
  const splitByDuration = () => {
    let elapsed = 0;
    return sliceChunks(source, segmentCount, (index, cursor) => {
      elapsed += durations[index];
      const ideal = (elapsed / totalDuration) * source.length;
      return nearestWordBoundary(source, ideal, cursor, source.length - (segmentCount - index - 1));
    });
  };
  if (unitCount < segmentCount) {
    return splitByDuration();
  }

  // lengths[k]: characters of the first k units, each followed by one joining space.
  const lengths = [0];
  for (const unit of units) lengths.push(lengths[lengths.length - 1] + unit.length + 1);
  const charsPerSecond = (lengths[unitCount] - 1) / totalDuration;
  const table = Array.from({ length: segmentCount + 1 }, () => Array<number>(unitCount + 1).fill(1e12));
  const previous = Array.from({ length: segmentCount + 1 }, () => Array<number>(unitCount + 1).fill(-1));

  table[0][0] = 0;
  for (let segmentIndex = 1; segmentIndex <= segmentCount; segmentIndex += 1) {
    const maxUnits = unitCount - (segmentCount - segmentIndex);
    for (let unitEnd = segmentIndex; unitEnd <= maxUnits; unitEnd += 1) {
      for (let unitStart = segmentIndex - 1; unitStart < unitEnd; unitStart += 1) {
        const charCount = lengths[unitEnd] - lengths[unitStart] - 1;
        const cost =
          table[segmentIndex - 1][unitStart] +
          durationCost(charCount, durations[segmentIndex - 1], charsPerSecond);
        if (cost < table[segmentIndex][unitEnd]) {
          table[segmentIndex][unitEnd] = cost;
          previous[segmentIndex][unitEnd] = unitStart;
        }
      }
    }
  }

  if (previous[segmentCount][unitCount] < 0) {
    return splitByDuration();
  }

  const chunks: string[] = [];
  let cursor = unitCount;
  for (let segmentIndex = segmentCount; segmentIndex >= 1; segmentIndex -= 1) {
    const nextCursor = previous[segmentIndex][cursor];
    chunks.push(units.slice(nextCursor, cursor).join(' '));
    cursor = nextCursor;
  }

  return chunks.reverse();
}

export function validateAutoSegmentTextAllocationsPreserveText(
  group: AutoSegmentTextGroup,
  allocations: AutoSegmentTextAllocation[]
): boolean {
  return (
    Array.isArray(allocations) &&
    allocations.length === group.segments.length &&
    group.segments.every((segment, index) => allocations[index]?.id === segment.id) &&
    compactText(group.fullText) === compactText(allocations.map((allocation) => allocation.text).join(' '))
  );
}

export function createAutoSegmentTextRedistributionDraft(group: AutoSegmentTextGroup): AllocationResult {
  const invalidReason = validateGroup(group);
  if (invalidReason) {
    return { ok: false, reason: invalidReason, allocations: [] };
  }

  const fullText = normalizeAutoSegmentText(group.fullText);
  const chunks = chooseSentenceChunks(fullText, group.segments);
  const allocations = group.segments.map((segment, index) => ({ id: segment.id, text: chunks[index] }));
  if (!validateAutoSegmentTextAllocationsPreserveText(group, allocations)) {
    return { ok: false, reason: 'draft-text-mismatch', allocations: [] };
  }

  return { ok: true, fullText, allocations };
}

function applyReviewMove(chunks: string[], move: AutoSegmentTextReviewMove): boolean {
  const fromIndex = Math.round(Number(move?.fromIndex)) - 1;
  const toIndex = Math.round(Number(move?.toIndex)) - 1;
  const sentenceCount = Math.round(Number(move?.sentenceCount));
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    Math.abs(fromIndex - toIndex) !== 1 ||
    !Number.isInteger(sentenceCount) ||
    sentenceCount < 1 ||
    Math.min(fromIndex, toIndex) < 0 ||
    Math.max(fromIndex, toIndex) >= chunks.length
  ) {
    return false;
  }

  const fromUnits = splitSentenceUnits(chunks[fromIndex]);
  const toUnits = splitSentenceUnits(chunks[toIndex]);
  if (sentenceCount > fromUnits.length) {
    return false;
  }

  if (toIndex > fromIndex) {
    toUnits.unshift(...fromUnits.splice(-sentenceCount));
  } else {
    toUnits.push(...fromUnits.splice(0, sentenceCount));
  }

  chunks[fromIndex] = fromUnits.join(' ');
  chunks[toIndex] = toUnits.join(' ');
  return true;
}

export function applyAutoSegmentTextReview(
  group: AutoSegmentTextGroup,
  draftAllocations: AutoSegmentTextAllocation[],
  review: { moves?: AutoSegmentTextReviewMove[] }
): { ok: true; allocations: AutoSegmentTextAllocation[] } | AllocationFailure {
  const fail = (reason: string): AllocationFailure => ({ ok: false, reason, allocations: draftAllocations });
  if (!review || !Array.isArray(review.moves)) {
    return fail('invalid-review');
  }

  if (!validateAutoSegmentTextAllocationsPreserveText(group, draftAllocations)) {
    return fail('invalid-draft');
  }

  const chunks = draftAllocations.map((allocation) => normalizeAutoSegmentText(allocation.text));
  if (!review.moves.every((move) => applyReviewMove(chunks, move))) {
    return fail('invalid-review-move');
  }

  const allocations = group.segments.map((segment, index) => ({ id: segment.id, text: chunks[index] }));
  if (!validateAutoSegmentTextAllocationsPreserveText(group, allocations)) {
    return fail('review-text-mismatch');
  }

  return { ok: true, allocations };
}
