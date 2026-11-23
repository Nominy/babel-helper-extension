/**
 * Babel's emotion transcription projects, told apart exactly as Babel's own linter configuration
 * does from the project its workbench lints with (the `lintingProject` prop; for a practice
 * project that is the project it graduates to).
 *
 * - `emotion`: category `i18n-emotion`, product `transcription`, no transcription variant. Babel
 *   hides timestamps and locks segments there, and writes pronunciations as
 *   `{written} {СКАЗ: spoken}`.
 * - `improv`: an emotion project nicknamed `emotion-tx-improv-<language>` (unscripted takes). It
 *   has its own tag taxonomy and stammer rules and no emotion tags.
 */
export type BabelProjectKind = 'emotion' | 'improv';

const EMOTION_CATEGORY = 'i18n-emotion';
const IMPROV_NICKNAME_PREFIX = 'emotion-tx-improv-';

/** The kind of `lintingProject`; null for every other project and for a value that is not a project. */
export function readBabelProjectKind(lintingProject: unknown): BabelProjectKind | null {
  if (!lintingProject || typeof lintingProject !== 'object') return null;
  const { category, productKind, transcriptionVariant, language, nickname } = lintingProject as Record<string, unknown>;
  if (category !== EMOTION_CATEGORY || productKind !== 'transcription' || transcriptionVariant !== null ||
      typeof language !== 'string' || !language) return null;
  return nickname === IMPROV_NICKNAME_PREFIX + language.toLowerCase() ? 'improv' : 'emotion';
}
