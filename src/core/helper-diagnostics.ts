/**
 * Anonymous startup-check failure reports (`babel-helper-diagnostics-v1`). A report carries the
 * Helper/Gold versions, the browser's major version and, per failed check, its internal check id
 * and a machine reason code — never task ids, URLs, transcript or audio content, or user text.
 */
export const HELPER_DIAGNOSTICS_SCHEMA = 'babel-helper-diagnostics-v1';
export const HELPER_DIAGNOSTICS_URL = 'https://reviewgen.ovh/api/helper/diagnostics';
export const HELPER_DIAGNOSTICS_MESSAGE = 'babel-helper:diagnostics-report';
/** Reports already sent: report key → send time (ms). */
export const HELPER_DIAGNOSTICS_STORAGE_KEY = 'babel-helper:diagnostics-sent';
export const HELPER_DIAGNOSTICS_WINDOW_MS = 24 * 60 * 60 * 1000;
export const HELPER_DIAGNOSTICS_TIMEOUT_MS = 5000;
const MAX_CHECKS = 24;
const MAX_CODE_LENGTH = 80;

/**
 * Internal codes: lowercase words of letters (optionally ending in digits) joined by hyphens.
 * No spaces, slashes, dots or colons, so no text, URL or path fits; hex/UUID task ids do not either.
 */
const CODE = /^[a-z]+[0-9]*(?:-[a-z]+[0-9]*)*$/;
/** A thrown/debug value that is itself an internal code (e.g. `native-find-replace-text-unavailable`). */
const THROWN_CODE = /^[a-z]+(?:-[a-z]+)+$/;
const VERSION = /^\d+(?:\.\d+){1,3}$/;

export type DiagnosticCheckStatus = 'failed' | 'warning';
export interface DiagnosticCheck {
  id: string;
  status: DiagnosticCheckStatus;
  reason: string;
}
export interface HelperDiagnosticsReport {
  schema: typeof HELPER_DIAGNOSTICS_SCHEMA;
  helperVersion: string;
  goldVersion: string | null;
  browserMajor: number | null;
  checks: DiagnosticCheck[];
}
/** What a page's startup gate asks the background to send. */
export interface DiagnosticsRequest {
  goldVersion: string | null;
  checks: DiagnosticCheck[];
}

const isCode = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_CODE_LENGTH && CODE.test(value);

/** The value when it is an internal code by itself, else null (free text never becomes a reason). */
export function thrownCode(value: string | undefined): string | null {
  return value !== undefined && value.length <= MAX_CODE_LENGTH && THROWN_CODE.test(value) ? value : null;
}

/** A code-defined name ("Split (horizontal) rendering hooks") as a code ("split-horizontal-rendering-hooks"). */
export function nameCode(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, MAX_CODE_LENGTH).replace(/-+$/, '');
}

/** `Chrome/142.0…` (also `HeadlessChrome/142.0…`) in the user agent; null when absent. */
export function browserMajorVersion(userAgent: string): number | null {
  const match = /Chrome\/(\d{1,4})\./.exec(userAgent);
  return match ? Number(match[1]) : null;
}

/**
 * The report to send, built field by field from an allow-list: anything else in `input` is
 * dropped, invalid checks are dropped, duplicates collapse and checks are sorted. Null when
 * the versions are malformed or no valid check remains.
 */
export function buildDiagnosticsReport(input: {
  helperVersion: unknown; goldVersion: unknown; browserMajor: unknown; checks: unknown;
}): HelperDiagnosticsReport | null {
  if (typeof input.helperVersion !== 'string' || !VERSION.test(input.helperVersion)) return null;
  const goldVersion = typeof input.goldVersion === 'string' && VERSION.test(input.goldVersion) ? input.goldVersion : null;
  const browserMajor = Number.isInteger(input.browserMajor) && (input.browserMajor as number) > 0 &&
    (input.browserMajor as number) < 10000 ? input.browserMajor as number : null;
  if (!Array.isArray(input.checks)) return null;
  const checks = new Map<string, DiagnosticCheck>();
  for (const item of input.checks as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const { id, status, reason } = item as Record<string, unknown>;
    if (!isCode(id) || !isCode(reason) || (status !== 'failed' && status !== 'warning')) continue;
    checks.set(`${id}:${status}:${reason}`, { id, status, reason });
  }
  if (!checks.size) return null;
  const sorted = [...checks].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .slice(0, MAX_CHECKS).map(([, check]) => check);
  return { schema: HELPER_DIAGNOSTICS_SCHEMA, helperVersion: input.helperVersion, goldVersion, browserMajor, checks: sorted };
}

/** One report per Helper version and failing set (ids, statuses, reasons) per window. */
export function diagnosticsReportKey(report: HelperDiagnosticsReport): string {
  return `${report.helperVersion}|${report.checks.map(({ id, status, reason }) => `${id}:${status}:${reason}`).join(',')}`;
}

export type DiagnosticsSendOutcome = 'sent' | 'duplicate' | 'failed';

type FetchLike = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>;
export interface DiagnosticsSenderDeps {
  storage: {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
  };
  fetch: FetchLike;
  now(): number;
  url?: string;
  timeoutMs?: number;
}

/**
 * Sends reports one at a time (two tabs failing together send once). A report is marked sent
 * before the request, so a failed or timed-out request is not retried until the window ends.
 */
export function createDiagnosticsSender(deps: DiagnosticsSenderDeps): (report: HelperDiagnosticsReport) => Promise<DiagnosticsSendOutcome> {
  let queue: Promise<unknown> = Promise.resolve();
  async function send(report: HelperDiagnosticsReport): Promise<DiagnosticsSendOutcome> {
    const now = deps.now();
    const stored = (await deps.storage.get(HELPER_DIAGNOSTICS_STORAGE_KEY))[HELPER_DIAGNOSTICS_STORAGE_KEY];
    const sent: Record<string, number> = {};
    if (stored && typeof stored === 'object') {
      for (const [key, at] of Object.entries(stored)) {
        if (typeof at === 'number' && at <= now && now - at < HELPER_DIAGNOSTICS_WINDOW_MS) sent[key] = at;
      }
    }
    const key = diagnosticsReportKey(report);
    if (key in sent) return 'duplicate';
    sent[key] = now;
    await deps.storage.set({ [HELPER_DIAGNOSTICS_STORAGE_KEY]: sent });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? HELPER_DIAGNOSTICS_TIMEOUT_MS);
    try {
      const response = await deps.fetch(deps.url ?? HELPER_DIAGNOSTICS_URL, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report),
        credentials: 'omit', cache: 'no-store', signal: controller.signal
      });
      return response.ok ? 'sent' : 'failed';
    } catch {
      return 'failed';
    } finally {
      clearTimeout(timer);
    }
  }
  return report => {
    const result = queue.then(() => send(report));
    queue = result.catch(() => undefined);
    return result;
  };
}
