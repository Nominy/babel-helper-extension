import type { EditorMode } from '../editor-mode';

/**
 * Where a check applies. `task`: transcription task pages. `review`: review/feedback pages.
 * The startup check holds both, except a page Babel blocks editing on; failures always open the
 * startup dialog.
 */
export type CompatRoute = 'task' | 'review';

/**
 * When the runner may start a check. `editor`: once Babel's editor shows this task.
 * `audio`: once Babel's players have loaded this task's tracks.
 */
type CompatPhase = 'editor' | 'audio';

/**
 * One startup compatibility check. Dependency-free so both worlds can import it.
 * Every Babel internal a feature relies on at runtime must be covered by one of its checks,
 * resolved with the same code the feature uses, so a pass leaves no room for a runtime
 * compatibility failure on this page.
 */
export interface CompatCheckSpec {
  /** Short plain name shown in the startup dialog. */
  title: string;
  /** What stops working when this check fails; one short sentence. */
  impact: string;
  phase: CompatPhase;
  /** Run only in these editor modes (default: every mode). */
  modes?: readonly EditorMode[];
  /** Run only on these routes (default: task). */
  routes?: readonly CompatRoute[];
  /** Skip on read-only tasks. */
  writable?: boolean;
}

export function defineCompatChecks<const T extends Record<string, CompatCheckSpec>>(checks: T): T {
  return checks;
}

/** A feature's declaration in the registry: the checks it needs, or why it needs none. */
export type CompatDeclaration<Id extends string> = readonly Id[] | { readonly none: string };
