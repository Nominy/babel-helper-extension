/** How far the `playback.rewind` shortcut jumps back, in whole milliseconds. */
export const DEFAULT_PLAYBACK_REWIND_MS = 1000;
export const MIN_PLAYBACK_REWIND_MS = 100;
export const MAX_PLAYBACK_REWIND_MS = 60000;

/** Clamps into range and rounds to whole milliseconds; anything but a finite number yields the default. */
export function normalizePlaybackRewindMs(source: unknown): number {
  return typeof source === 'number' && Number.isFinite(source)
    ? Math.round(Math.min(MAX_PLAYBACK_REWIND_MS, Math.max(MIN_PLAYBACK_REWIND_MS, source)))
    : DEFAULT_PLAYBACK_REWIND_MS;
}

/** `250 ms`, `1 s`, `1.5 s`. */
export function formatPlaybackRewind(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${ms / 1000} s`;
}
