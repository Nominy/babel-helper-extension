import { GOLD_DRAFTING_VERSION_ATTRIBUTE } from '@nominy/babel-babel-runtime';
import { HELPER_DIAGNOSTICS_MESSAGE, type DiagnosticsRequest } from '../core/helper-diagnostics';
import { loadExtensionSettings } from '../core/settings';
import {
  MAX_RUNTIME_ERRORS_PER_PAGE, RUNTIME_ERROR_CHECK, RUNTIME_ERROR_EVENT, captureRuntimeErrors, isRuntimeErrorCode,
  readRuntimeErrors, type ErrorSource
} from '../core/runtime-errors';

export interface RuntimeErrorReportDeps {
  target: ErrorSource;
  doc: Document;
  /** This extension's `chrome-extension://<id>/`. */
  origin: string;
  /** Options → Send anonymous check failures, read when an error happens. */
  enabled(): Promise<boolean>;
  goldVersion(): string | null;
  /** Hands the report to the background, which adds the versions and sends at most once per 24 hours. */
  send(request: DiagnosticsRequest): void;
}

/**
 * Reports Helper's own uncaught errors as codes: this world's, and the ones a MAIN-world script
 * published before or after this started. Each distinct code once per page load, a few per page.
 */
export function installRuntimeErrorReports(deps: RuntimeErrorReportDeps): () => void {
  const seen = new Set<string>();
  const report = (code: string) => {
    if (seen.has(code) || seen.size >= MAX_RUNTIME_ERRORS_PER_PAGE) return;
    seen.add(code);
    void deps.enabled().then(enabled => {
      if (enabled) deps.send({ goldVersion: deps.goldVersion(), checks: [{ id: RUNTIME_ERROR_CHECK, status: 'failed', reason: code }] });
    }).catch(() => {
      // Reporting an error must not raise another one (the extension may have been reloaded under the page).
    });
  };
  const release = captureRuntimeErrors(deps.target, deps.origin, report);
  const onPublished = (event: Event) => {
    const code = (event as CustomEvent<unknown>).detail;
    if (isRuntimeErrorCode(code)) report(code);
  };
  deps.target.addEventListener(RUNTIME_ERROR_EVENT, onPublished);
  for (const code of readRuntimeErrors(deps.doc)) report(code);
  return () => {
    release();
    deps.target.removeEventListener(RUNTIME_ERROR_EVENT, onPublished);
  };
}


/** Production wiring for Helper's content script; does nothing where the extension runtime is absent. */
export function startRuntimeErrorReports(): void {
  const runtime = (globalThis as { chrome?: { runtime?: { getURL?(path: string): string; sendMessage?(message: unknown): Promise<unknown> } } }).chrome?.runtime;
  if (typeof runtime?.getURL !== 'function' || typeof runtime.sendMessage !== 'function') return;
  const { sendMessage } = runtime;
  installRuntimeErrorReports({
    target: window, doc: document, origin: runtime.getURL(''),
    // An unreadable setting is not consent.
    enabled: async () => {
      const result = await loadExtensionSettings();
      return result.loaded && result.settings.features.sendDiagnostics;
    },
    goldVersion: () => document.documentElement?.getAttribute(GOLD_DRAFTING_VERSION_ATTRIBUTE) ?? null,
    send: request => {
      void sendMessage.call(runtime, { type: HELPER_DIAGNOSTICS_MESSAGE, report: request }).catch(() => undefined);
    }
  });
}