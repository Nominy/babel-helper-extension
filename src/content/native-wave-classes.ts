type NativeWaveClassKind = 'regions' | 'timeline' | 'wave';

/** Whether every named member of `value` is callable. */
export function methods(value: unknown, names: readonly string[]): boolean {
  return names.every(name => typeof (value as Record<string, unknown> | null | undefined)?.[name] === 'function');
}

/**
 * Which native WaveSurfer class a prototype belongs to, by the methods Helper's
 * render adapters bind. Shared by the adapters and the startup check.
 */
export function nativeWaveClassKind(prototype: unknown): NativeWaveClassKind | null {
  if (methods(prototype, ['getRegions', 'addRegion', 'enableDragSelection'])) return 'regions';
  if (methods(prototype, ['initTimeline', 'updateVisibleNotches', 'defaultTimeInterval'])) return 'timeline';
  if (methods(prototype, ['registerPlugin', 'getDuration', 'getCurrentTime', 'getWrapper'])) return 'wave';
  return null;
}
