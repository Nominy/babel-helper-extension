import { captureL0TaskGuard } from '../services/l0-timing-identity';
import { errorMessage } from '../core/error-message';
import { nativeText } from '@nominy/babel-babel-runtime';

type ReplacementRow = {
  id: string;
  lane: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
};

type ReplacementRequest = {
  requestId: string;
  rows: ReplacementRow[];
  expectedReviewActionId: string;
  expectedRows: Array<{
    rowId: string;
    processedRecordingId?: string;
    speakerKey: string;
    startSeconds: number | null;
    endSeconds: number | null;
    text: string;
    index: number;
  }>;
};

type CreatedRow = {
  id: string;
  annotationId: string;
  lane: string;
  startSeconds: number;
  endSeconds: number;
};

export type ReplacementResponse = {
  type: 'babel-gold-drafting:l0-replace-response';
  version: 1;
  requestId: string;
  ok: boolean;
  created?: CreatedRow[];
  reason?: string;
  message?: string;
};

type SnapshotRow = {
  annotationId: string;
  processedRecordingId: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
};

type TranscriptSnapshot = SnapshotRow[] & {
  // Lane alias (track label or processed recording id) -> processed recording
  // id, or null when the alias names more than one recording.
  laneBindings: Map<string, string | null>;
  reviewActionId: string;
  historyRevision: number;
  historyToken: string;
};

type PreparedRow = ReplacementRow & { processedRecordingId: string; requestIndex: number };

type MutationResult = {
  ok?: boolean;
  reason?: string;
  message?: string;
  previousHistoryRevision?: number;
  historyRevision?: number;
  previousHistoryToken?: string;
  historyToken?: string;
  verification?: Record<string, unknown> | null;
};

type ReplacementCommand = MutationResult & {
  kind: 'delete' | 'create';
  annotationId: string;
};

type BatchMutationResult = MutationResult & {
  commandInvoked?: boolean;
  commands?: ReplacementCommand[];
};

type TranscriptReplacementHelper = {
  snapshotTranscriptWithNativeBridge: () => Promise<unknown>;
  undoTranscriptWithNativeBridge: (options: Record<string, unknown>) => Promise<MutationResult>;
  replaceTranscriptWithNativeBridge: (options: Record<string, unknown>) => Promise<BatchMutationResult>;
};

function hasReplacementCapabilities(value: unknown): value is TranscriptReplacementHelper {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<TranscriptReplacementHelper>;
  return (
    typeof candidate.snapshotTranscriptWithNativeBridge === 'function' &&
    typeof candidate.undoTranscriptWithNativeBridge === 'function' &&
    typeof candidate.replaceTranscriptWithNativeBridge === 'function'
  );
}

const REQUEST_TYPE = 'babel-gold-drafting:l0-replace-request';

function response(
  requestId: string,
  ok: boolean,
  details: Omit<ReplacementResponse, 'type' | 'version' | 'requestId' | 'ok'> = {}
): ReplacementResponse {
  return { type: 'babel-gold-drafting:l0-replace-response', version: 1, requestId, ok, ...details };
}

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isFiniteNumber(value: unknown): value is number {
  return Number.isFinite(value);
}

function isTimeRange<T extends { startSeconds?: unknown; endSeconds?: unknown }>(row: T):
  row is T & { startSeconds: number; endSeconds: number } {
  return isFiniteNumber(row.startSeconds) && isFiniteNumber(row.endSeconds) &&
    row.startSeconds >= 0 && row.endSeconds > row.startSeconds;
}

function validateRequest(value: unknown):
  | { ok: true; request: ReplacementRequest }
  | { ok: false; failure: ReplacementResponse } {
  const candidate = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  const requestId = typeof candidate?.requestId === 'string' ? candidate.requestId : '';
  const invalid = (reason: string, message: string) =>
    ({ ok: false as const, failure: response(requestId, false, { reason, message }) });
  if (!candidate || candidate.type !== REQUEST_TYPE || candidate.version !== 1) {
    return invalid('invalid-request', 'Unsupported request type or version.');
  }
  if (!requestId.trim()) {
    return invalid('invalid-request-id', 'requestId must be a nonempty string.');
  }
  if (!Array.isArray(candidate.rows) || candidate.rows.length === 0) {
    return invalid('invalid-rows', 'rows must be a nonempty array.');
  }

  const ids = new Set<string>();
  const rows: ReplacementRow[] = [];
  for (let index = 0; index < candidate.rows.length; index += 1) {
    const raw = candidate.rows[index];
    if (!raw || typeof raw !== 'object') {
      return invalid('invalid-row', `rows[${index}] must be an object.`);
    }
    const row = raw as Record<string, unknown>;
    const id = trimmed(row.id);
    const lane = trimmed(row.lane);
    const text = typeof row.text === 'string' ? row.text : '';
    if (!id) return invalid('invalid-row-id', `rows[${index}].id must be nonempty.`);
    if (ids.has(id)) return invalid('duplicate-row-id', `Duplicate row id: ${id}.`);
    if (!lane) return invalid('invalid-lane', `rows[${index}].lane must be nonempty.`);
    if (!text.trim()) return invalid('invalid-text', `rows[${index}].text must be nonempty.`);
    if (!isTimeRange(row)) {
      return invalid('invalid-range', `rows[${index}] must have a finite nonnegative start and a later end.`);
    }
    ids.add(id);
    rows.push({ id, lane, startSeconds: row.startSeconds, endSeconds: row.endSeconds, text });
  }
  const isNullableFinite = (value: unknown) => value === null || isFiniteNumber(value);
  if (typeof candidate.expectedReviewActionId !== 'string' || !candidate.expectedReviewActionId.trim() ||
      !Array.isArray(candidate.expectedRows) || candidate.expectedRows.some((value) => {
        if (!value || typeof value !== 'object') return true;
        const row = value as Record<string, unknown>;
        return typeof row.rowId !== 'string' || !row.rowId ||
          typeof row.text !== 'string' || typeof row.speakerKey !== 'string' ||
          !Number.isInteger(row.index) || !isNullableFinite(row.startSeconds) || !isNullableFinite(row.endSeconds);
      })) {
    return invalid('invalid-expected-snapshot', 'The originating native task and complete transcript snapshot are required.');
  }

  return {
    ok: true,
    request: {
      requestId,
      rows,
      expectedReviewActionId: candidate.expectedReviewActionId,
      expectedRows: candidate.expectedRows as ReplacementRequest['expectedRows']
    }
  };
}

function snapshotBridgeRow(value: unknown, index: number): SnapshotRow {
  if (!value || typeof value !== 'object') {
    throw new Error(`Current transcript row ${index} is not an object.`);
  }
  const row = value as Record<string, unknown>;
  const annotationId = trimmed(row.annotationId);
  const processedRecordingId = trimmed(row.processedRecordingId);
  if (!annotationId || !processedRecordingId || !trimmed(row.speakerKey) ||
      !(trimmed(row.lane) || trimmed(row.trackLabel))) {
    throw new Error(`Current transcript row ${index} has incomplete annotation or speaker identity.`);
  }
  if (!trimmed(row.startText) || !trimmed(row.endText)) {
    throw new Error(`Current transcript row ${index} has incomplete timestamp labels.`);
  }
  if (!isTimeRange(row)) {
    throw new Error(`Current transcript row ${index} has an invalid timestamp range.`);
  }
  // Every original row is deleted: its text only proves the transcript is unchanged,
  // read as Babel's digit-only JSON-number content reads ("11"), never a reason to refuse.
  return { annotationId, processedRecordingId, startSeconds: row.startSeconds, endSeconds: row.endSeconds,
    text: nativeText(row.text) };
}

async function snapshotTranscript(helper: TranscriptReplacementHelper): Promise<TranscriptSnapshot> {
  const result = await helper.snapshotTranscriptWithNativeBridge();
  if (!result || typeof result !== 'object') {
    throw new Error('The native transcript snapshot bridge did not respond.');
  }
  const candidate = result as Record<string, unknown>;
  if (candidate.ok !== true || !Array.isArray(candidate.rows)) {
    const message = typeof candidate.message === 'string' ? candidate.message : '';
    throw new Error(message || 'The native transcript snapshot bridge failed.');
  }
  const rows = candidate.rows.map((row, index) => snapshotBridgeRow(row, index)) as TranscriptSnapshot;
  if (candidate.readOnly === true) throw new Error('The native transcript is read-only.');
  if (typeof candidate.reviewActionId !== 'string' || !candidate.reviewActionId ||
      !Number.isInteger(candidate.historyRevision) || Number(candidate.historyRevision) < 0 ||
      typeof candidate.historyToken !== 'string' || !candidate.historyToken) {
    throw new Error('The native transcript history is unavailable.');
  }
  rows.reviewActionId = candidate.reviewActionId;
  rows.historyRevision = candidate.historyRevision as number;
  rows.historyToken = candidate.historyToken;
  rows.laneBindings = new Map();
  for (const value of Array.isArray(candidate.lanes) ? candidate.lanes : []) {
    if (!value || typeof value !== 'object') continue;
    const lane = value as Record<string, unknown>;
    const id = trimmed(lane.processedRecordingId);
    if (!id) continue;
    for (const alias of [trimmed(lane.trackLabel), id]) {
      if (!alias) continue;
      const existing = rows.laneBindings.get(alias);
      if (existing === undefined) rows.laneBindings.set(alias, id);
      else if (existing !== id) rows.laneBindings.set(alias, null);
    }
  }
  return rows;
}

function prepareRows(rows: ReplacementRow[], snapshot: TranscriptSnapshot):
  | { ok: true; rows: PreparedRow[] }
  | { ok: false; reason: string; message: string } {
  const prepared: PreparedRow[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const processedRecordingId = snapshot.laneBindings.get(row.lane);
    if (processedRecordingId === undefined) {
      return { ok: false, reason: 'lane-not-found', message: `No current Babel speaker matches lane: ${row.lane}.` };
    }
    if (processedRecordingId === null) {
      return { ok: false, reason: 'lane-ambiguous', message: `Lane maps to multiple Babel speakers: ${row.lane}.` };
    }
    prepared.push({ ...row, processedRecordingId, requestIndex: index });
  }
  prepared.sort(
    (left, right) =>
      left.startSeconds - right.startSeconds ||
      left.endSeconds - right.endSeconds ||
      left.requestIndex - right.requestIndex
  );
  return { ok: true, rows: prepared };
}

// A command receipt must chain exactly from the last accepted history state:
// either an unchanged no-op (only allowed when no push was required) or a
// single push to a new token.
function nextHistory(receipt: MutationResult, revision: number, token: string, requirePush: boolean):
  { revision: number; token: string; pushed: boolean } | null {
  const { historyRevision: nextRevision, historyToken: nextToken } = receipt;
  if (receipt.reason === 'history-conflict' || receipt.reason === 'stale-transcript' ||
      receipt.previousHistoryRevision !== revision || receipt.previousHistoryToken !== token ||
      typeof nextRevision !== 'number' || typeof nextToken !== 'string' || !nextToken) {
    return null;
  }
  const pushed = nextRevision === revision + 1;
  if (pushed ? nextToken === token : requirePush || nextRevision !== revision || nextToken !== token) {
    return null;
  }
  return { revision: nextRevision, token: nextToken, pushed };
}

async function rollback(
  helper: TranscriptReplacementHelper,
  original: TranscriptSnapshot,
  historyRevision: number,
  historyToken: string,
  isCurrentTask: () => boolean
): Promise<{ errors: string[]; staleTask: boolean }> {
  while (historyRevision > original.historyRevision) {
    if (!isCurrentTask()) return { errors: [], staleTask: true };
    let result: MutationResult;
    try {
      result = await helper.undoTranscriptWithNativeBridge({
        reviewActionId: original.reviewActionId,
        expectedHistoryRevision: historyRevision,
        expectedHistoryToken: historyToken
      });
    } catch {
      return { errors: ['native undo did not respond'], staleTask: !isCurrentTask() };
    }
    if (!isCurrentTask()) return { errors: [], staleTask: true };
    if (!result?.ok || result.previousHistoryRevision !== historyRevision ||
        result.previousHistoryToken !== historyToken || result.historyRevision !== historyRevision - 1 ||
        typeof result.historyToken !== 'string' || !result.historyToken) {
      return { errors: ['native history changed; refusing to undo unrelated edits'], staleTask: false };
    }
    historyRevision = result.historyRevision;
    historyToken = result.historyToken;
  }
  return { errors: historyToken === original.historyToken ? [] : ['native history no longer matches the original snapshot'],
    staleTask: !isCurrentTask() };
}

export async function replaceTranscriptSegmentation(
  helperValue: unknown,
  value: unknown,
  isActive: () => boolean = () => true
): Promise<ReplacementResponse> {
  const validation = validateRequest(value);
  if (!validation.ok) return validation.failure;
  const { request } = validation;
  const fail = (reason: string, message: string) => response(request.requestId, false, { reason, message });
  if (!hasReplacementCapabilities(helperValue)) {
    return fail('service-unavailable', 'Editing isn’t ready yet. Reload the page.');
  }
  const helper = helperValue;
  const isCurrentTask = captureL0TaskGuard({ requireIdentity: true, includeAudioVariant: true });
  const isSameReviewTask = captureL0TaskGuard({ requireIdentity: true });
  const untouchedStaleTaskResponse = () =>
    fail('stale-task', 'The task changed. Nothing was changed. Reload the task and try again.');

  if (!isCurrentTask()) return untouchedStaleTaskResponse();
  let original: TranscriptSnapshot;
  try {
    original = await snapshotTranscript(helper);
  } catch (error) {
    if (!isCurrentTask()) return untouchedStaleTaskResponse();
    return fail('snapshot-invalid', error instanceof Error ? error.message : 'Couldn’t read the transcript.');
  }
  if (!isCurrentTask() || original.reviewActionId !== request.expectedReviewActionId) {
    return untouchedStaleTaskResponse();
  }
  if (!isActive()) return fail('service-disposed', 'Transcript replacement was cancelled before it started.');
  const expectedById = new Map(request.expectedRows.map(row => [row.rowId, row]));
  if (expectedById.size !== request.expectedRows.length || original.length !== expectedById.size ||
      original.some(row => {
        const expected = expectedById.get(row.annotationId);
        return !expected || row.processedRecordingId !== (expected.processedRecordingId || expected.speakerKey) ||
          row.startSeconds !== expected.startSeconds || row.endSeconds !== expected.endSeconds ||
          row.text !== expected.text;
      })) {
    return fail('stale-transcript', 'The transcript changed. Nothing was changed. Try again.');
  }
  const prepared = prepareRows(request.rows, original);
  if (!prepared.ok) return fail(prepared.reason, prepared.message);

  const deleteIds = original.map(row => row.annotationId).reverse();
  let result: BatchMutationResult;
  try {
    result = await helper.replaceTranscriptWithNativeBridge({
      expectedReviewActionId: original.reviewActionId,
      expectedHistoryRevision: original.historyRevision,
      expectedHistoryToken: original.historyToken,
      deleteAnnotationIds: deleteIds,
      creates: prepared.rows.map(row => ({
        processedRecordingId: row.processedRecordingId,
        startSeconds: row.startSeconds,
        endSeconds: row.endSeconds,
        text: row.text
      }))
    });
  } catch (error) {
    result = { ok: false, message: errorMessage(error) };
  }

  const receipt = (result.verification || result) as BatchMutationResult;
  const commands = receipt.commands || [];
  const created: Array<PreparedRow & { annotationId: string }> = [];
  const createdIds = new Set<string>();
  const deletedOriginalIds = new Set<string>();
  let historyRevision = original.historyRevision;
  let historyToken = original.historyToken;
  let historyConflict = false;
  for (let index = 0; index < commands.length; index++) {
    const command = commands[index];
    const deleting = index < deleteIds.length;
    const row = prepared.rows[index - deleteIds.length];
    // A final failed callback may reject without pushing a command, or throw
    // after pushing one. Both receipts retain the exact rollback boundary.
    const next = command.kind !== (deleting ? 'delete' : 'create') ||
      (deleting ? command.annotationId !== deleteIds[index] : !row || !command.annotationId ||
        createdIds.has(command.annotationId) || expectedById.has(command.annotationId))
      ? null
      : nextHistory(command, historyRevision, historyToken, result.ok === true || index < commands.length - 1);
    if (!next) {
      historyConflict = true;
      break;
    }
    historyRevision = next.revision;
    historyToken = next.token;
    if (!next.pushed) continue;
    if (deleting) {
      deletedOriginalIds.add(command.annotationId);
    } else {
      createdIds.add(command.annotationId);
      created.push({ ...row, annotationId: command.annotationId });
    }
  }
  if (receipt.previousHistoryRevision !== original.historyRevision ||
      receipt.previousHistoryToken !== original.historyToken ||
      receipt.historyRevision !== historyRevision || receipt.historyToken !== historyToken ||
      (!commands.length && receipt.commandInvoked !== false) ||
      (result.ok && commands.length !== deleteIds.length + prepared.rows.length)) {
    historyConflict = true;
  }
  const staleTask = !isCurrentTask();

  if (staleTask && !deletedOriginalIds.size && !created.length && !historyConflict && receipt.commandInvoked === false) {
    return untouchedStaleTaskResponse();
  }

  if (!result.ok || historyConflict || staleTask) {
    const report = historyConflict
      ? { errors: ['native history changed or its mutation receipt is unavailable; refusing to undo unrelated edits'], staleTask: !isSameReviewTask() }
      : await rollback(helper, original, historyRevision, historyToken, isSameReviewTask);
    if (report.staleTask) {
      return fail('stale-task',
        `The task changed midway (${deletedOriginalIds.size} segment(s) removed, `
        + `${created.length} added). Go back to the original task and check it.`);
    }
    const outcome = report.errors.length
      ? `Couldn’t fully restore: ${report.errors.join('; ')}.`
      : 'Original transcript restored.';
    if (staleTask) return fail('stale-task', `The audio changed midway. ${outcome}`);
    const failedKind = commands[commands.length - 1]?.kind || (deleteIds.length ? 'delete' : 'create');
    const detail = result.reason || result.message;
    return fail(failedKind === 'delete' ? 'delete-failed' : 'create-failed',
      `Couldn’t replace the segments${detail ? `: ${detail}` : ''} ${outcome}`);
  }

  created.sort((left, right) => left.requestIndex - right.requestIndex);
  return response(request.requestId, true, {
    created: created.map(({ id, annotationId, lane, startSeconds, endSeconds }) =>
      ({ id, annotationId, lane, startSeconds, endSeconds }))
  });
}
