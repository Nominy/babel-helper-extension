import { errorMessage } from '../core/error-message';
import type { CommunityExtensionId } from './feed';
import { parseSettingsResult, type SettingsChannel, type SettingsResult, type SettingsValue } from './settings-schema';

/** Published on <html> by each extension's content script. */
const PRESENCE_ATTRIBUTES: Record<Exclude<CommunityExtensionId, 'helper'>, { version: string; id: string }> = {
  gold: { version: 'data-babel-gold-drafting-version', id: 'data-babel-gold-drafting-extension-id' },
  'review-helper': { version: 'data-babel-review-helper-version', id: 'data-babel-review-helper-extension-id' },
  'review-grader': { version: 'data-babel-review-grader-version', id: 'data-babel-review-grader-extension-id' }
};
const VERSION = /^\d+(\.\d+){0,3}$/;
const EXTENSION_ID = /^[a-p]{32}$/;
export const REVIEW_HELPER_HUB_MESSAGE = 'babel-review-helper:hub';
export const OPEN_HELPER_OPTIONS_MESSAGE = 'babel-helper:open-options';
export const TASK_TAB_QUERY_MESSAGE = 'babel-helper:task-tab-open';
const REVIEW_HELPER_TIMEOUT_MS = 5000;

export interface ExtensionPresence { version: string; extensionId: string }
export type LineupPresence = Record<CommunityExtensionId, ExtensionPresence | null>;

export function readLineupPresence(doc: Document, helper: ExtensionPresence): LineupPresence {
  const root = doc.documentElement;
  const read = (id: Exclude<CommunityExtensionId, 'helper'>): ExtensionPresence | null => {
    const version = root?.getAttribute(PRESENCE_ATTRIBUTES[id].version)?.trim() ?? '';
    const extensionId = root?.getAttribute(PRESENCE_ATTRIBUTES[id].id)?.trim() ?? '';
    return VERSION.test(version) && EXTENSION_ID.test(extensionId) ? { version, extensionId } : null;
  };
  return { helper, gold: read('gold'), 'review-helper': read('review-helper'), 'review-grader': read('review-grader') };
}

export interface GoldServerStatus {
  id: string;
  label: string;
  ok: boolean;
  checkedAt: string;
  detail: string;
  stats?: { workers: number; jobs: number; queued: number };
}
export type GoldModelState = 'missing' | 'outdated' | 'downloading' | 'ready' | 'error';
export const GOLD_MODEL_TEXT: Record<GoldModelState, string> = {
  ready: 'готовы', downloading: 'загружаются', missing: 'не загружены', outdated: 'устарели', error: 'ошибка'
};
export interface GoldModels {
  status: GoldModelState;
  tested: boolean;
  detail?: string;
  /** The model release this Gold drafts with, and its download size in bytes. */
  release: string;
  downloadBytes: number;
  /** With 'outdated': the installed older release ('' when unnamed). */
  installedRelease?: string;
}
export interface GoldCommunityStatus {
  gold: {
    version: string;
    provider: string;
    models: GoldModels;
    volunteer: { enabled: boolean; status: 'disabled' | 'connecting' | 'connected' | 'busy' | 'error' };
  };
  servers: GoldServerStatus[];
}
export type GoldStatusResult = { ok: true; status: GoldCommunityStatus } | { ok: false; error: string };

type UnknownRecord = Record<string, unknown>;
function record(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
const count = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

function failureText(response: unknown, fallback: string): string {
  if (record(response)) {
    for (const key of ['error', 'message']) {
      const value = response[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return fallback;
}

const GOLD_UNREADABLE = 'Gold Drafting прислал ответ, который эта версия Helper не может прочитать. Обновите оба расширения.';

/** Gold's `communityStatus` answer; servers that do not match the contract are dropped one by one. */
export function parseGoldCommunityStatus(response: unknown): GoldStatusResult {
  if (!record(response) || response.ok !== true) return { ok: false, error: failureText(response, GOLD_UNREADABLE) };
  const gold = response.gold;
  if (!record(gold) || typeof gold.version !== 'string' || typeof gold.provider !== 'string' ||
      !record(gold.models) || !record(gold.volunteer) || !Array.isArray(response.servers)) {
    return { ok: false, error: GOLD_UNREADABLE };
  }
  const { models, volunteer } = gold;
  if (!Object.prototype.hasOwnProperty.call(GOLD_MODEL_TEXT, String(models.status)) || typeof models.tested !== 'boolean' ||
      (models.detail !== undefined && typeof models.detail !== 'string') || typeof models.release !== 'string' ||
      !count(models.downloadBytes) || (models.installedRelease !== undefined && typeof models.installedRelease !== 'string') ||
      typeof volunteer.enabled !== 'boolean' || !['disabled', 'connecting', 'connected', 'busy', 'error'].includes(volunteer.status as string)) {
    return { ok: false, error: GOLD_UNREADABLE };
  }
  const servers: GoldServerStatus[] = [];
  for (const server of response.servers as unknown[]) {
    if (!record(server) || typeof server.id !== 'string' || typeof server.label !== 'string' || typeof server.ok !== 'boolean' ||
        typeof server.checkedAt !== 'string' || typeof server.detail !== 'string') continue;
    const stats = server.stats;
    const validStats = record(stats) && count(stats.workers) && count(stats.jobs) && count(stats.queued);
    if (stats !== undefined && !validStats) continue;
    servers.push({ id: server.id, label: server.label, ok: server.ok, checkedAt: server.checkedAt, detail: server.detail,
      ...(validStats ? { stats: { workers: stats.workers as number, jobs: stats.jobs as number, queued: stats.queued as number } } : {}) });
  }
  return {
    ok: true,
    status: {
      gold: {
        version: gold.version,
        provider: gold.provider,
        models: { status: models.status as GoldModelState, tested: models.tested,
          ...(typeof models.detail === 'string' && models.detail ? { detail: models.detail } : {}),
          release: models.release, downloadBytes: models.downloadBytes as number,
          ...(typeof models.installedRelease === 'string' ? { installedRelease: models.installedRelease } : {}) },
        volunteer: { enabled: volunteer.enabled, status: volunteer.status as GoldCommunityStatus['gold']['volunteer']['status'] }
      },
      servers
    }
  };
}

function openResult(response: unknown, unreadable: string): { ok: true } | { ok: false; error: string } {
  return record(response) && response.ok === true ? { ok: true } : { ok: false, error: failureText(response, unreadable) };
}

/** Request function with the shape of `requestGoldDraftingCommunity`. */
export type GoldRequest = (payload: { operation: 'ping' | 'communityStatus' | 'settingsSchema' | 'settingsUpdate' | 'openOptions';
  [key: string]: unknown }) => Promise<unknown>;

export interface GoldChannel {
  ping(): Promise<boolean>;
  status(): Promise<GoldStatusResult>;
  settings: SettingsChannel;
}

export function createGoldChannel(request: GoldRequest): GoldChannel {
  const settings = (response: unknown): SettingsResult => parseSettingsResult(response, 'gold', GOLD_UNREADABLE);
  return {
    async ping() {
      const response = await request({ operation: 'ping' });
      return record(response) && response.ok === true;
    },
    async status() {
      return parseGoldCommunityStatus(await request({ operation: 'communityStatus' }));
    },
    settings: {
      load: async () => settings(await request({ operation: 'settingsSchema' })),
      update: async (key: string, value: SettingsValue) => settings(await request({ operation: 'settingsUpdate', key, value })),
      openOptions: async () => openResult(await request({ operation: 'openOptions' }), 'Не удалось открыть настройки Gold Drafting.')
    }
  };
}

type RuntimeLike = {
  sendMessage(...args: unknown[]): void;
  lastError?: { message?: string };
};

function runtimeApi(): RuntimeLike | null {
  const runtime = (globalThis as { chrome?: { runtime?: RuntimeLike } }).chrome?.runtime;
  return runtime && typeof runtime.sendMessage === 'function' ? runtime : null;
}

/** One message to another extension (or, without `extensionId`, to Helper's own background). */
function send(runtime: RuntimeLike | null, extensionId: string | null, message: UnknownRecord, timeoutMs: number,
  unreachable: string): Promise<unknown> {
  const { promise, resolve } = Promise.withResolvers<unknown>();
  if (!runtime) {
    resolve({ ok: false, error: unreachable });
    return promise;
  }
  const timer = setTimeout(() => resolve({ ok: false, error: unreachable }), timeoutMs);
  const callback = (response: unknown) => {
    clearTimeout(timer);
    const lastError = runtime.lastError;
    resolve(lastError ? { ok: false, error: unreachable } : response);
  };
  try {
    if (extensionId) runtime.sendMessage(extensionId, message, callback);
    else runtime.sendMessage(message, callback);
  } catch (error) {
    clearTimeout(timer);
    resolve({ ok: false, error: `${unreachable} (${errorMessage(error)})` });
  }
  return promise;
}

const REVIEW_HELPER_UNREACHABLE = 'Не удалось связаться с Review Helper. Обновите страницу.';
const REVIEW_HELPER_UNREADABLE = 'Review Helper прислал ответ, который эта версия Helper не может прочитать. Обновите оба расширения.';

export interface ReviewHelperChannel {
  /** Review Helper's version from its background, or null when it doesn't answer. */
  ping(): Promise<string | null>;
  settings: SettingsChannel;
}

export function createReviewHelperChannel(extensionId: string, runtime: RuntimeLike | null = runtimeApi()): ReviewHelperChannel {
  const request = (operation: string, payload: UnknownRecord = {}) => send(runtime, extensionId,
    { type: REVIEW_HELPER_HUB_MESSAGE, version: 1, operation, ...payload }, REVIEW_HELPER_TIMEOUT_MS, REVIEW_HELPER_UNREACHABLE);
  const settings = (response: unknown) => parseSettingsResult(response, 'review-helper', REVIEW_HELPER_UNREADABLE);
  return {
    async ping() {
      const response = await request('ping');
      return record(response) && response.ok === true && typeof response.version === 'string' ? response.version : null;
    },
    settings: {
      load: async () => settings(await request('settingsSchema')),
      update: async (key, value) => settings(await request('settingsUpdate', { key, value })),
      openOptions: async () => openResult(await request('openOptions'), 'Не удалось открыть настройки Review Helper.')
    }
  };
}

/** Content scripts cannot open Helper's own options page; its background does. */
export async function openHelperOptions(runtime: RuntimeLike | null = runtimeApi()): Promise<{ ok: true } | { ok: false; error: string }> {
  const unreachable = 'Не удалось открыть настройки Helper. Обновите страницу.';
  return openResult(await send(runtime, null, { type: OPEN_HELPER_OPTIONS_MESSAGE }, REVIEW_HELPER_TIMEOUT_MS, unreachable), unreachable);
}

/**
 * Whether a Babel task (transcription page) is open in any tab, from Helper's background.
 * Rejects when the background doesn't answer.
 */
export async function isTaskTabOpen(runtime: RuntimeLike | null = runtimeApi()): Promise<boolean> {
  const unreachable = 'Не удалось проверить вкладки. Обновите страницу.';
  const response = await send(runtime, null, { type: TASK_TAB_QUERY_MESSAGE }, REVIEW_HELPER_TIMEOUT_MS, unreachable);
  if (record(response) && response.ok === true && typeof response.open === 'boolean') return response.open;
  throw new Error(record(response) && typeof response.error === 'string' ? response.error : unreachable);
}
