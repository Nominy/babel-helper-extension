/**
 * Task watcher (private build only, never in the Store package): the rules, with no browser APIs.
 *
 * Babel has no push signal for new work. The project page asks `worker.hasAvailableWork`
 * ({ projectId } → boolean) for its Start button; the projects page reads the daily limit
 * and today's count from `worker.getProjectsWithAvailability` joined to `worker.getProjects`
 * by `projectId`. Both are queries of Babel's tRPC API and batch into one GET, as Babel's
 * own client sends them: `/api/trpc/a,b?batch=1&input={"0":{json},"1":{json}}`, a query
 * without input being `{ json: null, meta: { values: ['undefined'] } }` (verified against
 * dashboard.babel.audio on 2026-11-30). A claim only happens when a task page opens.
 */

export const WATCH_SETTINGS_KEY = 'babel-helper:task-watch';
export const WATCH_STATE_KEY = 'babel-helper:task-watch-state';
export const WATCH_LOG_KEY = 'babel-helper:task-watch-log';
/** Which build-time Telegram connection (bot ID and chat) this profile has already taken. */
export const WATCH_SEED_KEY = 'babel-helper:task-watch-telegram-seed';
export const WATCH_MESSAGE = 'babel-helper:task-watch';
export const WATCH_SOUND_MESSAGE = 'babel-helper:task-watch-sound';
export const WATCH_LOG_LIMIT = 5000;
/** Limits and today's count change when the user submits or the ET day turns over. */
export const CATALOG_MAX_AGE_MS = 10 * 60_000;
export const CHECK_INTERVAL_MINUTES = 2;

export interface WatchSettings {
  enabled: boolean;
  sound: boolean;
  mutedProjectIds: string[];
  /** Telegram bot that repeats the alerts to the user's phone; both empty when not connected. */
  telegramToken: string;
  telegramChatId: string;
}

export const DEFAULT_WATCH_SETTINGS: WatchSettings = {
  enabled: true, sound: true, mutedProjectIds: [], telegramToken: '', telegramChatId: ''
};

export interface WatchProject {
  projectId: string;
  name: string;
  /** Daily task limit; null when the project has none or the worker is exempt. */
  limit: number | null;
  completedToday: number;
  /** Why no task can be taken now, in the user's words; null when one can. */
  blocked: string | null;
}

export interface AvailableProject {
  name: string;
  since: number;
  /** The user saw it (clicked, dismissed, or has the project's task open). */
  acknowledged: boolean;
  /** Telegram did not take the "tasks available" message; it is sent again with each repeat of the alert. */
  remoteUnsent?: boolean;
}

export type WatchStatus = 'off' | 'watching' | 'blind' | 'error';

export interface WatchState {
  status: WatchStatus;
  /** What is wrong, when blind or failing; otherwise empty. */
  detail: string;
  checkedAt: number;
  catalogAt: number;
  catalog: WatchProject[];
  available: Record<string, AvailableProject>;
  /** Start of the current blind/error stretch; 0 while checks succeed. */
  troubleSince: number;
  /** The current stretch has been shown as a notification. */
  troubleNotified: boolean;
  /** Why the last alert sound did not play; empty when it did. */
  soundError: string;
  /** Why the last Telegram message was not delivered; empty when it was. */
  telegramError: string;
}

export const INITIAL_WATCH_STATE: WatchState = {
  status: 'off', detail: '', checkedAt: 0, catalogAt: 0, catalog: [], available: {}, troubleSince: 0, troubleNotified: false,
  soundError: '', telegramError: ''
};

export type WatchLogKind = 'available' | 'gone' | 'stopped' | 'acknowledged' | 'trouble' | 'watching' | 'gap';
export interface WatchLogEvent { at: number; kind: WatchLogKind; projectId?: string; name?: string; detail?: string }

export type WatchEffect =
  | { type: 'alert'; projectId: string; name: string; remaining: number | null }
  | { type: 'clear'; projectId: string }
  | { type: 'trouble'; message: string }
  | { type: 'clear-trouble' }
  | { type: 'log'; event: WatchLogEvent };

export type ProbeReply =
  | { kind: 'response'; status: number; body: unknown }
  | { kind: 'signed-out' }
  | { kind: 'failed'; error: string };

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeWatchSettings(value: unknown): WatchSettings {
  const stored = record(value) ? value : {};
  return {
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_WATCH_SETTINGS.enabled,
    sound: typeof stored.sound === 'boolean' ? stored.sound : DEFAULT_WATCH_SETTINGS.sound,
    mutedProjectIds: Array.isArray(stored.mutedProjectIds)
      ? stored.mutedProjectIds.filter((id): id is string => typeof id === 'string')
      : [],
    telegramToken: typeof stored.telegramToken === 'string' ? stored.telegramToken.trim() : '',
    telegramChatId: typeof stored.telegramChatId === 'string' ? privateChatId(stored.telegramChatId) ?? '' : ''
  };
}

/**
 * A Telegram user ID, which is also the ID of that user's private chat with a bot: positive
 * digits. Group and channel IDs are negative and usernames are not IDs, so neither can be
 * stored: the watcher writes to one person, even through a bot that also serves groups.
 */
export function privateChatId(value: string): string | null {
  const id = value.trim();
  return /^[1-9]\d{4,15}$/.test(id) ? id : null;
}

/**
 * The Telegram connection written into a private build from the local `.private-build` file, so a
 * reload connects without typing. Taken once per bot and chat: a profile that already took it, or
 * that is connected, keeps its own choice (including a later Disconnect).
 */
export function telegramSeed(
  built: unknown, settings: WatchSettings, taken: unknown
): { token: string; chatId: string; fingerprint: string } | null {
  if (!record(built) || typeof built.telegramToken !== 'string' || typeof built.telegramChatId !== 'string') return null;
  const token = built.telegramToken.trim();
  const chatId = privateChatId(built.telegramChatId);
  const botId = /^(\d+):\S+$/.exec(token)?.[1];
  if (!chatId || !botId || settings.telegramToken || settings.telegramChatId) return null;
  const fingerprint = `${botId}:${chatId}`;
  return taken === fingerprint ? null : { token, chatId, fingerprint };
}

export function normalizeWatchState(value: unknown): WatchState {
  return record(value) && typeof value.status === 'string' && record(value.available) && Array.isArray(value.catalog)
    ? { ...INITIAL_WATCH_STATE, ...(value as Partial<WatchState>) }
    : INITIAL_WATCH_STATE;
}

const UNDEFINED_INPUT = { json: null, meta: { values: ['undefined'] } };

function batchPath(procedures: Array<[name: string, input: unknown]>): string {
  const input = Object.fromEntries(procedures.map(([, value], index) => [index, value]));
  return `/api/trpc/${procedures.map(([name]) => name).join(',')}?batch=1&input=${encodeURIComponent(JSON.stringify(input))}`;
}

export function catalogPath(): string {
  return batchPath([['worker.getProjects', UNDEFINED_INPUT], ['worker.getProjectsWithAvailability', UNDEFINED_INPUT]]);
}

export function availabilityPath(projectIds: readonly string[]): string {
  return batchPath(projectIds.map((projectId) => ['worker.hasAvailableWork', { json: { projectId } }]));
}

/** The `json` of each answer in a batch, or why the batch cannot be trusted. Never guesses a value. */
export function readBatch(reply: ProbeReply, count: number): { ok: true; data: unknown[] } | { ok: false; error: string } {
  if (reply.kind === 'signed-out') return { ok: false, error: 'The Babel dashboard tab is signed out.' };
  if (reply.kind === 'failed') return { ok: false, error: `The request to Babel failed: ${reply.error}` };
  const items = Array.isArray(reply.body) ? reply.body : null;
  const firstError = items?.map((item) => (record(item) && record(item.error) && record(item.error.json) ? item.error.json.message : null))
    .find((message) => typeof message === 'string');
  if (reply.status !== 200) {
    return { ok: false, error: `Babel answered HTTP ${reply.status}${typeof firstError === 'string' ? `: ${firstError}` : ''}.` };
  }
  if (!items || items.length !== count) return { ok: false, error: 'Babel answered in an unexpected shape.' };
  const data: unknown[] = [];
  for (const item of items) {
    const answer = record(item) && record(item.result) && record(item.result.data) ? item.result.data : null;
    if (!answer || !('json' in answer)) {
      return { ok: false, error: typeof firstError === 'string' ? `Babel answered: ${firstError}` : 'Babel answered in an unexpected shape.' };
    }
    data.push(answer.json);
  }
  return { ok: true, data };
}

/** Transcription projects the worker can open, with today's limit; null when Babel's lists are not lists. */
export function readCatalog(projects: unknown, availability: unknown): WatchProject[] | null {
  if (!Array.isArray(projects) || !Array.isArray(availability)) return null;
  const byId = new Map<string, UnknownRecord>();
  for (const entry of availability) if (record(entry) && typeof entry.projectId === 'string') byId.set(entry.projectId, entry);
  const catalog: WatchProject[] = [];
  for (const project of projects) {
    if (!record(project) || typeof project.projectId !== 'string') continue;
    if (project.permissionStatus !== 'active' || project.status !== 'active' || project.productKind !== 'transcription') continue;
    const details = byId.get(project.projectId);
    const stats = details && record(details.workerStats) ? details.workerStats : {};
    const dailyLimit = details && record(details.taskLimit) && typeof details.taskLimit.limit === 'number' ? details.taskLimit.limit : null;
    const limit = details?.isDailyTaskLimitExempt === true ? null : dailyLimit;
    const completedToday = typeof stats.tasksCompletedToday === 'number' ? stats.tasksCompletedToday : 0;
    const blocked = !details ? 'Babel sent no limits for this project'
      : details.isPriorityLocked === true || details.isGatingLocked === true ? 'locked'
      : stats.hasReachedMaxWorkItemsPerUserLimit === true ? 'lifetime limit reached'
      : limit !== null && completedToday >= limit ? 'daily limit reached'
      : null;
    catalog.push({
      projectId: project.projectId,
      name: typeof project.name === 'string' && project.name ? project.name : project.projectId,
      limit, completedToday, blocked
    });
  }
  return catalog;
}

export function watchedProjects(catalog: readonly WatchProject[], mutedProjectIds: readonly string[]): WatchProject[] {
  return catalog.filter((project) => project.blocked === null && !mutedProjectIds.includes(project.projectId));
}

/**
 * The project whose task page a tab shows. Babel's editor lives at `/projects/<id>/work` and
 * at `/transcription/<segment>` (it redirects between the two); only the first is known to
 * carry the project id, so a `/transcription/…` tab is matched only if its segment is one.
 * A miss costs one alert for a project the user is already working on.
 */
export function taskProjectId(url: string): string | null {
  let pathname: string;
  try { pathname = new URL(url).pathname; } catch { return null; }
  const match = /^\/(?:projects\/([^/]+)\/work|transcription\/([^/]+))(?:\/|$)/.exec(pathname);
  return match ? match[1] ?? match[2] : null;
}

export interface TickContext {
  now: number;
  /** Projects whose task page is open: the user is already on them. */
  workingProjectIds: ReadonlySet<string>;
}

/**
 * Time in which no check ran at all (Chrome closed, computer asleep, watcher off). Logged so the
 * log tells "nobody looked" from "looked and found nothing".
 */
function gapEvents(state: WatchState, now: number): WatchEffect[] {
  if (state.checkedAt === 0 || now - state.checkedAt <= 2 * CHECK_INTERVAL_MINUTES * 60_000) return [];
  return [{ type: 'log', event: {
    at: now, kind: 'gap',
    detail: `no checks for ${Math.round((now - state.checkedAt) / 60_000)} min, from ${new Date(state.checkedAt).toISOString()} to ${new Date(now).toISOString()}`
  } }];
}

/**
 * One successful check. `results` holds Babel's answer for every watched project. Work that
 * appears alerts once, unless the user already has that project's task open; work that goes
 * clears its alert.
 */
export function applyAvailability(
  state: WatchState, watched: readonly WatchProject[], results: Readonly<Record<string, boolean>>, context: TickContext
): { state: WatchState; effects: WatchEffect[] } {
  const effects = gapEvents(state, context.now);
  const available: Record<string, AvailableProject> = {};
  if (state.troubleSince !== 0) effects.push({ type: 'log', event: { at: context.now, kind: 'watching' } });
  if (state.troubleNotified) effects.push({ type: 'clear-trouble' });
  for (const project of watched) {
    const { projectId, name } = project;
    if (results[projectId] !== true) continue;
    const previous = state.available[projectId];
    const working = context.workingProjectIds.has(projectId);
    if (!previous) {
      effects.push({ type: 'log', event: { at: context.now, kind: 'available', projectId, name } });
      if (!working) {
        effects.push({
          type: 'alert', projectId, name,
          remaining: project.limit === null ? null : Math.max(0, project.limit - project.completedToday)
        });
      }
    } else if (working && !previous.acknowledged) {
      effects.push({ type: 'clear', projectId });
    }
    available[projectId] = { ...previous, name, since: previous?.since ?? context.now, acknowledged: working || previous?.acknowledged === true };
  }
  for (const [projectId, previous] of Object.entries(state.available)) {
    if (available[projectId]) continue;
    const stillWatched = watched.some((project) => project.projectId === projectId);
    effects.push({ type: 'clear', projectId }, { type: 'log', event: {
      at: context.now, kind: stillWatched ? 'gone' : 'stopped', projectId, name: previous.name,
      detail: `available for ${Math.max(1, Math.round((context.now - previous.since) / 60_000))} min`
    } });
  }
  return {
    state: { ...state, status: 'watching', detail: '', checkedAt: context.now, troubleSince: 0, troubleNotified: false, available },
    effects
  };
}

/**
 * A check that could not run or could not be trusted; never read as "no work". The first one
 * shows in the badge and the log. The notification waits for a second failed check in a row,
 * because a single one is usually the dashboard tab being mid-navigation.
 */
export function applyTrouble(
  state: WatchState, status: 'blind' | 'error', message: string, now: number
): { state: WatchState; effects: WatchEffect[] } {
  const first = state.troubleSince === 0;
  const effects = gapEvents(state, now);
  if (first) effects.push({ type: 'log', event: { at: now, kind: 'trouble', detail: message } });
  else if (!state.troubleNotified) effects.push({ type: 'trouble', message });
  return {
    state: { ...state, status, detail: message, checkedAt: now, troubleSince: state.troubleSince || now, troubleNotified: !first },
    effects
  };
}

export function availableText(name: string, remaining: number | null): string {
  return `Babel tasks available: ${name}${remaining === null ? '' : ` (${remaining} left today)`}`;
}

/**
 * What a user away from the computer is told through Telegram: the moments that raise a
 * notification on screen, the end of the work so a trip to the computer can be skipped, and
 * afterwards any stretch in which nothing was checking (computer asleep, Chrome closed).
 */
export function remoteMessages(effects: readonly WatchEffect[]): string[] {
  return effects.flatMap((effect) => {
    if (effect.type === 'alert') return [availableText(effect.name, effect.remaining)];
    if (effect.type === 'trouble') return [`Babel task watcher is not checking: ${effect.message}`];
    if (effect.type === 'clear-trouble') return ['Babel task watcher is checking again.'];
    if (effect.type !== 'log') return [];
    if (effect.event.kind === 'gone') return [`Babel tasks gone: ${effect.event.name}, ${effect.event.detail}`];
    if (effect.event.kind === 'gap') return [`Babel task watcher was not running: ${effect.event.detail}`];
    return [];
  });
}

/** Records whether Telegram took the "tasks available" message of these projects. */
export function markRemoteUnsent(state: WatchState, projectIds: readonly string[], unsent: boolean): WatchState {
  const available = { ...state.available };
  for (const projectId of projectIds) {
    const entry = available[projectId];
    if (entry) available[projectId] = { ...entry, remoteUnsent: unsent };
  }
  return { ...state, available };
}

export function acknowledge(state: WatchState, projectId: string, now: number): { state: WatchState; effects: WatchEffect[] } {
  const entry = state.available[projectId];
  if (!entry || entry.acknowledged) return { state, effects: [] };
  return {
    state: { ...state, available: { ...state.available, [projectId]: { ...entry, acknowledged: true } } },
    effects: [{ type: 'log', event: { at: now, kind: 'acknowledged', projectId, name: entry.name } }]
  };
}

/** Alerts the user has not seen yet: these keep sounding. */
export function pendingAlerts(state: WatchState, settings: WatchSettings): Array<{ projectId: string; name: string }> {
  if (!settings.enabled) return [];
  return Object.entries(state.available)
    .filter(([, entry]) => !entry.acknowledged)
    .map(([projectId, entry]) => ({ projectId, name: entry.name }));
}

export function badgeOf(state: WatchState, settings: WatchSettings): { text: string; color: string } {
  if (!settings.enabled) return { text: '', color: '#6b7280' };
  if (state.status === 'blind' || state.status === 'error') return { text: '!', color: '#dc2626' };
  const count = Object.keys(state.available).length;
  return count > 0 ? { text: String(count), color: '#ea580c' } : { text: 'on', color: '#16a34a' };
}

export function appendLog(log: unknown, events: readonly WatchLogEvent[]): WatchLogEvent[] {
  const existing = Array.isArray(log) ? log as WatchLogEvent[] : [];
  return [...existing, ...events].slice(-WATCH_LOG_LIMIT);
}
