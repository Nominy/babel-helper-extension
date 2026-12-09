import { errorMessage } from '../core/error-message';
import { findBabelEditorFiber, readBabelTranscriptBindings, subscribeBabelEditorCommits, nativeText,
  type BabelNativeAnnotation, type BabelNativeTranscriptBindings } from '@nominy/babel-babel-runtime';
import { compiledDependencies } from './native-memo-cache';
import { isNativeHistoryCommand } from './native-annotation-transaction';
import { BRIDGE_TEARDOWN_EVENT } from '../core/window-bridge';

interface Warning { annotationId: string; reason: string; severity: string; signal?: unknown }
interface Root { alternate?: unknown }
interface Source { text: string; recording: string | null; start: number | null; end: number | null }
interface LinterWindow extends Window {
  __babelHelperLinterBridge?: {
    recordNativeWarningAcknowledgement(annotation: BabelNativeAnnotation, reviewActionId: string, reason: string): boolean;
  };
}
let running = false;

/** The user's request no longer applies (task, permission or segment changed): not a compatibility failure. */
class WarningOutcome extends Error {
  constructor(message: string, readonly outcome: 'changed' | 'read-only' | 'busy') { super(message); }
}

function assertions(annotation: BabelNativeAnnotation): string[] {
  const metadata = annotation.metadata as { assertedWarnings?: string[] } | undefined;
  return Array.isArray(metadata?.assertedWarnings) ? metadata.assertedWarnings : [];
}
function issues(binding: BabelNativeTranscriptBindings): Warning[] {
  if (!Array.isArray(binding.transcript.lintIssues)) throw new Error('Native warning issues are unavailable');
  return binding.transcript.lintIssues;
}
function source(binding: BabelNativeTranscriptBindings, annotation: BabelNativeAnnotation): Source {
  return { text: nativeText(binding.pendingTextById[annotation.id] ?? annotation.content),
    recording: annotation.processedRecordingId, start: annotation.startTimeInSeconds, end: annotation.endTimeInSeconds };
}
/** The annotation, while its text and timing still match what the acknowledgement plan read. */
function requireSource(binding: BabelNativeTranscriptBindings, annotation: BabelNativeAnnotation | undefined, expected: Source): BabelNativeAnnotation {
  if (!annotation) throw new WarningOutcome('A warning annotation was removed', 'changed');
  const now = source(binding, annotation);
  if (now.text !== expected.text || now.recording !== expected.recording || now.start !== expected.start || now.end !== expected.end) {
    throw new WarningOutcome('A warning annotation changed during acknowledgement', 'changed');
  }
  return annotation;
}

const WARNING_ASSERTION_CONTRACT: Array<[RegExp, string]> = [
  [/\.find\(\(?\w+\)?=>\w+\.id===\w+\)/, 'segment lookup'],
  // `(r=t)?r:…` before 2026-11-25; since then an inlined `function(e,t,n){if(n)return n;…}(…,reason)`.
  [/\(\w+=\w+\)\?\w+:|function\(\w+,\w+,(\w+)\)\{if\(\1\)return \1;/, 'explicit reason'],
  // Since 2026-12-09 the write spreads a conditional `{assertedWarnings,assertedWarningInstances}`.
  [/metadata:\{\.\.\.\w+\.metadata,(?:assertedWarnings:\w+|\.\.\.\w+\.asserted\.includes\(\w+\)\?\{assertedWarnings:)/, 'assertedWarnings write']
];
const LEGACY_REASON_ADD = /\.asserted\.includes\(\w+\)\)\{?(?:var \w+;)?\w+=\[\.\.\.\w+\.asserted,\w+\]/;
// Babel now records the warning instance alongside its reason. Check that the
// same reason is added to both and that both updated values reach the native write.
const INSTANCE_REASON_WRITE =
  /(\w+)\.asserted\.includes\((\w+)\)\|\|\((\w+)=\[\.\.\.\1\.asserted,\2\],(\w+)\[\2\]=\w+\[\2\]\?\?""\),\w+\(\w+,\{\.\.\.\w+,metadata:\{\.\.\.\w+\.metadata,assertedWarnings:\3,assertedWarningInstances:\4\}/;
// 2026-12-09: an asserted reason is removed, any other reason is appended with its instance.
const CONDITIONAL_REASON_WRITE =
  /(\w+)\.asserted\.includes\((\w+)\)\?\{assertedWarnings:\1\.asserted\.filter\(\(?(\w+)\)?=>\3!==\2\),assertedWarningInstances:(\w+)\}:\{assertedWarnings:\[\.\.\.\1\.asserted,\2\],assertedWarningInstances:\{\.\.\.\4,\[\2\]:\w+\[\2\]\?\?""\}\}/;
/**
 * What acceptAllNativeWarnings relies on, proven without calling it: Babel's
 * acknowledgement callback looks the segment up in the current annotation list,
 * uses the reason it is given, and writes it into metadata.assertedWarnings,
 * which is the commit acceptAll waits for. Returns what does not hold, or ''.
 */
export function missingNativeWarningAssertionContract(editor: unknown, binding: BabelNativeTranscriptBindings): string {
  if (!Array.isArray(binding.transcript.lintIssues)) return 'transcript.lintIssues';
  const toggle = binding.controller?.toggleWarningAssertion;
  if (typeof toggle !== 'function') return 'controller.toggleWarningAssertion';
  if (toggle.length !== 2) return 'toggleWarningAssertion(annotationId, reason)';
  const callback = Function.prototype.toString.call(toggle);
  const missing = WARNING_ASSERTION_CONTRACT.filter(([pattern]) => !pattern.test(callback)).map(([, part]) => part);
  if (!LEGACY_REASON_ADD.test(callback) && !INSTANCE_REASON_WRITE.test(callback) && !CONDITIONAL_REASON_WRITE.test(callback)) {
    missing.push('reason added');
  }
  if (missing.length) return missing.join(', ');
  // The compiled scope's dependencies (2026-12-09): warning reasons, the current annotation list
  // and the history-backed update command, in any order.
  const current = compiledDependencies(editor, toggle, 3).some(dependencies =>
    dependencies.filter(value => value === binding.annotations).length === 1 &&
    dependencies.filter(isNativeHistoryCommand).length === 1);
  if (!current) return 'current annotation list';
  return '';
}

/** Use the native history-backed assertion callback, even for unmounted issue cards.
 * Each callback closes over one committed annotation list: await its real commit
 * before resolving the next callback, never batch stale closures or toggle a reason twice. */
export async function acceptAllNativeWarnings(payload: { reviewActionId: string }) {
  if (running) return { ok: false, error: 'Native warning acknowledgement is already running', outcome: 'busy', acceptedCount: 0 };
  running = true;
  let acceptedCount = 0;
  let unsubscribe: (() => void) | undefined;
  let timer: number | undefined;
  let waiting: { check(): void; reject(error: Error): void } | null = null;
  let stopped: Error | null = null;
  const stop = (error: Error) => { stopped = error; waiting?.reject(error); };
  const teardown = () => stop(new WarningOutcome('Native warning acknowledgement was interrupted', 'changed'));
  const route = window.location.href;
  const root = findBabelEditorFiber() as Root | null;
  const current = () => {
    if (stopped) throw stopped;
    const liveRoot = findBabelEditorFiber() as Root | null;
    const binding = readBabelTranscriptBindings();
    if (!root || !liveRoot || (root !== liveRoot && root.alternate !== liveRoot && liveRoot.alternate !== root) ||
        window.location.href !== route || !payload?.reviewActionId || binding?.reviewActionId !== payload.reviewActionId) {
      throw new WarningOutcome('The native task changed during warning acknowledgement', 'changed');
    }
    if (binding.readOnly) {
      throw new WarningOutcome('Native warning acknowledgement is unavailable in read-only mode', 'read-only');
    }
    if (typeof binding.controller?.toggleWarningAssertion !== 'function') {
      throw new Error('The native warning acknowledgement callback is unavailable');
    }
    return binding;
  };
  const checkCommit = () => waiting?.check();
  try {
    const initial = current();
    const annotations = new Map(initial.annotations.map(annotation => [annotation.id, annotation]));
    const plan = new Map<string, { source: Source; reasons: Set<string> }>();
    for (const issue of issues(initial)) {
      if (issue.severity !== 'warning' || issue.signal) continue;
      const annotation = annotations.get(issue.annotationId);
      if (!annotation || annotation.type !== 'transcription' || assertions(annotation).includes(issue.reason)) continue;
      let row = plan.get(annotation.id);
      if (!row) { row = { source: source(initial, annotation), reasons: new Set() }; plan.set(annotation.id, row); }
      row.reasons.add(issue.reason);
    }
    if (!plan.size) return { ok: true, acceptedCount };
    unsubscribe = subscribeBabelEditorCommits(checkCommit);
    window.addEventListener(BRIDGE_TEARDOWN_EVENT, teardown, true);
    window.addEventListener('babel-helper:native-session-change', checkCommit);
    window.addEventListener('babel-helper:native-route-change', checkCommit);
    timer = window.setTimeout(() => stop(new Error('Native warning acknowledgement timed out waiting for a commit')), 30_000);
    for (const [id, row] of plan) for (const reason of row.reasons) {
      const binding = current();
      const annotation = requireSource(binding, binding.annotations.find(entry => entry.id === id), row.source);
      if (assertions(annotation).includes(reason)) continue;
      if (!issues(binding).some(issue => issue.annotationId === id && issue.reason === reason &&
          issue.severity === 'warning' && !issue.signal)) continue;
      await new Promise<void>((resolve, reject) => {
        waiting = { reject, check() {
          try {
            const live = current();
            const next = requireSource(live, live.annotations.find(entry => entry.id === id), row.source);
            if (assertions(next).includes(reason)) { waiting = null; resolve(); }
          } catch (error) { waiting = null; reject(error); }
        } };
        try {
          binding.controller!.toggleWarningAssertion(id, reason);
          (window as LinterWindow).__babelHelperLinterBridge?.recordNativeWarningAcknowledgement(annotation, binding.reviewActionId, reason);
        } catch (error) { waiting = null; reject(error); }
      });
      acceptedCount += 1;
    }
    return { ok: true, acceptedCount };
  } catch (error) {
    return { ok: false, error: errorMessage(error),
      ...(error instanceof WarningOutcome ? { outcome: error.outcome } : {}), acceptedCount };
  } finally {
    waiting = null;
    window.clearTimeout(timer);
    unsubscribe?.();
    window.removeEventListener(BRIDGE_TEARDOWN_EVENT, teardown, true);
    window.removeEventListener('babel-helper:native-session-change', checkCommit);
    window.removeEventListener('babel-helper:native-route-change', checkCommit);
    running = false;
  }
}
