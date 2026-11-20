import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({
  stdin: { contents: "export { onShortcut } from './src/core/shortcut-hooks'; export { createEditorHooks } from './src/core/editor-hooks';", resolveDir: '.', loader: 'ts' },
  bundle: true, write: false, format: 'esm', logLevel: 'silent'
});
const { onShortcut, createEditorHooks } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

function press(code, extra = {}) {
  return {
    code, key: code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
    prevented: false, stopped: '',
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = 'propagation'; },
    stopImmediatePropagation() { this.stopped = 'immediate'; },
    ...extra
  };
}
function setup({ typing = false, contexts = ['session', 'task', 'page'], disabled = [], shortcuts } = {}) {
  const hooks = createEditorHooks();
  const state = { typing, contexts };
  const input = {
    isFeatureEnabled: feature => !disabled.includes(feature),
    isTypingInTextControl: () => state.typing,
    situation: () => ({ contexts: state.contexts, typing: state.typing })
  };
  return { hooks, input, state, helper: { config: { shortcuts } } };
}

test('a shortcut runs where its action applies and takes the key only when it did the action', () => {
  const h = setup();
  const ran = [];
  let accept = true;
  onShortcut(h.helper, h.hooks, h.input, ['row.mergePrevious', 'row.mergeNext'], (_event, id) => { ran.push(id); return accept; });

  const up = press('ArrowUp', { altKey: true, shiftKey: true });
  assert.equal(h.hooks.dispatch('keydown', up), true);
  assert.deepEqual([ran, up.prevented, up.stopped], [['row.mergePrevious'], true, 'propagation']);

  accept = false;
  const down = press('ArrowDown', { altKey: true, shiftKey: true });
  assert.equal(h.hooks.dispatch('keydown', down), false, 'the action declined');
  assert.deepEqual([ran.at(-1), down.prevented, down.stopped], ['row.mergeNext', false, ''], 'so the key is still Babel’s');

  const other = press('KeyK');
  assert.equal(h.hooks.dispatch('keydown', other), false);
  assert.equal(ran.length, 2, 'another key runs nothing');
  assert.throws(() => onShortcut(h.helper, h.hooks, h.input, 'row.explode', () => true), /Unknown shortcut action/);
});

test('the text owns the keys that type a character; a text shortcut needs the caret in text', () => {
  const h = setup();
  const ran = [], refused = [];
  onShortcut(h.helper, h.hooks, h.input, 'row.delete', () => ran.push('delete'), { refused: (_event, id) => refused.push(id) });
  onShortcut(h.helper, h.hooks, h.input, 'text.next', () => ran.push('move'));
  onShortcut(h.helper, h.hooks, h.input, 'playback.rewind', () => ran.push('rewind'));
  const keys = () => [press('KeyD'), press('BracketRight', { altKey: true }), press('KeyX', { altKey: true })];

  for (const event of keys()) h.hooks.dispatch('keydown', event);
  assert.deepEqual(ran, ['delete', 'rewind'], 'the caret is not in text: no text to move');
  assert.deepEqual(refused, []);

  ran.length = 0;
  h.state.typing = true;
  const typed = keys();
  for (const event of typed) h.hooks.dispatch('keydown', event);
  assert.deepEqual(ran, ['move', 'rewind']);
  assert.deepEqual(refused, ['row.delete'], 'the feature hears its key went to the text');
  assert.equal(typed[0].prevented, false, 'D is typed');
});

test('which keys the text owns follows the user’s bindings, not the action', () => {
  const bare = code => [{ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }];
  const withAlt = code => [{ ...bare(code)[0], altKey: true }];
  const h = setup({ typing: true, shortcuts: { 'playback.rewind': bare('KeyJ'), 'row.delete': withAlt('KeyD'), 'playback.faster': withAlt('Digit1') } });
  const ran = [], refused = [];
  for (const id of ['playback.rewind', 'row.delete', 'playback.faster']) {
    onShortcut(h.helper, h.hooks, h.input, id, () => ran.push(id), { refused: (_event, refusedId) => refused.push(refusedId) });
  }
  h.hooks.dispatch('keydown', press('KeyJ'));
  assert.deepEqual([ran, refused], [[], ['playback.rewind']], 'rewind moved to a bare J: in text J is a letter');
  h.hooks.dispatch('keydown', press('KeyD', { altKey: true }));
  assert.deepEqual(ran, ['row.delete'], 'delete moved to Alt+D: it takes no character, so it acts in text too');
  h.hooks.dispatch('keydown', press('Digit1', { altKey: true }));
  assert.deepEqual([ran, refused.at(-1)], [['row.delete'], 'playback.faster'], 'the speed keys stay out of text whatever they are bound to');

  h.state.typing = false;
  h.hooks.dispatch('keydown', press('KeyJ'));
  h.hooks.dispatch('keydown', press('Digit1', { altKey: true }));
  assert.deepEqual(ran, ['row.delete', 'playback.rewind', 'playback.faster']);
});

test('settings, the user’s own keys and composition are checked before the action', () => {
  const custom = { 'playback.rewind': [{ code: 'KeyJ', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }] };
  const h = setup({ disabled: ['rowActions'], shortcuts: custom });
  const ran = [];
  onShortcut(h.helper, h.hooks, h.input, 'playback.rewind', () => ran.push('rewind'), { features: ['focusToggle', 'rowActions'] });
  h.hooks.dispatch('keydown', press('KeyJ', { ctrlKey: true }));
  assert.deepEqual(ran, [], 'one of its settings is off');

  const on = setup({ shortcuts: custom, typing: true });
  onShortcut(on.helper, on.hooks, on.input, 'playback.rewind', () => ran.push('rewind'), { features: ['rowActions'] });
  onShortcut(on.helper, on.hooks, on.input, 'lookup.selection', () => ran.push('lookup'), { skipComposing: true });
  on.hooks.dispatch('keydown', press('KeyX', { altKey: true }));
  assert.deepEqual(ran, [], 'the default key is no longer its key');
  on.hooks.dispatch('keydown', press('KeyJ', { ctrlKey: true }));
  on.hooks.dispatch('keydown', press('KeyQ', { altKey: true, isComposing: true }));
  on.hooks.dispatch('keydown', press('KeyQ', { altKey: true, keyCode: 229 }));
  assert.deepEqual(ran, ['rewind']);
  on.hooks.dispatch('keydown', press('KeyQ', { altKey: true }));
  assert.deepEqual(ran, ['rewind', 'lookup']);
});

test('the capture pass sees every key press of the page, so there the context is checked', () => {
  const h = setup({ contexts: ['task', 'page'] });
  const ran = [];
  onShortcut(h.helper, h.hooks, h.input, 'tiling.rotate', () => ran.push('rotate'), { capture: true });
  onShortcut(h.helper, h.hooks, h.input, 'ghost.lane', () => ran.push('lane'), { capture: true });

  const rotate = press('KeyI', { ctrlKey: true });
  assert.equal(h.hooks.dispatch('capture', rotate), false, 'a read-only task is not an editing session');
  assert.equal(rotate.prevented, false);
  const tab = press('Tab');
  assert.equal(h.hooks.dispatch('capture', tab), true, 'the ghost cursor’s lane is switched on a read-only task too');
  assert.deepEqual([ran, tab.prevented, tab.stopped], [['lane'], true, 'immediate'], 'ahead of Babel’s own handlers on the window');
  assert.equal(h.hooks.dispatch('keydown', press('Tab')), false, 'a capture shortcut is not run again in the keydown pass');

  h.state.contexts = ['session', 'task', 'page'];
  h.hooks.dispatch('capture', press('KeyI', { ctrlKey: true }));
  assert.deepEqual(ran, ['lane', 'rotate']);
  h.state.contexts = ['lookup'];
  h.hooks.dispatch('capture', press('Tab'));
  assert.deepEqual(ran, ['lane', 'rotate'], 'the lookup panel’s Tab is the panel’s');
});
