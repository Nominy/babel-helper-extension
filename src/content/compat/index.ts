import type { CompatCheckId } from '../../core/compat';
import { AUDIO_COMPAT_PROBES } from './audio-probes';
import { EDITOR_COMPAT_PROBES } from './editor-probes';
import { REVIEW_COMPAT_PROBES } from './review-probes';
import type { CompatProbe } from './types';

/** Every declared check has exactly one probe; a missing probe is a type error. */
export const COMPAT_PROBES: Record<CompatCheckId, CompatProbe> = {
  ...EDITOR_COMPAT_PROBES,
  ...AUDIO_COMPAT_PROBES,
  ...REVIEW_COMPAT_PROBES
};
