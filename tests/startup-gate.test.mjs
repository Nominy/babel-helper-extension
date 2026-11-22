import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';

const bundle = entryPoint => importBundle({
  entryPoints: [entryPoint], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'silent'
});
const { createStartupGateController, createSelfTestPort, readCompatRoute } = await bundle('src/content/startup-gate.ts');
const { SELF_TEST_EVENTS } = await bundle('src/core/window-bridge.ts');

const DEFAULT_CHECKS = [
  { id: 'transcript', group: 'Helper' },
  { id: 'playback', group: 'Helper' },
  { id: 'streaming-audio', group: 'Denoise audio' }
];

const flush = async () => { for (let index = 0; index < 8; index += 1) await Promise.resolve(); };

function timing(status, extra = {}) {
  return { version: 1, revision: 1, reviewActionId: 'task-a', taskId: '{"version":1,"baseTaskId":"task-a","stableLaneIds":[]}',
    status, mode: 'local', updatedAt: 1, ...extra };
}

function audio(status, extra = {}) {
  return { version: 2, taskId: 'task-a', status, strength: 0, desiredStrength: 0, revision: 1, variantKey: '', ...extra };
}

const editable = (reviewActionId = 'task-a') => ({ status: 'ready', reviewActionId, readOnly: false, error: '' });

function harness({ startupCheck = {}, features = {}, signals = {}, reportedFailures = [], checks = DEFAULT_CHECKS } = {}) {
  const settings = {
    startupCheck: { enabled: true, waitForTimestamps: true, waitForDenoising: true, ...startupCheck },
    features: { audioEnhancement: true, ...features },
    editorMode: 'native'
  };
  const state = {
    route: 'task', routeKey: '/transcription?reviewActionId=task-a', routeReviewActionId: '',
    session: null, helperSessionReviewActionId: '', documentComplete: false, goldVersion: '0.3.10',
    timing: null, audio: null, ...signals
  };
  const selections = [];
  const view = { open: false, model: null, shows: 0, disposed: false };
  const selfTests = [];
  const updateChecks = [];
  const replays = [];
  const copies = [];
  const recorded = [];
  const reports = [];
  let applied = 0;
  let readies = 0;
  let onChange = null;
  let actions = null;
  let reportFailure = null;
  const gate = createStartupGateController({
    getSettings: () => settings,
    readSignals: () => ({ ...state }),
    subscribe(listener) { onChange = listener; return () => { onChange = null; }; },
    helperVersion: '1.0.313',
    selectChecks(gateSettings, route, readOnly) { selections.push({ route, readOnly }); return checks; },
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
    },
    recordChecks: result => recorded.push(result),
    reportDiagnostics: request => reports.push(request),
    onReady: () => { readies += 1; }
  });
  return {
    gate, settings, view, selfTests, selections, updateChecks, replays, copies, recorded, reports,
    get applied() { return applied; },
    get readies() { return readies; },
    get actions() { return actions; },
    get subscribed() { return onChange !== null; },
    step: id => view.model?.steps.find(item => item.id === id),
    async change(patch) {
      Object.assign(state, patch);
      onChange?.();
      await flush();
    },
    async fail(feature, reason, title = `${feature} stopped working.`) {
      reportFailure?.({ feature, reason, title });
      await flush();
    },
    async refresh() {
      gate.refresh();
      await flush();
    }
  };
}

function bridgeResult(run, checks, done) {
  const groups = new Map(run.request.checks.map(({ id, group }) => [id, group]));
  run.onResult({ requestId: 'request', reviewActionId: run.request.reviewActionId, done,
    checks: checks.map(([id, status, detail = '', impact = '']) => ({ id, group: groups.get(id) ?? 'Helper', title: id, status, detail, impact })) });
}

function passAll(run) {
  bridgeResult(run, run.request.checks.map(({ id }) => [id, 'pass']), true);
}

test('Helper automation failures from either world fail the waiting steps instead of leaving the gate waiting', async () => {
  const early = harness({ reportedFailures: [{ feature: 'Classic classic transcript', reason: 'unsupported FiberRoot descriptor',
    title: 'Classic editor stopped working.' }] });
  early.gate.start();
  assert.equal(early.view.model.phase, 'failed', 'a failure reported before the gate existed still counts');
  assert.equal(early.view.model.failures[0].id, 'helper-runtime');
  assert.equal(early.view.model.failures[0].title, 'Classic editor stopped working.', 'cards show the plain title, never the internal name');
  assert.equal(early.step('babel').status, 'fail', 'Babel loading no longer waits once Helper stopped');
  assert.equal(early.updateChecks.length, 1, 'the failure leads to the update guidance');
  early.actions.continueTask();
  await early.change({ session: editable('task-b'), routeKey: '/transcription?reviewActionId=task-b' });
  assert.equal(early.view.open, true);
  assert.equal(early.view.model.failures[0].title, 'Classic editor stopped working.', 'page-scoped failures apply to every later task');
  await early.change({ route: null });
  await early.fail('Helper', 'kernel start failed');
  await early.fail('Classic split transcript', 'other boundary', 'Classic editor stopped working.');
  await early.change({ route: 'task', session: editable('task-c'), routeKey: '/transcription?reviewActionId=task-c' });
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
  h.actions.copyDiagnostics();
  await flush();
  assert.ok(h.copies[1].checks.some(check => check.id === 'helper-runtime' && check.title === 'Playback'),
    'a failure after the check is in this task\'s diagnostics');
  await h.change({ session: editable('task-b'), routeKey: '/transcription?reviewActionId=task-b', audio: audio('idle', { taskId: 'task-b' }) });
  assert.equal(h.view.open, true);
  assert.deepEqual(h.view.model.failures.filter(failure => failure.id === 'helper-runtime').map(failure => failure.title),
    ['Playback stopped working.'], 'a failure after the check carries to the next task; one reported during the gate does not');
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
  assert.deepEqual(h.selfTests[0].request, { reviewActionId: 'task-a', mode: 'native', route: 'task', checks: DEFAULT_CHECKS });
  assert.deepEqual(h.selections, [{ route: 'task', readOnly: false }]);
  assert.deepEqual(h.step('timestamps').progress, { completed: 3, total: 10 });
  bridgeResult(h.selfTests[0], [['playback', 'pending'], ['streaming-audio', 'pending'], ['transcript', 'pass']], false);
  await flush();
  assert.equal(h.step('babel').status, 'running', 'Babel audio is still loading');
  const early = h.view.model.loading;
  assert.equal(early.title, 'Task and audio', 'the text names the step furthest from done');
  assert.deepEqual(early.progress, { completed: 30, total: 400 }, 'one bar for the whole task: only timestamps have advanced');
  assert.deepEqual(h.step('self-test').progress, { completed: 0, total: 2 }, 'progress counts features, not checks');
  assert.deepEqual(h.step('self-test').items, [{ title: 'Helper', status: 'pending' }, { title: 'Denoise audio', status: 'pending' }]);
  bridgeResult(h.selfTests[0], [['playback', 'pass'], ['streaming-audio', 'pending'], ['transcript', 'pass']], false);
  await flush();
  assert.deepEqual(h.step('self-test').progress, { completed: 1, total: 2 });
  assert.match(h.step('self-test').detail, /Denoise audio/, 'the feature being checked is named');
  bridgeResult(h.selfTests[0], [['playback', 'pass'], ['streaming-audio', 'pass'], ['transcript', 'pass']], true);
  await h.change({ timing: timing('available'), audio: audio('processing', { desiredStrength: 100,
    progress: { phase: 'enhancing', trackId: 'one', trackIndex: 0, trackCount: 2, completedChunks: 4, totalChunks: 8 } }) });
  assert.equal(h.view.open, true, 'denoising is still running');
  assert.deepEqual(h.step('denoising').progress, { completed: 23, total: 100 }, 'denoising counts the whole run, not one speaker\'s windows');
  assert.match(h.step('denoising').detail, /23% · speaker 1/);
  const late = h.view.model.loading;
  assert.deepEqual(late, { title: 'Denoising', detail: h.step('denoising').detail, progress: { completed: 323, total: 400 } },
    'the bar keeps growing as steps finish; the last step leads the text');
  assert.ok(late.progress.completed > early.progress.completed);
  await h.change({ audio: audio('switching', { desiredStrength: 100, strength: 0 }) });
  assert.equal(h.view.model.loading.progress.completed, 323, 'switching reports no counts, but the bar does not go back');
  assert.equal(h.replays.length, 1, 'Gold is asked once to replay timing Helper may have missed');
  await h.change({ audio: audio('ready', { strength: 100, desiredStrength: 100, revision: 3 }) });
  assert.equal(h.view.open, false);
  assert.equal(h.replays.length, 1);
  assert.equal(h.updateChecks.length, 0, 'a passing task never runs an update check');
  await h.change({ audio: audio('error', { message: 'later failure', revision: 4 }) });
  assert.equal(h.view.open, false, 'a completed task is never covered again');
});

test('timestamps show Gold\'s whole-run percent with its current sub-step; older Gold keeps raw counts', async () => {
  const h = harness({ signals: { session: editable() } });
  h.gate.start();
  await h.change({ timing: timing('running', { progress: { phase: 'decoding speaker 2', completed: 45, total: 100, unit: '%', lane: 'lane-2' } }) });
  assert.equal(h.step('timestamps').detail, 'Creating timestamps… 45% · decoding speaker 2');
  assert.deepEqual(h.step('timestamps').progress, { completed: 45, total: 100 });
  await h.change({ timing: timing('running', { progress: { phase: 'asr-frontend', completed: 3, total: 10, unit: 'frames' } }) });
  assert.equal(h.step('timestamps').detail, 'Creating timestamps… 3/10');
});

test('denoising is ready only when the committed enhanced strength matches a nonzero desired strength', async () => {
  const h = harness({ startupCheck: { waitForTimestamps: false },
    signals: { session: editable(), helperSessionReviewActionId: 'task-a', audio: audio('idle') } });
  h.gate.start();
  passAll(h.selfTests[0]);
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

test('contract C-STARTUP-1: failures explain why and what is lost, check for updates once, and offer update guidance', async () => {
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
    const h = harness({ signals: { session: editable(), audio: audio('error', { message: 'Gold broker refused the job.' }) } });
    h.gate.start();
    h.updateChecks[0].resolve(result);
    await flush();
    assert.deepEqual(h.view.model.update, { state: 'checked', result });
  }
  const h = harness({ signals: { session: editable(), audio: audio('error') } });
  h.gate.start();
  h.updateChecks[0].reject(new Error('Extension context invalidated.'));
  await flush();
  assert.deepEqual(h.view.model.update, { state: 'checked', result: { ok: false, error: 'Extension context invalidated.' } });
});

test('contract C-STARTUP-2: continue is always available and closes this entry only; every editor entry is checked again', async () => {
  const h = harness();
  h.gate.start();
  await h.change({ session: editable() });
  assert.equal(h.view.model.phase, 'waiting');
  await h.change({ helperSessionReviewActionId: 'task-a', audio: audio('idle') });
  h.actions.continueTask();
  assert.equal(h.view.open, false);
  assert.equal(h.selfTests[0].cancelled, true, 'continuing stops the running self-test');
  await h.change({ timing: timing('unavailable', { error: 'late failure' }) });
  assert.equal(h.view.open, false, 'the continued entry is not covered again');

  await h.change({ route: null, session: null, helperSessionReviewActionId: '' });
  await h.change({ route: 'task', session: editable(), helperSessionReviewActionId: 'task-a', timing: null });
  assert.equal(h.view.open, true, 'entering the same task again is held and checked again');
  assert.equal(h.selfTests.length, 2);
  passAll(h.selfTests[1]);
  await h.change({ timing: timing('available'), audio: audio('ready', { strength: 100, desiredStrength: 100 }) });
  assert.equal(h.view.open, false, 'and closes by itself once ready');
  await h.change({ session: null });
  await h.change({ session: editable() });
  assert.equal(h.selfTests.length, 2, 'a momentary missing publication (URL-only change) is not a new entry');
  // Babel's project page and editor share one URL and reopen the same task id.
  await h.change({ session: { ...editable(), status: 'unmounted', reviewActionId: '' }, helperSessionReviewActionId: '' });
  await h.change({ session: editable(), helperSessionReviewActionId: 'task-a' });
  assert.equal(h.view.open, true, 'reopening the same task on the same URL is held again');
  assert.equal(h.selfTests.length, 3, 'and checked again, though it passed before');
});

test('the ready cue sounds once when a held task finishes loading, never when the user continued or a check failed', async () => {
  const h = harness();
  h.gate.start();
  await h.change({ session: editable(), helperSessionReviewActionId: 'task-a', audio: audio('idle') });
  passAll(h.selfTests[0]);
  await h.change({ timing: timing('available') });
  assert.equal(h.readies, 0, 'still loading');
  await h.change({ audio: audio('ready', { strength: 100, desiredStrength: 100 }) });
  assert.equal(h.view.open, false);
  assert.equal(h.readies, 1);
  await h.change({ audio: audio('ready', { strength: 100, desiredStrength: 100, revision: 2 }) });
  assert.equal(h.readies, 1, 'once per entry');

  const continued = harness();
  continued.gate.start();
  await continued.change({ session: editable(), helperSessionReviewActionId: 'task-a', audio: audio('idle') });
  continued.actions.continueTask();
  passAll(continued.selfTests[0]);
  await continued.change({ timing: timing('available'), audio: audio('ready', { strength: 100, desiredStrength: 100 }) });
  assert.equal(continued.readies, 0, 'the user already left the loading screen');

  const failing = harness();
  failing.gate.start();
  await failing.change({ session: editable(), helperSessionReviewActionId: 'task-a', audio: audio('idle') });
  bridgeResult(failing.selfTests[0], [['playback', 'fail'], ['streaming-audio', 'pass'], ['transcript', 'pass']], true);
  await failing.change({ timing: timing('available'), audio: audio('ready', { strength: 100, desiredStrength: 100 }) });
  assert.equal(failing.readies, 0, 'a failed check shows its explanation instead');
});

test('closing the editor ends the entry without covering Babel\'s project page; reopening it is held and checked', async () => {
  const h = harness({ signals: { session: editable(), helperSessionReviewActionId: 'task-a', audio: audio('idle') } });
  h.gate.start();
  passAll(h.selfTests[0]);
  await h.change({ timing: timing('available'), audio: audio('ready', { strength: 100, desiredStrength: 100 }) });
  assert.equal(h.view.open, false);
  // The project page shares the editor's URL; Helper publishes the closed editor as 'unmounted'.
  await h.change({ session: { ...editable(), status: 'unmounted', reviewActionId: '' }, helperSessionReviewActionId: '' });
  assert.equal(h.view.open, false, 'the project page stays usable while no editor shows the task');
  await h.change({ session: { ...editable(), status: 'unmounted', reviewActionId: '' }, timing: timing('available', { revision: 2 }) });
  assert.equal(h.view.open, false, 'later signals on the project page do not cover it either');
  await h.change({ session: editable(), helperSessionReviewActionId: 'task-a' });
  assert.equal(h.view.open, true, 'the reopened editor is held');
  assert.equal(h.selfTests.length, 2, 'and checked again');
  passAll(h.selfTests[1]);
  await flush();
  assert.equal(h.view.open, false);
  await h.change({ route: null, session: null, helperSessionReviewActionId: '' });
  await h.change({ route: 'task', routeKey: '/transcription?reviewActionId=task-b', session: null });
  assert.equal(h.view.open, true, 'a task entered from elsewhere is still covered before Babel publishes it');
});

test('a review page edited as a local copy is held like a task; a page Babel blocks, a disabled setting and non-task routes are checked without being held', async () => {
  const checks = [{ id: 'linter-bridge', group: 'Custom linter' }];
  const review = harness({ signals: { route: 'review' }, startupCheck: { waitForDenoising: false }, checks });
  review.gate.start();
  assert.equal(review.view.open, true, 'held from the start: the URL does not say whether Babel blocks the page');
  assert.equal(review.step('timestamps').status, 'skip', 'nothing is waited for before Babel\'s session');
  await review.change({ session: { ...editable(), readOnly: true, localEdits: true } });
  assert.equal(review.selfTests.length, 1, 'review checks start with Babel\'s session, without Helper\'s task features');
  assert.deepEqual(review.selections, [{ route: 'review', readOnly: true }]);
  passAll(review.selfTests[0]);
  await flush();
  assert.equal(review.view.open, true, 'timestamps hold a review page too');
  assert.equal(review.step('timestamps').status, 'waiting');
  await review.change({ timing: timing('running') });
  assert.equal(review.view.open, true);
  await review.change({ timing: timing('available', { revision: 2 }) });
  assert.equal(review.view.open, false, 'released once the timestamps are ready');

  // Read-only without a local copy: Helper runs no features there, with or without Gold.
  const blocked = harness({ signals: { route: 'review' }, checks });
  blocked.gate.start();
  await blocked.change({ session: { ...editable(), readOnly: true, localEdits: false }, documentComplete: true, goldVersion: null });
  assert.equal(blocked.view.open, false, 'a page Babel blocks editing on is released as soon as its session says so');
  assert.equal(blocked.selfTests.length, 1);
  passAll(blocked.selfTests[0]);
  await flush();
  assert.equal(blocked.view.open, false, 'a passing blocked page shows nothing');
  const failing = harness({ signals: { route: 'review', session: { ...editable(), readOnly: true } },
    checks: [{ id: 'linter-bridge', group: 'Custom linter' }] });
  failing.gate.start();
  bridgeResult(failing.selfTests[0], [['linter-bridge', 'fail', 'Helper couldn’t reach Babel’s linter.']], true);
  await flush();
  assert.equal(failing.view.open, true);
  assert.deepEqual(failing.view.model.failures.map(({ title }) => title), ['Custom linter'], 'cards are named after the feature');

  const route = harness({ signals: { route: null } });
  route.gate.start();
  assert.equal(route.view.shows, 0);
  assert.equal(route.selfTests.length, 0);

  const disabled = harness({ startupCheck: { enabled: false } });
  disabled.gate.start();
  assert.equal(disabled.view.shows, 0);
  await disabled.change({ session: editable(), helperSessionReviewActionId: 'task-a', audio: audio('idle') });
  assert.equal(disabled.selfTests.length, 1, 'checks run with the startup check off');
  assert.equal(disabled.view.shows, 0, 'nothing is held or shown while they pass');
  bridgeResult(disabled.selfTests[0], [['transcript', 'fail', 'broken']], false);
  await flush();
  assert.equal(disabled.view.open, true, 'a failure opens the dialog');
  disabled.gate.dispose();
  assert.equal(disabled.subscribed, false);
  assert.equal(disabled.view.disposed, true);
});

test('a page with nothing to check finishes without running the bridge', async () => {
  const h = harness({ startupCheck: { waitForTimestamps: false, waitForDenoising: false },
    signals: { session: editable(), helperSessionReviewActionId: 'task-a', audio: audio('idle') }, checks: [] });
  h.gate.start();
  assert.equal(h.selfTests.length, 0);
  assert.equal(h.view.open, false);
});

test('review pages are transcription routes Babel never saves; the session decides once it is published', () => {
  const params = query => new URLSearchParams(query);
  assert.equal(readCompatRoute(false, editable(), params('')), null);
  assert.equal(readCompatRoute(true, null, params('reviewActionId=a')), 'task');
  assert.equal(readCompatRoute(true, null, params('reviewActionId=a&readOnly=true')), 'review');
  assert.equal(readCompatRoute(true, { ...editable(), readOnly: true }, params('reviewActionId=a')), 'review');
  assert.equal(readCompatRoute(true, { ...editable(), localEdits: true }, params('reviewActionId=a&readOnly=true')), 'review',
    'a review page editable as a local copy stays a review page');
  assert.equal(readCompatRoute(true, editable(), params('readOnly=true')), 'task');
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
    checks: [{ id: 'playback', group: 'Helper', title: 'playback', status: 'fail', detail: 'stale', impact: '' }] });
  await flush();
  assert.equal(h.view.model.phase, 'waiting', 'results from the previous task are ignored');
  await h.change({ session: editable('task-c'), routeKey: '/transcription?reviewActionId=task-c' });
  assert.equal(h.selfTests[1].cancelled, true);
});

test('contract C-STARTUP-3: missing Gold Drafting fails timestamps and denoising only once the page has finished loading', async () => {
  const h = harness({ signals: { session: editable(), goldVersion: null } });
  h.gate.start();
  assert.equal(h.step('timestamps').status, 'waiting');
  assert.equal(h.step('denoising').status, 'waiting');
  await h.change({ documentComplete: true });
  for (const id of ['timestamps', 'denoising']) {
    assert.equal(h.step(id).status, 'fail');
  }
  assert.equal(h.view.model.goldVersion, null);

  const notWaiting = harness({ startupCheck: { waitForTimestamps: false, waitForDenoising: false },
    signals: { session: editable(), goldVersion: null, documentComplete: true, helperSessionReviewActionId: 'task-a', audio: audio('idle') } });
  notWaiting.gate.start();
  passAll(notWaiting.selfTests[0]);
  await flush();
  assert.equal(notWaiting.view.open, false, 'Gold is only required for the steps the user waits for');
});

test('contract C-DIAG-1: a finished check with failures is reported once per entry as codes only, and never with the setting off', async () => {
  const failing = { session: editable(), helperSessionReviewActionId: 'task-a', audio: audio('idle'), goldVersion: null, documentComplete: true };
  const h = harness({ features: { sendDiagnostics: true }, signals: failing, reportedFailures: [{
    feature: 'Tiling rendering hooks', reason: 'Cannot read properties of undefined (reading "content")',
    title: 'Tiling editor stopped working.' }] });
  h.gate.start();
  bridgeResult(h.selfTests[0], [['transcript', 'fail', 'Helper can’t read segment text “11”.'], ['playback', 'pass']], false);
  await h.refresh();
  assert.equal(h.view.model.phase, 'failed');
  assert.deepEqual(h.reports, [], 'nothing is sent while a check is still running');
  h.selfTests[0].onResult({ requestId: 'request', reviewActionId: 'task-a', done: true, checks: [
    { id: 'transcript', group: 'Helper', title: 'transcript', status: 'fail', detail: 'Helper can’t read segment text “11”.', impact: '',
      debug: 'read request failed for annotation-7f3a' },
    { id: 'baseline-reset', group: 'Reset', title: 'baseline-reset', status: 'fail', detail: 'Helper can’t reset this task.', impact: '',
      debug: 'baseline-current-source-invalid' },
    { id: 'playback', group: 'Helper', title: 'playback', status: 'pass', detail: '', impact: '' }] });
  await flush();
  assert.deepEqual(h.reports, [{ goldVersion: null, checks: [
    { id: 'helper-runtime', status: 'failed', reason: 'tiling-rendering-hooks' },
    { id: 'timestamps', status: 'failed', reason: 'gold-missing' },
    { id: 'denoising', status: 'failed', reason: 'gold-missing' },
    { id: 'transcript', status: 'failed', reason: 'check-failed' },
    { id: 'baseline-reset', status: 'failed', reason: 'baseline-current-source-invalid' }
  ] }], 'free-text details and debug never become reasons; thrown codes do');
  await h.change({ audio: audio('error') });
  h.actions.continueTask();
  assert.equal(h.reports.length, 1, 'one report per entry');

  const off = harness({ features: { sendDiagnostics: false }, signals: failing });
  off.gate.start();
  passAll(off.selfTests[0]);
  await flush();
  assert.equal(off.view.model.phase, 'failed');
  off.actions.continueTask();
  assert.deepEqual(off.reports, [], 'the setting off sends nothing');

  const early = harness({ features: { sendDiagnostics: true }, signals: failing });
  early.gate.start();
  await early.refresh();
  early.actions.continueTask();
  assert.deepEqual(early.reports.map(report => report.checks.map(({ id }) => id)), [['timestamps', 'denoising']],
    'continuing before the check finished reports the failures so far');
});

test('a self-test that cannot run is reported as a failure', async () => {
  const h = harness({ startupCheck: { waitForTimestamps: false, waitForDenoising: false },
    signals: { session: editable(), helperSessionReviewActionId: 'task-a' }, features: { audioEnhancement: false } });
  h.gate.start();
  assert.deepEqual(h.selfTests[0].request.checks, DEFAULT_CHECKS);
  h.selfTests[0].onError('Helper\'s self-test script failed to load.');
  await flush();
  assert.equal(h.step('self-test').status, 'fail');
});

test('each finished check is kept for the Community Center, failures to run included; partial results are not', async () => {
  const h = harness({ startupCheck: { waitForTimestamps: false, waitForDenoising: false },
    signals: { session: editable(), helperSessionReviewActionId: 'task-a' }, features: { audioEnhancement: false } });
  h.gate.start();
  bridgeResult(h.selfTests[0], [['transcript', 'pass'], ['playback', 'pending']], false);
  await flush();
  assert.deepEqual(h.recorded, [], 'a check still running is not a result');
  bridgeResult(h.selfTests[0], [['transcript', 'pass'], ['playback', 'fail', 'broken'], ['streaming-audio', 'skip']], true);
  await flush();
  assert.equal(h.recorded.length, 1);
  assert.equal(h.recorded[0].reviewActionId, 'task-a');
  assert.deepEqual(h.recorded[0].checks.map(({ id, status }) => [id, status]),
    [['transcript', 'pass'], ['playback', 'fail'], ['streaming-audio', 'skip']]);

  await h.change({ session: editable('task-b'), routeKey: '/transcription?reviewActionId=task-b', helperSessionReviewActionId: 'task-b' });
  h.selfTests[1].onError('Helper\'s self-test script failed to load.');
  await flush();
  assert.equal(h.recorded.length, 2);
  assert.deepEqual(h.recorded[1].checks.map(({ status, detail }) => [status, detail]), [['fail', 'Helper\'s self-test script failed to load.']]);

  const empty = harness({ startupCheck: { waitForTimestamps: false, waitForDenoising: false },
    signals: { session: editable(), helperSessionReviewActionId: 'task-a', audio: audio('idle') }, checks: [] });
  empty.gate.start();
  assert.deepEqual(empty.recorded, [{ reviewActionId: 'task-a', checks: [] }]);
});

test('the kept record carries only what Health shows and rejects anything else when read back', async () => {
  const { createCommunityHealthRecord, parseCommunityHealthRecord, saveCommunityHealthRecord, loadCommunityHealthRecord,
    COMMUNITY_HEALTH_STORAGE_KEY } = await bundle('src/community/health.ts');
  const record = createCommunityHealthRecord({ reviewActionId: 'task-a', checks: [
    { id: 'playback', group: 'Helper', title: 'Playback', status: 'fail', detail: 'broken', impact: 'No audio', debug: 'stack' }
  ] }, '1.0.316', new Date('2026-11-02T10:00:00Z'));
  assert.deepEqual(record, { at: '2026-11-02T10:00:00.000Z', reviewActionId: 'task-a', helperVersion: '1.0.316',
    checks: [{ id: 'playback', group: 'Helper', title: 'Playback', status: 'fail', detail: 'broken' }] });
  const items = {};
  const chrome = { runtime: {}, storage: { local: {
    set(values, done) { Object.assign(items, structuredClone(values)); done(); },
    get(key, done) { done({ [key]: items[key] }); }
  } } };
  await saveCommunityHealthRecord(record, chrome);
  assert.deepEqual(Object.keys(items), [COMMUNITY_HEALTH_STORAGE_KEY]);
  assert.deepEqual(await loadCommunityHealthRecord(chrome), record);
  items[COMMUNITY_HEALTH_STORAGE_KEY] = { ...record, checks: [{ ...record.checks[0], status: 'broken' }] };
  assert.equal(await loadCommunityHealthRecord(chrome), null);
  assert.equal(parseCommunityHealthRecord({ ...record, at: 'yesterday' }), null);
});

test('startup check settings default on and keep only boolean overrides', async () => {
  const { normalizeExtensionSettings, DEFAULT_EXTENSION_SETTINGS } = await bundle('src/core/settings.ts');
  const defaults = { enabled: true, waitForTimestamps: true, waitForDenoising: true };
  assert.deepEqual(DEFAULT_EXTENSION_SETTINGS.startupCheck, defaults);
  for (const value of [undefined, null, true, 'off', { enabled: 'false', selfTest: false }]) {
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

test('a Helper failure reported during the check keeps the gate open even when every check then passes', async () => {
  const h = harness({ startupCheck: { waitForTimestamps: false, waitForDenoising: false }, features: { audioEnhancement: false },
    signals: { session: editable(), helperSessionReviewActionId: 'task-a' } });
  h.gate.start();
  assert.equal(h.selfTests.length, 1);
  await h.fail('Session automation', 'commit subscription failed');
  assert.equal(h.view.model.phase, 'failed');
  passAll(h.selfTests[0]);
  await flush();
  assert.equal(h.view.open, true, 'the failure is never dismissed without the user continuing');
  assert.equal(h.view.model.phase, 'failed');
  assert.deepEqual(h.view.model.failures.map(failure => failure.title), ['Session automation stopped working.']);
  h.actions.continueTask();
  assert.equal(h.view.open, false);
});

test('copying diagnostics never moves the visible progress bar', async () => {
  const h = harness({ startupCheck: { enabled: false }, signals: { session: editable(), helperSessionReviewActionId: 'task-a',
    timing: timing('available'), audio: audio('ready', { strength: 100, desiredStrength: 100 }) } });
  h.gate.start();
  bridgeResult(h.selfTests[0], [['transcript', 'fail'], ['playback', 'pass'], ['streaming-audio', 'pending']], false);
  await flush();
  assert.equal(h.view.open, true, 'a live failure shows the dialog on a task that is not held');
  const before = h.view.model.loading.progress;
  assert.deepEqual(before, { completed: 50, total: 200 }, 'Gold steps are not counted when the task is not held');
  h.actions.copyDiagnostics();
  await flush();
  assert.deepEqual(h.copies[0].steps.map(item => item.status), ['running', 'running', 'pass', 'pass'],
    'diagnostics still report Gold\'s state');
  assert.equal(h.view.model.copyStatus, 'Diagnostics copied.');
  assert.deepEqual(h.view.model.loading.progress, before);
});

test('review pages start the self-test without Helper\'s playback service; task pages still require it', async (t) => {
  const saved = { window: globalThis.window, document: globalThis.document, chrome: globalThis.chrome };
  t.after(() => Object.assign(globalThis, saved));
  globalThis.window = new EventTarget();
  // The bridge script "loads" as soon as it is appended.
  globalThis.document = {
    documentElement: { appendChild(script) { queueMicrotask(() => script.onload()); } },
    createElement: () => ({ setAttribute() {}, remove() {} })
  };
  const runtime = { getURL: path => `chrome-extension://helper/${path}`, sendMessage: async () => ({}), getManifest: () => ({ version: '1' }) };
  globalThis.chrome = { runtime };
  const requests = [];
  window.addEventListener(SELF_TEST_EVENTS.request, event => requests.push(JSON.parse(event.detail)));
  let prepared = 0;
  // Review pages run no session features, so this is what Helper reports there.
  const port = createSelfTestPort(runtime, async () => {
    prepared += 1;
    throw new Error('Helper\'s playback service is not attached to this task.');
  });
  const errors = [];
  const request = { reviewActionId: 'task-a', mode: 'native', checks: [{ id: 'extended-diff', group: 'Helper' }] };
  port.start({ ...request, route: 'review' }, () => {}, message => errors.push(message));
  await flush();
  assert.equal(prepared, 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(requests.map(item => [item.route, item.reviewActionId]), [['review', 'task-a']]);
  port.start({ ...request, route: 'task' }, () => {}, message => errors.push(message));
  await flush();
  assert.equal(prepared, 1);
  assert.deepEqual(errors, ['Helper\'s playback service is not attached to this task.']);
  assert.equal(requests.length, 1);
});
