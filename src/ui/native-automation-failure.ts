/** Window event (JSON string detail) shared by MAIN and isolated worlds for every reported failure. */
export const NATIVE_AUTOMATION_FAILURE_EVENT = 'babel-helper:native-automation-failure';
/**
 * `<html>` attribute holding a JSON array of every distinct failure reported on this page,
 * from either world, so a reader that starts later still sees earlier reports.
 */
export const COMPATIBILITY_FAILURES_ATTRIBUTE = 'data-babel-helper-compat-failures';

export interface NativeAutomationFailure {
  /** Internal name: diagnostics only. */
  feature: string;
  /** Technical reason: diagnostics only. */
  reason: string;
  /** Plain user-facing title. */
  title: string;
}

function toFailure(value: unknown): NativeAutomationFailure | null {
  if (!value || typeof value !== 'object') return null;
  const { feature, reason, title } = value as Record<string, unknown>;
  if (typeof feature !== 'string' || typeof reason !== 'string') return null;
  return { feature, reason, title: typeof title === 'string' ? title : `${feature} stopped working.` };
}

export function parseNativeAutomationFailure(raw: unknown): NativeAutomationFailure | null {
  if (typeof raw !== 'string') return null;
  try {
    return toFailure(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Every distinct failure reported on this page so far, in report order. */
export function readCompatibilityFailures(doc: Document): NativeAutomationFailure[] {
  const raw = doc.documentElement?.getAttribute(COMPATIBILITY_FAILURES_ATTRIBUTE);
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.map(toFailure).filter((failure): failure is NativeAutomationFailure => failure !== null);
  } catch {
    return [];
  }
}

/**
 * Babel no longer matches what a Helper feature needs, so that feature stopped.
 * Only for compatibility causes; a user action that didn't happen uses `showHelperNotice`.
 * Shows no UI: the record goes to the console, the shared attribute and the window event.
 */
export function reportCompatibilityFailure(feature: string, reason: string, title = `${feature} stopped working.`): void {
  const failure: NativeAutomationFailure = { feature, reason, title };
  console.error(`[Babel Helper] ${feature} stopped:`, reason);
  const publish = () => {
    const recorded = readCompatibilityFailures(document);
    if (!recorded.some(entry => entry.feature === feature && entry.reason === reason && entry.title === title)) {
      document.documentElement.setAttribute(COMPATIBILITY_FAILURES_ATTRIBUTE, JSON.stringify([...recorded, failure]));
    }
    // After the attribute: a reader that read it first and then listens sees each report once.
    window.dispatchEvent(new CustomEvent(NATIVE_AUTOMATION_FAILURE_EVENT, { detail: JSON.stringify(failure) }));
  };
  // MAIN document_start scripts can run before <html> exists.
  if (document.documentElement) publish();
  else document.addEventListener('DOMContentLoaded', publish, { once: true });
}
