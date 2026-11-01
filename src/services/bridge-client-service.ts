﻿import type { BridgeClientService } from '../core/service-contracts';
import { MAGNIFIER_BRIDGE_EVENTS, requestWindowBridge } from '../core/window-bridge';
import { createBridgeScriptLoader } from './bridge-script-loader';

type BridgeClientServiceHelper = {
  callBridge?: (operation: string, payload?: unknown) => unknown;
};

export function createBridgeClientService(helper: BridgeClientServiceHelper): BridgeClientService {
  return {
    call(operation: string, payload?: unknown) {
      if (typeof helper.callBridge === 'function') {
        return helper.callBridge(operation, payload);
      }
      return null;
    }
  };
}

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
    const id = requestPrefix + ++bridgeRequestId;
    return (await requestWindowBridge(MAGNIFIER_BRIDGE_EVENTS, id, operation, payload || {}, timeoutMs)) || null;
  }

  /** `inject` loads the MAIN bridge ahead of the first request (the startup check expects it loaded). */
  return Object.assign(callBridge, { inject: magnifierLoader.load });
}
