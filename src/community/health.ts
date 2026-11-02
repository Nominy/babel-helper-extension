/** Latest finished startup check, kept for the Community Center's Health section. */
export const COMMUNITY_HEALTH_STORAGE_KEY = 'babel-helper:community-health';

export type CommunityHealthCheckStatus = 'pending' | 'pass' | 'fail' | 'skip';
export interface CommunityHealthCheck {
  id: string;
  group: string;
  title: string;
  status: CommunityHealthCheckStatus;
  detail: string;
}
export interface CommunityHealthRecord {
  /** ISO time the checks finished. */
  at: string;
  reviewActionId: string;
  helperVersion: string;
  checks: CommunityHealthCheck[];
}

type StorageArea = {
  get(key: string, callback: (items: Record<string, unknown> | undefined) => void): void;
  set(items: Record<string, unknown>, callback: () => void): void;
};
type ChromeLike = { storage?: { local?: StorageArea }; runtime?: { lastError?: { message?: string } } };

const STATUSES: readonly CommunityHealthCheckStatus[] = ['pending', 'pass', 'fail', 'skip'];

function chromeApi(): ChromeLike | undefined {
  return (globalThis as { chrome?: ChromeLike }).chrome;
}

export function createCommunityHealthRecord(
  result: { reviewActionId: string; checks: readonly CommunityHealthCheck[] },
  helperVersion: string,
  at: Date = new Date()
): CommunityHealthRecord {
  return {
    at: at.toISOString(),
    reviewActionId: result.reviewActionId,
    helperVersion,
    checks: result.checks.map(({ id, group, title, status, detail }) => ({ id, group, title, status, detail }))
  };
}

export function parseCommunityHealthRecord(value: unknown): CommunityHealthRecord | null {
  if (!value || typeof value !== 'object') return null;
  const { at, reviewActionId, helperVersion, checks } = value as Record<string, unknown>;
  if (typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || typeof reviewActionId !== 'string' ||
      typeof helperVersion !== 'string' || !Array.isArray(checks)) return null;
  const parsed: CommunityHealthCheck[] = [];
  for (const item of checks as unknown[]) {
    if (!item || typeof item !== 'object') return null;
    const { id, group, title, status, detail } = item as Record<string, unknown>;
    if (typeof id !== 'string' || typeof group !== 'string' || typeof title !== 'string' || typeof detail !== 'string' ||
        !STATUSES.includes(status as CommunityHealthCheckStatus)) return null;
    parsed.push({ id, group, title, status: status as CommunityHealthCheckStatus, detail });
  }
  return { at, reviewActionId, helperVersion, checks: parsed };
}

export function saveCommunityHealthRecord(record: CommunityHealthRecord, chrome: ChromeLike | undefined = chromeApi()): Promise<void> {
  const storage = chrome?.storage?.local;
  if (!storage) return Promise.reject(new Error('Хранилище расширения недоступно.'));
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  storage.set({ [COMMUNITY_HEALTH_STORAGE_KEY]: record }, () => {
    const error = chrome?.runtime?.lastError;
    if (error) reject(new Error(error.message || 'Не удалось сохранить результаты проверки.'));
    else resolve();
  });
  return promise;
}

/** The stored record, or null when no task has finished its checks yet. */
export function loadCommunityHealthRecord(chrome: ChromeLike | undefined = chromeApi()): Promise<CommunityHealthRecord | null> {
  const storage = chrome?.storage?.local;
  if (!storage) return Promise.reject(new Error('Хранилище расширения недоступно.'));
  const { promise, resolve, reject } = Promise.withResolvers<CommunityHealthRecord | null>();
  storage.get(COMMUNITY_HEALTH_STORAGE_KEY, items => {
    const error = chrome?.runtime?.lastError;
    if (error) reject(new Error(error.message || 'Не удалось прочитать результаты проверки.'));
    else resolve(parseCommunityHealthRecord(items?.[COMMUNITY_HEALTH_STORAGE_KEY]));
  });
  return promise;
}
