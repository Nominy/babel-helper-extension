import type { AudioEnhancementProgress } from '@nominy/babel-babel-runtime';

/**
 * One bar per operation. Feed every report's overall fraction (0–1), or `null` when the
 * current sub-step has no counts. The shown value never decreases, holds through
 * count-less sub-steps, and is `null` (indeterminate) only until the first count.
 * A new operation starts from `shown = null`.
 */
export function holdOverallProgress(shown: number | null, next: number | null | undefined): number | null {
  if (typeof next !== 'number' || !Number.isFinite(next)) return shown;
  const value = Math.min(1, Math.max(0, next));
  return shown === null ? value : Math.max(shown, value);
}

/**
 * Overall fraction of sequential phases with relative `weights`: the finished phases'
 * weights plus `completed / total` of phase `phaseIndex`. `total <= 0` means the phase
 * has no counts yet, so only the finished phases count.
 */
export function phasedFraction(weights: readonly number[], phaseIndex: number, completed: number, total: number): number {
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  if (!(sum > 0)) return 0;
  const index = Math.min(Math.max(0, Math.trunc(phaseIndex)), weights.length - 1);
  const before = weights.slice(0, index).reduce((acc, weight) => acc + weight, 0);
  const inner = total > 0 ? Math.min(1, Math.max(0, completed / total)) : 0;
  return (before + inner * weights[index]) / sum;
}

/**
 * Share of a denoise run that is over once the last speaker's inference windows are done.
 * Gold's README measures a warm full-pair run (both lanes, every window plus DSP) at 7.55 s,
 * while a whole cache-hit reload, including navigation, transfer and the native switch, took
 * 2.32 s; transfer plus native install is therefore about a tenth of a fresh run.
 */
export const AUDIO_ENHANCEMENT_INFERENCE_SHARE = 0.9;

/**
 * Overall fraction of one denoise run from Gold's progress report, or `null` when the
 * phase has no counts (queued, uploading, cache lookup/hit, model loading, transfer):
 * callers hold the last value there, or stay indeterminate before the first window.
 * Model loading (cold minus warm run ≈ 6 s) has no counts and precedes the first window,
 * so it gets no range it could only jump across. Speakers run one after another, each
 * weighted equally; encoding a speaker means all its windows are done.
 * Never returns 1: the run completes only when the native player switches.
 */
export function audioEnhancementOverallFraction(progress: AudioEnhancementProgress | null | undefined): number | null {
  if (!progress || !(progress.trackCount > 0)) return null;
  let lanesDone: number;
  if (progress.phase === 'enhancing' && progress.totalChunks > 0) {
    lanesDone = progress.trackIndex + Math.min(1, Math.max(0, progress.completedChunks / progress.totalChunks));
  } else if (progress.phase === 'encoding') {
    lanesDone = progress.trackIndex + 1;
  } else {
    return null;
  }
  return AUDIO_ENHANCEMENT_INFERENCE_SHARE * Math.min(1, Math.max(0, lanesDone / progress.trackCount));
}

/**
 * Overall fraction of one L0 segment transcription at a Gold broker event, or `null` for
 * events without counts (`backend-waiting` heartbeats, unknown events): hold.
 * Weights: admission 5%, audio capture 20% (a local read of one row's audio), backend
 * transcription 75% (a model call slow enough to need heartbeats). Completion is set by
 * the caller once the text is written.
 */
export function l0SegmentTranscriptionFraction(event: string): number | null {
  if (event === 'accepted' || event === 'capturing-audio') return 0.05;
  if (event === 'calling-backend') return 0.25;
  return null;
}
