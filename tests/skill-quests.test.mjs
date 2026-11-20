import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';
import { FakeDocument } from './fixtures/community-dom.mjs';

const bundle = entryPoint => importBundle({
  entryPoints: [entryPoint], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'silent'
});
const { createSkillEventBus } = await bundle('src/core/skill-events.ts');
const skills = await bundle('src/community/skills.ts');
const checks = await bundle('src/community/quest-checks.ts');
const { runQuest } = await bundle('src/community/quest-runner.ts');
const { createSkillsPanel, isSkillDemo, SKILL_ID_ATTRIBUTE } = await bundle('src/community/skills-view.ts');
const { createQuestGuideController } = await bundle('src/content/quest-guide.ts');

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const ALL_ON = Object.fromEntries(skills.QUESTS.flatMap(quest => quest.settings).map(key => [key, true]));
const EMPTY = { activeQuestId: null, stepIndex: 0, completed: {}, xp: 0, memo: {} };

function fakeStorage(initial) {
  const data = initial === undefined ? {} : { [skills.QUESTS_STORAGE_KEY]: initial };
  return {
    data,
    chrome: {
      runtime: {},
      storage: { local: {
        get(name, callback) { callback({ [name]: structuredClone(data[name]) }); },
        set(items, callback) { Object.assign(data, structuredClone(items)); callback(); }
      } }
    }
  };
}

const row = (id, text, start, end, speakerKey = 'A') => ({ id, speakerKey, speakerLabel: speakerKey, start, end, text });

/** Live state the runner reads; `set` changes it and notifies watchers like the page would. */
function fakeLive(initial = {}) {
  let state = {
    taskId: 'task-1', focus: { rowId: null, inText: false, text: '', start: 0, end: 0 },
    page: { preview: false, previewSeconds: null, hotkeysDialog: false, minimap: true },
    playback: { paused: true, time: 5, rate: 1 }, rows: [], tracks: [], rules: { readable: true, enabled: 0, changedRows: 0 },
    leftToText: [],
    ...initial
  };
  const watchers = new Set();
  return {
    set(patch) {
      state = { ...state, ...patch };
      for (const watcher of [...watchers]) watcher();
    },
    source: {
      async read(needs) {
        return {
          taskId: state.taskId, focus: state.focus, page: state.page,
          playback: needs.has('playback') ? state.playback : null,
          rows: needs.has('rows') ? state.rows : null, tracks: needs.has('rows') ? state.tracks : null,
          rules: needs.has('rules') ? state.rules : null, leftToText: state.leftToText
        };
      },
      watch(_needs, onChange) {
        watchers.add(onChange);
        return () => watchers.delete(onChange);
      }
    }
  };
}

function runner(questId, { stepIndex = 0, memo = {}, live = fakeLive() } = {}) {
  const bus = createSkillEventBus();
  const states = [];
  const progress = [];
  const completions = [];
  const run = runQuest({
    quest: skills.findQuest(questId), stepIndex, memo, events: bus, live: live.source,
    onState: state => states.push(state), onProgress: (index, saved) => progress.push([index, saved]),
    onComplete: result => completions.push(result)
  });
  return { bus, live, states, progress, completions, run, view: () => states.at(-1)?.view, step: () => skills.findQuest(questId).steps[run.stepIndex].id };
}

// --- Checks -------------------------------------------------------------------------------------

test('restore counting: exact text, times within a millisecond, removed and created rows', () => {
  const change = { before: [{ id: 'a', text: 'один два' }, { id: 'b', start: 1, end: 2 }], created: ['c'] };
  assert.equal(checks.pendingRestore(change, [row('a', 'один', 0, 1), row('b', '', 1.5, 2), row('c', 'два', 3, 4)]), 3);
  assert.equal(checks.pendingRestore(change, [row('a', 'один два', 0, 1), row('b', '', 1.0004, 1.9996)]), 0);
  assert.equal(checks.pendingRestore(change, [row('a', 'один два ', 0, 1)]), 2, 'a trailing space or a missing row still differs');
  assert.equal(checks.parseSkillChange({ before: [], created: [] }), null, 'an empty change is no change');
  assert.equal(checks.parseSkillChange({ before: [{ id: 'a' }], created: [] }), null, 'facts without a field');
  assert.equal(checks.parseSkillChange({ before: [{ id: 'a', text: 'x' }], created: ['a'] }), null, 'an id both changed and created');
});

test('the practice word is the rarest plain lowercase word, never inside tags', () => {
  const rows = [row('a', 'Привет мама мама {СКАЗ: двадцать} [шум]'), row('b', 'мама пришла')];
  assert.equal(checks.practiceWord(rows), 'пришла');
  assert.equal(checks.practiceWord([row('a', 'да {СКАЗ: двадцать пять}')]), null);
});

test('same-speaker neighbours follow time order within the lane', () => {
  const rows = [row('a1', '', 0, 1, 'A'), row('b1', '', 1, 2, 'B'), row('a2', '', 3, 4, 'A')];
  assert.equal(checks.sameSpeakerNeighbour(rows, 'a1', 'next').id, 'a2');
  assert.equal(checks.sameSpeakerNeighbour(rows, 'a1', 'previous'), null);
  assert.equal(checks.sameSpeakerNeighbour(rows, 'b1', 'next'), null);
});

// --- Catalog ------------------------------------------------------------------------------------

test('the catalog: unique ids, undoable quests end by undoing, no destructive quests', () => {
  const ids = skills.QUESTS.map(quest => quest.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const quest of skills.QUESTS) {
    const stepIds = quest.steps.map(step => step.id);
    assert.equal(new Set(stepIds).size, stepIds.length, `${quest.id}: unique step ids`);
    assert.ok(quest.steps.some(step => step.role === 'practice'), `${quest.id} practises something`);
    if (quest.safety === 'undoable') assert.equal(quest.steps.at(-1).role, 'restore', `${quest.id} undoes last`);
  }
  assert.ok(!ids.some(id => /reset|submit|delete/.test(id)));
});

test('quests whose features are off are filtered out and report what is missing', () => {
  const features = { ...ALL_ON, playbackSpeedHotkeys: false, minimap: false };
  const available = skills.availableQuests(features).map(quest => quest.id);
  assert.ok(!available.includes('playback-speed') && !available.includes('minimap') && available.includes('esc-pause'));
  assert.deepEqual(skills.missingQuestSettings(skills.findQuest('speakers'), { speakerWorkflowHotkeys: true }), ['rowActions']);
  assert.equal(skills.nextQuest('esc-pause', features, { rewind: '2026-11-01T10:00:00.000Z' }).id, 'word-seek');
});

test('instructions show the user\'s own shortcut bindings', () => {
  assert.equal(skills.questText('Нажмите {row.next}.', undefined), 'Нажмите правый Shift + →.');
  const custom = { 'playback.rewind': [{ code: 'KeyB', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }] };
  assert.equal(skills.questText('{playback.rewind}', custom), 'Ctrl + B');
  assert.equal(skills.questText('{playback.rewind}', { 'playback.rewind': null }), '(не назначено)');
  assert.equal(skills.questText('{speaker.3}', undefined), 'Alt + 3');
});

// --- Runner: the reported cases -----------------------------------------------------------------

test('Esc: the first press counts whichever way it goes, the second must go the other way', async () => {
  const h = runner('esc-pause', { live: fakeLive({ focus: { rowId: 'a', inText: true, text: 'x', start: 0, end: 0 } }) });
  await flush();
  assert.match(h.view().instruction, /звук пойдёт/, 'paused with the caret in text: Esc starts playback');
  h.bus.emit('focus:resumed', { state: 3 });
  await flush();
  assert.equal(h.step(), 'esc-second', 'the first Esc (which started playback) counts');
  h.live.set({ playback: { paused: false, time: 6, rate: 1 }, focus: { rowId: null, inText: false, text: '', start: 0, end: 0 } });
  await flush();
  assert.match(h.view().instruction, /пауза, и курсор вернётся/);
  h.bus.emit('focus:resumed', { state: 4 });
  await flush();
  assert.equal(h.completions.length, 0, 'another start is not the pause');
  h.bus.emit('skill:noop', { action: 'esc', reason: 'stale' });
  await flush();
  assert.match(h.states.at(-1).note, /Нажмите ещё раз/);
  h.bus.emit('focus:paused', { state: 2, rowId: 'a' });
  await flush();
  assert.deepEqual(h.completions.map(result => result.learned), [true]);
});

test('Esc while audio plays: the first press pauses and counts', async () => {
  const h = runner('esc-pause', { live: fakeLive({ playback: { paused: false, time: 3, rate: 1 } }) });
  await flush();
  assert.match(h.view().instruction, /Звук идёт/);
  h.live.set({ playback: { paused: true, time: 3, rate: 1 } });
  h.bus.emit('focus:paused', { state: 2, rowId: 'a' });
  await flush();
  assert.equal(h.step(), 'esc-second');
  assert.match(h.view().instruction, /звук пойдёт дальше/);
});

test('speed in text: a key that types a character is blocked with a fix, one that does not is taught as is; the quest puts the speed back', async () => {
  const inText = { focus: { rowId: 'a', inText: true, text: '', start: 0, end: 0 } };
  // The defaults: Shift+digit types a character, Alt+comma and Alt+period do not.
  const usual = runner('playback-speed', { live: fakeLive(inText) });
  await flush();
  assert.equal(usual.states.at(-1).status, 'ready', 'one of each speed shortcut’s keys works in text');
  assert.match(usual.view().hint, /не печатает символ/);
  usual.bus.emit('skill:noop', { action: 'speed', reason: 'in-text' });
  await flush();
  assert.match(usual.states.at(-1).note, /другое сочетание/, 'Shift+2 pressed in text typed a character');

  // The user left the speed shortcuts on character keys only.
  const h = runner('playback-speed', { live: fakeLive({ ...inText, leftToText: ['playback.slower', 'playback.faster', 'row.delete'] }) });
  await flush();
  assert.equal(h.states.at(-1).status, 'blocked');
  assert.equal(h.view().fix, 'leave-text');
  h.live.set({ focus: { rowId: null, inText: false, text: '', start: 0, end: 0 } });
  await flush();
  assert.equal(h.states.at(-1).status, 'ready');
  h.bus.emit('skill:noop', { action: 'speed', reason: 'limit' });
  await flush();
  assert.match(h.states.at(-1).note, /предельная скорость/);
  h.live.set({ playback: { paused: true, time: 5, rate: 0.75 } });
  h.bus.emit('playback:speed-changed', { direction: -1, speed: 0.75 });
  await flush();
  assert.equal(h.step(), 'speed-back');
  assert.match(h.view().instruction, /быстрее/);
  h.live.set({ playback: { paused: true, time: 5, rate: 1 } });
  h.bus.emit('playback:speed-changed', { direction: 1, speed: 1 });
  await flush();
  await flush();
  assert.deepEqual(h.completions.map(result => result.learned), [true], 'back at 1×: the tidy step finishes by itself');
});

test('undo is verified by task state, whatever route the user takes, and notices partial progress', async () => {
  const before = [row('a', 'раз два', 0, 1), row('b', 'три', 2, 3), row('c', 'чужой', 4, 5, 'B')];
  const live = fakeLive({ rows: before, focus: { rowId: 'a', inText: true, text: 'раз два', start: 4, end: 4 } });
  const h = runner('text-move', { live });
  await flush();
  live.set({ rows: [row('a', 'раз', 0, 1), row('b', 'два три', 2, 3), before[2]] });
  h.bus.emit('text:moved', { direction: 'next', change: { before: [{ id: 'a', text: 'раз два' }, { id: 'b', text: 'три' }], created: [] } });
  await flush();
  assert.equal(h.step(), 'undo');
  assert.equal(h.view().remaining, undefined, 'nothing undone yet');
  assert.match(h.view().instruction, /кнопку «Undo»/, 'in text, the toolbar button is the reliable route');
  // Native Ctrl+Z in the source row restores only that row.
  live.set({ rows: [row('a', 'раз два', 0, 1), row('b', 'два три', 2, 3), before[2]] });
  await flush();
  assert.match(h.view().remaining, /Часть уже вернулась/);
  assert.equal(h.completions.length, 0);
  live.set({ rows: before, focus: { rowId: null, inText: false, text: '', start: 0, end: 0 } });
  await flush();
  assert.deepEqual(h.completions.map(result => result.learned), [true]);
});

test('a reported change waits until the task shows it before the undo step starts', async () => {
  const before = [row('a', 'раз два', 0, 1), row('b', 'три', 2, 3)];
  const live = fakeLive({ rows: before, focus: { rowId: 'a', inText: true, text: 'раз два', start: 4, end: 4 } });
  const h = runner('text-move', { live });
  await flush();
  // The source row shows the move at once; Babel commits the target row a moment later.
  live.set({ rows: [row('a', 'раз', 0, 1), before[1]] });
  h.bus.emit('text:moved', { direction: 'next', change: { before: [{ id: 'a', text: 'раз два' }, { id: 'b', text: 'три' }], created: [] } });
  await flush();
  assert.equal(h.step(), 'move', 'not yet: the target row still looks unchanged');
  live.set({ rows: [row('a', 'раз', 0, 1), row('b', 'два три', 2, 3)] });
  await wait(260);
  assert.equal(h.step(), 'undo');
  live.set({ rows: [row('a', 'раз два', 0, 1), row('b', 'два три', 2, 3)] });
  await flush();
  assert.equal(h.completions.length, 0, 'half undone is not undone');
});

test('an extra undo that reverts other work is reported', async () => {
  const other = row('c', 'моя работа', 4, 5, 'B');
  const live = fakeLive({ rows: [row('a', 'X', 0, 2), other] });
  const h = runner('merge', { live });
  await flush();
  h.bus.emit('row:merged', { direction: 'next', change: { before: [{ id: 'a', text: 'раз', start: 0, end: 1 }, { id: 'b', text: 'два', start: 1.5, end: 2 }], created: [] } });
  await flush();
  assert.equal(h.step(), 'undo');
  live.set({ rows: [row('a', 'X', 0, 2), row('c', 'моя', 4, 5, 'B')] });
  await flush();
  assert.match(h.view().hint, /Redo/);
  live.set({ rows: [row('a', 'раз', 0, 1), row('b', 'два', 1.5, 2), row('c', 'моя', 4, 5, 'B')] });
  await flush();
  assert.equal(h.completions[0].memo.overUndo, true);
});

test('undo in another task waits for the user to come back', async () => {
  const live = fakeLive({ taskId: 'task-2', rows: [row('a', 'изменено', 0, 1)] });
  const h = runner('skaz', { stepIndex: 1, memo: { change: { before: [{ id: 'a', text: 'было' }], created: [] }, taskId: 'task-1' }, live });
  await flush();
  assert.match(h.view().blocker, /другая задача/);
  live.set({ taskId: 'task-1', rows: [row('a', 'было', 0, 1)] });
  await flush();
  assert.equal(h.completions.length, 1);
});

test('magnifier: releasing an edge in place finishes without an undo; a moved edge must be undone', async () => {
  const still = runner('magnifier', { live: fakeLive({ rows: [row('a', '', 1, 2)] }) });
  await flush();
  still.bus.emit('magnifier:shown', { annotationId: 'a', start: 1, end: 2 });
  still.bus.emit('magnifier:released', { annotationId: 'a' });
  await wait(500);
  assert.deepEqual(still.completions.map(result => result.learned), [true]);

  const live = fakeLive({ rows: [row('a', '', 1, 2)] });
  const moved = runner('magnifier', { live });
  await flush();
  moved.bus.emit('magnifier:shown', { annotationId: 'a', start: 1, end: 2 });
  await flush();
  live.set({ rows: [row('a', '', 1.3, 2)] });
  moved.bus.emit('magnifier:released', { annotationId: 'a' });
  await wait(500);
  assert.equal(moved.step(), 'undo');
  assert.equal(moved.completions.length, 0, 'a moved edge waits for its undo');
  live.set({ rows: [row('a', '', 1, 2)] });
  await flush();
  assert.equal(moved.completions.length, 1);
});

test('find-and-replace without a matching rule offers a practice rule', async () => {
  const live = fakeLive({ rows: [row('a', 'мама пришла', 0, 1)], rules: { readable: true, enabled: 1, changedRows: 0 } });
  const h = runner('find-replace', { live });
  await flush();
  assert.equal(h.view().fix, 'practice-rule');
  live.set({ rules: { readable: true, enabled: 2, changedRows: 1 } });
  h.run.remember({ practiceRuleId: 'r1', practiceWord: 'пришла' });
  await flush();
  assert.equal(h.states.at(-1).status, 'ready');
  assert.match(h.view().hint, /«пришла» на «ПРИШЛА»/);
});

test('skipping: a late verdict and a skip advance once; a skipped practice step is not learned', async () => {
  const h = runner('segment-nav', { live: fakeLive({ rows: [row('a', '', 0, 1), row('b', '', 1, 2)] }) });
  h.bus.emit('row:navigated', { direction: 'next', fromId: 'a', toId: 'b' });
  h.run.skip();
  await flush();
  assert.equal(h.step(), 'nav-back', 'the skip queued behind the event did not skip the next step too');
  h.run.skip();
  await flush();
  assert.deepEqual(h.completions.map(result => result.learned), [false]);
  h.bus.emit('row:navigated', { direction: 'previous', fromId: 'b', toId: 'a' });
  await flush();
  assert.equal(h.completions.length, 1, 'a finished quest listens to nothing');
});

// --- Persistence --------------------------------------------------------------------------------

test('stored progress is validated against the catalog and keeps the active quest\'s memo', () => {
  assert.deepEqual(skills.parseQuestProgress(undefined), EMPTY);
  assert.deepEqual(skills.parseQuestProgress({
    activeQuestId: 'text-move', stepIndex: 1, xp: 35, memo: { change: { before: [{ id: 'a', text: 'x' }], created: [] } },
    completed: { rewind: '2026-11-01T10:00:00.000Z', gone: '2026-11-01T10:00:00.000Z', minimap: 'not a date' }
  }), { activeQuestId: 'text-move', stepIndex: 1, completed: { rewind: '2026-11-01T10:00:00.000Z' }, xp: 35,
    memo: { change: { before: [{ id: 'a', text: 'x' }], created: [] } } });
  assert.deepEqual(skills.parseQuestProgress({ activeQuestId: 'text-move', stepIndex: 9, memo: { first: 'x' } }).memo, {},
    'an out-of-range step restarts the quest without its facts');
});

test('an undo step whose recorded change was too large to store blocks instead of completing after reload', async () => {
  const quest = skills.findQuest('text-move');
  const undoIndex = quest.steps.findIndex(step => step.id === 'undo');
  const undo = quest.steps[undoIndex];
  const live = { taskId: 't1', rows: [row('a', 'x', 0, 1)], tracks: null, rules: null, playback: null,
    focus: { rowId: null, inText: false, text: '', start: 0, end: 0 }, page: { preview: false, previewSeconds: null, hotkeysDialog: false, minimap: false } };
  // A practice change over many long rows: its memo is over the stored limit.
  const before = Array.from({ length: 400 }, (_, index) => ({ id: `r${index}`, text: 'слово '.repeat(40), start: index, end: index + 1 }));
  const storage = fakeStorage(EMPTY);
  const store = skills.createQuestProgressStore(storage.chrome);
  await store.update(progress => skills.setQuestStep(skills.startQuest(progress, 'text-move'), 'text-move', undoIndex,
    { change: { before, created: [] }, taskId: 't1' }));

  const reloaded = await store.load();
  assert.equal(reloaded.activeQuestId, 'text-move');
  assert.equal(reloaded.stepIndex, undoIndex);
  assert.equal(undo.check({ type: 'state' }, live, reloaded.memo).done, false, 'missing undo evidence never counts as restored');
  assert.ok(undo.view(live, reloaded.memo).blocker, 'the guide says it can\'t check the undo');

  const damaged = { change: { before: 'not rows' }, taskId: 't1' };
  assert.equal(undo.check({ type: 'state' }, live, damaged).done, false);
  assert.equal(undo.check({ type: 'state' }, live, {}).done, true, 'no recorded change (a skipped practice step) leaves nothing to undo');
  assert.equal(skills.parseQuestProgress({ activeQuestId: 'text-move', stepIndex: undoIndex, memo: 'x' }).memo.change, undefined);
  assert.equal(undo.check({ type: 'state' }, live, skills.parseQuestProgress({ activeQuestId: 'text-move', stepIndex: undoIndex, memo: 'x' }).memo).done,
    false, 'an unreadable stored memo is lost evidence too');
});

test('completing a quest marks it learned once, earns its XP once and drops its memo', () => {
  const at = new Date('2026-11-02T08:00:00.000Z');
  const started = skills.setQuestStep(skills.startQuest(skills.parseQuestProgress(undefined), 'rewind'), 'rewind', 0, { a: 1 });
  const first = skills.completeQuest(started, 'rewind', at);
  assert.equal(first.gained, 10);
  assert.deepEqual(first.progress, { activeQuestId: null, stepIndex: 0, completed: { rewind: at.toISOString() }, xp: 10, memo: {} });
  assert.equal(skills.completeQuest(skills.startQuest(first.progress, 'rewind'), 'rewind').gained, 0);
});

// --- In-task guide ------------------------------------------------------------------------------

function guideHarness({ progress = { ...EMPTY, activeQuestId: 'find-replace' }, features = ALL_ON, live = fakeLive() } = {}) {
  const storage = fakeStorage(progress);
  const bus = createSkillEventBus();
  const shown = [];
  let hidden = 0;
  let actions = null;
  const rules = { added: [], removed: [] };
  let left = 0;
  const guide = createQuestGuideController({
    events: bus, live: live.source,
    store: skills.createQuestProgressStore(storage.chrome),
    rules: {
      add: async word => { rules.added.push(word); return `rule-${rules.added.length}`; },
      remove: async id => { rules.removed.push(id ?? '*'); }
    },
    getSettings: () => ({ features, shortcuts: undefined }),
    enableFeatures: async () => ({ ok: true }),
    leaveText: () => { left += 1; },
    watchProgress: () => () => {},
    createView: given => { actions = given; return { show: model => shown.push(model), hide: () => { hidden += 1; }, dispose() {} }; }
  });
  return { guide, bus, shown, storage, rules, live, actions: () => actions, hidden: () => hidden, left: () => left };
}

test('the guide shows only while the session is active and the startup check is closed', async () => {
  const h = guideHarness({ progress: { ...EMPTY, activeQuestId: 'rewind' } });
  await flush();
  assert.deepEqual(h.shown, []);
  h.guide.setGateOpen(true);
  h.guide.setSessionActive(true);
  assert.deepEqual(h.shown, [], 'hidden during the startup check');
  h.bus.emit('playback:rewound', { from: 5, to: 4 });
  h.guide.setGateOpen(false);
  await flush();
  const model = h.shown.at(-1);
  assert.equal(model.kind, 'step');
  assert.equal(model.stepId, 'rewind', 'actions while hidden do not count');
  assert.equal(model.instruction, 'Нажмите Alt + X — звук вернётся немного назад.');
  h.guide.setSessionActive(false);
  assert.ok(h.hidden() > 0);
  h.guide.dispose();
});

test('the guide adds a practice rule on request, stores the step and removes the rule once the quest ends', async () => {
  const live = fakeLive({ rows: [row('a', 'мама мама пришла', 0, 1)], rules: { readable: true, enabled: 0, changedRows: 0 } });
  const h = guideHarness({ live });
  await flush();
  h.guide.setSessionActive(true);
  await flush();
  assert.equal(h.shown.at(-1).fix, 'practice-rule');
  h.actions().fix('practice-rule');
  await flush();
  await flush();
  assert.deepEqual(h.rules.added, ['пришла']);
  live.set({ rules: { readable: true, enabled: 1, changedRows: 1 } });
  await flush();
  assert.equal(h.shown.at(-1).status, 'ready');
  live.set({ rows: [row('a', 'мама ПРИШЛА', 0, 1)] });
  h.bus.emit('find-replace:applied', { count: 1, change: { before: [{ id: 'a', text: 'мама пришла' }], created: [] } });
  await flush();
  await flush();
  assert.equal(h.shown.at(-1).stepId, 'undo');
  assert.equal(h.storage.data[skills.QUESTS_STORAGE_KEY].stepIndex, 1);
  assert.equal(h.storage.data[skills.QUESTS_STORAGE_KEY].memo.practiceRuleId, 'rule-1');
  live.set({ rows: [row('a', 'мама пришла', 0, 1)] });
  await flush();
  await flush();
  const done = h.shown.at(-1);
  assert.equal(done.kind, 'complete');
  assert.equal(done.undone, true);
  assert.equal(done.gained, 25);
  assert.ok(h.rules.removed.includes('*'), 'the practice rule is gone after the quest');
  h.guide.dispose();
});

test('the leave-text fix moves focus out of the text field', async () => {
  const h = guideHarness({ progress: { ...EMPTY, activeQuestId: 'playback-speed' },
    // The user kept the speed shortcuts on keys that type a character.
    live: fakeLive({ focus: { rowId: 'a', inText: true, text: '', start: 0, end: 0 }, leftToText: ['playback.slower', 'playback.faster'] }) });
  await flush();
  h.guide.setSessionActive(true);
  await flush();
  assert.equal(h.shown.at(-1).status, 'blocked');
  h.actions().fix('leave-text');
  assert.equal(h.left(), 1);
  h.guide.dispose();
});

test('a quest whose feature is off asks to turn it on', async () => {
  const h = guideHarness({ progress: { ...EMPTY, activeQuestId: 'text-move' }, features: { ...ALL_ON, textMove: false } });
  await flush();
  h.guide.setSessionActive(true);
  assert.equal(h.shown.at(-1).kind, 'feature-off');
  assert.deepEqual(h.shown.at(-1).features, ['Перенос текста']);
  h.guide.dispose();
});

// --- Community Center: «Навыки» -----------------------------------------------------------------

function helperSchema(features) {
  return { ok: true, schema: { extension: 'helper', version: '1', groups: [{ id: 'features', title: 'Функции', fields:
    Object.entries(features).map(([key, value]) => ({ key: `features.${key}`, type: 'boolean', label: key, value })) }] } };
}

test('the skills section shows level, learned/available/off skills, requirements, demos and starts a quest', async () => {
  const doc = new FakeDocument();
  const storage = fakeStorage({ ...EMPTY, completed: { rewind: '2026-11-01T10:00:00.000Z' }, xp: 130 });
  let features = { ...ALL_ON, minimap: false };
  const updates = [];
  let taskOpen = false;
  const panel = createSkillsPanel(doc, {
    store: skills.createQuestProgressStore(storage.chrome),
    settings: {
      load: async () => helperSchema(features),
      update: async (settingKey, value) => {
        updates.push([settingKey, value]);
        features = { ...features, [settingKey.slice('features.'.length)]: value };
        return helperSchema(features);
      }
    },
    isTaskTabOpen: async () => taskOpen
  });
  doc.body.append(panel.element);
  const demos = [
    { id: 'a', extension: 'helper', feature: 'row-actions', title: 'Сегменты', steps: ['Шаг один'] },
    { id: 'b', extension: 'gold', title: 'Gold', steps: ['x'] }
  ];
  panel.setDemos(demos);
  await panel.load();
  const cardOf = id => panel.element.querySelectorAll(`[${SKILL_ID_ATTRIBUTE}]`).find(node => node.getAttribute(SKILL_ID_ATTRIBUTE) === id);
  const buttonIn = (node, text) => node.querySelectorAll('button').find(item => item.textContent === text);

  assert.match(panel.element.textContent, /Уровень 2/);
  assert.equal(panel.element.querySelectorAll(`[${SKILL_ID_ATTRIBUTE}]`).length, skills.QUESTS.length);
  assert.equal(cardOf('rewind').getAttribute('data-state'), 'learned');
  assert.equal(cardOf('minimap').getAttribute('data-state'), 'off');
  assert.match(cardOf('speakers').textContent, /Нужно: задача с двумя или более спикерами/);
  assert.equal(isSkillDemo(demos[0]), true);
  assert.equal(isSkillDemo(demos[1]), false);
  assert.equal(cardOf('rewind').querySelectorAll('details').length, 1, 'the row-actions demo appears once');
  assert.equal(cardOf('merge').querySelectorAll('details').length, 0);

  buttonIn(cardOf('minimap'), 'Включить').click();
  await flush();
  assert.deepEqual(updates, [['features.minimap', true]]);

  buttonIn(cardOf('esc-pause'), 'Начать').click();
  await flush();
  assert.equal(storage.data[skills.QUESTS_STORAGE_KEY].activeQuestId, 'esc-pause');
  assert.equal(panel.element.querySelector('[role="status"]').textContent, 'Откройте любую задачу — подсказка появится там.');

  taskOpen = true;
  buttonIn(cardOf('rewind'), 'Повторить').click();
  await flush();
  assert.equal(panel.element.querySelector('[role="status"]').textContent, 'Перейдите на вкладку с задачей — подсказка уже там.');

  buttonIn(panel.element, 'Сбросить прогресс').click();
  buttonIn(panel.element, 'Сбросить').click();
  await flush();
  assert.deepEqual(storage.data[skills.QUESTS_STORAGE_KEY], EMPTY);
});

test('revealing a skill focuses its card button once the skills have loaded', async () => {
  const doc = new FakeDocument();
  const panel = createSkillsPanel(doc, {
    store: skills.createQuestProgressStore(fakeStorage(EMPTY).chrome),
    settings: { load: async () => helperSchema(ALL_ON), update: async () => helperSchema(ALL_ON) },
    isTaskTabOpen: async () => false
  });
  doc.body.append(panel.element);
  const loading = panel.load();
  panel.reveal('magnifier');
  assert.equal(doc.activeElement, null, 'nothing to focus before the cards exist');
  await loading;
  const card = doc.activeElement?.closest(`[${SKILL_ID_ATTRIBUTE}]`);
  assert.equal(card?.getAttribute(SKILL_ID_ATTRIBUTE), 'magnifier');
  assert.equal(doc.activeElement.textContent, 'Начать');

  panel.reveal('rewind');
  assert.equal(doc.activeElement.closest(`[${SKILL_ID_ATTRIBUTE}]`).getAttribute(SKILL_ID_ATTRIBUTE), 'rewind', 'already loaded: focused at once');
});

test('the speakers quest needs two or more speaker lanes and names the task\'s own speakers', () => {
  const [step] = skills.QUESTS.find(quest => quest.id === 'speakers').steps;
  const tracks = labels => labels.map((label, index) => ({ id: `recording-${index}`, label, collapsed: false }));
  assert.match(step.view({ tracks: tracks(['Speaker 1']) }, {}).blocker, /меньше двух спикеров/);
  const three = step.view({ tracks: tracks(['Speaker 3', 'Speaker 2', 'Speaker 4']) }, {});
  assert.equal(three.blocker, undefined);
  assert.equal(three.instruction, 'Нажмите {speaker.2} — останется только спикер 2.');
  assert.equal(three.hint, '{speaker.3} — только спикер 3.');
});
