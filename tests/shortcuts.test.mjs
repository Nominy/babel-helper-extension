import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/core/shortcuts.ts'], bundle: true, write: false, format: 'esm', logLevel: 'silent' });
const { matchesShortcut, normalizeShortcutSettings, SHORTCUT_ACTIONS, keyContexts, shortcutApplies, shortcutClash, formatShortcut, leftToText } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const key = (code, modifiers = {}) => ({ code, key: code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...modifiers });

test('legacy modifier exceptions and right Shift retain their distinct behavior', () => {
  assert.equal(matchesShortcut({}, 'focus.toggle', key('Escape', { ctrlKey: true, altKey: true })), true);
  assert.equal(matchesShortcut({}, 'speaker.reset', key('Backquote', { altKey: true, shiftKey: true })), true);
  assert.equal(matchesShortcut({}, 'number.convert', key('KeyA', { altKey: true, ctrlKey: true })), true);
  assert.equal(matchesShortcut({}, 'number.convert', key('KeyA', { altKey: true, shiftKey: true })), false);
  assert.equal(matchesShortcut({}, 'row.previous', key('ArrowLeft', { shiftKey: true }), false), false);
  assert.equal(matchesShortcut({}, 'row.previous', key('ArrowLeft', { shiftKey: true }), true), true);
});

test('contract C-KEYS-1: persisted overrides replace defaults, disable actions, and reset without losing legacy behavior', () => {
  const settings = normalizeShortcutSettings(JSON.parse(JSON.stringify({
    'speaker.reset': [key('KeyZ', { ctrlKey: true })],
    'playback.faster': null,
    'playback.slower': [{ code: 'invalid' }]
  })));
  assert.equal(matchesShortcut(settings, 'speaker.reset', key('Backquote', { altKey: true })), false);
  assert.equal(matchesShortcut(settings, 'speaker.reset', key('KeyZ', { ctrlKey: true })), true);
  assert.equal(matchesShortcut(settings, 'speaker.reset', key('KeyZ', { ctrlKey: true, shiftKey: true })), false);
  assert.equal(matchesShortcut(settings, 'playback.faster', key('Digit1', { shiftKey: true })), false);
  assert.equal(matchesShortcut(settings, 'playback.slower', key('Digit2', { shiftKey: true })), true);
  delete settings['speaker.reset'];
  assert.equal(matchesShortcut(settings, 'speaker.reset', key('Backquote', { altKey: true, shiftKey: true })), true);
});

test('saved remaps of renamed speaker and pane actions carry over unless the new action has its own record', () => {
  const settings = normalizeShortcutSettings(JSON.parse(JSON.stringify({
    'speaker.first': [key('KeyQ', { altKey: true })],
    'speaker.second': null,
    'split.swapPanes': [key('KeyK', { ctrlKey: true })],
    'speaker.1': [key('KeyW', { altKey: true })]
  })));
  assert.equal(matchesShortcut(settings, 'speaker.1', key('KeyW', { altKey: true })), true);
  assert.equal(matchesShortcut(settings, 'speaker.1', key('KeyQ', { altKey: true })), false);
  assert.equal(matchesShortcut(settings, 'speaker.2', key('Digit2', { altKey: true })), false);
  assert.equal(matchesShortcut(settings, 'tiling.rotate', key('KeyK', { ctrlKey: true })), true);
  assert.equal(matchesShortcut(settings, 'speaker.9', key('Digit9', { altKey: true })), true);
  assert.deepEqual(Object.keys(settings).sort(), ['speaker.1', 'speaker.2', 'tiling.rotate']);
});

test('a shortcut acts only in its context: the lookup panel alone, a timeline selection inside a task, nothing in a dialog', () => {
  const page = { surface: null, task: true, session: true, preview: true };
  assert.deepEqual(keyContexts(page), ['preview', 'session', 'task', 'page']);
  assert.deepEqual(keyContexts({ ...page, preview: false }), ['session', 'task', 'page']);
  assert.deepEqual(keyContexts({ ...page, session: false }), ['task', 'page'], 'a read-only task has no timeline selection to act on');
  assert.deepEqual(keyContexts({ ...page, task: false }), ['page']);
  assert.deepEqual(keyContexts({ ...page, surface: 'lookup' }), ['lookup']);
  assert.deepEqual(keyContexts({ ...page, surface: 'foreign' }), []);

  const inTask = typing => ({ contexts: ['session', 'task', 'page'], typing });
  const readOnly = { contexts: ['task', 'page'], typing: false };
  const plain = code => key(code), alt = code => key(code, { altKey: true });
  const applies = (id, situation, press = alt('KeyX')) => shortcutApplies(id, situation, press);
  assert.deepEqual([applies('row.delete', inTask(false), plain('KeyD')), applies('row.delete', inTask(true), plain('KeyD'))], [true, false],
    'the text owns the keys that type a character');
  assert.equal(applies('row.delete', inTask(true), alt('KeyD')), true, 'bound to Alt+D it takes nothing from the text');
  assert.equal(applies('playback.rewind', inTask(true), plain('KeyJ')), false, 'and any shortcut bound to a bare letter leaves it to the text');
  assert.deepEqual([applies('playback.rewind', inTask(false)), applies('playback.rewind', inTask(true))], [true, true]);
  assert.equal(applies('focus.toggle', inTask(true), key('Escape')), true, 'Escape types nothing');
  assert.deepEqual([applies('number.convert', inTask(false)), applies('number.convert', inTask(true))], [false, true],
    'a text shortcut needs the caret in text');
  assert.equal(applies('number.convert', { contexts: ['page'], typing: true }), false, 'on a task page');
  assert.deepEqual([applies('row.next', readOnly), applies('ghost.lane', readOnly), applies('row.delete', readOnly)], [true, true, false],
    'moving between segments works on a page Babel shows read-only; editing it does not');
  assert.equal(applies('preview.cancel', inTask(false)), false, 'no timeline selection');
  const selection = typing => ({ contexts: ['preview', 'session', 'task', 'page'], typing });
  assert.equal(applies('preview.cancel', selection(true), key('Escape')), true);
  assert.deepEqual([applies('preview.commit', selection(false), key('KeyS', { shiftKey: true })),
    applies('preview.commit', selection(true), key('KeyS', { shiftKey: true }))], [true, false], 'S is a letter while typing');
  assert.equal(applies('appearance.toggle', { contexts: ['page'], typing: false }), true);
  for (const { id } of SHORTCUT_ACTIONS) {
    assert.equal(applies(id, { contexts: ['lookup'], typing: false }), id.startsWith('lookup.') && id !== 'lookup.selection', id);
    assert.equal(applies(id, { contexts: [], typing: true }), false, `${id} in a dialog`);
  }
});

test('two shortcuts on one key clash only where one press can mean both', () => {
  for (const a of SHORTCUT_ACTIONS) for (const b of SHORTCUT_ACTIONS) {
    assert.notEqual(shortcutClash({}, a.id, b.id), 'conflict', `defaults: ${a.id} and ${b.id}`);
  }
  assert.equal(shortcutClash({}, 'preview.cancel', 'focus.toggle'), 'overrides', 'Escape cancels the timeline selection first');
  assert.equal(shortcutClash({}, 'focus.toggle', 'preview.cancel'), 'overridden');
  assert.equal(shortcutClash({}, 'lookup.cancel', 'focus.toggle'), null, 'the lookup panel’s Escape is nobody else’s');
  assert.equal(shortcutClash({}, 'lookup.next', 'ghost.lane'), null);
  assert.equal(shortcutClash({}, 'row.delete', 'row.delete'), null);

  const plainD = [key('KeyD')], altD = [key('KeyD', { altKey: true })];
  assert.equal(shortcutClash({ 'playback.rewind': plainD }, 'playback.rewind', 'row.delete'), 'conflict');
  assert.equal(shortcutClash({ 'number.convert': plainD }, 'number.convert', 'row.delete'), null,
    'in text D is the text shortcut’s, outside text it is Delete’s: they never meet');
  assert.equal(shortcutClash({ 'number.convert': altD, 'row.delete': altD }, 'number.convert', 'row.delete'), 'conflict',
    'Alt+D types nothing, so with the caret in text one press means both');
  assert.equal(shortcutClash({ 'text.next': altD, 'number.convert': altD }, 'text.next', 'number.convert'), 'conflict');
  assert.equal(shortcutClash({ 'preview.loop': plainD }, 'preview.loop', 'row.delete'), 'overrides');
  assert.equal(shortcutClash({ 'appearance.toggle': plainD }, 'appearance.toggle', 'row.delete'), 'conflict', 'nothing decides between the page and a task');
  assert.equal(shortcutClash({ 'row.delete': null }, 'playback.rewind', 'row.delete'), null, 'a disabled shortcut meets nothing');
  assert.equal(formatShortcut({}, 'lookup.next'), 'Tab / ArrowDown');
});

test('speed has a key for typing: Shift with a digit is the text’s, Alt with comma or period is not', () => {
  assert.equal(formatShortcut({}, 'playback.slower'), 'Shift + 2 / Alt + ,');
  assert.equal(formatShortcut({}, 'playback.faster'), 'Shift + 1 / Alt + .');
  assert.equal(matchesShortcut({}, 'playback.slower', key('Comma', { altKey: true })), true);
  assert.equal(matchesShortcut({}, 'playback.faster', key('Period', { altKey: true })), true);
  const typing = { contexts: ['session', 'task', 'page'], typing: true };
  assert.equal(shortcutApplies('playback.slower', typing, key('Digit2', { shiftKey: true })), false);
  assert.equal(shortcutApplies('playback.slower', typing, key('Comma', { altKey: true })), true);

  assert.deepEqual(SHORTCUT_ACTIONS.filter(action => leftToText({}, action.id)).map(action => action.id),
    ['row.delete', 'preview.commitLeft', 'preview.commit', 'preview.loop'], 'with the defaults, only these never act in text');
  const shiftOnly = [key('Digit2', { shiftKey: true })];
  assert.equal(leftToText({ 'playback.slower': shiftOnly }, 'playback.slower'), true, 'a user who kept only Shift+2');
  assert.equal(leftToText({ 'playback.slower': null }, 'playback.slower'), false, 'a disabled shortcut is not the text’s, it is nobody’s');
  assert.equal(leftToText({}, 'number.convert'), false, 'a text shortcut acts in text by definition');
});
