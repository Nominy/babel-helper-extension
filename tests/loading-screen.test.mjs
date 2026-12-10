import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function bundle(entry, classic = true) {
  const built = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent',
    define: { __BABEL_HELPER_CLASSIC_AVAILABLE__: JSON.stringify(classic) } });
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);
}
const { BUNDLED_LOADING_TIPS: TIPS, parseLoadingTips, resolveLoadingTips, orderLoadingTips, markLoadingTipSeen, loadingTipId } =
  await bundle('src/core/loading-tips.ts');
const { parseLoadingScreenState, LOADING_TIP_LABELS } = await bundle('src/core/loading-screen.ts');
const { createLoadingScreenView } = await bundle('src/content/loading-screen-view.ts');
const { createLoadingTipsSource, LOADING_TIPS_STORAGE_KEY, LOADING_TIPS_SEEN_STORAGE_KEY } = await bundle('src/content/loading-tips-source.ts');

const ATTRIBUTE = 'data-babel-helper-loading';
const inOrder = TIPS.map((_, index) => index);
const flush = async () => { for (let index = 0; index < 8; index += 1) await Promise.resolve(); };

test('every bundled tip names real shortcuts and has a category the loading screen can label', () => {
  const tips = resolveLoadingTips(TIPS, inOrder, {});
  assert.equal(tips.length, TIPS.length, 'a tip naming an unknown action would be dropped as disabled');
  for (const tip of tips) {
    assert.doesNotMatch(tip.text, /\{[a-z]+\.[A-Za-z0-9]+\}/, tip.text);
    assert.ok(LOADING_TIP_LABELS[tip.category], tip.category);
  }
  for (const category of Object.keys(LOADING_TIP_LABELS)) {
    assert.ok(tips.some(tip => tip.category === category), `${category} has tips`);
  }
});

test('public loading tips do not advertise a shortcut for the missing Tiling layout', async () => {
  const { resolveLoadingTips } = await bundle('src/core/loading-tips.ts', false);
  const tips = [{ category: 'tip', text: '{tiling.rotate} rotates panes.' }, { category: 'tip', text: '{playback.rewind} rewinds.' }];
  assert.deepEqual(resolveLoadingTips(tips, [0, 1], {}), [{ category: 'tip', text: 'Alt + X rewinds.' }]);
});

test('tips show the user’s own keys, leave out disabled or unknown actions and keep one order for the page', () => {
  // The tests own their lines: the bundled wording is edited in Template Lab.
  const rewind = [{ category: 'tip', text: '{playback.rewind} rewinds.' }];
  assert.equal(resolveLoadingTips(rewind, [0], {})[0].text, 'Alt + X rewinds.');
  const custom = { 'playback.rewind': [{ code: 'KeyQ', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }] };
  assert.equal(resolveLoadingTips(rewind, [0], custom)[0].text, 'Ctrl + Q rewinds.');
  assert.deepEqual(resolveLoadingTips(rewind, [0], { 'playback.rewind': null }), []);
  assert.deepEqual(resolveLoadingTips([{ category: 'tip', text: '{no.suchAction} does nothing' }], [0], {}), [],
    'a tip edited to name an action Helper does not have is not shown');

  const draws = [0.9, 0.1, 0.5, 0.3];
  let draw = 0;
  const order = orderLoadingTips(TIPS, new Set(), () => draws[draw++ % draws.length]);
  assert.deepEqual([...order].sort((a, b) => a - b), inOrder, 'every tip once');
  assert.notDeepEqual(order, inOrder);
});

test('a page opens with tips the user has not seen; when all were seen the round starts over, not with the tip just read', () => {
  const tips = ['a', 'b', 'c', 'd', 'e'].map(text => ({ category: 'fact', text }));
  const ids = tips.map(loadingTipId);
  assert.equal(new Set(ids).size, 5);
  assert.notEqual(loadingTipId({ category: 'tip', text: 'a' }), ids[0], 'the same words in another category are another tip');
  for (const random of [() => 0, () => 0.5, () => 0.99]) {
    const order = orderLoadingTips(tips, new Set([ids[0], ids[3]]), random);
    assert.deepEqual([...order.slice(0, 3)].sort(), [1, 2, 4], 'the three unseen tips come first, in any order');
    assert.deepEqual([...order.slice(3)].sort(), [0, 3], 'then the seen ones, for a long loading');
  }
  let seen = new Set();
  for (const index of [2, 0, 4, 1]) seen = new Set(markLoadingTipSeen(seen, ids[index], ids));
  assert.deepEqual([...seen].sort(), [ids[0], ids[1], ids[2], ids[4]].sort());
  assert.deepEqual(markLoadingTipSeen(seen, ids[3], ids), [ids[3]], 'the last unseen tip ends the round');
  // A tip removed from the set, or one whose shortcut the user disabled, never holds a round open.
  assert.deepEqual(markLoadingTipSeen(new Set([ids[0], 'gone']), ids[1], ids.slice(0, 2)), [ids[1]]);
  assert.deepEqual(markLoadingTipSeen(new Set(['gone']), ids[1], ids.slice(0, 3)), [ids[1]]);
});

test('a fetched set keeps its usable lines and drops the rest one by one', () => {
  const document = { schema: 'babel-loading-tips-v1', updatedAt: '2026-11-19T19:00:00.000Z', tips: [
    { category: 'humour', text: '  Не уверен — повысь себе WER.  ' }, { category: 'joke', text: 'unknown category' },
    { category: 'fact', text: '' }, { category: 'fact', text: 'two\nlines' }, { category: 'tip', text: 'x'.repeat(301) },
    'not a tip', { category: 'toString', text: 'inherited name' }, { category: 'tip', text: '{focus.toggle} — пауза.' }
  ] };
  assert.deepEqual(parseLoadingTips(document), [
    { category: 'humour', text: 'Не уверен — повысь себе WER.' }, { category: 'tip', text: '{focus.toggle} — пауза.' }
  ]);
  for (const other of [null, 'text', [], { ...document, schema: 'babel-community-feed-v1' }, { ...document, tips: 'none' },
    { ...document, tips: [{ category: 'joke', text: 'nothing usable' }] }]) {
    assert.equal(parseLoadingTips(other), null);
  }
});

function tipsSource({ stored, seen, answer, now = 10 * 60 * 60 * 1000 } = {}) {
  const store = new Map(stored ? [[LOADING_TIPS_STORAGE_KEY, stored]] : []);
  if (seen) store.set(LOADING_TIPS_SEEN_STORAGE_KEY, seen);
  const calls = { fetches: 0, changes: 0 };
  const chrome = { runtime: {}, storage: { local: {
    get: (keys, callback) => queueMicrotask(() => callback(Object.fromEntries(keys.map(key => [key, store.get(key)])))),
    set: (items, callback) => { for (const [key, value] of Object.entries(items)) store.set(key, value); callback(); }
  } } };
  const source = createLoadingTipsSource({
    chrome, now: () => now, onChange: () => { calls.changes++; },
    fetch: async () => { calls.fetches++; if (answer instanceof Error) throw answer; return { ok: true, json: async () => answer }; }
  });
  return { source, calls, stored: () => store.get(LOADING_TIPS_STORAGE_KEY), storedSeen: () => store.get(LOADING_TIPS_SEEN_STORAGE_KEY) };
}
const fetchedSet = text => ({ schema: 'babel-loading-tips-v1', updatedAt: '2026-11-19T19:00:00.000Z', tips: [{ category: 'fact', text }] });

test('a page shows the set an earlier page stored and fetches a newer one for the next page', async () => {
  const first = tipsSource({ answer: fetchedSet('Edited in Template Lab.') });
  assert.deepEqual(first.source.tips(), TIPS.map(tip => ({ ...tip })), 'nothing stored yet: the bundled set');
  await flush();
  assert.equal(first.calls.fetches, 1);
  assert.equal(first.calls.changes, 0, 'the set on screen is never swapped mid-page');
  assert.equal(first.source.tips().length, TIPS.length);
  assert.deepEqual(first.stored().document.tips, [{ category: 'fact', text: 'Edited in Template Lab.' }]);

  const hour = 60 * 60 * 1000;
  const fresh = tipsSource({ stored: { fetchedAt: 5 * hour, document: fetchedSet('Stored an hour ago.') }, now: 6 * hour });
  await flush();
  assert.deepEqual(fresh.source.tips(), [{ category: 'fact', text: 'Stored an hour ago.' }]);
  assert.deepEqual([fresh.calls.changes, fresh.calls.fetches], [1, 0], 'a set under six hours old is not fetched again');

  const stale = tipsSource({ stored: { fetchedAt: hour, document: fetchedSet('Stored long ago.') }, now: 8 * hour,
    answer: fetchedSet('Newer.') });
  await flush();
  assert.deepEqual(stale.source.tips(), [{ category: 'fact', text: 'Stored long ago.' }]);
  assert.equal(stale.calls.fetches, 1);
  assert.equal(stale.stored().document.tips[0].text, 'Newer.');
  assert.equal(stale.stored().fetchedAt, 8 * hour);
});

test('offline or with an answer that is not tips, the stored set stays', async () => {
  const hour = 60 * 60 * 1000;
  const kept = { fetchedAt: hour, document: fetchedSet('Stored long ago.') };
  for (const answer of [new Error('offline'), { schema: 'something-else' }, fetchedSet('')]) {
    const h = tipsSource({ stored: kept, now: 9 * hour, answer });
    await flush();
    assert.equal(h.calls.fetches, 1);
    assert.equal(h.stored(), kept);
    assert.deepEqual(h.source.tips(), [{ category: 'fact', text: 'Stored long ago.' }]);
  }
  const damaged = tipsSource({ stored: { fetchedAt: 'yesterday', document: fetchedSet('x') }, answer: new Error('offline') });
  await flush();
  assert.equal(damaged.source.tips().length, TIPS.length, 'a stored record that is not one falls back to the bundled set');
});

test('a publication that is not this contract reads as absent', () => {
  const state = { holding: true, stage: 'Checking Helper…', percent: 40, tips: [{ category: 'fact', text: 'x' }] };
  assert.deepEqual(parseLoadingScreenState(JSON.stringify(state)), state);
  for (const broken of [null, '', '{', '[]', JSON.stringify({ ...state, holding: 'yes' }), JSON.stringify({ ...state, percent: '40' }),
    JSON.stringify({ ...state, tips: [{ category: 'toString', text: 'x' }] }), JSON.stringify({ ...state, tips: [{ category: 'fact' }] })]) {
    assert.equal(parseLoadingScreenState(broken), null, String(broken));
  }
});

function page({ tips: initial = TIPS, seen: stored = new Set() } = {}) {
  const attributes = new Map(), events = [];
  const view = new EventTarget();
  view.addEventListener('babel-helper:loading-change', () => events.push(attributes.get(ATTRIBUTE) ?? null));
  let screenOnPage = true;
  const doc = { defaultView: view, querySelector: selector => selector === '[data-babel-helper-loading-screen]' && screenOnPage ? {} : null,
    documentElement: { setAttribute: (name, value) => attributes.set(name, value), removeAttribute: name => attributes.delete(name),
      getAttribute: name => attributes.get(name) ?? null } };
  const calls = { continues: 0, dialog: [], saved: [] };
  let shortcuts = {}, tips = initial, seen = stored;
  const dialog = { show: model => calls.dialog.push(model.phase), hide: () => calls.dialog.push('hide'), dispose: () => calls.dialog.push('dispose') };
  const screen = createLoadingScreenView({
    doc, dialog, actions: { continueTask: () => { calls.continues++; } }, getTips: () => tips, getShortcuts: () => shortcuts, random: () => 0.5,
    getSeen: () => seen, saveSeen: ids => calls.saved.push([...ids])
  });
  return { view, calls, screen, events, read: () => parseLoadingScreenState(attributes.get(ATTRIBUTE) ?? null),
    setShortcuts(next) { shortcuts = next; }, setTips(next) { tips = next; }, setSeen(next) { seen = next; },
    setScreenOnPage(next) { screenOnPage = next; },
    /** Babel's loader kept this text up long enough to be read. */
    tipShown(text) { attributes.set('data-babel-helper-loading-tip-shown', text); view.dispatchEvent(new Event('babel-helper:loading-tip-shown')); } };
}
const waiting = (detail, completed) => ({ phase: 'waiting', loading: { title: 'Timestamps', detail, progress: { completed, total: 400 } } });
function keyReachesPage(view) {
  let reached = false;
  const listener = () => { reached = true; };
  view.addEventListener('keydown', listener);
  view.dispatchEvent(new Event('keydown'));
  view.removeEventListener('keydown', listener);
  return reached;
}

test('the gate’s view publishes tips from page start and the current stage only while it holds the task', () => {
  const h = page();
  assert.equal(h.read().holding, false);
  assert.equal(h.read().tips.length, TIPS.length, 'Babel’s own loading shows tips before any task is held');
  assert.equal(keyReachesPage(h.view), true);

  h.screen.show(waiting('Creating timestamps… 40%', 130));
  assert.deepEqual([h.read().holding, h.read().stage, h.read().percent], [true, 'Creating timestamps… 40%', 33]);
  assert.equal(keyReachesPage(h.view), false, 'the held editor takes no keys');
  h.setScreenOnPage(false);
  assert.equal(keyReachesPage(h.view), true, 'without Babel’s loader on the page nothing is held, so keys are not taken');
  h.setScreenOnPage(true);
  const announced = h.events.length;
  h.screen.show(waiting('Creating timestamps… 40%', 130));
  assert.equal(h.events.length, announced, 'an unchanged state is not announced again');

  h.view.dispatchEvent(new Event('babel-helper:loading-continue'));
  assert.equal(h.calls.continues, 1);
  h.screen.hide();
  assert.deepEqual([h.read().holding, h.read().stage, h.read().percent], [false, '', null]);
  assert.equal(keyReachesPage(h.view), true);
  h.view.dispatchEvent(new Event('babel-helper:loading-continue'));
  assert.equal(h.calls.continues, 1, 'Continue means nothing once the task is not held');
});

test('a failed check releases the loading screen and goes to the failure dialog', () => {
  const h = page();
  h.screen.show(waiting('Checking Helper…', 100));
  h.calls.dialog.length = 0;
  h.screen.show({ phase: 'failed', loading: null });
  assert.equal(h.read().holding, false);
  assert.deepEqual(h.calls.dialog, ['failed']);
  assert.equal(keyReachesPage(h.view), true, 'the dialog guards keys itself');
});

test('changed key bindings reach the published tips; dispose withdraws the publication', () => {
  const h = page();
  h.setTips([{ category: 'tip', text: '{playback.rewind} rewinds.' }, { category: 'fact', text: 'No keys here.' }]);
  h.screen.refresh();
  const rewind = () => h.read().tips.find(tip => tip.text.endsWith('rewinds.'));
  assert.equal(rewind().text, 'Alt + X rewinds.');
  h.setShortcuts({ 'playback.rewind': null });
  h.screen.refresh();
  assert.equal(rewind(), undefined);
  h.setTips([{ category: 'humour', text: 'Не уверен — повысь себе WER.' }]);
  h.screen.refresh();
  assert.deepEqual(h.read().tips, [{ category: 'humour', text: 'Не уверен — повысь себе WER.' }], 'the stored set replaces the bundled one');
  h.screen.dispose();
  assert.equal(h.read(), null);
  assert.equal(h.events.at(-1), null, 'the loading screen is told');
  assert.equal(h.calls.dialog.at(-1), 'dispose');
});

test('the page remembers each tip it showed and starts the next round when the last unseen one was read', () => {
  const tips = [{ category: 'tip', text: '{playback.rewind} rewinds.' }, { category: 'fact', text: 'B' }, { category: 'humour', text: 'C' }];
  const [rewind, b, c] = tips.map(loadingTipId);
  const h = page({ tips, seen: new Set([b]) });
  const texts = () => h.read().tips.map(tip => tip.text);
  assert.equal(texts().at(-1), 'B', 'the tip seen on an earlier page comes after the unseen ones');
  const opening = texts();

  h.tipShown('Alt + X rewinds.');
  assert.deepEqual(h.calls.saved.at(-1).sort(), [rewind, b].sort(), 'remembered by what the tip says, not by the keys in it');
  h.tipShown('Alt + X rewinds.');
  h.tipShown('not a tip of this page');
  assert.equal(h.calls.saved.length, 1, 'a tip already seen and a foreign text store nothing');
  h.screen.refresh();
  assert.deepEqual(texts(), opening, 'showing tips never reorders the page');

  h.tipShown('C');
  assert.deepEqual(h.calls.saved.at(-1), [c], 'every tip was seen: the next round starts, without the tip just read');
  h.tipShown('B');
  assert.deepEqual(h.calls.saved.at(-1).sort(), [b, c].sort(), 'tips shown after that belong to the new round');

  // The stored record arrives after the first publication (storage is read asynchronously).
  const late = page({ tips });
  late.setSeen(new Set([rewind, c]));
  late.screen.refresh();
  assert.equal(late.read().tips[0].text, 'B');

  // A tip whose shortcut is disabled cannot be shown, so it does not hold the round open.
  const disabled = page({ tips, seen: new Set([b]) });
  disabled.setShortcuts({ 'playback.rewind': null });
  disabled.screen.refresh();
  disabled.tipShown('C');
  assert.deepEqual(disabled.calls.saved.at(-1), [c]);
});

test('seen tips are kept in extension storage between pages', async () => {
  const first = tipsSource({ answer: new Error('offline') });
  assert.equal(first.source.seen().size, 0);
  await flush();
  assert.equal(first.calls.changes, 0, 'nothing stored: nothing to reorder');
  first.source.saveSeen(['aaaa0001', 'aaaa0002']);
  assert.deepEqual(first.storedSeen(), { seen: ['aaaa0001', 'aaaa0002'] });
  assert.equal(first.source.seen().size, 0, 'this page’s order stays the one it opened with');

  const next = tipsSource({ seen: { seen: ['aaaa0001', 7, 'aaaa0002'] }, answer: new Error('offline') });
  await flush();
  assert.deepEqual([...next.source.seen()], ['aaaa0001', 'aaaa0002']);
  assert.equal(next.calls.changes, 1, 'the page is told, so it puts the unseen tips first');
  const damaged = tipsSource({ seen: { seen: 'everything' }, answer: new Error('offline') });
  await flush();
  assert.deepEqual([damaged.source.seen().size, damaged.calls.changes], [0, 0]);
});
