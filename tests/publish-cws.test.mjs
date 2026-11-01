import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const script = resolve('scripts/publish-cws.mjs');

// Replaces fetch in the publish script's process: every Chrome Web Store action is answered
// locally and reported on stderr, so no request leaves the machine.
const FETCH_STUB = `
const uploadState = process.env.CWS_TEST_UPLOAD_STATE;
const asyncStates = JSON.parse(process.env.CWS_TEST_ASYNC_STATES);
let uploaded = false;
globalThis.fetch = async (url, options = {}) => {
  const action = String(url).split(':').at(-1);
  process.stderr.write('CWS_CALL ' + JSON.stringify({ action, body: typeof options.body === 'string' ? options.body : null }) + '\\n');
  let payload;
  if (action === 'fetchStatus') payload = uploaded ? { lastAsyncUploadState: asyncStates.shift() } : {};
  else if (action === 'upload') { uploaded = true; payload = { uploadState }; }
  else payload = { state: 'PENDING_REVIEW' };
  return new Response(JSON.stringify(payload), { status: 200 });
};
`;

async function publish(t, { argv = [], uploadState = 'SUCCEEDED', asyncStates = [] } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'babel-helper-cws-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stub = join(dir, 'fetch-stub.mjs');
  await writeFile(stub, FETCH_STUB);
  await writeFile(join(dir, 'empty.env'), '');
  await writeFile(join(dir, 'extension.zip'), 'zip');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CWS_')));
  Object.assign(env, {
    CWS_ACCESS_TOKEN: 'token',
    CWS_PUBLISHER_ID: 'publisher',
    CWS_EXTENSION_ID: 'extension',
    CWS_TEST_UPLOAD_STATE: uploadState,
    CWS_TEST_ASYNC_STATES: JSON.stringify(asyncStates)
  });
  const result = await new Promise((resolvePromise) => {
    execFile(process.execPath, ['--import', pathToFileURL(stub).href, script,
      '--env-file', join(dir, 'empty.env'), '--zip', join(dir, 'extension.zip'), '--poll-interval-ms', '1', ...argv],
    { env }, (error, stdout, stderr) => resolvePromise({ code: error?.code ?? 0, stdout, stderr }));
  });
  const calls = result.stderr.split('\n').filter((line) => line.startsWith('CWS_CALL '))
    .map((line) => JSON.parse(line.slice('CWS_CALL '.length)));
  return { ...result, calls, actions: calls.map((call) => call.action) };
}

test('an asynchronous IN_PROGRESS upload is polled through fetchStatus until it finishes', async (t) => {
  const run = await publish(t, { uploadState: 'IN_PROGRESS', asyncStates: ['IN_PROGRESS', 'SUCCEEDED'] });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.actions, ['fetchStatus', 'upload', 'fetchStatus', 'fetchStatus', 'publish']);
});

test('a failed asynchronous upload never proceeds to publish', async (t) => {
  const run = await publish(t, { uploadState: 'IN_PROGRESS', asyncStates: ['FAILED'] });
  assert.notEqual(run.code, 0);
  assert.match(run.stderr, /upload status failed with uploadState=FAILED/);
  assert.deepEqual(run.actions, ['fetchStatus', 'upload', 'fetchStatus']);
});

test('a bare --skip-review flag requests skipReview', async (t) => {
  const run = await publish(t, { argv: ['--skip-review'] });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(run.actions, ['fetchStatus', 'upload', 'publish']);
  assert.deepEqual(JSON.parse(run.calls.at(-1).body), { skipReview: true });
});
