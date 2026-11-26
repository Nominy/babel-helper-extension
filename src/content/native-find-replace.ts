import {
  findBabelEditorFiber, readBabelTranscriptBindings, readBabelClassicInput, isNativeText, nativeText,
  type BabelNativeAnnotation, type BabelNativeTranscriptBindings
} from '@nominy/babel-babel-runtime';
import { findNativeDescendant, getNativeSlateEditor, indexNativeTurnFibers, serializeNativeSlate, TRANSCRIPT_EDITOR_SELECTOR } from './native-transcript';
import { resolveNativeAnnotationTransaction } from './native-annotation-transaction';
import { isBabelEditBlocked } from '../core/babel-editor-contract';
import {
  compileReplacementRules, replaceTextWithRules,
  type ReplacementRule, type ReplacementResult, type ReplacementStatus
} from '../core/replacement-rules';

interface NativeRoot { alternate?: unknown }
interface NativeFiber { stateNode?: unknown; memoizedProps?: { readOnly?: boolean; localEdits?: boolean; editor?: NativeSlateEditor; 'data-babel-classic-row'?: string } }
interface NativeSlateEditor {
  isComposing?: boolean;
  children: { children?: { text?: string; raw?: string }[] }[];
}
interface ReplacementContext {
  binding: BabelNativeTranscriptBindings;
  root: NativeRoot;
  route: string;
}
interface SegmentIdentity {
  id: string;
  recordingId: string | null;
  start: number | null;
  end: number | null;
}
/** Contents exactly as Babel stores them, so recovery restores a JSON-number content as that number. */
interface ReplacementChange { id: string; before: BabelNativeAnnotation['content']; after: BabelNativeAnnotation['content'] }
interface RecoveryReceipt {
  structure: SegmentIdentity[];
  changes: ReplacementChange[];
  count: number;
}
interface ReplacementSession {
  id: string;
  root: NativeRoot;
  route: string;
  reviewActionId: string;
  recovery: RecoveryReceipt | null;
}
interface NativeSource {
  model: string;
  live: string;
  pending: boolean;
  turn: NativeFiber | null;
}

let session: ReplacementSession | null = null;
let disposeTracking: (() => void) | null = null;
const composingTargets = new Set<Element>();

export function invalidateNativeReplacementSession(): void {
  session = null;
  composingTargets.clear();
}

/** Observe native composition only; no external extension, polling or DOM writes. */
export function installNativeReplacementTracking(): () => void {
  disposeTracking?.();
  const start = (event: Event) => {
    const target = event.target instanceof Element ? event.target.closest(TRANSCRIPT_EDITOR_SELECTOR) : null;
    const root = findBabelEditorFiber();
    if (target && root && findNativeDescendant(root, (fiber: NativeFiber) => fiber.stateNode === target)) {
      composingTargets.add(target);
    }
  };
  const end = (event: Event) => {
    const target = event.target instanceof Element ? event.target.closest(TRANSCRIPT_EDITOR_SELECTOR) : null;
    if (target) composingTargets.delete(target);
  };
  window.addEventListener('compositionstart', start, true);
  window.addEventListener('compositionend', end, true);
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener('compositionstart', start, true);
    window.removeEventListener('compositionend', end, true);
    if (disposeTracking === dispose) disposeTracking = null;
    invalidateNativeReplacementSession();
  };
  disposeTracking = dispose;
  return dispose;
}

function currentContext(): ReplacementContext {
  if (document.documentElement.getAttribute('data-babel-helper-native-find-replace') !== 'true') {
    invalidateNativeReplacementSession();
    throw new Error('native-find-replace-disabled');
  }
  const binding = readBabelTranscriptBindings(), root = findBabelEditorFiber();
  if (!root || typeof root !== 'object' || !binding?.reviewActionId || !Array.isArray(binding.annotations)) {
    invalidateNativeReplacementSession();
    throw new Error('native-find-replace-task-unavailable');
  }
  const nativeRoot: NativeRoot = root;
  const route = window.location.href;
  if (!session || session.reviewActionId !== binding.reviewActionId || session.route !== route ||
      (session.root !== nativeRoot && nativeRoot.alternate !== session.root && session.root.alternate !== nativeRoot)) {
    session = { id: crypto.randomUUID(), root: nativeRoot, route, reviewActionId: binding.reviewActionId, recovery: null };
  }
  if (binding.readOnly) {
    session.recovery = null;
    throw new Error('native-find-replace-read-only');
  }
  if (binding.panel?.mode && binding.panel.mode !== 'transcription') {
    session.recovery = null;
    throw new Error('native-find-replace-unsupported-mode');
  }
  if (findNativeDescendant(root, (fiber: NativeFiber) => fiber.memoizedProps?.editor?.isComposing === true ||
      (fiber.stateNode instanceof Element && composingTargets.has(fiber.stateNode)))) {
    throw new Error('native-find-replace-composition-active');
  }
  return { binding, root: nativeRoot, route };
}

function readStructure(binding: BabelNativeTranscriptBindings): SegmentIdentity[] {
  const ids = new Set<string>();
  const structure: SegmentIdentity[] = [];
  for (const annotation of binding.annotations) {
    if (typeof annotation.id !== 'string' || !annotation.id || ids.has(annotation.id)) {
      throw new Error('native-find-replace-annotation-identity-unavailable');
    }
    ids.add(annotation.id);
    if (annotation.type === 'transcription') structure.push({ id: annotation.id,
      recordingId: annotation.processedRecordingId, start: annotation.startTimeInSeconds, end: annotation.endTimeInSeconds });
  }
  return structure;
}

/** `turns`: one `indexNativeTurnFibers()` per pass over the rows. */
function readSource(annotation: BabelNativeAnnotation, binding: BabelNativeTranscriptBindings, turns: Map<string, NativeFiber>): NativeSource {
  if (!isNativeText(annotation.content)) throw new Error('native-find-replace-text-unavailable');
  const model = nativeText(annotation.content);
  const turn: NativeFiber | null = turns.get(annotation.id) ?? null;
  const classic = readBabelClassicInput(annotation.id);
  if (classic) {
    const state = classic.input.read();
    if (classic.readOnly) throw new Error('native-find-replace-turn-read-only');
    if (state.composing) throw new Error('native-find-replace-composition-active');
    return { model, live: state.text, pending: state.text !== model, turn };
  }
  if (findNativeDescendant(turn, (fiber: NativeFiber) => fiber.memoizedProps?.['data-babel-classic-row'] === 'true')) {
    throw new Error('native-find-replace-classic-input-unavailable');
  }
  const editor: NativeSlateEditor | null = getNativeSlateEditor(annotation.id, turn);
  if (editor?.isComposing === true) throw new Error('native-find-replace-composition-active');
  let slate = model;
  if (editor) {
    if (editor.children.length !== 1 || !Array.isArray(editor.children[0]?.children) ||
        editor.children[0].children.some(node => typeof node.text !== 'string' && typeof node.raw !== 'string')) {
      throw new Error('native-find-replace-slate-structure-unsupported');
    }
    const rendered = serializeNativeSlate(editor);
    // Babel's native turn renders a JSON-number content as an empty Slate: that
    // is the committed text, not a draft (as the runtime's pendingTextById).
    if (rendered !== '' || typeof annotation.content !== 'number') slate = rendered;
  }
  const pending = Object.prototype.hasOwnProperty.call(binding.pendingTextById || {}, annotation.id);
  const live = pending ? binding.pendingTextById[annotation.id] : slate;
  if (typeof live !== 'string') throw new Error('native-find-replace-text-unavailable');
  if (editor && live !== slate) throw new Error('native-find-replace-pending-text-changed');
  return { model, live, pending, turn };
}

function requireCommittedSource(source: NativeSource): void {
  if (isBabelEditBlocked(source.turn?.memoizedProps)) throw new Error('native-find-replace-turn-read-only');
  if (source.pending || source.live !== source.model) throw new Error('native-find-replace-pending-text-requires-blur');
  const active = document.activeElement?.closest(TRANSCRIPT_EDITOR_SELECTOR);
  if (active && source.turn && findNativeDescendant(source.turn, (fiber: NativeFiber) => fiber.stateNode === active)) {
    throw new Error('native-find-replace-pending-text-requires-blur');
  }
}

/** Only transcript structure and affected text authorize a receipt. Unrelated
 * content/metadata may change; recovery must not overwrite those native edits. */
function requireRecoverable(context: ReplacementContext, receipt: RecoveryReceipt, requireBlur: boolean): void {
  const structure = readStructure(context.binding);
  if (structure.length !== receipt.structure.length || structure.some((row, index) => {
    const expected = receipt.structure[index];
    return row.id !== expected.id || row.recordingId !== expected.recordingId || row.start !== expected.start || row.end !== expected.end;
  })) throw new Error('native-find-replace-structure-changed');
  const annotations = new Map(context.binding.annotations.map(annotation => [annotation.id, annotation]));
  const turns = indexNativeTurnFibers();
  for (const change of receipt.changes) {
    const annotation = annotations.get(change.id);
    if (!annotation) throw new Error('native-find-replace-source-changed');
    const source = readSource(annotation, context.binding, turns);
    if (source.model !== nativeText(change.after) || source.live !== nativeText(change.after)) throw new Error('native-find-replace-source-changed');
    if (isBabelEditBlocked(source.turn?.memoizedProps)) throw new Error('native-find-replace-turn-read-only');
    if (requireBlur) requireCommittedSource(source);
  }
}

/** Only drift of the affected text or structure retires a receipt; temporary states keep it. */
function isReceiptDrift(error: unknown): boolean {
  return error instanceof Error && (error.message === 'native-find-replace-source-changed' ||
    error.message === 'native-find-replace-structure-changed');
}

function refreshRecovery(context: ReplacementContext, owned: ReplacementSession): boolean {
  if (!owned.recovery) return false;
  try { requireRecoverable(context, owned.recovery, false); return true; }
  catch (error) {
    if (isReceiptDrift(error)) owned.recovery = null;
    return false;
  }
}

/** Startup check: every Babel read a replacement run makes (task, rows, Slate text, Undo command), without writing. */
export function inspectNativeReplacement(): { segmentCount: number } {
  const context = currentContext();
  const structure = readStructure(context.binding);
  const turns = indexNativeTurnFibers();
  for (const annotation of context.binding.annotations) {
    if (annotation.type === 'transcription') readSource(annotation, context.binding, turns);
  }
  resolveNativeAnnotationTransaction(context.root, context.binding);
  return { segmentCount: structure.length };
}

export function getNativeReplacementStatus(): ReplacementStatus {
  const context = currentContext();
  const owned = session!;
  return { ok: true, sessionId: owned.id, segmentCount: readStructure(context.binding).length,
    canRecover: refreshRecovery(context, owned) };
}

function changedAnnotation(annotation: BabelNativeAnnotation, content: BabelNativeAnnotation['content'], updatedAt: string): BabelNativeAnnotation {
  const metadata = annotation.metadata;
  if (metadata !== undefined && metadata !== null && (typeof metadata !== 'object' || Array.isArray(metadata))) {
    throw new Error('native-find-replace-metadata-unsupported');
  }
  return { ...annotation, content, updatedAt };
}

/** All validation completes before native history/writer mutation.
 * Like native onChangeText, text replacement does not acknowledge confidence. */
function commitChanges(context: ReplacementContext, owned: ReplacementSession, changes: ReplacementChange[],
  receipt: RecoveryReceipt | null): void {
  const before = new Map<string, BabelNativeAnnotation>(), after = new Map<string, BabelNativeAnnotation>();
  const annotations = new Map(context.binding.annotations.map(annotation => [annotation.id, annotation]));
  const updatedAt = new Date().toISOString();
  for (const change of changes) {
    const annotation = annotations.get(change.id);
    if (!annotation || annotation.type !== 'transcription' || !annotation.processedRecordingId) {
      throw new Error('native-find-replace-recording-unavailable');
    }
    before.set(change.id, { ...annotation });
    after.set(change.id, changedAnnotation(annotation, change.after, updatedAt));
  }
  const capability = resolveNativeAnnotationTransaction(context.root, context.binding);
  capability.execute({
    do() {
      capability.writeAnnotations((annotations: BabelNativeAnnotation[]) => annotations.map(annotation => after.get(annotation.id) || annotation));
    },
    undo() {
      // Native Redo may reapply the text, but must not resurrect a used receipt.
      if (session === owned && owned.recovery === receipt) owned.recovery = null;
      capability.writeAnnotations((annotations: BabelNativeAnnotation[]) => annotations.map(annotation => before.get(annotation.id) || annotation));
    }
  });
}

/** The session `currentContext()` just resolved, when the request still names it. */
function requestedSession(request: { sessionId: string }): ReplacementSession {
  if (request?.sessionId !== session!.id) throw new Error('native-find-replace-session-changed');
  return session!;
}

export function runNativeReplacementRules(request: { sessionId: string; rules: ReplacementRule[] }): ReplacementResult {
  const context = currentContext(), owned = requestedSession(request);
  const rules = compileReplacementRules(request.rules);
  const structure = readStructure(context.binding);
  const changes: ReplacementChange[] = [];
  let count = 0;
  const turns = indexNativeTurnFibers();
  for (const annotation of context.binding.annotations) {
    if (annotation.type !== 'transcription') continue;
    const source = readSource(annotation, context.binding, turns);
    const replacement = replaceTextWithRules(source.model, rules);
    // A stale model must never turn an affected pending edit into a false noop.
    const pendingAffected = source.live !== source.model && replaceTextWithRules(source.live, rules).text !== source.live;
    if (replacement.text === source.model && !pendingAffected) continue;
    requireCommittedSource(source);
    changes.push({ id: annotation.id, before: annotation.content, after: replacement.text });
    count += replacement.count;
  }
  if (!changes.length) return { ok: true, sessionId: owned.id, segmentCount: structure.length,
    canRecover: refreshRecovery(context, owned), count: 0, changedRows: 0 };
  const receipt: RecoveryReceipt = { structure, changes, count };
  commitChanges(context, owned, changes, receipt);
  owned.recovery = receipt;
  return { ok: true, sessionId: owned.id, segmentCount: structure.length, canRecover: true, count, changedRows: changes.length,
    rowsBefore: changes.map(change => ({ id: change.id, text: nativeText(change.before) })) };
}

export function recoverNativeReplacementRules(request: { sessionId: string }): ReplacementResult {
  const context = currentContext(), owned = requestedSession(request);
  const receipt = owned.recovery;
  if (!receipt) throw new Error('native-find-replace-recovery-unavailable');
  try { requireRecoverable(context, receipt, true); }
  catch (error) {
    if (isReceiptDrift(error)) owned.recovery = null;
    throw error;
  }
  const changes = receipt.changes.map(change => ({ id: change.id, before: change.after, after: change.before }));
  commitChanges(context, owned, changes, null);
  owned.recovery = null;
  return { ok: true, sessionId: owned.id, segmentCount: receipt.structure.length, canRecover: false,
    count: receipt.count, changedRows: changes.length };
}
