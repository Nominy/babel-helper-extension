import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';

const {
  HELPER_DIAGNOSTICS_STORAGE_KEY, HELPER_DIAGNOSTICS_URL, HELPER_DIAGNOSTICS_WINDOW_MS,
  browserMajorVersion, buildDiagnosticsReport, createDiagnosticsSender, nameCode, thrownCode
} = await importBundle({
  entryPoints: ['src/core/helper-diagnostics.ts'], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'silent'
});

const TASK_ID = '3f2a9c1e-5717-4562-b3fc-2c963f66afa6';

function report(checks = [{ id: 'timestamps', status: 'failed', reason: 'gold-missing' }]) {
  return buildDiagnosticsReport({ helperVersion: '1.0.320', goldVersion: '0.4.5', browserMajor: 142, checks });
}

function memoryStorage(initial = {}) {
  const items = { ...initial };
  return {
    items,
    async get(key) { return key in items ? { [key]: structuredClone(items[key]) } : {}; },
    async set(values) { Object.assign(items, structuredClone(values)); }
  };
}

test('contract C-DIAG-1: the report is built from an allow-list: versions, browser major, check id/status/reason codes only', () => {
  const built = buildDiagnosticsReport({
    helperVersion: '1.0.320', goldVersion: '0.4.5', browserMajor: 142,
    reviewActionId: TASK_ID, url: `https://dashboard.babel.audio/transcription?reviewActionId=${TASK_ID}`, userAgent: 'Mozilla/5.0',
    checks: [
      { id: 'transcript', status: 'failed', reason: 'check-failed', detail: 'Helper can’t read segment text “11”.', title: 'Transcript',
        debug: `read request failed for ${TASK_ID}`, reviewActionId: TASK_ID },
      { id: 'baseline-reset', status: 'failed', reason: 'baseline-current-source-invalid' },
      { id: 'timestamps', status: 'warning', reason: 'gold-missing' },
      { id: 'timestamps', status: 'warning', reason: 'gold-missing' },
      { id: TASK_ID, status: 'failed', reason: 'check-failed' },
      { id: 'transcript', status: 'failed', reason: TASK_ID },
      { id: 'transcript', status: 'failed', reason: 'https://dashboard.babel.audio/x' },
      { id: 'transcript', status: 'failed', reason: 'segment text 11' },
      { id: 'transcript', status: 'failed', reason: 'a'.repeat(81) },
      { id: 'transcript', status: 'pass', reason: 'ok' },
      { id: 'transcript', status: 'failed' },
      'transcript',
      null
    ]
  });
  assert.deepEqual(built, {
    schema: 'babel-helper-diagnostics-v1', helperVersion: '1.0.320', goldVersion: '0.4.5', browserMajor: 142,
    checks: [
      { id: 'baseline-reset', status: 'failed', reason: 'baseline-current-source-invalid' },
      { id: 'timestamps', status: 'warning', reason: 'gold-missing' },
      { id: 'transcript', status: 'failed', reason: 'check-failed' }
    ]
  });
  assert.ok(!JSON.stringify(built).includes(TASK_ID) && !JSON.stringify(built).includes('http'));
  assert.ok(new TextEncoder().encode(JSON.stringify(report(Array.from({ length: 100 }, (_, index) =>
    ({ id: `check-${'x'.repeat(60)}${index}`, status: 'failed', reason: `reason-${'y'.repeat(70)}` }))))).length <= 8192, 'at most 8 KiB');

  assert.equal(buildDiagnosticsReport({ helperVersion: '1.0.320', goldVersion: 'Gold 0.4', browserMajor: 'Chrome', checks: [
    { id: 'timestamps', status: 'failed', reason: 'gold-missing' }] }).goldVersion, null);
  assert.equal(buildDiagnosticsReport({ helperVersion: '1.0.320', goldVersion: null, browserMajor: 142.5, checks: [
    { id: 'timestamps', status: 'failed', reason: 'gold-missing' }] }).browserMajor, null);
  assert.equal(buildDiagnosticsReport({ helperVersion: '', goldVersion: null, browserMajor: 142, checks: [
    { id: 'timestamps', status: 'failed', reason: 'gold-missing' }] }), null, 'no Helper version, no report');
  assert.equal(report([{ id: 'transcript', status: 'failed', reason: 'segment text' }]), null, 'nothing valid to send');

  assert.equal(thrownCode('native-find-replace-text-unavailable'), 'native-find-replace-text-unavailable');
  for (const text of ['Render lease missing.', `read request failed for ${TASK_ID}`, TASK_ID, 'transcript', undefined]) {
    assert.equal(thrownCode(text), null, `free text is not a reason: ${text}`);
  }
  assert.equal(nameCode('Split (horizontal) rendering hooks'), 'split-horizontal-rendering-hooks');
  assert.equal(browserMajorVersion('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'), 142);
  assert.equal(browserMajorVersion('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.7390.37 Safari/537.36'), 141);
  assert.equal(browserMajorVersion('Mozilla/5.0'), null);
});

test('contract C-DIAG-1: one report per Helper version and failing set per 24 hours; a failed send is not retried in the window', async () => {
  const storage = memoryStorage();
  const requests = [];
  let now = Date.UTC(2026, 10, 2, 12);
  let answer = { ok: true, status: 204 };
  const send = createDiagnosticsSender({
    storage, now: () => now,
    async fetch(url, init) {
      requests.push({ url, init });
      if (answer instanceof Error) throw answer;
      return answer;
    }
  });
  const first = report();
  assert.equal(await send(first), 'sent');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, HELPER_DIAGNOSTICS_URL);
  assert.equal(requests[0].init.method, 'POST');
  assert.equal(requests[0].init.credentials, 'omit');
  assert.deepEqual(JSON.parse(requests[0].init.body), first);

  now += HELPER_DIAGNOSTICS_WINDOW_MS - 1;
  assert.equal(await send(report()), 'duplicate', 'the same failures within 24 hours');
  const reordered = report([{ id: 'timestamps', status: 'failed', reason: 'gold-missing' }, { id: 'timestamps', status: 'failed', reason: 'gold-missing' }]);
  assert.equal(await send(reordered), 'duplicate');
  assert.equal(requests.length, 1);

  answer = new Error('Failed to fetch');
  const other = report([{ id: 'denoising', status: 'failed', reason: 'gold-missing' }]);
  assert.equal(await send(other), 'failed');
  assert.equal(await send(other), 'duplicate', 'no retry storm: a failed send waits for the next window');
  assert.equal(requests.length, 2);

  const newer = buildDiagnosticsReport({ helperVersion: '1.0.321', goldVersion: '0.4.5', browserMajor: 142,
    checks: [{ id: 'timestamps', status: 'failed', reason: 'gold-missing' }] });
  answer = { ok: false, status: 429 };
  assert.equal(await send(newer), 'failed', 'another Helper version is another report');
  assert.equal(requests.length, 3);

  now += 1;
  answer = { ok: true, status: 204 };
  assert.equal(await send(report()), 'sent', 'after 24 hours the same failures are reported again');
  assert.equal(requests.length, 4);
  assert.deepEqual(Object.keys(storage.items[HELPER_DIAGNOSTICS_STORAGE_KEY]).sort(),
    ['1.0.320|denoising:failed:gold-missing', '1.0.320|timestamps:failed:gold-missing', '1.0.321|timestamps:failed:gold-missing'],
    'the sent record holds keys and times only');
});

test('contract C-DIAG-1: tabs failing together send once, and a hung request is abandoned after the timeout', async () => {
  const storage = memoryStorage();
  let calls = 0;
  const send = createDiagnosticsSender({
    storage, now: () => 1_000, timeoutMs: 20,
    fetch: (url, init) => {
      calls += 1;
      return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    }
  });
  assert.deepEqual(await Promise.all([send(report()), send(report())]), ['failed', 'duplicate']);
  assert.equal(calls, 1);
});
