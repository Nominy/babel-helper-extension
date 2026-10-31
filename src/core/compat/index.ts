import type { EditorMode } from '../editor-mode';
import { AUDIO_COMPAT_CHECKS } from './audio';
import { EDITOR_COMPAT_CHECKS } from './editor';
import { REVIEW_COMPAT_CHECKS } from './review';
import type { CompatCheckSpec, CompatDeclaration, CompatRoute } from './types';

export type { CompatCheckSpec, CompatPhase, CompatRoute } from './types';

export const COMPAT_CHECKS = {
  ...EDITOR_COMPAT_CHECKS,
  ...AUDIO_COMPAT_CHECKS,
  ...REVIEW_COMPAT_CHECKS
} satisfies Record<string, CompatCheckSpec>;

export type CompatCheckId = keyof typeof COMPAT_CHECKS;
export type FeatureCompat = CompatDeclaration<CompatCheckId>;

/** Checks for Helper itself (editor connection, playback, listening), whatever features are on. */
export const CORE_COMPAT_CHECKS: readonly CompatCheckId[] = [
  'native-editor', 'editor-commits', 'transcript', 'helper-bridges', 'text-editing', 'classic-editor', 'error-focus', 'segment-edits',
  'playback', 'waveform-hooks', 'listening-progress', 'isolated-transport', 'isolated-listening'
];

/** Group shown in the startup dialog for core checks. */
export const CORE_COMPAT_GROUP = 'Helper';

/**
 * Subsystems outside the feature registry, selected by their own settings flag (the gate maps
 * the flag into `features`). Same rule as registry features: every Babel internal is checked.
 */
export const SUBSYSTEM_COMPAT: readonly CompatFeature[] = [
  { setting: { key: 'websiteAppearance', label: 'Website appearance' }, compat: ['website-appearance'] }
];

export interface CompatCheckRequest {
  id: CompatCheckId;
  /** Feature (or core group) the check is listed under. */
  group: string;
}

export interface CompatFeature {
  setting: { key: string; label: string };
  compat: FeatureCompat;
}

export interface CompatSelectionContext {
  features: Record<string, boolean | undefined>;
  mode: EditorMode;
  route: CompatRoute;
  readOnly: boolean;
}

export function isCompatCheckId(value: unknown): value is CompatCheckId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(COMPAT_CHECKS, value);
}

function applies(id: CompatCheckId, context: CompatSelectionContext): boolean {
  const spec: CompatCheckSpec = COMPAT_CHECKS[id];
  if (spec.modes && !spec.modes.includes(context.mode)) return false;
  if (!(spec.routes ?? ['task']).includes(context.route)) return false;
  return !(spec.writable && context.readOnly);
}

/** Core checks plus every enabled feature's checks that apply here; each check once, under its first group. */
export function selectCompatChecks(
  features: readonly CompatFeature[], context: CompatSelectionContext
): CompatCheckRequest[] {
  const selected = new Map<CompatCheckId, string>();
  const add = (ids: readonly CompatCheckId[], group: string) => {
    for (const id of ids) if (!selected.has(id) && applies(id, context)) selected.set(id, group);
  };
  add(CORE_COMPAT_CHECKS, CORE_COMPAT_GROUP);
  for (const feature of features) {
    if (!context.features[feature.setting.key] || !Array.isArray(feature.compat)) continue;
    add(feature.compat as readonly CompatCheckId[], feature.setting.label);
  }
  return [...selected].map(([id, group]) => ({ id, group }));
}
