/**
 * Synchronous isolated → MAIN lane query. React fibers and WaveSurfer instances are
 * expandos of the MAIN world, invisible to content scripts, so the isolated timeline asks
 * the MAIN magnifier bridge. The request is a JSON string on a composed CustomEvent
 * dispatched on the wave host; MAIN answers during dispatch by writing a JSON attribute on
 * that host, which the caller reads right after dispatchEvent returns.
 */
export const WAVEFORM_QUERY_EVENT = 'babel-helper:waveform-query';
export const WAVEFORM_QUERY_RESULT_ATTRIBUTE = 'data-babel-helper-waveform-query';
/** Dispatched on window once the MAIN magnifier bridge (and this responder) is installed. */
export const MAGNIFIER_BRIDGE_READY_EVENT = 'babel-helper-magnifier-ready';

/** Plain facts about the native recording rendered on one wave host. */
export type WaveformLane = { trackId: string; pixelsPerSecond: number };

let requestId = 0;

function isLane(value: unknown): value is WaveformLane {
  const lane = value as WaveformLane | null;
  return Boolean(lane) && typeof lane!.trackId === 'string' && lane!.trackId !== '' &&
    typeof lane!.pixelsPerSecond === 'number' && Number.isFinite(lane!.pixelsPerSecond);
}

/** The lane on `host`, or null when no current native recording matches or MAIN isn't listening yet. */
export function queryWaveformLane(host: Element): WaveformLane | null {
  if (!host.isConnected) return null;
  const id = `waveform-query-${++requestId}`;
  host.removeAttribute(WAVEFORM_QUERY_RESULT_ATTRIBUTE);
  host.dispatchEvent(new CustomEvent(WAVEFORM_QUERY_EVENT, {
    bubbles: true,
    composed: true,
    detail: JSON.stringify({ id, operation: 'lane' })
  }));
  const raw = host.getAttribute(WAVEFORM_QUERY_RESULT_ATTRIBUTE);
  host.removeAttribute(WAVEFORM_QUERY_RESULT_ATTRIBUTE);
  if (!raw) return null;
  let result: { id?: unknown; lane?: unknown };
  try { result = JSON.parse(raw); } catch { return null; }
  return result?.id === id && isLane(result.lane) ? result.lane : null;
}

/** MAIN side: answers lane queries with `resolveLane`; returns the disposer. */
export function installWaveformQueryResponder(
  windowRef: Window,
  resolveLane: (host: Element) => WaveformLane | null
): () => void {
  const handle = (event: Event) => {
    const target = event.target;
    const detail = (event as CustomEvent).detail;
    if (!(target instanceof Element) || typeof detail !== 'string') return;
    let request: { id?: unknown; operation?: unknown };
    try { request = JSON.parse(detail); } catch { return; }
    if (typeof request?.id !== 'string' || request.operation !== 'lane') return;
    let lane: WaveformLane | null = null;
    try { lane = resolveLane(target); } catch { lane = null; }
    target.setAttribute(WAVEFORM_QUERY_RESULT_ATTRIBUTE, JSON.stringify({ id: request.id, lane: isLane(lane) ? lane : null }));
  };
  windowRef.addEventListener(WAVEFORM_QUERY_EVENT, handle, true);
  return () => windowRef.removeEventListener(WAVEFORM_QUERY_EVENT, handle, true);
}
