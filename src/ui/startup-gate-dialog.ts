import { applyComponent, themeRoot } from '@nominy/babel-extension-frontend';
import type {
  StartupGateActions,
  StartupGateModel,
  StartupGateView,
  StartupStepStatus
} from '../content/startup-gate';

const KEY_EVENTS = ['keydown', 'keypress', 'keyup'];
const STATUS_LABELS: Record<StartupStepStatus, string> = {
  waiting: 'Waiting', running: 'In progress', pass: 'Ready', fail: 'Failed', skip: 'Skipped'
};
const STYLES = `
  .steps, .failures ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
  .step { display: grid; gap: 4px; }
  .step-head { display: flex; justify-content: space-between; gap: 8px; }
  .step[data-status="fail"] .step-status { color: var(--bui-danger); }
  .step-detail, .failure p { margin: 0; overflow-wrap: anywhere; }
  .failures, .guidance { margin-top: 12px; }
  .failures { display: grid; gap: 8px; }
  [hidden] { display: none !important; }
`;

function element<K extends keyof HTMLElementTagNameMap>(
  doc: Document, tag: K, component?: string, text?: string
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (component) applyComponent(node, component);
  if (text !== undefined) node.textContent = text;
  return node;
}

function guidanceText(model: StartupGateModel): string {
  const update = model.update;
  const later = 'The failure most likely comes from a recent Babel change. Check for Gold Drafting and Helper updates ' +
    'later, or report it with the copied diagnostics. You can continue to the task at your own discretion.';
  if (update.state === 'idle' || update.state === 'checking') return 'Checking for a Helper update…';
  if (update.state === 'applying') {
    return update.error
      ? `Chrome reported "${update.error}" while updating Helper. If Helper restarted, reload this page to use the new version.`
      : 'Chrome is installing the Helper update. Reload this page when it finishes to use the new version.';
  }
  const result = update.result;
  if (!result.ok) return `Helper could not check for updates: ${result.error} ${later}`;
  if (result.status === 'update_available') {
    return `Helper ${result.availableVersion || 'update'} is available (you have ${result.installedVersion}). ` +
      'Update Helper, then reload this page; the update may already fix this.';
  }
  if (result.status === 'throttled') {
    return `Chrome checked for Helper updates recently, so it did not check again; Helper ${result.installedVersion} is installed. ${later}`;
  }
  return `Helper ${result.installedVersion} is the latest version. ${later}`;
}

/**
 * Modal top-layer dialog in an isolated shadow root. Babel stays mounted and inert underneath;
 * key events never reach Babel's or Helper's hotkeys while it is open.
 */
export function createStartupGateDialog(doc: Document, actions: StartupGateActions): StartupGateView {
  const host = doc.createElement('div');
  host.setAttribute('data-babel-helper-startup-gate', '');
  const shadow = host.attachShadow({ mode: 'open' });
  const style = element(doc, 'style');
  style.textContent = STYLES;
  const dialog = element(doc, 'dialog', 'dialog');
  dialog.setAttribute('aria-labelledby', 'startup-gate-title');
  dialog.setAttribute('aria-describedby', 'startup-gate-summary');
  // Focus the dialog itself, so a stray Enter or Space never triggers an action.
  dialog.autofocus = true;
  const title = element(doc, 'h2', 'title', 'Preparing your task');
  title.id = 'startup-gate-title';
  const summary = element(doc, 'p', 'hint');
  summary.id = 'startup-gate-summary';
  const steps = element(doc, 'ol');
  steps.className = 'steps';
  const failuresSection = element(doc, 'section');
  failuresSection.className = 'failures';
  const failuresTitle = element(doc, 'h3', 'section-title', 'What failed');
  const failuresList = element(doc, 'ul');
  failuresSection.append(failuresTitle, failuresList);
  const guidance = element(doc, 'p', 'notice');
  guidance.className += ' guidance';
  const versions = element(doc, 'p', 'meta');
  const copyStatus = element(doc, 'p', 'status');
  copyStatus.setAttribute('role', 'status');
  const copy = element(doc, 'button', 'button', 'Copy diagnostics');
  const update = element(doc, 'button', 'button', 'Update Helper');
  const reload = element(doc, 'button', 'button', 'Reload page');
  const proceed = element(doc, 'button', 'button', 'Continue without waiting');
  proceed.setAttribute('data-variant', 'primary');
  for (const button of [copy, update, reload, proceed]) button.type = 'button';
  copy.addEventListener('click', () => actions.copyDiagnostics());
  update.addEventListener('click', () => actions.applyUpdate());
  reload.addEventListener('click', () => actions.reloadPage());
  proceed.addEventListener('click', () => actions.continueTask());
  const header = element(doc, 'header', 'header');
  header.append(title, summary);
  const body = element(doc, 'div', 'body');
  body.append(steps, failuresSection, guidance, versions, copyStatus);
  const footer = element(doc, 'footer', 'footer');
  footer.append(copy, update, reload, proceed);
  dialog.append(header, body, footer);
  shadow.append(style, dialog);
  themeRoot(dialog);

  // Chrome dispatches 'close' asynchronously; one owned close() consumes one event.
  let ownCloses = 0;
  // Escape stays inside the gate; a close Chrome forces anyway is the user's continue.
  dialog.addEventListener('cancel', event => event.preventDefault());
  dialog.addEventListener('close', () => {
    if (ownCloses > 0) ownCloses -= 1;
    else actions.continueTask();
  });
  const guard = (event: Event) => {
    if (dialog.open) event.stopImmediatePropagation();
  };
  // Registered at document_start, ahead of Babel's and Helper's own capture listeners.
  for (const type of KEY_EVENTS) doc.defaultView?.addEventListener(type, guard, true);

  function render(model: StartupGateModel): void {
    const failed = model.phase === 'failed';
    title.textContent = failed ? 'Some task checks failed' : 'Preparing your task';
    summary.textContent = failed
      ? 'Helper found problems while preparing this task. Babel may already be counting task time.'
      : 'Babel is loading underneath. Babel may already be counting task time; you can continue without waiting.';
    steps.replaceChildren(...model.steps.map(item => {
      const row = element(doc, 'li');
      row.className = 'step';
      row.setAttribute('data-status', item.status);
      const head = element(doc, 'div');
      head.className = 'step-head';
      const status = element(doc, 'span', 'meta', STATUS_LABELS[item.status]);
      status.className += ' step-status';
      head.append(element(doc, 'strong', undefined, item.title), status);
      const detail = element(doc, 'p', 'hint', item.detail);
      detail.className += ' step-detail';
      row.append(head, detail);
      if (item.status === 'running') {
        const track = element(doc, 'div', 'progress');
        track.setAttribute('role', 'progressbar');
        track.setAttribute('aria-label', `${item.title} progress`);
        const fill = element(doc, 'div', 'progress-fill');
        if (item.progress && item.progress.total > 0) {
          fill.style.width = `${Math.min(100, Math.round(item.progress.completed / item.progress.total * 100))}%`;
          track.setAttribute('aria-valuemin', '0');
          track.setAttribute('aria-valuemax', String(item.progress.total));
          track.setAttribute('aria-valuenow', String(item.progress.completed));
        } else {
          track.setAttribute('data-indeterminate', 'true');
        }
        track.append(fill);
        row.append(track);
      }
      return row;
    }));
    failuresSection.hidden = !failed;
    failuresList.replaceChildren(...model.failures.map(failure => {
      const item = element(doc, 'li', 'notice');
      item.className += ' failure';
      item.setAttribute('data-tone', 'danger');
      item.append(
        element(doc, 'strong', undefined, failure.title),
        element(doc, 'p', undefined, `Why: ${failure.detail}`)
      );
      if (failure.impact) item.append(element(doc, 'p', undefined, `What you lose: ${failure.impact}`));
      return item;
    }));
    guidance.hidden = !failed;
    guidance.textContent = failed ? guidanceText(model) : '';
    versions.textContent = `Helper ${model.helperVersion || 'unknown'} · Gold Drafting ${model.goldVersion ?? 'not detected'}`;
    copyStatus.textContent = model.copyStatus;
    copy.hidden = !failed;
    update.hidden = !(model.update.state === 'checked' && model.update.result.ok && model.update.result.status === 'update_available');
    reload.hidden = model.update.state !== 'applying';
    proceed.textContent = failed ? 'Continue to task' : 'Continue without waiting';
  }

  function hide(): void {
    if (!dialog.open) return;
    ownCloses += 1;
    dialog.close();
  }

  return {
    show(model) {
      render(model);
      if (!host.isConnected) (doc.body ?? doc.documentElement).append(host);
      if (!dialog.open) dialog.showModal();
    },
    hide,
    dispose() {
      hide();
      host.remove();
      for (const type of KEY_EVENTS) doc.defaultView?.removeEventListener(type, guard, true);
    }
  };
}
