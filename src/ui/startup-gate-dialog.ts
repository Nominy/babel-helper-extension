import { applyComponent, themeRoot } from '@nominy/babel-extension-frontend';
import type {
  SelfTestCheckStatus,
  StartupGateActions,
  StartupGateModel,
  StartupGateView,
  StartupStepStatus
} from '../content/startup-gate';

const KEY_EVENTS = ['keydown', 'keypress', 'keyup'];
const STATUS_LABELS: Record<StartupStepStatus, string> = {
  waiting: 'Waiting', running: 'Working', pass: 'Ready', fail: 'Failed', skip: 'Skipped'
};
const ITEM_MARKS: Record<SelfTestCheckStatus, string> = { pending: '•', pass: '✓', fail: '✕', skip: '–' };
const ITEM_LABELS: Record<SelfTestCheckStatus, string> = { pending: 'checking', pass: 'ready', fail: 'not working', skip: 'not needed' };
const STYLES = `
  .steps, .failures ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
  .step { display: grid; gap: 4px; }
  .step-head { display: flex; justify-content: space-between; gap: 8px; }
  .step[data-status="fail"] .step-status { color: var(--bui-danger); }
  .step-detail, .failure p { margin: 0; overflow-wrap: anywhere; }
  .failures, .guidance { margin-top: 12px; }
  .failures { display: grid; gap: 8px; }
  [hidden] { display: none !important; }
  .loading { display: grid; gap: 6px; margin-bottom: 14px; }
  .loading-head { margin: 0; overflow-wrap: anywhere; }
  .items { list-style: none; margin: 4px 0 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 2px 12px; }
  .item { display: flex; gap: 6px; align-items: baseline; min-width: 0; }
  .item-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .item-mark { flex: none; width: 1em; text-align: center; }
  .item[data-status="pass"] .item-mark { color: var(--bui-success, currentColor); }
  .item[data-status="fail"] .item-mark, .item[data-status="fail"] .item-name { color: var(--bui-danger); }
  .item[data-status="skip"] { opacity: 0.6; }
  .item[data-status="pending"] .item-mark { animation: item-pulse 1.2s ease-in-out infinite; }
  @keyframes item-pulse { 50% { opacity: 0.25; } }
  @media (prefers-reduced-motion: reduce) { .item[data-status="pending"] .item-mark { animation: none; } }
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
  const later = 'You’re up to date. Babel may have changed — try again later or send the diagnostics.';
  if (update.state === 'idle' || update.state === 'checking') return 'Checking for updates…';
  if (update.state === 'applying') {
    return update.error ? 'Update didn’t finish. Reload the page to try again.' : 'Updating… Reload the page when it’s done.';
  }
  const result = update.result;
  if (!result.ok) return 'Couldn’t check for updates. Try again later or send the diagnostics.';
  if (result.status === 'update_available') return 'An update is ready.';
  return later;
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
  const title = element(doc, 'h2', 'title', 'Getting your task ready');
  title.id = 'startup-gate-title';
  const summary = element(doc, 'p', 'hint');
  summary.id = 'startup-gate-summary';
  // One bar for the whole dialog: the step furthest from done, and what it is doing now.
  const loading = element(doc, 'section');
  loading.className = 'loading';
  const loadingHead = element(doc, 'p');
  loadingHead.className = 'loading-head';
  const loadingTrack = element(doc, 'div', 'progress');
  loadingTrack.setAttribute('role', 'progressbar');
  const loadingFill = element(doc, 'div', 'progress-fill');
  loadingTrack.append(loadingFill);
  loading.append(loadingHead, loadingTrack);
  const steps = element(doc, 'ol');
  steps.className = 'steps';
  const failuresSection = element(doc, 'section');
  failuresSection.className = 'failures';
  const failuresTitle = element(doc, 'h3', 'section-title', 'What’s wrong');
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
  const proceed = element(doc, 'button', 'button', 'Continue now');
  proceed.setAttribute('data-variant', 'primary');
  for (const button of [copy, update, reload, proceed]) button.type = 'button';
  copy.addEventListener('click', () => actions.copyDiagnostics());
  update.addEventListener('click', () => actions.applyUpdate());
  reload.addEventListener('click', () => actions.reloadPage());
  proceed.addEventListener('click', () => actions.continueTask());
  const header = element(doc, 'header', 'header');
  header.append(title, summary);
  const body = element(doc, 'div', 'body');
  body.append(loading, steps, failuresSection, guidance, versions, copyStatus);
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
    title.textContent = failed ? 'Something isn’t working' : 'Getting your task ready';
    summary.textContent = 'Babel’s timer may already be running.';
    const current = failed ? null : model.loading;
    loading.hidden = !current;
    if (current) {
      const percent = Math.min(100, Math.round(current.progress.completed / current.progress.total * 100));
      loadingHead.replaceChildren(element(doc, 'strong', undefined, `${percent}%`), doc.createTextNode(` · ${current.detail}`));
      loadingTrack.setAttribute('aria-label', 'Task setup progress');
      loadingFill.style.width = `${percent}%`;
      loadingTrack.setAttribute('aria-valuemin', '0');
      loadingTrack.setAttribute('aria-valuemax', '100');
      loadingTrack.setAttribute('aria-valuenow', String(percent));
    }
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
      if (item.items?.length) {
        const list = element(doc, 'ul');
        list.className = 'items';
        list.setAttribute('aria-label', `${item.title} checks`);
        list.append(...item.items.map(entry => {
          const entryRow = element(doc, 'li', 'hint');
          entryRow.className += ' item';
          entryRow.setAttribute('data-status', entry.status);
          const mark = element(doc, 'span', undefined, ITEM_MARKS[entry.status]);
          mark.className = 'item-mark';
          mark.setAttribute('aria-hidden', 'true');
          const name = element(doc, 'span', undefined, entry.title);
          name.className = 'item-name';
          name.title = entry.title;
          entryRow.setAttribute('aria-label', `${entry.title}: ${ITEM_LABELS[entry.status]}`);
          entryRow.append(mark, name);
          return entryRow;
        }));
        row.append(list);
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
        element(doc, 'p', undefined, failure.detail)
      );
      if (failure.impact) item.append(element(doc, 'p', undefined, failure.impact));
      return item;
    }));
    guidance.hidden = !failed;
    guidance.textContent = failed ? guidanceText(model) : '';
    versions.hidden = !failed;
    versions.textContent = `Helper ${model.helperVersion || 'unknown'} · Gold Drafting ${model.goldVersion ?? 'not found'}`;
    copyStatus.textContent = model.copyStatus;
    copy.hidden = !failed;
    update.hidden = !(model.update.state === 'checked' && model.update.result.ok && model.update.result.status === 'update_available');
    reload.hidden = model.update.state !== 'applying';
    proceed.textContent = failed ? 'Continue anyway' : 'Continue now';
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
      // Removing the host (the page replacing body content) drops the modal from the top
      // layer but leaves it open, laid out in page flow below Babel. Reopen it as a modal.
      if (dialog.open && !dialog.matches(':modal')) hide();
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
