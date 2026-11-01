/**
 * Window-event transport between Helper's isolated-world clients and its MAIN-world bridges.
 * A client dispatches `request` with `{ id, operation, payload }`; the bridge answers on
 * `response` with `{ id, result }`.
 */
export type WindowBridgeEvents = { readonly request: string; readonly response: string };

/** Dispatched once by a replacing kernel: every MAIN bridge disposes itself. */
export const BRIDGE_TEARDOWN_EVENT = 'babel-helper-bridge-teardown';

export const MAGNIFIER_BRIDGE_EVENTS: WindowBridgeEvents = {
  request: 'babel-helper-magnifier-request',
  response: 'babel-helper-magnifier-response'
};
export const PLAYBACK_BRIDGE_EVENTS: WindowBridgeEvents = {
  request: 'babel-helper-playback-request',
  response: 'babel-helper-playback-response'
};
/** MAIN → isolated playback samples for one `subscribe` request's subscription. */
export const PLAYBACK_SAMPLE_EVENT = 'babel-helper-playback-sample';
/**
 * MAIN-world bracket around a Helper speed command: `{ phase: 'start' | 'end', reviewActionId }`.
 * Native pitch-preserving rate changes pause, re-seek to the same position and resume the
 * transport; a selection loop treats those events inside the bracket as the rate change.
 */
export const NATIVE_RATE_CHANGE_EVENT = 'babel-helper-native-rate-change';
export const TIMESTAMP_BRIDGE_EVENTS: WindowBridgeEvents = {
  request: 'babel-helper-timestamp-request',
  response: 'babel-helper-timestamp-response'
};
export const RECOVERED_EDITOR_BRIDGE_EVENTS: WindowBridgeEvents = {
  request: 'babel-helper-recovered-editor-request',
  response: 'babel-helper-recovered-editor-response'
};
/** The startup gate's self-test run: JSON-string details keyed by `requestId`; results stream until `done`. */
export const SELF_TEST_EVENTS = {
  request: 'babel-helper:self-test-request',
  result: 'babel-helper:self-test-result',
  cancel: 'babel-helper:self-test-cancel'
} as const;

/**
 * Sends one request and settles with the matching response's `result`, or with
 * `onTimeout()` when none arrives within `timeoutMs`. Either way the listener and timer are released.
 */
export function requestWindowBridge(
  events: WindowBridgeEvents,
  id: string,
  operation: string,
  payload: unknown,
  timeoutMs: number,
  onTimeout: () => unknown = () => null
): Promise<unknown> {
  const { promise, resolve } = Promise.withResolvers<unknown>();
  const finish = (result: unknown) => {
    window.removeEventListener(events.response, handleResponse, true);
    window.clearTimeout(timeoutId);
    resolve(result);
  };
  const handleResponse = (event: Event) => {
    const detail = (event as CustomEvent<{ id?: unknown; result?: unknown } | null>).detail;
    if (detail?.id === id) finish(detail.result);
  };
  const timeoutId = window.setTimeout(() => finish(onTimeout()), timeoutMs);
  window.addEventListener(events.response, handleResponse, true);
  window.dispatchEvent(new CustomEvent(events.request, { detail: { id, operation, payload } }));
  return promise;
}

/** MAIN side: answers request `id`. */
export function respondWindowBridge(events: WindowBridgeEvents, id: unknown, result: unknown): void {
  window.dispatchEvent(new CustomEvent(events.response, { detail: { id, result } }));
}
