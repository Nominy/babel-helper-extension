/**
 * Task watcher, service-worker side (private build only). An alarm asks an open dashboard tab
 * to run Babel's own availability queries with the page's session, then raises alerts here.
 * The worker never calls Babel itself: its requests would carry a session cookie that only
 * Clerk in a live page keeps fresh. No dashboard tab means the watcher is blind, and says so.
 */
import {
  CATALOG_MAX_AGE_MS, CHECK_INTERVAL_MINUTES, WATCH_LOG_KEY, WATCH_MESSAGE, WATCH_SEED_KEY, WATCH_SETTINGS_KEY, WATCH_SOUND_MESSAGE, WATCH_STATE_KEY,
  acknowledge, appendLog, applyAvailability, applyTrouble, availabilityPath, availableText, badgeOf, catalogPath, markRemoteUnsent,
  normalizeWatchSettings, normalizeWatchState, pendingAlerts, privateChatId, readBatch, readCatalog, remoteMessages, taskProjectId, telegramSeed,
  watchedProjects,
  type ProbeReply, type WatchEffect, type WatchLogEvent, type WatchSettings, type WatchState
} from './core';

type Tab = { id?: number; url?: string; windowId?: number; discarded?: boolean; autoDiscardable?: boolean; status?: string };
type Listener<T extends unknown[]> = { addListener(listener: (...args: T) => void): void };
type NotificationOptions = {
  type: 'basic'; iconUrl: string; title: string; message: string; priority: number; requireInteraction: boolean;
};

declare const chrome: {
  runtime: {
    id: string;
    getURL(path: string): string;
    getManifest(): { host_permissions?: string[] };
    sendMessage(message: unknown): Promise<unknown>;
    onInstalled: Listener<[]>;
    onStartup: Listener<[]>;
    onMessage: { addListener(listener: (message: unknown, sender: { id?: string }, respond: (response: unknown) => void) => boolean | undefined): void };
  };
  alarms: {
    get(name: string): Promise<{ periodInMinutes?: number } | undefined>;
    create(name: string, info: { delayInMinutes: number; periodInMinutes: number }): Promise<void>;
    clear(name: string): Promise<boolean>;
    onAlarm: Listener<[alarm: { name: string }]>;
  };
  storage: {
    local: { get(keys: string | string[]): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
    onChanged: Listener<[changes: Record<string, unknown>, area: string]>;
  };
  tabs: {
    query(filter: { url: string }): Promise<Tab[]>;
    create(properties: { url: string; active: boolean }): Promise<Tab>;
    update(tabId: number, properties: { autoDiscardable: boolean }): Promise<Tab>;
  };
  windows: { update(windowId: number, info: { focused?: boolean; drawAttention?: boolean }): Promise<unknown> };
  scripting: {
    executeScript(injection: { target: { tabId: number }; world: 'MAIN'; func: (path: string) => Promise<ProbeReply>; args: [string] }):
      Promise<Array<{ result?: ProbeReply }>>;
  };
  notifications: {
    create(id: string, options: NotificationOptions): Promise<string>;
    clear(id: string): Promise<boolean>;
    onClicked: Listener<[id: string]>;
    onClosed: Listener<[id: string, byUser: boolean]>;
  };
  offscreen: {
    hasDocument(): Promise<boolean>;
    createDocument(parameters: { url: string; reasons: ['AUDIO_PLAYBACK']; justification: string }): Promise<void>;
  };
  action: { setBadgeText(details: { text: string }): Promise<void>; setBadgeBackgroundColor(details: { color: string }): Promise<void> };
  contextMenus: {
    removeAll(): Promise<void>;
    create(properties: { id: string; title: string; contexts: ['action'] }): void;
    onClicked: Listener<[info: { menuItemId: string | number }]>;
  };
};

const POLL_ALARM = 'babel-helper:task-watch:poll';
/** Re-raises alerts the user has not seen; needs no request to Babel. */
const NAG_ALARM = 'babel-helper:task-watch:nag';
const PROJECT_NOTIFICATION = 'babel-helper:task-watch:project:';
const TROUBLE_NOTIFICATION = 'babel-helper:task-watch:trouble';
const TEST_NOTIFICATION = 'babel-helper:task-watch:test';
const MENU_ID = 'babel-helper:task-watch';
const PAGE = 'dist/private/task-watch.html';
const OFFSCREEN_PAGE = 'dist/private/task-watch-offscreen.html';
/** Longer than the page's own 15 s request limit; covers a frozen tab and a stuck token renewal. */
const PROBE_TIMEOUT_MS = 25_000;
/** `{ telegramToken, telegramChatId }` from the local `.private-build` file, or null (esbuild define). */
declare const __TASK_WATCH_TELEGRAM_SEED__: unknown;
const TELEGRAM_API = 'https://api.telegram.org';

/** The isolated test runner rewrites the manifest's dashboard origin; follow the manifest. */
function dashboardOrigin(): string {
  const pattern = chrome.runtime.getManifest().host_permissions?.find((entry) => entry.endsWith('/*') && !entry.startsWith(TELEGRAM_API));
  if (!pattern) throw new Error('The manifest names no dashboard host.');
  return pattern.slice(0, -2);
}

/**
 * Runs in the dashboard page (MAIN world), so it must not use anything outside its own body.
 * Clerk's session token is short-lived (60 s by default) and a hidden tab's timers are
 * throttled, so the token is renewed through Clerk's own `session.getToken()` before the query.
 * The request gives up after 15 s.
 */
async function probeInPage(path: string): Promise<ProbeReply> {
  try {
    const clerk: unknown = 'Clerk' in window ? window.Clerk : null;
    if (clerk && typeof clerk === 'object' && 'loaded' in clerk && clerk.loaded === true) {
      const session: unknown = 'session' in clerk ? clerk.session : null;
      if (!session) return { kind: 'signed-out' };
      if (typeof session !== 'object' || !('getToken' in session) || typeof session.getToken !== 'function') {
        return { kind: 'failed', error: 'Clerk’s session has no getToken()' };
      }
      await session.getToken();
    }
    const response = await fetch(path, { headers: { 'x-trpc-source': 'nextjs-react' }, credentials: 'include', signal: AbortSignal.timeout(15_000) });
    let body: unknown = null;
    try { body = await response.json(); } catch { body = null; }
    return { kind: 'response', status: response.status, body };
  } catch (error) {
    return { kind: 'failed', error: error instanceof Error ? error.message : String(error) };
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function loadSettings(): Promise<WatchSettings> {
  return normalizeWatchSettings((await chrome.storage.local.get(WATCH_SETTINGS_KEY))[WATCH_SETTINGS_KEY]);
}

async function loadState(): Promise<WatchState> {
  return normalizeWatchState((await chrome.storage.local.get(WATCH_STATE_KEY))[WATCH_STATE_KEY]);
}

async function playAlertSound(): Promise<string> {
  try {
    if (!await chrome.offscreen.hasDocument()) {
      await chrome.offscreen.createDocument({ url: OFFSCREEN_PAGE, reasons: ['AUDIO_PLAYBACK'], justification: 'Play the task alert sound.' });
    }
    const answer = await chrome.runtime.sendMessage({ type: WATCH_SOUND_MESSAGE });
    if (answer && typeof answer === 'object' && 'ok' in answer && answer.ok === true) return '';
    return answer && typeof answer === 'object' && 'error' in answer && typeof answer.error === 'string'
      ? answer.error : 'The sound page did not answer.';
  } catch (error) {
    return describe(error);
  }
}

/** One Bot API call. The token is part of the URL, so a failure quotes only Telegram's own description. */
async function telegram(
  token: string, method: 'sendMessage', body: Record<string, unknown>
): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
  try {
    const response = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000)
    });
    const answer: unknown = await response.json();
    if (answer && typeof answer === 'object' && 'ok' in answer && answer.ok === true && 'result' in answer) return { ok: true, result: answer.result };
    const description = answer && typeof answer === 'object' && 'description' in answer && typeof answer.description === 'string'
      ? answer.description : `HTTP ${response.status}`;
    return { ok: false, error: `Telegram answered: ${description}` };
  } catch (error) {
    return { ok: false, error: `Telegram could not be reached: ${describe(error)}` };
  }
}

/**
 * Alerts go to one person's private chat. The bot may be a shared one that already serves groups
 * and reads its own updates on a server, so the watcher only ever sends: it never calls getUpdates
 * (a second reader breaks the first) and takes the chat from the user as their own user ID.
 * Empty fields disconnect.
 */
async function connectTelegram(token: string, chat: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const settings = await loadSettings();
  if (!token && !chat) {
    await chrome.storage.local.set({ [WATCH_SETTINGS_KEY]: { ...settings, telegramToken: '', telegramChatId: '' } });
    return { ok: true };
  }
  if (!token) return { ok: false, error: 'Paste the bot token.' };
  const chatId = privateChatId(chat);
  if (!chatId) {
    return { ok: false, error: 'Enter your own numeric Telegram user ID (digits only). Group and channel IDs are refused: alerts go to one person.' };
  }
  const sent = await telegram(token, 'sendMessage', { chat_id: chatId, text: 'Babel task watcher is connected. Alerts will arrive here, and only here.' });
  if (!sent.ok) {
    return /chat not found|initiate conversation|blocked by the user/i.test(sent.error)
      ? { ok: false, error: `${sent.error}. Open the bot in Telegram, press Start, then press Connect again.` }
      : sent;
  }
  await chrome.storage.local.set({ [WATCH_SETTINGS_KEY]: { ...settings, telegramToken: token, telegramChatId: chatId } });
  return { ok: true };
}

async function dashboardTabs(): Promise<Tab[]> {
  return chrome.tabs.query({ url: `${dashboardOrigin()}/*` });
}

/** Flashes the taskbar button of the window holding the dashboard. */
async function drawAttention(tabs: readonly Tab[]): Promise<void> {
  const windowId = tabs.find((tab) => tab.windowId !== undefined)?.windowId;
  if (windowId !== undefined) await chrome.windows.update(windowId, { drawAttention: true });
}

async function showProjectAlert(projectId: string, name: string, remaining: number | null): Promise<void> {
  const id = PROJECT_NOTIFICATION + projectId;
  // Creating over a shown notification replaces it silently; clearing first makes it pop again.
  await chrome.notifications.clear(id);
  await chrome.notifications.create(id, {
    type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'), priority: 2, requireInteraction: true,
    title: `Babel task available: ${name}`,
    message: `${remaining === null ? '' : `${remaining} left today. `}Click to open the task (opening it claims it).`
  });
}

/** Carries out a check's effects and returns the state to store. */
async function runEffects(state: WatchState, effects: readonly WatchEffect[], settings: WatchSettings, tabs: readonly Tab[]): Promise<WatchState> {
  const events: WatchLogEvent[] = [];
  let alerted = false;
  for (const effect of effects) {
    if (effect.type === 'log') events.push(effect.event);
    else if (effect.type === 'clear') await chrome.notifications.clear(PROJECT_NOTIFICATION + effect.projectId);
    else if (effect.type === 'clear-trouble') await chrome.notifications.clear(TROUBLE_NOTIFICATION);
    else if (effect.type === 'trouble') {
      await chrome.notifications.create(TROUBLE_NOTIFICATION, {
        type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'), priority: 2, requireInteraction: true,
        title: 'Babel task watcher is not checking', message: effect.message
      });
    } else {
      await showProjectAlert(effect.projectId, effect.name, effect.remaining);
      alerted = true;
    }
  }
  if (events.length > 0) {
    const stored = await chrome.storage.local.get(WATCH_LOG_KEY);
    await chrome.storage.local.set({ [WATCH_LOG_KEY]: appendLog(stored[WATCH_LOG_KEY], events) });
  }
  let next = state;
  if (alerted) {
    await drawAttention(tabs);
    if (settings.sound) next = { ...next, soundError: await playAlertSound() };
  }
  const texts = remoteMessages(effects);
  if (texts.length > 0 && settings.telegramToken && settings.telegramChatId) {
    const sent = await telegram(settings.telegramToken, 'sendMessage', { chat_id: settings.telegramChatId, text: texts.join('\n') });
    // An undelivered "tasks available" is sent again with each repeat of the on-screen alert.
    const alerts = effects.flatMap((effect) => effect.type === 'alert' ? [effect.projectId] : []);
    next = { ...markRemoteUnsent(next, alerts, !sent.ok), telegramError: sent.ok ? '' : sent.error };
  }
  return next;
}

async function showBadge(state: WatchState, settings: WatchSettings): Promise<void> {
  const badge = badgeOf(state, settings);
  await chrome.action.setBadgeBackgroundColor({ color: badge.color });
  await chrome.action.setBadgeText({ text: badge.text });
}

async function commit(result: { state: WatchState; effects: WatchEffect[] }, settings: WatchSettings, tabs: readonly Tab[]): Promise<void> {
  const state = await runEffects(result.state, result.effects, settings, tabs);
  await chrome.storage.local.set({ [WATCH_STATE_KEY]: state });
  await showBadge(state, settings);
  if (pendingAlerts(state, settings).length === 0) await chrome.alarms.clear(NAG_ALARM);
  else if (!await chrome.alarms.get(NAG_ALARM)) await chrome.alarms.create(NAG_ALARM, { delayInMinutes: 1, periodInMinutes: 1 });
}

async function check(): Promise<void> {
  const settings = await loadSettings();
  if (!settings.enabled) return;
  const now = Date.now();
  let state = await loadState();
  const tabs = await dashboardTabs();
  const fail = (status: 'blind' | 'error', message: string) => commit(applyTrouble(state, status, message, now), settings, tabs);
  const host = tabs.find((tab) => tab.id !== undefined && tab.discarded !== true && tab.status === 'complete');
  if (host?.id === undefined) {
    return fail('blind', 'No Babel dashboard tab is open and loaded. Keep one open so the watcher can check for tasks.');
  }
  const tabId = host.id;
  // Memory Saver would discard an idle dashboard tab and leave the watcher blind.
  if (host.autoDiscardable !== false) await chrome.tabs.update(tabId, { autoDiscardable: false });
  const ask = async (path: string, count: number) => {
    const timedOut = Promise.withResolvers<ProbeReply>();
    const timer = setTimeout(
      () => timedOut.resolve({ kind: 'failed', error: `the dashboard tab did not answer within ${PROBE_TIMEOUT_MS / 1000} s` }), PROBE_TIMEOUT_MS
    );
    const probed = chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: probeInPage, args: [path] }).then(
      ([injection]): ProbeReply => injection?.result ?? { kind: 'failed', error: 'the dashboard tab returned nothing' },
      (error: unknown): ProbeReply => ({ kind: 'failed', error: describe(error) })
    );
    const reply = await Promise.race([probed, timedOut.promise]);
    clearTimeout(timer);
    return readBatch(reply, count);
  };
  const refreshCatalog = async (): Promise<string | null> => {
    const answer = await ask(catalogPath(), 2);
    if (!answer.ok) return answer.error;
    const catalog = readCatalog(answer.data[0], answer.data[1]);
    if (!catalog) return 'Babel sent its project list in an unexpected shape.';
    state = { ...state, catalog, catalogAt: now };
    return null;
  };

  if (now - state.catalogAt >= CATALOG_MAX_AGE_MS) {
    const error = await refreshCatalog();
    if (error) return fail('error', error);
  }
  let watched = watchedProjects(state.catalog, settings.mutedProjectIds);
  const results: Record<string, boolean> = {};
  if (watched.length > 0) {
    const answer = await ask(availabilityPath(watched.map((project) => project.projectId)), watched.length);
    if (!answer.ok) return fail('error', answer.error);
    for (const [index, project] of watched.entries()) {
      const available = answer.data[index];
      if (typeof available !== 'boolean') return fail('error', 'Babel answered the availability check in an unexpected shape.');
      results[project.projectId] = available;
    }
    // Work that just appeared: read today's limits again before alerting, so a project whose
    // limit was reached since the last catalog read does not alert.
    if (state.catalogAt !== now && watched.some((project) => results[project.projectId] && !state.available[project.projectId])) {
      const error = await refreshCatalog();
      if (error) return fail('error', error);
      watched = watchedProjects(state.catalog, settings.mutedProjectIds);
    }
  }
  const workingProjectIds = new Set<string>();
  for (const tab of tabs) {
    const projectId = tab.url ? taskProjectId(tab.url) : null;
    if (projectId) workingProjectIds.add(projectId);
  }
  await commit(applyAvailability(state, watched, results, { now, workingProjectIds }), settings, tabs);
}

async function nag(): Promise<void> {
  const settings = await loadSettings();
  const state = await loadState();
  const pending = pendingAlerts(state, settings);
  if (pending.length === 0) {
    await chrome.alarms.clear(NAG_ALARM);
    return;
  }
  const catalog = new Map(state.catalog.map((project) => [project.projectId, project]));
  const unsent: string[] = [];
  const texts: string[] = [];
  for (const { projectId, name } of pending) {
    const project = catalog.get(projectId);
    const remaining = project && project.limit !== null ? Math.max(0, project.limit - project.completedToday) : null;
    await showProjectAlert(projectId, name, remaining);
    if (state.available[projectId]?.remoteUnsent) {
      unsent.push(projectId);
      texts.push(availableText(name, remaining));
    }
  }
  await drawAttention(await dashboardTabs());
  let next = state;
  if (settings.sound) next = { ...next, soundError: await playAlertSound() };
  if (unsent.length > 0 && settings.telegramToken && settings.telegramChatId) {
    const sent = await telegram(settings.telegramToken, 'sendMessage', { chat_id: settings.telegramChatId, text: texts.join('\n') });
    next = { ...markRemoteUnsent(next, unsent, !sent.ok), telegramError: sent.ok ? '' : sent.error };
  }
  if (next !== state) await chrome.storage.local.set({ [WATCH_STATE_KEY]: next });
}

/** Keeps the alarm in step with the settings without restarting a running one. */
async function syncSchedule(): Promise<void> {
  const settings = await loadSettings();
  const state = await loadState();
  if (!settings.enabled) {
    await chrome.alarms.clear(POLL_ALARM);
    await chrome.alarms.clear(NAG_ALARM);
    for (const projectId of Object.keys(state.available)) await chrome.notifications.clear(PROJECT_NOTIFICATION + projectId);
    await chrome.notifications.clear(TROUBLE_NOTIFICATION);
    const off: WatchState = { ...state, status: 'off', detail: '', available: {}, troubleSince: 0, troubleNotified: false };
    await chrome.storage.local.set({ [WATCH_STATE_KEY]: off });
    return showBadge(off, settings);
  }
  const alarm = await chrome.alarms.get(POLL_ALARM);
  if (alarm?.periodInMinutes !== CHECK_INTERVAL_MINUTES) {
    await chrome.alarms.create(POLL_ALARM, { delayInMinutes: CHECK_INTERVAL_MINUTES, periodInMinutes: CHECK_INTERVAL_MINUTES });
  }
  await showBadge(state, settings);
}

async function acknowledgeProject(projectId: string): Promise<void> {
  const settings = await loadSettings();
  await commit(acknowledge(await loadState(), projectId, Date.now()), settings, []);
}

/** Not queued: nothing the watcher is busy with may delay the page that claims the task. */
async function openTask(projectId: string): Promise<void> {
  const tab = await chrome.tabs.create({ url: `${dashboardOrigin()}/projects/${projectId}/work`, active: true });
  if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
}

let queue: Promise<void> = Promise.resolve();

/** One job at a time. A job that throws leaves the watcher marked as failing instead of looking idle. */
function enqueue(job: () => Promise<void>): Promise<void> {
  const run = queue.then(job).catch(async (error: unknown) => {
    console.error('[Babel Helper] Task watcher failed.', error);
    const settings = await loadSettings();
    if (!settings.enabled) return;
    await commit(applyTrouble(await loadState(), 'error', `The watcher failed: ${describe(error)}`, Date.now()), settings, []);
  });
  queue = run.catch((error: unknown) => { console.error('[Babel Helper] Task watcher could not report its failure.', error); });
  return queue;
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM) void enqueue(check);
  else if (alarm.name === NAG_ALARM) void enqueue(nag);
});
chrome.runtime.onInstalled.addListener(() => {
  void chrome.contextMenus.removeAll().then(() => chrome.contextMenus.create({ id: MENU_ID, title: 'Task watcher', contexts: ['action'] }));
});
chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === MENU_ID) void chrome.tabs.create({ url: chrome.runtime.getURL(PAGE), active: true });
});
chrome.storage.onChanged.addListener((changes, area) => {
  // A changed setting applies at once: reschedule, then look again with the new set of projects.
  if (area === 'local' && WATCH_SETTINGS_KEY in changes) void enqueue(syncSchedule).then(() => enqueue(check));
});
chrome.notifications.onClicked.addListener((id) => {
  if (id === TROUBLE_NOTIFICATION) void chrome.tabs.create({ url: chrome.runtime.getURL(PAGE), active: true });
  if (!id.startsWith(PROJECT_NOTIFICATION)) return;
  const projectId = id.slice(PROJECT_NOTIFICATION.length);
  const failure = openTask(projectId).then(() => null, (error: unknown) => error);
  void enqueue(async () => {
    await chrome.notifications.clear(id);
    await acknowledgeProject(projectId);
    const error = await failure;
    if (error) throw error;
  });
});
chrome.notifications.onClosed.addListener((id, byUser) => {
  if (byUser && id.startsWith(PROJECT_NOTIFICATION)) void enqueue(() => acknowledgeProject(id.slice(PROJECT_NOTIFICATION.length)));
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !message || typeof message !== 'object') return;
  if (!('type' in message) || message.type !== WATCH_MESSAGE || !('operation' in message)) return;
  if (message.operation === 'check') {
    void enqueue(check).then(() => respond({ ok: true }));
    return true;
  }
  if (message.operation === 'test') {
    void (async () => {
      await chrome.notifications.clear(TEST_NOTIFICATION);
      await chrome.notifications.create(TEST_NOTIFICATION, {
        type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'), priority: 2, requireInteraction: true,
        title: 'Babel task available: test', message: 'This is how a task alert looks and sounds.'
      });
      await drawAttention(await dashboardTabs());
      const failures: string[] = [];
      const soundError = await playAlertSound();
      if (soundError) failures.push(`the sound failed: ${soundError}`);
      const settings = await loadSettings();
      if (settings.telegramToken && settings.telegramChatId) {
        const sent = await telegram(settings.telegramToken, 'sendMessage', { chat_id: settings.telegramChatId, text: 'Babel tasks available: test' });
        if (!sent.ok) failures.push(sent.error);
      }
      return failures;
    })().then(
      (failures) => respond(failures.length > 0 ? { ok: false, error: `The notification was shown, but ${failures.join('; ')}` } : { ok: true }),
      (error: unknown) => respond({ ok: false, error: describe(error) })
    );
    return true;
  }
  if (message.operation === 'telegram-connect') {
    const token = 'token' in message && typeof message.token === 'string' ? message.token.trim() : '';
    const chat = 'chat' in message && typeof message.chat === 'string' ? message.chat.trim() : '';
    void connectTelegram(token, chat).then(respond, (error: unknown) => respond({ ok: false, error: describe(error) }));
    return true;
  }
  return undefined;
});

/** Connects the bot written into this build, once. A refusal by Telegram is final; an unreachable Telegram is tried again at the next start. */
async function seedTelegram(): Promise<void> {
  const taken = (await chrome.storage.local.get(WATCH_SEED_KEY))[WATCH_SEED_KEY];
  const seed = telegramSeed(__TASK_WATCH_TELEGRAM_SEED__, await loadSettings(), taken);
  if (!seed) return;
  const connected = await connectTelegram(seed.token, seed.chatId);
  if (connected.ok || !connected.error.startsWith('Telegram could not be reached')) {
    await chrome.storage.local.set({ [WATCH_SEED_KEY]: seed.fingerprint });
  }
  if (!connected.ok) {
    const state = await loadState();
    await chrome.storage.local.set({ [WATCH_STATE_KEY]: { ...state, telegramError: `The bot set up for this build was not connected. ${connected.error}` } });
  }
}

// The worker restarts often; only a missing or changed alarm is (re)created.
void enqueue(syncSchedule).then(() => enqueue(seedTelegram));
