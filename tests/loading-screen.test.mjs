import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function bundle(entry) {
  const built = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);
}
const { LOADING_TIPS, resolveLoadingTips, shuffleLoadingTips } = await bundle('src/core/loading-tips.ts');
const { parseLoadingScreenState, LOADING_TIP_LABELS } = await bundle('src/core/loading-screen.ts');
const { createLoadingScreenView } = await bundle('src/content/loading-screen-view.ts');

const ATTRIBUTE = 'data-babel-helper-loading';
const inOrder = LOADING_TIPS.map((_, index) => index);

test('every bundled tip names real shortcuts and has a category the loading screen can label', () => {
  const tips = resolveLoadingTips(inOrder, {});
  assert.equal(tips.length, LOADING_TIPS.length, 'a tip naming an unknown action would be dropped as disabled');
  for (const tip of tips) {
    assert.doesNotMatch(tip.text, /\{[a-z]+\.[A-Za-z0-9]+\}/, tip.text);
    assert.ok(LOADING_TIP_LABELS[tip.category], tip.category);
  }
  for (const category of Object.keys(LOADING_TIP_LABELS)) {
    assert.ok(tips.some(tip => tip.category === category), `${category} has tips`);
  }
});

test('tips show the user’s own keys, leave out disabled actions and keep one order for the page', () => {
  const rewind = LOADING_TIPS.findIndex(tip => tip.text.includes('{playback.rewind}'));
  const defaults = resolveLoadingTips([rewind], {});
  assert.match(defaults[0].text, /^Alt \+ X — назад/);
  const custom = { 'playback.rewind': [{ code: 'KeyQ', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }] };
  assert.match(resolveLoadingTips([rewind], custom)[0].text, /^Ctrl \+ Q — назад/);
  assert.deepEqual(resolveLoadingTips([rewind], { 'playback.rewind': null }), []);

  const draws = [0.9, 0.1, 0.5, 0.3];
  let draw = 0;
  const order = shuffleLoadingTips(() => draws[draw++ % draws.length]);
  assert.deepEqual([...order].sort((a, b) => a - b), inOrder, 'every tip once');
  assert.notDeepEqual(order, inOrder);
  assert.deepEqual(resolveLoadingTips(order, {}).map(tip => tip.text), resolveLoadingTips(order, {}).map(tip => tip.text));
});

test('a publication that is not this contract reads as absent', () => {
  const state = { holding: true, stage: 'Checking Helper…', percent: 40, tips: [{ category: 'fact', text: 'x' }] };
  assert.deepEqual(parseLoadingScreenState(JSON.stringify(state)), state);
  for (const broken of [null, '', '{', '[]', JSON.stringify({ ...state, holding: 'yes' }), JSON.stringify({ ...state, percent: '40' }),
    JSON.stringify({ ...state, tips: [{ category: 'toString', text: 'x' }] }), JSON.stringify({ ...state, tips: [{ category: 'fact' }] })]) {
    assert.equal(parseLoadingScreenState(broken), null, String(broken));
  }
});

function page() {
  const attributes = new Map(), events = [];
  const view = new EventTarget();
  view.addEventListener('babel-helper:loading-change', () => events.push(attributes.get(ATTRIBUTE) ?? null));
  let screenOnPage = true;
  const doc = { defaultView: view, querySelector: selector => selector === '[data-babel-helper-loading-screen]' && screenOnPage ? {} : null,
    documentElement: { setAttribute: (name, value) => attributes.set(name, value), removeAttribute: name => attributes.delete(name) } };
  const calls = { continues: 0, dialog: [] };
  let shortcuts = {};
  const dialog = { show: model => calls.dialog.push(model.phase), hide: () => calls.dialog.push('hide'), dispose: () => calls.dialog.push('dispose') };
  const screen = createLoadingScreenView({
    doc, dialog, actions: { continueTask: () => { calls.continues++; } }, getShortcuts: () => shortcuts, random: () => 0.5
  });
  return { view, calls, screen, events, read: () => parseLoadingScreenState(attributes.get(ATTRIBUTE) ?? null),
    setShortcuts(next) { shortcuts = next; }, setScreenOnPage(next) { screenOnPage = next; } };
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
  assert.equal(h.read().tips.length, LOADING_TIPS.length, 'Babel’s own loading shows tips before any task is held');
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
  const rewind = () => h.read().tips.find(tip => tip.text.includes('назад на секунду'));
  assert.match(rewind().text, /^Alt \+ X/);
  h.setShortcuts({ 'playback.rewind': null });
  h.screen.refresh();
  assert.equal(rewind(), undefined);
  h.screen.dispose();
  assert.equal(h.read(), null);
  assert.equal(h.events.at(-1), null, 'the loading screen is told');
  assert.equal(h.calls.dialog.at(-1), 'dispose');
});
