import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importBundleFile } from './fixtures/bundle.mjs';
import { assertPublicEntries } from '../scripts/private-build.mjs';

const {
  INITIAL_WATCH_STATE, DEFAULT_WATCH_SETTINGS, acknowledge, applyAvailability, applyTrouble, availabilityPath, badgeOf, catalogPath,
  markRemoteUnsent, normalizeWatchSettings, pendingAlerts, privateChatId, readBatch, readCatalog, remoteMessages, taskProjectId, telegramSeed,
  watchedProjects
} = await importBundleFile({
  entryPoints: ['src/private/task-watch/core.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node20', logLevel: 'silent'
});

const TWO = 'fc3f4db4-a201-5286-9a7c-411365bf6eb4';
const THREE = '6c52b05b-9f17-4ca9-834c-811976df1992';
const watched = [
  { projectId: TWO, name: 'RU-tx-gold-non-bg', limit: 13, completedToday: 4, blocked: null },
  { projectId: THREE, name: 'RU-TX-Gold-3-Speaker', limit: 11, completedToday: 0, blocked: null }
];
const idle = { workingProjectIds: new Set() };
const kinds = (effects) => effects.map((effect) => effect.type === 'log' ? `log:${effect.event.kind}` : effect.type);

// Babel's answer to a batched query, as dashboard.babel.audio sent it on 2026-11-30.
const answer = (...values) => ({ kind: 'response', status: 200, body: values.map((json) => ({ result: { data: { json } } })) });

test('contract C-WATCH-2: work that appears alerts once and keeps nagging until the user has seen it', () => {
  let { state, effects } = applyAvailability(INITIAL_WATCH_STATE, watched, { [TWO]: false, [THREE]: true }, { ...idle, now: 1000 });
  assert.deepEqual(kinds(effects), ['log:available', 'alert']);
  assert.deepEqual(effects[1], { type: 'alert', projectId: THREE, name: 'RU-TX-Gold-3-Speaker', remaining: 11 });
  assert.deepEqual(pendingAlerts(state, DEFAULT_WATCH_SETTINGS), [{ projectId: THREE, name: 'RU-TX-Gold-3-Speaker' }]);
  assert.equal(badgeOf(state, DEFAULT_WATCH_SETTINGS).text, '1');

  // Still there on the next check: no second alert from the check; the unseen one stays pending.
  ({ state, effects } = applyAvailability(state, watched, { [TWO]: false, [THREE]: true }, { ...idle, now: 3000 }));
  assert.deepEqual(effects, []);
  assert.equal(pendingAlerts(state, DEFAULT_WATCH_SETTINGS).length, 1);
  assert.equal(state.available[THREE].since, 1000);

  ({ state, effects } = acknowledge(state, THREE, 4000));
  assert.deepEqual(kinds(effects), ['log:acknowledged']);
  assert.deepEqual(pendingAlerts(state, DEFAULT_WATCH_SETTINGS), []);

  // Gone, then back: a new stretch alerts again.
  ({ state, effects } = applyAvailability(state, watched, { [TWO]: false, [THREE]: false }, { ...idle, now: 61_000 }));
  assert.deepEqual(kinds(effects), ['clear', 'log:gone']);
  assert.equal(effects[1].event.detail, 'available for 1 min');
  assert.equal(badgeOf(state, DEFAULT_WATCH_SETTINGS).text, 'on');
  ({ effects } = applyAvailability(state, watched, { [TWO]: false, [THREE]: true }, { ...idle, now: 90_000 }));
  assert.deepEqual(kinds(effects), ['log:available', 'alert']);

  // Hours without any check (Chrome closed, computer asleep) are logged as unobserved, not as "nothing appeared".
  ({ effects } = applyAvailability(state, watched, { [TWO]: false, [THREE]: false }, { ...idle, now: 61_000 + 3 * 3_600_000 }));
  assert.deepEqual(kinds(effects), ['log:gap']);
  assert.equal(effects[0].event.detail, 'no checks for 180 min, from 1970-01-01T00:01:01.000Z to 1970-01-01T03:01:01.000Z');
});

test('contract C-WATCH-2: an open task of that project needs no alert, and a project at its limit stops alerting', () => {
  let { state, effects } = applyAvailability(INITIAL_WATCH_STATE, watched, { [TWO]: true, [THREE]: true },
    { now: 1000, workingProjectIds: new Set([TWO]) });
  assert.deepEqual(kinds(effects), ['log:available', 'log:available', 'alert'], 'both logged, only the other project alerts');
  assert.deepEqual(pendingAlerts(state, DEFAULT_WATCH_SETTINGS).map((alert) => alert.projectId), [THREE]);

  // Opening the alerted project's task is seeing the alert.
  ({ state, effects } = applyAvailability(state, watched, { [TWO]: true, [THREE]: true },
    { now: 2000, workingProjectIds: new Set([TWO, THREE]) }));
  assert.deepEqual(effects, [{ type: 'clear', projectId: THREE }]);
  assert.deepEqual(pendingAlerts(state, DEFAULT_WATCH_SETTINGS), []);

  // A project whose daily limit was reached while its work was still listed is no longer asked about.
  ({ state, effects } = applyAvailability(state, [watched[0]], { [TWO]: true }, { ...idle, now: 3000 }));
  assert.deepEqual(kinds(effects), ['clear', 'log:stopped']);
  assert.deepEqual(Object.keys(state.available), [TWO]);
});

test('contract C-WATCH-2: Telegram is told when tasks appear and go and when the watcher stops and resumes checking', () => {
  const blind = 'No Babel dashboard tab is open and loaded.';
  let state = INITIAL_WATCH_STATE;
  let at = 0;
  // Checks every two minutes, as the alarm runs them; returns what Telegram is told on the way.
  const watch = (minutes, results, watchedNow = watched, workingProjectIds = new Set()) => {
    const told = [];
    for (const end = at + minutes * 60_000; at < end; at += 120_000) {
      const step = applyAvailability(state, watchedNow, results, { now: at, workingProjectIds });
      state = step.state;
      told.push(...remoteMessages(step.effects));
    }
    return told;
  };
  const failOnce = () => {
    const step = applyTrouble(state, 'blind', blind, at);
    state = step.state;
    at += 120_000;
    return remoteMessages(step.effects);
  };

  assert.deepEqual(watch(2, { [TWO]: true, [THREE]: true }, watched, new Set([TWO])),
    ['Babel tasks available: RU-TX-Gold-3-Speaker (11 left today)'], 'not the project whose task is already open');
  assert.deepEqual(watch(12, { [TWO]: true, [THREE]: true }), [], 'no repeat while the work stays');
  assert.deepEqual(watch(2, { [TWO]: true, [THREE]: false }), ['Babel tasks gone: RU-TX-Gold-3-Speaker, available for 14 min']);
  assert.deepEqual(watch(2, { [THREE]: false }, [watched[1]]), [], 'a project that reached its limit is not reported as gone');

  assert.deepEqual(failOnce(), [], 'one failed check is not worth a message');
  assert.deepEqual(watch(2, { [TWO]: false, [THREE]: false }), [], 'nothing was announced, so nothing is taken back');
  failOnce();
  assert.deepEqual(failOnce(), [`Babel task watcher is not checking: ${blind}`]);
  assert.deepEqual(watch(2, { [TWO]: false, [THREE]: false }), ['Babel task watcher is checking again.']);

  // The computer slept or Chrome was closed: nothing could be sent, so the hole is reported when checking resumes.
  at += 3 * 3_600_000;
  const [resumed, ...rest] = watch(2, { [TWO]: false, [THREE]: false });
  assert.match(resumed, /^Babel task watcher was not running: no checks for 182 min, from \S+ to \S+$/);
  assert.deepEqual(rest, []);

  // A "tasks available" message Telegram did not take stays marked across checks until it is delivered or the work goes.
  ({ state } = applyAvailability(INITIAL_WATCH_STATE, watched, { [TWO]: false, [THREE]: true }, { ...idle, now: 0 }));
  state = markRemoteUnsent(state, [THREE], true);
  ({ state } = applyAvailability(state, watched, { [TWO]: false, [THREE]: true }, { ...idle, now: 120_000 }));
  assert.equal(state.available[THREE].remoteUnsent, true);
  assert.equal(markRemoteUnsent(state, [THREE], false).available[THREE].remoteUnsent, false);
  ({ state } = applyAvailability(state, watched, { [TWO]: false, [THREE]: false }, { ...idle, now: 240_000 }));
  assert.deepEqual(markRemoteUnsent(state, [THREE], true).available, {}, 'nothing to resend once the work is gone');
});

test('contract C-WATCH-2: Telegram alerts go to one person’s private chat, never to a group or channel', () => {
  assert.equal(privateChatId(' 123456789 '), '123456789');
  for (const refused of ['-1001234567890', '-123456789', '@NaftSan', 'naft', '', '0', '12', '123456789abc', '1e9']) {
    assert.equal(privateChatId(refused), null, refused);
  }
  // A group ID that reached storage some other way is dropped on reading, so nothing is ever sent to it.
  const stored = { enabled: true, sound: true, mutedProjectIds: [], telegramToken: ' 7000000001:AAtoken ', telegramChatId: '-1001234567890' };
  assert.deepEqual(normalizeWatchSettings(stored), { ...stored, telegramToken: '7000000001:AAtoken', telegramChatId: '' });
  assert.equal(normalizeWatchSettings({ ...stored, telegramChatId: '123456789' }).telegramChatId, '123456789');

  // A connection written into the build is taken once, only for a private chat, and never over the profile's own choice.
  const built = { telegramToken: '7000000001:AAtoken', telegramChatId: '123456789' };
  assert.deepEqual(telegramSeed(built, DEFAULT_WATCH_SETTINGS, undefined),
    { token: '7000000001:AAtoken', chatId: '123456789', fingerprint: '7000000001:123456789' });
  assert.equal(telegramSeed(built, DEFAULT_WATCH_SETTINGS, '7000000001:123456789'), null, 'taken before; a later Disconnect stays disconnected');
  assert.equal(telegramSeed(built, { ...DEFAULT_WATCH_SETTINGS, telegramToken: 'x', telegramChatId: '55555' }, undefined), null, 'already connected');
  assert.equal(telegramSeed({ ...built, telegramChatId: '-1001234567890' }, DEFAULT_WATCH_SETTINGS, undefined), null, 'a group is refused');
  for (const none of [null, {}, { telegramToken: 'no-colon', telegramChatId: '123456789' }]) {
    assert.equal(telegramSeed(none, DEFAULT_WATCH_SETTINGS, undefined), null);
  }
});

test('contract C-WATCH-2: a check that cannot be trusted is never read as "no tasks"; it notifies on the second failure in a row', () => {
  const seen = applyAvailability(INITIAL_WATCH_STATE, watched, { [TWO]: true, [THREE]: false }, { ...idle, now: 1000 }).state;
  let { state, effects } = applyTrouble(seen, 'blind', 'No Babel dashboard tab is open and loaded.', 2000);
  assert.deepEqual(kinds(effects), ['log:trouble'], 'one failed check is usually a tab mid-navigation: badge and log only');
  assert.equal(state.status, 'blind');
  assert.ok(state.available[TWO], 'what was seen before is not forgotten');
  assert.equal(badgeOf(state, DEFAULT_WATCH_SETTINGS).text, '!');
  ({ state, effects } = applyTrouble(state, 'error', 'Babel answered HTTP 401.', 3000));
  assert.deepEqual(effects, [{ type: 'trouble', message: 'Babel answered HTTP 401.' }]);
  ({ state, effects } = applyTrouble(state, 'error', 'Babel answered HTTP 401.', 4000));
  assert.deepEqual(effects, [], 'one notification per stretch');
  assert.equal(state.troubleSince, 2000);
  ({ state, effects } = applyAvailability(state, watched, { [TWO]: true, [THREE]: false }, { ...idle, now: 5000 }));
  assert.deepEqual(kinds(effects), ['log:watching', 'clear-trouble']);
  assert.equal(state.status, 'watching');
  assert.deepEqual(kinds(applyTrouble(state, 'blind', 'again', 6000).effects), ['log:trouble'], 'a new stretch starts over');

  assert.deepEqual(readBatch(answer(false, true), 2), { ok: true, data: [false, true] });
  for (const [reply, count, expected] of [
    [{ kind: 'signed-out' }, 2, /signed out/],
    [{ kind: 'failed', error: 'Failed to fetch' }, 2, /Failed to fetch/],
    [{ kind: 'response', status: 401, body: [{ error: { json: { message: 'UNAUTHORIZED' } } }] }, 1, /HTTP 401: UNAUTHORIZED/],
    [{ kind: 'response', status: 200, body: null }, 1, /unexpected shape/],
    [answer(false), 2, /unexpected shape/],
    [{ kind: 'response', status: 200, body: [{ result: { data: { json: true } } }, { error: { json: { message: 'No procedure found' } } }] }, 2, /No procedure found/]
  ]) {
    const read = readBatch(reply, count);
    assert.equal(read.ok, false, JSON.stringify(reply));
    assert.match(read.error, expected);
  }
});

test('the watcher asks only for projects that can be worked now, in the shape Babel’s own client sends', () => {
  const projects = [
    { projectId: TWO, name: 'RU-tx-gold-non-bg', productKind: 'transcription', permissionStatus: 'active', status: 'active' },
    { projectId: THREE, name: 'RU-TX-Gold-3-Speaker', productKind: 'transcription', permissionStatus: 'active', status: 'active' },
    { projectId: 'exempt', name: 'Exempt', productKind: 'transcription', permissionStatus: 'active', status: 'active' },
    { projectId: 'locked', name: 'Locked', productKind: 'transcription', permissionStatus: 'active', status: 'active' },
    { projectId: 'unknown', name: 'No limits sent', productKind: 'transcription', permissionStatus: 'active', status: 'active' },
    { projectId: 'removed', name: 'RU-tx-gold', productKind: 'transcription', permissionStatus: 'removed', status: 'active' },
    { projectId: 'calls', name: 'Russian-Podcast', productKind: 'conference', permissionStatus: 'active', status: 'active' }
  ];
  const availability = [
    { projectId: TWO, taskLimit: { limit: 13 }, workerStats: { tasksCompletedToday: 13 } },
    { projectId: THREE, taskLimit: { limit: 11 }, workerStats: { tasksCompletedToday: 10 } },
    { projectId: 'exempt', isDailyTaskLimitExempt: true, taskLimit: { limit: 5 }, workerStats: { tasksCompletedToday: 9 } },
    { projectId: 'locked', isPriorityLocked: true, workerStats: { tasksCompletedToday: 0 } }
  ];
  const catalog = readCatalog(projects, availability);
  assert.deepEqual(catalog.map((project) => [project.projectId, project.limit, project.blocked]), [
    [TWO, 13, 'daily limit reached'], [THREE, 11, null], ['exempt', null, null], ['locked', null, 'locked'],
    ['unknown', null, 'Babel sent no limits for this project']
  ]);
  assert.deepEqual(watchedProjects(catalog, ['exempt']).map((project) => project.projectId), [THREE]);
  assert.equal(readCatalog({ error: 'x' }, availability), null);

  const probe = new URL(availabilityPath([TWO, THREE]), 'https://dashboard.babel.audio');
  assert.equal(probe.pathname, '/api/trpc/worker.hasAvailableWork,worker.hasAvailableWork');
  assert.equal(probe.searchParams.get('batch'), '1');
  assert.deepEqual(JSON.parse(probe.searchParams.get('input')), { 0: { json: { projectId: TWO } }, 1: { json: { projectId: THREE } } });
  const list = new URL(catalogPath(), 'https://dashboard.babel.audio');
  assert.equal(list.pathname, '/api/trpc/worker.getProjects,worker.getProjectsWithAvailability');
  assert.deepEqual(JSON.parse(list.searchParams.get('input'))[1], { json: null, meta: { values: ['undefined'] } });

  assert.equal(taskProjectId(`https://dashboard.babel.audio/projects/${TWO}/work?reviewActionId=x`), TWO);
  assert.equal(taskProjectId(`https://dashboard.babel.audio/projects/${TWO}`), null, 'the project page claims nothing');
});

test('contract C-WATCH-1: packaging refuses private bundles and the public manifest asks for none of the watcher’s permissions', () => {
  const { permissions } = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  for (const permission of ['alarms', 'notifications', 'offscreen', 'contextMenus']) assert.ok(!permissions.includes(permission), permission);
  const publicEntries = [{ rel: 'manifest.json' }, { rel: 'dist/background/editor-mode.js' }, { rel: 'dist/content/entry.js' }];
  assert.doesNotThrow(() => assertPublicEntries(publicEntries));
  for (const rel of ['dist/private/background.js', 'dist\\private\\task-watch.js']) {
    assert.throws(() => assertPublicEntries([...publicEntries, { rel }]), /Refusing to package private bundles/);
  }
});
