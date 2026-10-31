﻿import type { BridgeClientService } from '../core/service-contracts';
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

const MAGNIFIER_REQUEST_EVENT = 'babel-helper-magnifier-request';
const MAGNIFIER_RESPONSE_EVENT = 'babel-helper-magnifier-response';
const MAGNIFIER_TIMEOUT_MS = 700;

type MagnifierBridgeResponse = { id?: unknown; result?: unknown; progress?: unknown };

/**
 * Isolated-world client of the MAIN magnifier bridge. A request may extend the
 * default deadline with `payload.timeoutMs`; progress responses go to `onProgress`.
 */
export function createMagnifierBridgeClient(requestPrefix: string) {
  const magnifierLoader = createBridgeScriptLoader(
    'dist/content/magnifier-bridge.js',
    () => typeof window !== 'undefined' && '__babelHelperMagnifierBridge' in window && Boolean(window.__babelHelperMagnifierBridge)
  );
  let bridgeRequestId = 0;

  async function callBridge(
    operation: string,
    payload?: unknown,
    options?: { onProgress?: (progress: unknown) => void }
  ): Promise<unknown> {
    const ready = await magnifierLoader.load();
    if (!ready) {
      return null;
    }

    const { promise, resolve } = Promise.withResolvers<unknown>();
    const id = requestPrefix + ++bridgeRequestId;
    let settled = false;
    const finish = (result: unknown) => {
      if (settled) {
        return;
      }
      settled = true;
      window.removeEventListener(MAGNIFIER_RESPONSE_EVENT, handleResponse, true);
      window.clearTimeout(timeoutId);
      resolve(result || null);
    };
    const handleResponse = (event: Event) => {
      const detail = (event as CustomEvent<MagnifierBridgeResponse>).detail || {};
      if (detail.id !== id) {
        return;
      }
      if (detail.progress) {
        options?.onProgress?.(detail.progress);
        return;
      }
      finish(detail.result);
    };
    const requestedTimeoutMs = Number((payload as { timeoutMs?: unknown } | null | undefined)?.timeoutMs);
    const timeoutMs = Math.max(
      MAGNIFIER_TIMEOUT_MS,
      Number.isFinite(requestedTimeoutMs) && requestedTimeoutMs > 0 ? requestedTimeoutMs : 0
    );
    const timeoutId = window.setTimeout(() => finish(null), timeoutMs);
    window.addEventListener(MAGNIFIER_RESPONSE_EVENT, handleResponse, true);
    window.dispatchEvent(
      new CustomEvent(MAGNIFIER_REQUEST_EVENT, {
        detail: { id, operation, payload: payload || {} }
      })
    );
    return promise;
  }

  /** `inject` loads the MAIN bridge ahead of the first request (the startup check expects it loaded). */
  return Object.assign(callBridge, { inject: magnifierLoader.load });
}
