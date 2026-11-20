/**
 * Uncaught errors of Helper's own scripts, as anonymous codes for the diagnostics report: the
 * error's class, the script, and the line and column it was thrown at
 * (`typeerror-entry-l120-c9`). Never the message: a message can quote what is on the page.
 * Helper's scripts are not minified, so a code names one place in `dist/` of the version that
 * reported it.
 *
 * Chrome delivers an uncaught error only to listeners of the world it was thrown in, with the
 * script's `chrome-extension://` URL as the file name; a MAIN-world listener also hears the
 * page's own errors (measured in Chromium 153). So each world listens for itself and keeps the
 * errors whose file is the extension's.
 */
export const RUNTIME_ERROR_CHECK = 'helper-error';
/** Window event (detail: one code) by which a MAIN-world script hands a code to the content script. */
export const RUNTIME_ERROR_EVENT = 'babel-helper:runtime-error';
/** `<html>` attribute with the codes published so far (JSON array), for a reader that starts later. */
export const RUNTIME_ERRORS_ATTRIBUTE = 'data-babel-helper-runtime-errors';
/** Distinct codes one page load may publish or report; a failing loop reports its first few places. */
export const MAX_RUNTIME_ERRORS_PER_PAGE = 5;

const ORIGIN = /chrome-extension:\/\/[a-p]{32}\//;
const FRAME = /(chrome-extension:\/\/[a-p]{32}\/[^\s():]+):(\d+):(\d+)/;
const CODE = /^[a-z]+(?:-[a-z]+)*-l[1-9]\d{0,6}-c[1-9]\d{0,6}$/;
const MAX_CODE_LENGTH = 80;

/** The `chrome-extension://<id>/` prefix of the script this stack was captured in; null outside an extension. */
export function extensionOrigin(stack: string | undefined): string | null {
  return ORIGIN.exec(stack ?? '')?.[0] ?? null;
}

export function isRuntimeErrorCode(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_CODE_LENGTH && CODE.test(value);
}

const words = (value: string, limit: number) =>
  value.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-+|-+$/g, '').slice(0, limit).replace(/-+$/, '');

function errorName(error: unknown): string {
  const name = error && typeof error === 'object' && 'name' in error ? error.name : null;
  return (typeof name === 'string' && name.toLowerCase().replace(/[^a-z]/g, '').slice(0, 30)) || 'error';
}

function code(error: unknown, url: string, line: number, column: number): string | null {
  const file = words(/([^/]*?)(?:\.js)?$/.exec(url)?.[1] ?? '', 32) || 'script';
  const built = `${errorName(error)}-${file}-l${line}-c${column}`;
  return isRuntimeErrorCode(built) ? built : null;
}

/** Code of an uncaught error thrown by one of this extension's scripts; null for anyone else's. */
export function errorEventCode(origin: string, event: { filename?: unknown; lineno?: unknown; colno?: unknown; error?: unknown }): string | null {
  if (typeof event.filename !== 'string' || !event.filename.startsWith(origin)) return null;
  return code(event.error, event.filename, Number(event.lineno), Number(event.colno));
}

/** Code of an unhandled rejection whose error was thrown in one of this extension's scripts (its top frame). */
export function rejectionCode(origin: string, reason: unknown): string | null {
  const stack = reason && typeof reason === 'object' && 'stack' in reason ? reason.stack : null;
  if (typeof stack !== 'string') return null;
  const top = stack.split('\n').find(line => /^\s*at /.test(line));
  const frame = top ? FRAME.exec(top) : null;
  if (!frame || !frame[1].startsWith(origin)) return null;
  return code(reason, frame[1], Number(frame[2]), Number(frame[3]));
}

type Listener = (event: Event) => void;
export interface ErrorSource {
  addEventListener(type: string, listener: Listener): void;
  removeEventListener(type: string, listener: Listener): void;
}

/**
 * Calls `report` with the code of every uncaught error and unhandled rejection of this
 * extension's scripts in this world. `report` must not throw: it runs inside the error path.
 */
export function captureRuntimeErrors(target: ErrorSource, origin: string, report: (code: string) => void): () => void {
  const onError: Listener = event => {
    const found = errorEventCode(origin, event as ErrorEvent);
    if (found) report(found);
  };
  const onRejection: Listener = event => {
    const found = rejectionCode(origin, (event as PromiseRejectionEvent).reason);
    if (found) report(found);
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}

/** The codes published on this page so far. */
export function readRuntimeErrors(doc: Document): string[] {
  try {
    const value: unknown = JSON.parse(doc.documentElement?.getAttribute(RUNTIME_ERRORS_ATTRIBUTE) ?? '[]');
    return Array.isArray(value) ? value.filter(isRuntimeErrorCode) : [];
  } catch {
    return [];
  }
}

/**
 * A MAIN-world script's code for the content script, which alone can reach the background: kept on
 * `<html>` and announced by a window event. Never throws.
 */
export function publishRuntimeError(doc: Document, target: Pick<Window, 'dispatchEvent'>, found: string): void {
  try {
    const published = readRuntimeErrors(doc);
    if (published.includes(found) || published.length >= MAX_RUNTIME_ERRORS_PER_PAGE || !doc.documentElement) return;
    doc.documentElement.setAttribute(RUNTIME_ERRORS_ATTRIBUTE, JSON.stringify([...published, found]));
    target.dispatchEvent(new CustomEvent(RUNTIME_ERROR_EVENT, { detail: found }));
  } catch {
    // Reporting an error must not raise another one.
  }
}
