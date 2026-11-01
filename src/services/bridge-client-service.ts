import { MAGNIFIER_BRIDGE_EVENTS, requestWindowBridge } from '../core/window-bridge';
import { createBridgeScriptLoader } from './bridge-script-loader';

const MAGNIFIER_TIMEOUT_MS = 700;

/**
 * Isolated-world client of the MAIN magnifier bridge. A request may extend the
 * default deadline with `payload.timeoutMs`.
 */
export function createMagnifierBridgeClient(requestPrefix: string) {
  const magnifierLoader = createBridgeScriptLoader(
    'dist/content/magnifier-bridge.js',
    () => typeof window !== 'undefined' && '__babelHelperMagnifierBridge' in window && Boolean(window.__babelHelperMagnifierBridge)
  );
  // The MAIN bridge outlives this client: ids stay unique across client generations.
  const clientPrefix = `${requestPrefix}${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-`;
  let bridgeRequestId = 0;

  async function callBridge(operation: string, payload?: unknown): Promise<unknown> {
    const ready = await magnifierLoader.load();
    if (!ready) {
      return null;
    }

    const requestedTimeoutMs = Number((payload as { timeoutMs?: unknown } | null | undefined)?.timeoutMs);
    const timeoutMs = Math.max(
      MAGNIFIER_TIMEOUT_MS,
      Number.isFinite(requestedTimeoutMs) && requestedTimeoutMs > 0 ? requestedTimeoutMs : 0
    );
    const id = clientPrefix + ++bridgeRequestId;
    return (await requestWindowBridge(MAGNIFIER_BRIDGE_EVENTS, id, operation, payload || {}, timeoutMs)) || null;
  }

  /** `inject` loads the MAIN bridge ahead of the first request (the startup check expects it loaded). */
  return Object.assign(callBridge, { inject: magnifierLoader.load });
}
