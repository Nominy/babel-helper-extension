import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';

const bundle = entryPoint => importBundle({
  entryPoints: [entryPoint], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'silent'
});
const { createStartupGateController, STARTUP_GATE_CONTINUED_PREFIX } = await bundle('src/content/startup-gate.ts');

const flush = async () => { for (let index = 0; index < 8; index += 1) await Promise.resolve(); };

function memoryStorage() {
  const items = new Map();
  return { items, getItem: key => items.get(key) ?? null, setItem: (key, value) => { items.set(key, String(value)); } };
}

function timing(status, extra = {}) {
  return { version: 1, revision: 1, reviewActionId: 'task-a', taskId: '{"version":1,"baseTaskId":"task-a","stableLaneIds":[]}',
    status, mode: 'local', updatedAt: 1, ...extra };
}

function audio(status, extra = {}) {
  return { version: 2, taskId: 'task-a', status, strength: 0, desiredStrength: 0, revision: 1, variantKey: '', ...extra };
}

const editable = (reviewActionId = 'task-a') => ({ status: 'ready', reviewActionId, readOnly: false, error: '' });

function harness({ storage = memoryStorage(), startupCheck = {}, features = {}, signals = {}, reportedFailures = [] } = {}) {
  const settings = {
    startupCheck: { enabled: true, waitForTimestamps: true, waitForDenoising: true, selfTest: true, ...startupCheck },
    features: { audioEnhancement: true, ...features }
  };
  const state = {
    transcriptionRoute: true, routeKey: '/transcription?reviewActionId=task-a', routeReviewActionId: '',
    session: null, helperSessionReviewActionId: '', documentComplete: false, goldVersion: '0.3.10',
    timing: null, audio: null, ...signals
  };
  const view = { open: false, model: null, shows: 0, disposed: false };
  const selfTests = [];
  const updateChecks = [];
  const replays = [];
  const copies = [];
  let applied = 0;
  let onChange = null;
  let actions = null;
  let reportFailure = null;
  const gate = createStartupGateController({
    getSettings: () => settings,
    readSignals: () => ({ ...state }),
    subscribe(listener) { onChange = listener; return () => { onChange = null; }; },
    helperVersion: '1.0.313',
    storage,
    selfTest: {
      start(request, onResult, onError) {
        const run = { request, onResult, onError, cancelled: false };
        selfTests.push(run);
        return () => { run.cancelled = true; };
      }
    },
    checkForUpdate() {
      const pending = Promise.withResolvers();
      updateChecks.push(pending);
      return pending.promise;
    },
    async applyUpdate() { applied += 1; },
    requestTimingReplay: status => replays.push(status),
    async copyText(text) { copies.push(JSON.parse(text)); },
    reloadPage() {},
    createView(gateActions) {
      actions = gateActions;
      return {
        show(model) { view.open = true; view.model = model; view.shows += 1; },
        hide() { view.open = false; },
        dispose() { view.open = false; view.disposed = true; }
      };
    },
    watchAutomationFailures(onFailure) {
      reportedFailures.forEach(onFailure);
      reportFailure = onFailure;
      return () => { reportFailure = null; };
    }
  });
  return {
    gate, settings, view, selfTests, updateChecks, replays, copies, storage,
    get applied() { return applied; },
    get actions() { return actions; },
    get subscribed() { return onChange !== null; },
    step: id => view.model?.steps.find(item => item.id === id),
    async change(patch) {
      Object.assign(state, patch);
      onChange?.();
      await flush();
    },
    async fail(feature, reason, title = `${feature} stopped working.`) {
      reportFailure?.({ feature, reason, title, advice: 'Reload.' });
      await flush();
    },
    async refresh() {
      gate.refresh();
      await flush();
    }
  };
}

function bridgeResult(run, checks, done) {
  run.onResult({ requestId: 'request', reviewActionId: run.request.reviewActionId, done,
    checks: checks.map(([id, status, detail = '', impact = '']) => ({ id, title: id, status, detail, impact })) });
}

test('Helper automation failures from either world fail the waiting steps instead of leaving the gate waiting', async () => {
  const early = harness({ reportedFailures: [{ feature: 'Classic classic transcript', reason: 'unsupported FiberRoot descriptor',
    title: 'Classic editor stopped working.', advice: 'Reload.' }] });
  early.gate.start();
  assert.equal(early.view.model.phase, 'failed', 'a failure reported before the gate existed still counts');
  assert.equal(early.view.model.failures[0].id, 'helper-runtime');
  assert.equal(early.view.model.failures[0].title, 'Classic editor stopped working.', 'cards show the plain title, never the internal name');
  assert.equal(early.view.model.failures[0].detail, 'Reload.');
  assert.equal(early.step('babel').status, 'fail', 'Babel loading no longer waits once Helper stopped');
  assert.equal(early.updateChecks.length, 1, 'the failure leads to the update guidance');
  early.actions.continueTask();
  await early.change({ session: editable('task-b'), routeKey: '/transcription?reviewActionId=task-b' });
  assert.equal(early.view.open, true);
  assert.equal(early.view.model.failures[0].title, 'Classic editor stopped working.', 'page-scoped failures apply to every later task');
  await early.change({ transcriptionRoute: false });
  await early.fail('Helper', 'kernel start failed');
  await early.fail('Classic split transcript', 'other boundary', 'Classic editor stopped working.');
  await early.change({ transcriptionRoute: true, session: editable('task-c'), routeKey: '/transcription?reviewActionId=task-c' });
  assert.deepEqual(early.view.model.failures.filter(failure => failure.id === 'helper-runtime').map(failure => failure.title),
    ['Classic editor stopped working.', 'Helper stopped working.'], 'page-scoped too; one card per plain title');
  early.actions.copyDiagnostics();
  await flush();
  assert.deepEqual(early.copies[0].checks.filter(check => check.id === 'helper-runtime').map(check => check.title),
    ['Classic classic transcript', 'Helper', 'Classic split transcript'], 'internal names stay in diagnostics only');

  const h = harness({ signals: { session: editable(), audio: audio('idle') } });
  h.gate.start();
  assert.equal(h.step('babel').status, 'running');
  assert.equal(h.step('self-test').status, 'waiting');
  await h.fail('Session automation', 'Native editor commit subscription failed.');
  await h.fail('Session automation', 'Native editor commit subscription failed.');
  assert.equal(h.view.open, true);
  assert.equal(h.view.model.phase, 'failed');
  assert.equal(h.step('babel').status, 'fail', 'Helper never attaching is a failure, not an endless wait');
  assert.equal(h.step('self-test').status, 'fail');
  assert.equal(h.view.model.failures.filter(failure => failure.id === 'helper-runtime').length, 1, 'repeated reports are listed once');
  h.actions.copyDiagnostics();
  await flush();
  assert.equal(h.copies[0].checks.find(check => check.id === 'helper-runtime').status, 'fail');
  h.actions.continueTask();
  await h.fail('Playback', 'late failure');
  assert.equal(h.view.open, false, 'failures after the user continued never re-cover the task');
  await h.change({ session: editable('task-b'), routeKey: '/transcription?reviewActionId=task-b', audio: audio('idle', { taskId: 'task-b' }) });
  assert.equal(h.view.open, true);
  assert.equal(h.view.model.phase, 'waiting', 'failures reported during a task gate stay with that task');
});

test('the gate covers loading with live progress and closes by itself once every step is ready', async () => {
  const h = harness();
  h.gate.start();
  assert.equal(h.view.open, true, 'a transcription route is covered before Babel publishes its session');
  assert.equal(h.step('babel').status, 'running');
  await h.change({ session: editable(), timing: timing('running', { progress: { phase: 'aligning', completed: 3, total: 10 } }) });
  assert.equal(h.selfTests.length, 0, 'the self-test waits for Helper to attach to the task');
  await h.change({ helperSessionReviewActionId: 'task-a', audio: audio('idle') });
  assert.equal(h.selfTests.length, 1);
  assert.deepEqual(h.selfTests[0].request, { reviewActionId: 'task-a', features: { audioEnhancement: true } });
  assert.deepEqual(h.step('timestamps').progress, { completed: 3, total: 10 });
  bridgeResult(h.selfTests[0], [['playback', 'pending'], ['streaming-audio', 'pending'], ['transcript', 'pass']], false);
  await flush();
  assert.equal(h.step('babel').status, 'running', 'Babel audio is still loading');
  assert.deepEqual(h.step('self-test').progress, { completed: 1, total: 3 });
  bridgeResult(h.selfTests[0], [['playback', 'pass'], ['streaming-audio', 'pass'], ['transcript', 'pass']], true);
  await h.change({ timing: timing('available'), audio: audio('processing', { desiredStrength: 100,
    progress: { phase: 'enhancing', trackId: 'one', trackIndex: 0, trackCount: 2, completedChunks: 4, totalChunks: 8 } }) });
  assert.equal(h.view.open, true, 'denoising is still running');
  assert.deepEqual(h.step('denoising').progress, { completed: 4, total: 8 });
  assert.equal(h.replays.length, 1, 'Gold is asked once to replay timing Helper may have missed');
  await h.change({ audio: audio('ready', { strength: 100, desiredStrength: 100, revision: 3 }) });
  assert.equal(h.view.open, false);
  assert.equal(h.replays.length, 1);
  assert.equal(h.updateChecks.length, 0, 'a passing task never runs an update check');
  assert.equal(h.storage.items.size, 0, 'only an explicit continue is remembered across reloads');
  await h.change({ audio: audio('error', { message: 'later failure', revision: 4 }) });
  assert.equal(h.view.open, false, 'a completed task is never covered again');
});

test('denoising is ready only when the committed enhanced strength matches a nonzero desired strength', async () => {
  const h = harness({ startupCheck: { selfTest: false, waitForTimestamps: false },
    signals: { session: editable(), helperSessionReviewActionId: 'task-a' } });
  h.gate.start();
  for (const state of [
    audio('ready', { strength: 0, desiredStrength: 0 }),
    audio('ready', { strength: 50, desiredStrength: 100 }),
    audio('switching', { strength: 50, desiredStrength: 100 }),
    audio('ready', { taskId: 'other-task', strength: 100, desiredStrength: 100 })
  ]) {
    await h.change({ audio: state });
    assert.equal(h.view.open, true, `${state.status} ${state.strength}/${state.desiredStrength} on ${state.taskId} is not ready`);
  }
  await h.change({ audio: audio('ready', { strength: 100, desiredStrength: 100 }) });
  assert.equal(h.view.open, false);
});

test('failures explain why and what is lost, check for updates once, and offer update guidance', async () => {
  const h = harness({ signals: { session: editable(), helperSessionReviewActionId: 'task-a', audio: audio('idle') } });
  h.gate.start();
  bridgeResult(h.selfTests[0], [['playback', 'fail', 'Native player class changed: TypeError x', 'Playback shortcuts stop working'],
    ['streaming-audio', 'pass']], false);
  await h.change({ timing: timing('unavailable', { error: 'Transcript rows have no speaker labels.' }) });
  assert.equal(h.view.model.phase, 'failed');
  assert.deepEqual(h.view.model.failures.map(({ id }) => id), ['timestamps', 'playback']);
  assert.equal(h.view.model.failures[1].detail, 'Native player class changed: TypeError x', 'self-test failures carry the check result');
  assert.equal(h.updateChecks.length, 1);
  assert.equal(h.view.model.update.state, 'checking');
  await h.change({ audio: audio('processing', { desiredStrength: 100 }) });
  assert.equal(h.updateChecks.length, 1, 'later changes never repeat the update check');
  h.updateChecks[0].resolve({ ok: true, status: 'update_available', installedVersion: '1.0.313', availableVersion: '1.0.320' });
  await flush();
  assert.deepEqual(h.view.model.update, { state: 'checked',
    result: { ok: true, status: 'update_available', installedVersion: '1.0.313', availableVersion: '1.0.320' } });
  assert.equal(h.view.model.helperVersion, '1.0.313');
  assert.equal(h.view.model.goldVersion, '0.3.10');
  h.actions.applyUpdate();
  await flush();
  assert.equal(h.applied, 1);
  assert.equal(h.view.model.update.state, 'applying', 'after requesting the update the user is told to reload');
  h.actions.copyDiagnostics();
  await flush();
  const [diagnostics] = h.copies;
  assert.equal(diagnostics.helperVersion, '1.0.313');
  assert.equal(diagnostics.goldDraftingVersion, '0.3.10');
  assert.deepEqual(diagnostics.checks.slice(0, 4).map(check => check.id), ['helper-version', 'gold-drafting', 'timestamps', 'denoising']);
  assert.equal(diagnostics.checks.find(check => check.id === 'playback').status, 'fail');
  assert.equal(h.view.model.copyStatus, 'Diagnostics copied.');
  assert.equal(h.view.open, true, 'a failure keeps the explanation open until the user continues');
});

test('no_update and failed update checks keep the explanation with the checked version', async () => {
  for (const result of [
    { ok: true, status: 'no_update', installedVersion: '1.0.313' },
    { ok: true, status: 'throttled', installedVersion: '1.0.313' }
  ]) {
    const h = harness({ startupCheck: { selfTest: false }, signals: { session: editable(), audio: audio('error', { message: 'Gold broker refused the job.' }) } });
    h.gate.start();
    h.updateChecks[0].resolve(result);
    await flush();
    assert.deepEqual(h.view.model.update, { state: 'checked', result });
  }
  const h = harness({ startupCheck: { selfTest: false }, signals: { session: editable(), audio: audio('error') } });
  h.gate.start();
  h.updateChecks[0].reject(new Error('Extension context invalidated.'));
  await flush();
  assert.deepEqual(h.view.model.update, { state: 'checked', result: { ok: false, error: 'Extension context invalidated.' } });
});

test('continue is always available, closes the gate and is remembered for that task in this tab', async () => {
  const storage = memoryStorage();
  const h = harness({ storage });
  h.gate.start();
  await h.change({ session: editable() });
  assert.equal(h.view.model.phase, 'waiting');
  await h.change({ helperSessionReviewActionId: 'task-a', audio: audio('idle') });
  h.actions.continueTask();
  assert.equal(h.view.open, false);
  assert.equal(h.selfTests[0].cancelled, true, 'continuing stops the running self-test');
  assert.equal(storage.getItem(`${STARTUP_GATE_CONTINUED_PREFIX}task-a`), '1');
  await h.change({ timing: timing('unavailable', { error: 'late failure' }) });
  assert.equal(h.view.open, false);

  const reloaded = harness({ storage, signals: { routeReviewActionId: 'task-a' } });
  reloaded.gate.start();
  assert.equal(reloaded.view.shows, 0, 'a reload of a continued task is not blocked again');
  const other = harness({ storage, signals: { routeReviewActionId: 'task-b', routeKey: '/transcription?reviewActionId=task-b' } });
  other.gate.start();
  assert.equal(other.view.open, true, 'another task is still checked');
});

test('read-only tasks, non-transcription routes and a disabled setting never block', async () => {
  const readOnly = harness();
  readOnly.gate.start();
  assert.equal(readOnly.view.open, true);
  await readOnly.change({ session: { ...editable(), readOnly: true }, helperSessionReviewActionId: 'task-a', audio: audio('idle') });
  assert.equal(readOnly.view.open, false);
  assert.equal(readOnly.selfTests.length, 0);

  const route = harness({ signals: { transcriptionRoute: false } });
  route.gate.start();
  assert.equal(route.view.shows, 0);

  const disabled = harness({ startupCheck: { enabled: false } });
  disabled.gate.start();
  assert.equal(disabled.view.shows, 0);
  disabled.settings.startupCheck = { ...disabled.settings.startupCheck, enabled: true };
  await disabled.refresh();
  assert.equal(disabled.view.open, true);
  disabled.settings.startupCheck = { ...disabled.settings.startupCheck, enabled: false };
  await disabled.refresh();
  assert.equal(disabled.view.open, false);
  disabled.gate.dispose();
  assert.equal(disabled.subscribed, false);
  assert.equal(disabled.view.disposed, true);
});

test('a task change restarts the gate for the new task and cancels the previous self-test', async () => {
  const h = harness({ signals: { session: editable(), helperSessionReviewActionId: 'task-a', audio: audio('idle') } });
  h.gate.start();
  bridgeResult(h.selfTests[0], [['playback', 'fail', 'broken']], true);
  await flush();
  assert.equal(h.view.model.phase, 'failed');
  h.actions.continueTask();
  await h.change({ session: editable('task-b'), routeKey: '/transcription?reviewActionId=task-b',
    helperSessionReviewActionId: 'task-b', audio: audio('idle', { taskId: 'task-b' }) });
  assert.equal(h.view.open, true);
  assert.equal(h.view.model.phase, 'waiting', 'the previous task\'s failures do not carry over');
  assert.equal(h.selfTests.length, 2);
  assert.equal(h.selfTests[1].request.reviewActionId, 'task-b');
  assert.equal(h.updateChecks.length, 1);
  h.selfTests[0].onResult({ requestId: 'request', reviewActionId: 'task-a', done: true,
    checks: [{ id: 'playback', title: 'playback', status: 'fail', detail: 'stale', impact: '' }] });
  await flush();
  assert.equal(h.view.model.phase, 'waiting', 'results from the previous task are ignored');
  await h.change({ session: editable('task-c'), routeKey: '/transcription?reviewActionId=task-c' });
  assert.equal(h.selfTests[1].cancelled, true);
});

test('missing Gold Drafting fails timestamps and denoising only once the page has finished loading', async () => {
  const h = harness({ startupCheck: { selfTest: false }, signals: { session: editable(), goldVersion: null } });
  h.gate.start();
  assert.equal(h.step('timestamps').status, 'waiting');
  assert.equal(h.step('denoising').status, 'waiting');
  await h.change({ documentComplete: true });
  for (const id of ['timestamps', 'denoising']) {
    assert.equal(h.step(id).status, 'fail');
  }
  assert.equal(h.view.model.goldVersion, null);

  const notWaiting = harness({ startupCheck: { selfTest: false, waitForTimestamps: false, waitForDenoising: false },
    signals: { session: editable(), goldVersion: null, documentComplete: true } });
  notWaiting.gate.start();
  assert.equal(notWaiting.view.shows, 0, 'Gold is only required for the steps the user waits for');
});

test('a self-test that cannot run is reported as a failure', async () => {
  const h = harness({ startupCheck: { waitForTimestamps: false, waitForDenoising: false },
    signals: { session: editable(), helperSessionReviewActionId: 'task-a' }, features: { audioEnhancement: false } });
  h.gate.start();
  assert.deepEqual(h.selfTests[0].request.features, { audioEnhancement: false });
  h.selfTests[0].onError('Helper\'s self-test script failed to load.');
  await flush();
  assert.equal(h.step('self-test').status, 'fail');
});

test('startup check settings default on and keep only boolean overrides', async () => {
  const { normalizeExtensionSettings, DEFAULT_EXTENSION_SETTINGS } = await bundle('src/core/settings.ts');
  const defaults = { enabled: true, waitForTimestamps: true, waitForDenoising: true, selfTest: true };
  assert.deepEqual(DEFAULT_EXTENSION_SETTINGS.startupCheck, defaults);
  for (const value of [undefined, null, true, 'off', { enabled: 'false', selfTest: 0 }]) {
    assert.deepEqual(normalizeExtensionSettings({ startupCheck: value }).startupCheck, defaults);
  }
  assert.deepEqual(normalizeExtensionSettings({ startupCheck: { enabled: false, waitForDenoising: false } }).startupCheck,
    { ...defaults, enabled: false, waitForDenoising: false });
});

test('Gold is asked to replay available timing only when Helper does not hold that timing identity', async () => {
  const { requestL0TimingReplay } = await bundle('src/content/l0-timing-listener.ts');
  const posts = [];
  const target = { location: { origin: 'https://dashboard.babel.audio' }, postMessage: (message, origin) => posts.push({ message, origin }) };
  const available = timing('available');
  const state = { l0TimingIndex: null, l0TimingCache: null };
  assert.equal(requestL0TimingReplay(state, timing('running'), target), false);
  assert.equal(requestL0TimingReplay(state, available, target), true);
  assert.deepEqual(posts, [{ origin: 'https://dashboard.babel.audio',
    message: { type: 'babel-gold-drafting:l0-timing-replay-request', version: 1, reviewActionId: 'task-a' } }]);
  state.l0TimingCache = { scopeId: 'scope', original: { taskId: available.taskId, tracks: [] }, enhanced: null };
  assert.equal(requestL0TimingReplay(state, available, target), false);
  assert.equal(posts.length, 1);
});
