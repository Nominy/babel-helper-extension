import { themeRoot, applyComponent } from '@nominy/babel-extension-frontend';

const dismissedFailures = new Set<string>();

/** Window event (JSON string detail) shared by MAIN and isolated worlds for every reported failure. */
export const NATIVE_AUTOMATION_FAILURE_EVENT = 'babel-helper:native-automation-failure';
/** Toast marker carrying the same JSON, for failures reported before a listener existed. */
export const NATIVE_AUTOMATION_FAILURE_ATTRIBUTE = 'data-babel-helper-automation-failure';

export interface NativeAutomationFailure {
  /** Internal name: toast dedupe and diagnostics only. */
  feature: string;
  /** Technical reason: diagnostics only. */
  reason: string;
  /** Plain user-facing title and advice, as shown in the toast. */
  title: string;
  advice: string;
}

export const NATIVE_AUTOMATION_FAILURE_ADVICE = 'Save your work and reload the page. If it keeps happening, update Helper.';

export function parseNativeAutomationFailure(raw: unknown): NativeAutomationFailure | null {
  if (typeof raw !== 'string') return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    const { feature, reason, title, advice } = value as Record<string, unknown>;
    if (typeof feature !== 'string' || typeof reason !== 'string') return null;
    return {
      feature, reason,
      title: typeof title === 'string' ? title : `${feature} stopped working.`,
      advice: typeof advice === 'string' ? advice : NATIVE_AUTOMATION_FAILURE_ADVICE
    };
  } catch {
    return null;
  }
}

/**
 * A failed native hook stops its automation; never hide it behind polling.
 * `reason` is technical and goes to diagnostics only; `text` overrides the toast copy when a plainer one fits.
 */
export function showNativeAutomationFailure(
  feature: string, reason: string, text: { title?: string; advice?: string } = {}
): void {
  const failure: NativeAutomationFailure = {
    feature, reason,
    title: text.title ?? `${feature} stopped working.`,
    advice: text.advice ?? NATIVE_AUTOMATION_FAILURE_ADVICE
  };
  const payload = JSON.stringify(failure);
  // Published before toast deduplication: every failure, including repeats, is a fact for the startup check.
  window.dispatchEvent(new CustomEvent(NATIVE_AUTOMATION_FAILURE_EVENT, { detail: payload }));
  const id = `babel-helper-native-failure-${feature.replace(/[^a-z0-9-]/gi, '-')}`;
  if (dismissedFailures.has(id) || document.getElementById(id)) return;
  const root = document.createElement('div');
  root.id = id;
  root.setAttribute(NATIVE_AUTOMATION_FAILURE_ATTRIBUTE, payload);
  themeRoot(root, 'white');
  applyComponent(root, 'toast');
  root.setAttribute('role', 'alert');
  root.dataset.tone = 'danger';
  Object.assign(root.style, { position: 'fixed', right: '18px', bottom: '18px', maxWidth: '380px', padding: '14px' });
  const title = document.createElement('div');
  applyComponent(title, 'title');
  title.textContent = failure.title;
  const detail = document.createElement('p');
  detail.textContent = failure.advice;
  const reload = document.createElement('button');
  reload.type = 'button';
  applyComponent(reload, 'button');
  reload.textContent = 'Reload page';
  reload.addEventListener('click', () => window.location.reload());
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  applyComponent(dismiss, 'button');
  dismiss.textContent = 'Dismiss';
  dismiss.setAttribute('aria-label', `Dismiss: ${failure.title}`);
  dismiss.addEventListener('click', () => {
    dismissedFailures.add(id);
    root.remove();
  });
  const actions = document.createElement('div');
  Object.assign(actions.style, { display: 'flex', gap: '8px' });
  actions.append(reload, dismiss);
  root.append(title, detail, actions);
  (document.body || document.documentElement).appendChild(root);
}
