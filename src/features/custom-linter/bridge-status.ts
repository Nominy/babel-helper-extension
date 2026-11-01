/**
 * The MAIN-world linter bridge's (linter-bridge.js) contract with the isolated world: its
 * window events, and how it started, readable by the startup compatibility check.
 * Dependency-free so both worlds import it.
 * - The isolated world injects the script and records a load failure on <html>.
 * - The bridge records an exception thrown while it starts on `window`, and publishes
 *   `window.__babelHelperLinterBridge` last, once start-up finished.
 */
export const LINTER_BRIDGE_SCRIPT_ATTRIBUTE = 'data-babel-helper-linter-bridge';
export const LINTER_BRIDGE_LOAD_FAILURE_ATTRIBUTE = 'data-babel-helper-linter-bridge-load-failure';
export const LINTER_BRIDGE_INIT_ERROR = Symbol.for('babel-helper/linter-bridge-init-error');

/** Isolated feature → bridge events; the bridge answers `autofixRequest` on `autofixResponse`. */
export const LINTER_BRIDGE_EVENTS = {
  toggle: 'babel-helper-linter-bridge-toggle',
  config: 'babel-helper-linter-bridge-config',
  autofixRequest: 'babel-helper-linter-autofix',
  autofixResponse: 'babel-helper-linter-autofix-response'
} as const;

export type LinterBridgeStatus =
  | { state: 'ready'; bridge: unknown }
  | { state: 'load-failed'; reason: string }
  | { state: 'init-failed'; reason: string }
  | { state: 'pending' };

export function readLinterBridgeStatus(windowRef: Window, documentRef: Document): LinterBridgeStatus {
  const bridge: unknown = Reflect.get(windowRef, '__babelHelperLinterBridge');
  if (bridge && typeof bridge === 'object' && typeof Reflect.get(bridge, 'dispose') === 'function') return { state: 'ready', bridge };
  const initError: unknown = Reflect.get(windowRef, LINTER_BRIDGE_INIT_ERROR);
  if (typeof initError === 'string') return { state: 'init-failed', reason: initError };
  const loadFailure = documentRef.documentElement?.getAttribute(LINTER_BRIDGE_LOAD_FAILURE_ATTRIBUTE);
  return loadFailure ? { state: 'load-failed', reason: loadFailure } : { state: 'pending' };
}
