/** The watcher's own page (private build only): its switch, what it sees, and its log. */
import { ensureUiStyles } from '@nominy/babel-extension-frontend';
import {
  CHECK_INTERVAL_MINUTES, WATCH_LOG_KEY, WATCH_LOG_LIMIT, WATCH_MESSAGE, WATCH_SETTINGS_KEY, WATCH_STATE_KEY,
  normalizeWatchSettings, normalizeWatchState, type WatchLogEvent, type WatchSettings, type WatchState
} from './core';

declare const chrome: {
  runtime: { sendMessage(message: unknown): Promise<unknown> };
  storage: {
    local: { get(keys: string[]): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
    onChanged: { addListener(listener: (changes: Record<string, unknown>, area: string) => void): void };
  };
};

const LOG_ROWS = 200;

function element<T extends HTMLElement>(id: string, kind: { new(): T }): T {
  const found = document.getElementById(id);
  if (!(found instanceof kind)) throw new Error(`Task watcher page is missing #${id}.`);
  return found;
}

const statusLine = element('status', HTMLParagraphElement);
const soundError = element('sound-error', HTMLParagraphElement);
const actionResult = element('action-result', HTMLParagraphElement);
const enabledBox = element('enabled', HTMLInputElement);
const soundBox = element('sound', HTMLInputElement);
const projectRows = element('projects', HTMLTableSectionElement);
const noProjects = element('no-projects', HTMLParagraphElement);
const logRows = element('log', HTMLTableSectionElement);
const logCount = element('log-count', HTMLParagraphElement);
const telegramStatus = element('telegram-status', HTMLParagraphElement);
const telegramError = element('telegram-error', HTMLParagraphElement);
const telegramResult = element('telegram-result', HTMLParagraphElement);
const tokenInput = element('telegram-token', HTMLInputElement);
const chatInput = element('telegram-chat', HTMLInputElement);

let settings: WatchSettings = normalizeWatchSettings(null);
let log: WatchLogEvent[] = [];

function clock(at: number): string {
  return new Date(at).toLocaleTimeString();
}

function row(cells: Array<string | Node>): HTMLTableRowElement {
  const tr = document.createElement('tr');
  for (const cell of cells) tr.appendChild(document.createElement('td')).append(cell);
  return tr;
}

function save(change: Partial<WatchSettings>): Promise<void> {
  return chrome.storage.local.set({ [WATCH_SETTINGS_KEY]: { ...settings, ...change } });
}

function showStatus(state: WatchState): void {
  const failing = state.status === 'blind' || state.status === 'error';
  statusLine.textContent = !settings.enabled ? 'Off.'
    : failing ? state.detail
    : state.checkedAt === 0 ? `On. The first check runs within ${CHECK_INTERVAL_MINUTES} minutes, or press Check now.`
    : `Watching, checking every ${CHECK_INTERVAL_MINUTES} minutes. Last check ${clock(state.checkedAt)}.`;
  if (failing && settings.enabled) statusLine.dataset.tone = 'danger';
  else delete statusLine.dataset.tone;
  soundError.hidden = !state.soundError;
  soundError.textContent = state.soundError ? `The last alert sound did not play: ${state.soundError}` : '';
  telegramStatus.textContent = settings.telegramChatId
    ? `Connected. Alerts go to the private chat of Telegram user ${settings.telegramChatId} and nowhere else.`
    : 'Not connected.';
  telegramError.hidden = !state.telegramError;
  telegramError.textContent = state.telegramError ? `The last Telegram message was not delivered. ${state.telegramError}` : '';
}

function showProjects(state: WatchState): void {
  noProjects.hidden = state.catalog.length > 0;
  projectRows.replaceChildren(...state.catalog.map((project) => {
    const alert = document.createElement('input');
    alert.type = 'checkbox';
    alert.checked = !settings.mutedProjectIds.includes(project.projectId);
    alert.setAttribute('aria-label', `Alert for ${project.name}`);
    alert.addEventListener('change', () => {
      const others = settings.mutedProjectIds.filter((id) => id !== project.projectId);
      void save({ mutedProjectIds: alert.checked ? others : [...others, project.projectId] });
    });
    const available = state.available[project.projectId];
    return row([
      project.name,
      project.limit === null ? `${project.completedToday}` : `${project.completedToday} / ${project.limit}`,
      project.blocked ?? (available ? `tasks available since ${clock(available.since)}` : 'no tasks'),
      alert
    ]);
  }));
}

function showLog(): void {
  logCount.textContent = `${log.length} events kept (the newest ${WATCH_LOG_LIMIT}); showing the latest ${Math.min(log.length, LOG_ROWS)}.`;
  logRows.replaceChildren(...log.slice(-LOG_ROWS).reverse().map((event) => row([
    new Date(event.at).toLocaleString(), new Date(event.at).toISOString().slice(11, 19), event.kind, event.name ?? '', event.detail ?? ''
  ])));
}

async function render(): Promise<void> {
  const stored = await chrome.storage.local.get([WATCH_SETTINGS_KEY, WATCH_STATE_KEY, WATCH_LOG_KEY]);
  settings = normalizeWatchSettings(stored[WATCH_SETTINGS_KEY]);
  const state = normalizeWatchState(stored[WATCH_STATE_KEY]);
  const storedLog = stored[WATCH_LOG_KEY];
  log = Array.isArray(storedLog) ? storedLog : [];
  enabledBox.checked = settings.enabled;
  soundBox.checked = settings.sound;
  if (document.activeElement !== tokenInput) tokenInput.value = settings.telegramToken;
  if (document.activeElement !== chatInput) chatInput.value = settings.telegramChatId;
  showStatus(state);
  showProjects(state);
  showLog();
}

async function request(
  operation: 'check' | 'test' | 'telegram-connect', done: string, result: HTMLParagraphElement = actionResult, payload: Record<string, string> = {}
): Promise<void> {
  result.hidden = false;
  delete result.dataset.tone;
  result.textContent = 'Working…';
  let answer: unknown;
  try {
    answer = await chrome.runtime.sendMessage({ ...payload, type: WATCH_MESSAGE, operation });
  } catch (error) {
    answer = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  if (answer && typeof answer === 'object' && 'ok' in answer && answer.ok === true) {
    result.textContent = done;
    return;
  }
  result.dataset.tone = 'danger';
  result.textContent = answer && typeof answer === 'object' && 'error' in answer && typeof answer.error === 'string'
    ? answer.error : 'The watcher did not answer.';
}

enabledBox.addEventListener('change', () => void save({ enabled: enabledBox.checked }));
soundBox.addEventListener('change', () => void save({ sound: soundBox.checked }));
element('check', HTMLButtonElement).addEventListener('click', () => void request('check', 'Checked.'));
element('test', HTMLButtonElement).addEventListener('click', () => void request(
  'test', `A test alert was shown and its sound played${settings.telegramChatId ? ', and a message was sent to Telegram' : ''}.`
));
element('telegram-connect', HTMLButtonElement).addEventListener('click', () => {
  const token = tokenInput.value.trim();
  const chat = chatInput.value.trim();
  void request('telegram-connect', token || chat ? 'Connected. A confirmation was sent to Telegram.' : 'Disconnected.', telegramResult, { token, chat });
});
element('export', HTMLButtonElement).addEventListener('click', () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(log, null, 1)], { type: 'application/json' }));
  link.download = `babel-task-watch-log-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (WATCH_SETTINGS_KEY in changes || WATCH_STATE_KEY in changes || WATCH_LOG_KEY in changes)) void render();
});

ensureUiStyles();
void render();
