import type { CompatRoute } from '../../core/compat';
import type { EditorMode } from '../../core/editor-mode';

export interface CompatProbeOutcome {
  status: 'pass' | 'fail' | 'skip';
  /** Plain, short, user-facing. */
  detail: string;
  /** Technical detail; Copy diagnostics only. */
  debug?: string;
}

/**
 * Everything a probe may use. Probes run in the MAIN world inside the self-test bridge.
 *
 * Rules:
 * - Resolve Babel internals with the exact resolver the feature uses at runtime, so a pass
 *   means that runtime resolution cannot fail on this page.
 * - Never change the live task or show anything to the user. Exercise behaviour on private
 *   copies (see self-test-isolated.ts) or verify shapes without calling mutating functions.
 * - Return `fail` with a plain detail and the technical cause in `debug`; never throw for an
 *   expected incompatibility. Throwing marks the check failed with a generic detail.
 */
export interface CompatProbeContext {
  reviewActionId: string;
  readOnly: boolean;
  mode: EditorMode;
  route: CompatRoute;
  documentRef: Document;
  windowRef: Window & typeof globalThis;
  /** Babel's session state for this task (readBabelSessionState); probes re-read typed values they need. */
  session: unknown;
  /** Babel's playback bindings for this task (readBabelPlaybackBindings); set for `audio` checks, else null. */
  playback: unknown;
  /** Babel's streaming waves once every player loaded; [] for non-streaming tasks; null before the audio phase. */
  waves: readonly unknown[] | null;
  /**
   * Resolves the first defined `evaluate()` after each wake (editor commit, Helper session
   * publication, or an extra `attach` signal), or `onTimeout()` at the deadline. Rejects with
   * the runner's cancellation when the check is abandoned.
   */
  waitFor<T>(
    evaluate: () => T | undefined,
    deadlineMs: number,
    onTimeout: () => T,
    attach?: (wake: () => void) => Array<() => void>
  ): Promise<T>;
  /** Update this check's pending text (e.g. download percentage). */
  progress(detail: string): void;
  /** True once the run was cancelled (task changed, dialog closed). */
  readonly cancelled: boolean;
}

export type CompatProbe = (context: CompatProbeContext) => CompatProbeOutcome | Promise<CompatProbeOutcome>;

const outcome = (status: CompatProbeOutcome['status'], detail: string, debug?: string): CompatProbeOutcome =>
  debug === undefined ? { status, detail } : { status, detail, debug };
export const pass = (detail: string, debug?: string): CompatProbeOutcome => outcome('pass', detail, debug);
export const skip = (detail: string, debug?: string): CompatProbeOutcome => outcome('skip', detail, debug);
export const fail = (detail: string, debug?: string): CompatProbeOutcome => outcome('fail', detail, debug);
