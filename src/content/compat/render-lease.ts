/** Helper's render lease (native-render-performance.ts), published on the MAIN window at document_start. */
const RENDER_LEASE = Symbol.for('babel-helper/native-render-performance');

export interface BoundaryStatus { state: string; reason?: string }
interface RenderLease {
  /** `{ 'moduleId:boundary': { state, reason? } }` */
  status(): Record<string, BoundaryStatus>;
}

export function readRenderLease(windowRef: Window): RenderLease | null {
  const lease = (windowRef as unknown as Record<symbol, Partial<RenderLease> | undefined>)[RENDER_LEASE];
  return typeof lease?.status === 'function' ? lease as RenderLease : null;
}

/** Latest state of each reported boundary, by name; any module's `unsupported` wins. */
export function boundaryStates(lease: RenderLease): Map<string, BoundaryStatus> {
  const states = new Map<string, BoundaryStatus>();
  for (const [key, status] of Object.entries(lease.status())) {
    const boundary = key.slice(key.indexOf(':') + 1);
    if (states.get(boundary)?.state !== 'unsupported') states.set(boundary, status);
  }
  return states;
}

/** Source text of the editor factories the lease recognised (lazily mounted components live there). */
export function readEditorSources(windowRef: Window): string[] {
  const lease = (windowRef as unknown as Record<symbol, { sources?: unknown } | undefined>)[RENDER_LEASE];
  const sources = typeof lease?.sources === 'function' ? lease.sources() : null;
  return sources && typeof sources === 'object'
    ? Object.values(sources).filter((source): source is string => typeof source === 'string') : [];
}

/** Source text of the functions a native module exported to Babel's editor (e.g. its keydown hook), or null. */
export function readEditorImportSource(windowRef: Window, moduleId: string): string | null {
  const lease = (windowRef as unknown as Record<symbol, { importSource?: unknown } | undefined>)[RENDER_LEASE];
  const source = typeof lease?.importSource === 'function' ? lease.importSource(moduleId) : null;
  return typeof source === 'string' ? source : null;
}
