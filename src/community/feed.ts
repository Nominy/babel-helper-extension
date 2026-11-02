/** Community Center feed (`babel-community-feed-v1`), served by review-backend and bundled with Helper. */
export const COMMUNITY_FEED_SCHEMA = 'babel-community-feed-v1';
export const COMMUNITY_FEED_URL = 'https://reviewgen.ovh/community/feed.json';
export const COMMUNITY_FEED_TIMEOUT_MS = 5000;

export type CommunityExtensionId = 'helper' | 'gold' | 'review-helper' | 'review-grader';
export type CommunityRole = 'L1' | 'L2';

export interface CommunityFeedExtension {
  id: CommunityExtensionId;
  name: string;
  summary: string;
  storeUrl?: string;
  forRoles: CommunityRole[];
}
export interface CommunityFeedUpdate {
  id: string;
  extension: CommunityExtensionId | 'all';
  version?: string;
  date: string;
  title: string;
  summary: string;
  items: string[];
}
export interface CommunityFeedPost { id: string; date: string; title: string; summary: string; body: string[] }
export interface CommunityFeedVideo { id: string; title: string; description: string; youtubeId: string; language: string }
export interface CommunityFeedDemo {
  id: string;
  extension: CommunityExtensionId;
  feature?: string;
  title: string;
  steps: string[];
  youtubeId?: string;
}
export interface CommunityFeedLink { id: string; title: string; description: string; url: string }

export interface CommunityFeed {
  schema: typeof COMMUNITY_FEED_SCHEMA;
  updatedAt: string;
  extensions: CommunityFeedExtension[];
  updates: CommunityFeedUpdate[];
  posts: CommunityFeedPost[];
  videos: CommunityFeedVideo[];
  demos: CommunityFeedDemo[];
  links: CommunityFeedLink[];
}

export type CommunityFeedSource = 'online' | 'bundled';
export interface LoadedCommunityFeed { feed: CommunityFeed; source: CommunityFeedSource }

type UnknownRecord = Record<string, unknown>;

const EXTENSION_IDS: readonly CommunityExtensionId[] = ['helper', 'gold', 'review-helper', 'review-grader'];
const ROLES: readonly CommunityRole[] = ['L1', 'L2'];
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function record(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function date(value: unknown): string | null {
  const source = text(value);
  return source && Number.isFinite(Date.parse(source)) ? source : null;
}

/** Every entry must be a non-empty string; one bad entry invalidates the list. */
function texts(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const result: string[] = [];
  for (const entry of value) {
    const item = text(entry);
    if (item === null) return null;
    result.push(item);
  }
  return result;
}

function httpsUrl(value: unknown): string | null {
  const source = text(value);
  if (!source) return null;
  try {
    return new URL(source).protocol === 'https:' ? source : null;
  } catch {
    return null;
  }
}

function extensionId(value: unknown): CommunityExtensionId | null {
  return EXTENSION_IDS.includes(value as CommunityExtensionId) ? value as CommunityExtensionId : null;
}

function parseExtension(value: unknown): CommunityFeedExtension | null {
  if (!record(value)) return null;
  const id = extensionId(value.id);
  const name = text(value.name);
  const summary = text(value.summary);
  if (!id || !name || !summary || !Array.isArray(value.forRoles)) return null;
  const forRoles = ROLES.filter(role => (value.forRoles as unknown[]).includes(role));
  if (forRoles.length !== value.forRoles.length) return null;
  let storeUrl: string | undefined;
  if (value.storeUrl !== undefined) {
    const url = httpsUrl(value.storeUrl);
    if (!url) return null;
    storeUrl = url;
  }
  return { id, name, summary, ...(storeUrl ? { storeUrl } : {}), forRoles };
}

function parseUpdate(value: unknown): CommunityFeedUpdate | null {
  if (!record(value)) return null;
  const id = text(value.id);
  const extension = value.extension === 'all' ? 'all' : extensionId(value.extension);
  const updateDate = date(value.date);
  const title = text(value.title);
  const summary = text(value.summary);
  const items = texts(value.items);
  if (!id || !extension || !updateDate || !title || !summary || !items) return null;
  let version: string | undefined;
  if (value.version !== undefined) {
    const parsed = text(value.version);
    if (!parsed) return null;
    version = parsed;
  }
  return { id, extension, ...(version ? { version } : {}), date: updateDate, title, summary, items };
}

function parsePost(value: unknown): CommunityFeedPost | null {
  if (!record(value)) return null;
  const id = text(value.id);
  const postDate = date(value.date);
  const title = text(value.title);
  const summary = text(value.summary);
  const body = texts(value.body);
  return id && postDate && title && summary && body ? { id, date: postDate, title, summary, body } : null;
}

function parseVideo(value: unknown): CommunityFeedVideo | null {
  if (!record(value)) return null;
  const id = text(value.id);
  const title = text(value.title);
  const description = text(value.description);
  const language = text(value.language);
  const youtubeId = typeof value.youtubeId === 'string' && YOUTUBE_ID.test(value.youtubeId) ? value.youtubeId : null;
  return id && title && description && language && youtubeId ? { id, title, description, youtubeId, language } : null;
}

function parseDemo(value: unknown): CommunityFeedDemo | null {
  if (!record(value)) return null;
  const id = text(value.id);
  const extension = extensionId(value.extension);
  const title = text(value.title);
  const steps = texts(value.steps);
  if (!id || !extension || !title || !steps?.length) return null;
  let feature: string | undefined;
  if (value.feature !== undefined) {
    const parsed = text(value.feature);
    if (!parsed) return null;
    feature = parsed;
  }
  let youtubeId: string | undefined;
  if (value.youtubeId !== undefined) {
    if (typeof value.youtubeId !== 'string' || !YOUTUBE_ID.test(value.youtubeId)) return null;
    youtubeId = value.youtubeId;
  }
  return { id, extension, ...(feature ? { feature } : {}), title, steps, ...(youtubeId ? { youtubeId } : {}) };
}

function parseLink(value: unknown): CommunityFeedLink | null {
  if (!record(value)) return null;
  const id = text(value.id);
  const title = text(value.title);
  const description = text(value.description);
  const url = httpsUrl(value.url);
  return id && title && description && url ? { id, title, description, url } : null;
}

/** Keeps each valid item, dropping invalid ones and later duplicates of an id. */
function list<T extends { id: string }>(value: unknown, parse: (item: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of value) {
    const parsed = parse(item);
    if (!parsed || seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    result.push(parsed);
  }
  return result;
}

/** The feed, or null when it is not a `babel-community-feed-v1` document. Unknown fields are ignored. */
export function parseCommunityFeed(value: unknown): CommunityFeed | null {
  if (!record(value) || value.schema !== COMMUNITY_FEED_SCHEMA) return null;
  const updatedAt = date(value.updatedAt);
  if (!updatedAt) return null;
  return {
    schema: COMMUNITY_FEED_SCHEMA,
    updatedAt,
    extensions: list(value.extensions, parseExtension),
    updates: list(value.updates, parseUpdate),
    posts: list(value.posts, parsePost),
    videos: list(value.videos, parseVideo),
    demos: list(value.demos, parseDemo),
    links: list(value.links, parseLink)
  };
}

type FetchLike = (url: string, init: { signal: AbortSignal; credentials: 'omit' }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * The online feed when it arrives valid within the timeout; otherwise Helper's bundled copy,
 * validated the same way. A bundled copy that fails validation is a build defect and throws.
 */
export async function loadCommunityFeed(options: {
  fetch: FetchLike;
  bundled: unknown;
  url?: string;
  timeoutMs?: number;
}): Promise<LoadedCommunityFeed> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? COMMUNITY_FEED_TIMEOUT_MS);
  let online: CommunityFeed | null = null;
  try {
    const response = await options.fetch(options.url ?? COMMUNITY_FEED_URL, { signal: controller.signal, credentials: 'omit' });
    if (response.ok) online = parseCommunityFeed(await response.json());
  } catch {
    // Offline, blocked, timed out or not JSON: the bundled copy below is the documented source.
  } finally {
    clearTimeout(timer);
  }
  if (online) return { feed: online, source: 'online' };
  const bundled = parseCommunityFeed(options.bundled);
  if (!bundled) throw new Error('Встроенные в Helper новости сообщества повреждены. Обновите Helper.');
  return { feed: bundled, source: 'bundled' };
}
