#!/usr/bin/env node

import { readFile, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  assertVersionAboveStore,
  getDefaultEnvFiles,
  loadCwsEnvironment,
  parseItemUrl
} from '@nominy/babel-extension-build';

const rootDir = resolve(import.meta.dirname, '..');
const args = parseArgs(process.argv.slice(2));

if (args.flags.has('help')) {
  printHelp();
  process.exit(0);
}

const envFile = args.values.get('env-file') ?? args.values.get('file');
const loaded = await loadCwsEnvironment(rootDir, envFile);

const manifest = await readManifest();
const zipPath = resolve(
  rootDir,
  args.values.get('zip') ??
    process.env.CWS_ZIP_PATH ??
    resolve(rootDir, '.artifacts', `babel-helper-extension-${manifest.version}.zip`)
);
const publishType = normalizePublishType(
  args.values.get('publish-type') ?? process.env.CWS_PUBLISH_TYPE ?? 'DEFAULT_PUBLISH'
);
// A bare `--skip-review` flag means true; otherwise `--skip-review VALUE` or the environment decides.
const skipReview = args.flags.has('skip-review') || parseBoolean(
  args.values.get('skip-review') ?? process.env.CWS_SKIP_REVIEW ?? 'false'
);
const cancelPendingSubmission = parseBoolean(process.env.CWS_CANCEL_PENDING ?? 'false');
const pollIntervalMs = parsePositiveInteger(
  args.values.get('poll-interval-ms') ?? process.env.CWS_POLL_INTERVAL_MS ?? '5000',
  'poll interval'
);
const pollTimeoutMs = parsePositiveInteger(
  args.values.get('poll-timeout-ms') ?? process.env.CWS_POLL_TIMEOUT_MS ?? '120000',
  'poll timeout'
);
const requestRetryCount = parseNonNegativeInteger(
  args.values.get('request-retries') ?? process.env.CWS_REQUEST_RETRIES ?? '3',
  'request retry count'
);
const requestRetryDelayMs = parsePositiveInteger(
  args.values.get('request-retry-delay-ms') ?? process.env.CWS_REQUEST_RETRY_DELAY_MS ?? '1000',
  'request retry delay'
);
const { publisherId, extensionId } = resolveItemTarget();

await ensureReadableFile(zipPath);

console.log(`Preparing Chrome Web Store upload for ${extensionId} (${manifest.version})`);
console.log(`ZIP: ${zipPath}`);

const accessToken = await getAccessToken();

assertVersionAboveStore(manifest.version, await fetchStoreVersions());

if (cancelPendingSubmission) {
  ensureApiSuccess(await requestStore('cancelSubmission'), 'submission cancellation');
  console.log(`Cancelled pending Chrome Web Store submission for ${extensionId}.`);
}

const uploadResult = await requestStore('upload', { 'Content-Type': 'application/zip' }, await readFile(zipPath));
ensureApiSuccess(uploadResult, 'upload');

const finalUploadResult = await waitForUploadIfNeeded(uploadResult, pollIntervalMs, pollTimeoutMs);
ensureApiSuccess(finalUploadResult, 'upload status');

console.log(`Upload response:\n${formatJson(finalUploadResult)}`);

const publishBody = {
  ...(publishType !== 'DEFAULT_PUBLISH' ? { publishType } : {}),
  ...(skipReview ? { skipReview: true } : {})
};
const publishResult = Object.keys(publishBody).length > 0
  ? await requestStore('publish', { 'Content-Type': 'application/json' }, JSON.stringify(publishBody))
  : await requestStore('publish');
ensureApiSuccess(publishResult, 'publish');

console.log(`Publish response:\n${formatJson(publishResult)}`);
console.log('Chrome Web Store publish request completed successfully.');

function parseArgs(argv) {
  const values = new Map();
  const flags = new Set();

  for (let index = 0; index < argv.length; index += 1) {
    const entry = argv[index];
    if (!entry.startsWith('--')) {
      throw new Error(`Unexpected argument: ${entry}`);
    }

    const trimmed = entry.slice(2);
    const equalsIndex = trimmed.indexOf('=');
    if (equalsIndex >= 0) {
      const key = trimmed.slice(0, equalsIndex);
      const value = trimmed.slice(equalsIndex + 1);
      values.set(key, value);
      continue;
    }

    const next = argv[index + 1];
    if (!next || next.startsWith('--')) {
      flags.add(trimmed);
      continue;
    }

    values.set(trimmed, next);
    index += 1;
  }

  return { values, flags };
}

function printHelp() {
  console.log(`Usage: node scripts/publish-cws.mjs [options]

Options:
  --zip PATH               ZIP to upload. Defaults to .artifacts/babel-helper-extension-<version>.zip
  --env-file PATH          Local dotenv file. Defaults to first readable file in:
                           ${getDefaultEnvFiles().join(', ')}
  --file PATH              Alias for --env-file
  --publish-type TYPE      DEFAULT_PUBLISH or STAGED_PUBLISH
  --skip-review            Request skipReview=true
  --poll-interval-ms N     Upload-status polling interval in milliseconds
  --poll-timeout-ms N      Upload-status polling timeout in milliseconds
  --request-retries N      Transient transport retries per API request. Defaults to 3
  --request-retry-delay-ms N
                           Base delay between transient request retries in milliseconds
  --help                   Show this help

Environment:
  CWS_CLIENT_ID
  CWS_CLIENT_SECRET
  CWS_REFRESH_TOKEN
  CWS_ACCESS_TOKEN         Optional short-lived fallback when refresh credentials are unavailable
  CWS_PUBLISHER_ID
  CWS_EXTENSION_ID
  CWS_ITEM_URL             Alternative to CWS_PUBLISHER_ID + CWS_EXTENSION_ID
  CWS_ZIP_PATH
  CWS_PUBLISH_TYPE
  CWS_SKIP_REVIEW
  CWS_CANCEL_PENDING      Cancel the current pending review before uploading
  CWS_POLL_INTERVAL_MS
  CWS_POLL_TIMEOUT_MS
  CWS_REQUEST_RETRIES
  CWS_REQUEST_RETRY_DELAY_MS
`);
}

async function readManifest() {
  const raw = await readFile(join(rootDir, 'manifest.json'), 'utf8');
  return JSON.parse(raw.replace(/^\uFEFF/, ''));
}

function resolveItemTarget() {
  const itemUrl = process.env.CWS_ITEM_URL?.trim();
  if (itemUrl) {
    return parseItemUrl(itemUrl, loaded.filePath ?? 'CWS_ITEM_URL');
  }

  const publisherId = process.env.CWS_PUBLISHER_ID?.trim();
  const extensionId = process.env.CWS_EXTENSION_ID?.trim();

  if (!publisherId || !extensionId) {
    throw new Error(
      'Missing Chrome Web Store item target. Set CWS_ITEM_URL or both CWS_PUBLISHER_ID and CWS_EXTENSION_ID.'
    );
  }

  return { publisherId, extensionId };
}

async function ensureReadableFile(filePath) {
  try {
    await access(filePath, constants.R_OK);
  } catch (error) {
    throw new Error(
      `Cannot read ZIP file at ${filePath}. Run "npm run build:zip" first or pass --zip PATH.\n` +
        `${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function getAccessToken() {
  const clientId = process.env.CWS_CLIENT_ID?.trim();
  const clientSecret = process.env.CWS_CLIENT_SECRET?.trim();
  const refreshToken = process.env.CWS_REFRESH_TOKEN?.trim();

  if (clientId && clientSecret && refreshToken) {
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token'
    });

    const tokenResult = await requestJson('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body
    });

    const accessToken = tokenResult?.access_token;
    if (typeof accessToken !== 'string' || accessToken.length === 0) {
      throw new Error(`Google token endpoint did not return an access token.\n${formatJson(tokenResult)}`);
    }

    return accessToken;
  }

  const accessToken = process.env.CWS_ACCESS_TOKEN?.trim();
  if (accessToken) {
    console.warn(
      'Using CWS_ACCESS_TOKEN directly. This is short-lived; prefer CWS_CLIENT_ID + CWS_CLIENT_SECRET + CWS_REFRESH_TOKEN for GitHub Actions.'
    );
    return accessToken;
  }

  throw new Error(
    'Missing Chrome Web Store authentication. Set CWS_CLIENT_ID, CWS_CLIENT_SECRET, and CWS_REFRESH_TOKEN, or provide CWS_ACCESS_TOKEN as a short-lived fallback.'
  );
}

async function requestJson(url, options) {
  const response = await fetchWithRetry(url, options);
  const text = await response.text();
  const payload = parseJson(text);

  if (!response.ok) {
    throw new Error(
      `${options.method ?? 'GET'} ${url} failed with ${response.status} ${response.statusText}.\n${formatJson(
        payload ?? text
      )}`
    );
  }

  return payload ?? {};
}

async function fetchWithRetry(url, options) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fetch(url, options);
    } catch (error) {
      if (attempt >= requestRetryCount || !isTransientFetchError(error)) {
        throw error;
      }

      const delayMs = requestRetryDelayMs * (attempt + 1);
      console.warn(
        `${options.method ?? 'GET'} ${url} failed with a transient transport error; retrying in ${delayMs}ms (${attempt + 1}/${requestRetryCount}).\n${formatError(
          error
        )}`
      );
      await sleep(delayMs);
    }
  }
}

function isTransientFetchError(error) {
  return (
    hasTransientErrorCode(error) ||
    /\b(fetch failed|network|socket|timeout)\b/i.test(error instanceof Error ? error.message : String(error))
  );
}

function hasTransientErrorCode(error) {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const code = typeof error.code === 'string' ? error.code : '';
  if (
    [
      'ECONNRESET',
      'ECONNREFUSED',
      'ETIMEDOUT',
      'EAI_AGAIN',
      'ENOTFOUND',
      'UND_ERR_SOCKET',
      'UND_ERR_CONNECT_TIMEOUT',
      'UND_ERR_HEADERS_TIMEOUT',
      'UND_ERR_BODY_TIMEOUT'
    ].includes(code)
  ) {
    return true;
  }

  return hasTransientErrorCode(error.cause);
}

// The v2 UploadState enum names the pending state IN_PROGRESS; the media.upload
// reference text calls it UPLOAD_IN_PROGRESS. Accept both spellings.
function isUploadInProgress(state) {
  return state === 'IN_PROGRESS' || state === 'UPLOAD_IN_PROGRESS';
}

async function waitForUploadIfNeeded(initialResult, intervalMs, timeoutMs) {
  if (!isUploadInProgress(findDeepProperty(initialResult, 'uploadState'))) {
    return initialResult;
  }

  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    await sleep(intervalMs);
    const statusResult = await requestStore('fetchStatus');
    ensureApiSuccess(statusResult, 'fetch status');

    // fetchStatus reports the async upload as lastAsyncUploadState, never uploadState;
    // surfacing it as uploadState routes a terminal failure through ensureApiSuccess.
    const uploadState = statusResult.lastAsyncUploadState;
    if (!isUploadInProgress(uploadState)) {
      return { ...statusResult, uploadState };
    }
  }

  throw new Error(`Upload stayed in progress for longer than ${timeoutMs}ms.`);
}

function ensureApiSuccess(payload, stage) {
  const apiError = findDeepProperty(payload, 'error');
  if (apiError) {
    throw new Error(`Chrome Web Store ${stage} returned an API error.\n${formatJson(apiError)}`);
  }

  const itemError = findDeepProperty(payload, 'itemError');
  if (itemError) {
    throw new Error(`Chrome Web Store ${stage} returned an item error.\n${formatJson(itemError)}`);
  }

  const uploadState = findDeepProperty(payload, 'uploadState');
  if (typeof uploadState === 'string' && /(FAIL|ERROR|INVALID|REJECT)/i.test(uploadState)) {
    throw new Error(`Chrome Web Store ${stage} failed with uploadState=${uploadState}.\n${formatJson(payload)}`);
  }
}

/**
 * Versions the store currently holds (items.fetchStatus): the published revision and the
 * revision submitted for review, if any.
 */
async function fetchStoreVersions() {
  const status = await requestStore('fetchStatus');
  ensureApiSuccess(status, 'fetchStatus');

  const describeRevision = (revision) => {
    if (!revision || typeof revision !== 'object') {
      return null;
    }
    const versions = (Array.isArray(revision.distributionChannels) ? revision.distributionChannels : [])
      .map((channel) => channel?.crxVersion)
      .filter((value) => typeof value === 'string' && value.length > 0);
    return { state: revision.state ?? null, versions };
  };

  return {
    published: describeRevision(status.publishedItemRevisionStatus),
    submitted: describeRevision(status.submittedItemRevisionStatus),
    takenDown: status.takenDown === true,
    warned: status.warned === true
  };
}

/** A Chrome Web Store v2 item action (`upload`, `publish`, `fetchStatus`, ...) authorized by the access token. */
function requestStore(action, headers = {}, body) {
  const base = action === 'upload'
    ? 'https://chromewebstore.googleapis.com/upload'
    : 'https://chromewebstore.googleapis.com';
  const url = `${base}/v2/publishers/${encodeURIComponent(publisherId)}/items/${encodeURIComponent(extensionId)}:${action}`;
  return requestJson(url, {
    method: action === 'fetchStatus' ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, ...headers },
    ...(body === undefined ? {} : { body })
  });
}

function parseJson(text) {
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function findDeepProperty(value, key) {
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  if (Object.prototype.hasOwnProperty.call(value, key)) {
    return value[key];
  }

  for (const child of Object.values(value)) {
    const found = findDeepProperty(child, key);
    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

function formatJson(value) {
  if (typeof value === 'string') {
    return value;
  }
  return JSON.stringify(value, null, 2);
}

function normalizePublishType(value) {
  const normalized = String(value).trim().toUpperCase();
  if (!normalized || normalized === 'DEFAULT' || normalized === 'DEFAULT_PUBLISH') {
    return 'DEFAULT_PUBLISH';
  }
  if (normalized === 'STAGED' || normalized === 'STAGED_PUBLISH') {
    return 'STAGED_PUBLISH';
  }
  throw new Error(`Unsupported publish type: ${value}`);
}

function parseBoolean(value) {
  if (typeof value === 'boolean') {
    return value;
  }

  const normalized = String(value).trim().toLowerCase();
  if (normalized === '' || normalized === '0' || normalized === 'false' || normalized === 'no') {
    return false;
  }
  if (normalized === '1' || normalized === 'true' || normalized === 'yes') {
    return true;
  }
  throw new Error(`Unsupported boolean value: ${value}`);
}

function parsePositiveInteger(value, label) {
  const number = Number.parseInt(String(value), 10);
  if (!Number.isFinite(number) || number <= 0) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  return number;
}

function parseNonNegativeInteger(value, label) {
  const number = Number.parseInt(String(value), 10);
  if (!Number.isFinite(number) || number < 0) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  return number;
}

function formatError(error) {
  if (!(error instanceof Error)) {
    return String(error);
  }

  const cause = error.cause instanceof Error ? `\nCaused by: ${error.cause.stack ?? error.cause.message}` : '';
  return `${error.stack ?? error.message}${cause}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
