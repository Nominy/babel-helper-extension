import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { classicTestOptions } from './fixtures/classic-capture.mjs';

async function load(entry) {
  const bundle = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
  return import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
}
const { parseFaultRequest, faultPlace, faultFormUrl } = await load('src/core/fault-report.ts');
const { createRowMenuJsx } = classicTestOptions.skip ? {} : await load('src/classic/runtime.ts');

const request = { reviewActionId: 'task-1', level: 1, rowId: 12, speaker: 'Speaker 1', startSeconds: 83.4 };

test('a mark request crosses worlds as JSON; anything that names no task is dropped', () => {
  assert.deepEqual(parseFaultRequest(JSON.stringify(request)), request);
  assert.deepEqual(parseFaultRequest(JSON.stringify({ reviewActionId: 'task-1', level: 'L1', rowId: null })),
    { reviewActionId: 'task-1', level: null, rowId: null, speaker: '', startSeconds: null });
  for (const detail of [null, request, '{', '[]', JSON.stringify({ level: 1 }), JSON.stringify({ reviewActionId: '' })]) {
    assert.equal(parseFaultRequest(detail), null, String(detail));
  }
});

test('the place of a fault is the row’s ID, speaker and start, whichever are known', () => {
  assert.equal(faultPlace(request), 'ID 12, Speaker 1, 01:23');
  assert.equal(faultPlace({ rowId: null, speaker: '', startSeconds: null }), '');
  assert.equal(faultPlace({ rowId: 3, speaker: '', startSeconds: 0 }), 'ID 3, 00:00');
});

test('the link opens "Брак в задании" with the level, the cause with its place, the task and the confirmation filled in', () => {
  const url = new URL(faultFormUrl({ ...request, reason: 'утечка канала', markedAt: 1 }));
  assert.equal(url.origin + url.pathname, 'https://docs.google.com/forms/d/e/1FAIpQLSeIfvj3-lRI2frEcrZkOboudVeks24Xppa96bu1yULnLeOb5g/viewform');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    usp: 'pp_url', 'entry.273116006': 'L1', 'entry.289213621': 'утечка канала (ID 12, Speaker 1, 01:23)',
    'entry.1943736684': 'task-1', 'entry.1634785409': 'Да.'
  });
  const unknown = new URL(faultFormUrl({ reviewActionId: 'task-2', level: null, rowId: null, speaker: '', startSeconds: null, reason: 'обрыв записи', markedAt: 1 }));
  assert.equal(unknown.searchParams.has('entry.273116006'), false, 'an unknown level is left for the worker to choose');
  assert.equal(unknown.searchParams.get('entry.289213621'), 'обрыв записи');
});

// Elements as React builds them.
const element = (type, props, key = null) => ({ element: true, type, props, key });
const React = {
  isValidElement: value => value?.element === true,
  cloneElement: (source, _props, ...children) => ({ ...source, props: { ...source.props, children } })
};
const jsx = { jsx: element, jsxs: element, Fragment: 'fragment' };
const Item = () => null;
const menuProps = { annotationId: 'row-7', onDelete() {}, onMergeAbove() {}, onMergeBelow() {}, canMergeAbove: true, canMergeBelow: false };

test('the row menu gets Helper’s item last, with the row it belongs to; other components and menus of another shape are untouched', classicTestOptions, () => {
  const asked = [];
  const clicked = [];
  const facade = createRowMenuJsx(React, jsx, annotationId => { asked.push(annotationId); return { label: 'Брак в задании…', onClick: () => clicked.push(annotationId) }; }, () => Item);
  const trigger = element('trigger', {}), remove = element('item', { children: 'Delete' });
  const nativeMenu = props => element('menu', { children: [trigger, element('content', { children: [props.onInsertAbove && element('item', {}), remove] })] });

  const wrapped = facade.jsx(nativeMenu, menuProps, 'k');
  assert.notEqual(wrapped.type, nativeMenu);
  assert.equal(wrapped.props, menuProps, 'the menu keeps the props object it was given');
  assert.equal(facade.jsx(nativeMenu, menuProps).type, wrapped.type, 'one component per menu component, or every render would remount it');
  const rendered = wrapped.type(menuProps);
  const [first, content] = rendered.props.children;
  assert.equal(first, trigger);
  assert.deepEqual(content.props.children.slice(0, 2), [undefined, remove]);
  const added = content.props.children[2];
  assert.deepEqual([added.type, added.props.children, added.key], [Item, 'Брак в задании…', 'babel-helper-row-menu-item']);
  added.props.onClick();
  assert.deepEqual([asked, clicked], [['row-7'], ['row-7']]);

  const other = () => element('div', {});
  assert.equal(facade.jsx(other, { annotationId: 'row-7' }).type, other, 'only a component with the menu’s props is the menu');
  assert.equal(facade.jsxs('div', { children: [] }).type, 'div');
  const odd = element('menu', { children: [trigger] });
  assert.equal(facade.jsx(() => odd, menuProps).type(menuProps), odd);
});

test('a row menu without an item (the feature is off) renders exactly as captured', classicTestOptions, () => {
  const facade = createRowMenuJsx(React, jsx, () => null, () => Item);
  const captured = element('menu', { children: [element('trigger', {}), element('content', { children: [element('item', {})] })] });
  assert.equal(facade.jsx(() => captured, menuProps).type(menuProps), captured);
});
