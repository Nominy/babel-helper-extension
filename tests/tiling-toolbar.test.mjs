import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/content/tiling-toolbar.ts'], bundle: true,
  format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { createTilingToolbar, createToolbarPlacement, hidesToolbar, isDiffRow } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

// Elements as React builds them: type, props with children, key.
const element = (type, props, key = null) => ({ element: true, type, props, key });
const React = {
  Fragment: 'fragment',
  isValidElement: value => value?.element === true,
  cloneElement: (source, _props, ...children) => ({ ...source, props: { ...source.props, children } }),
  useMemo: factory => factory(),
  useLayoutEffect() {}
};
const jsx = { jsx: element, jsxs: element };

class Node {
  constructor(name) { this.name = name; this.parentNode = null; this.hidden = false; }
  appendChild(child) { child.parentNode = this; }
}

test('the toolbar sits in the Diff View row while Babel renders one, and in the panel otherwise, without leaving its node', () => {
  const placement = createToolbarPlacement(), host = new Node('host'), home = new Node('home'), slot = new Node('slot');
  placement.setHome(home);
  placement.setHost(host);
  assert.equal(host.parentNode, home);
  placement.setSlot(slot);
  assert.equal(host.parentNode, slot);
  placement.setHidden(true);
  assert.equal(host.hidden, true);
  placement.setSlot(null);
  assert.equal(host.parentNode, home, 'the row went away: the toolbar is back above the transcript');
  assert.equal(host.hidden, false, 'a toolbar in the panel is never hidden');
});

test('Diff View hides the toolbar; practice and assessment keep it, because their next step is a toolbar button', () => {
  assert.equal(hidesToolbar({ isDiffMode: true, assessmentPhase: null }), true);
  assert.equal(hidesToolbar({ isDiffMode: true, assessmentPhase: undefined }), true);
  assert.equal(hidesToolbar({ isDiffMode: false, assessmentPhase: null }), false);
  assert.equal(hidesToolbar({ isDiffMode: true, assessmentPhase: 'practice' }), false);
  assert.equal(hidesToolbar({ isDiffMode: true, assessmentPhase: 'assessment' }), false);
});

test('only Babel’s Diff View row is recognised: the annotation diff row carries no assessment phase', () => {
  const row = { isDiffMode: false, onToggleDiffMode() {}, availableReviewActions: [], assessmentPhase: undefined };
  assert.equal(isDiffRow(row), true);
  const { assessmentPhase, ...annotationRow } = row;
  assert.equal(isDiffRow({ ...annotationRow, metrics: {} }), false);
  assert.equal(isDiffRow({ ...row, onToggleDiffMode: undefined }), false);
});

test('the toolbar is taken from the head of Babel’s panel column; a panel of another shape is left as Babel rendered it', () => {
  const toolbar = createTilingToolbar(React, jsx, (children, node) => ({ portal: children, node }));
  const bar = element('div', { children: 'toolbar' }), transcript = element('div', { children: 'transcript' });
  const aside = element('button', {}), dialog = element(() => null, {});
  // Live Babel: card > [column > [toolbar, transcript, null, dialog], side button, false].
  const panel = element('card', { children: [element('div', { children: [bar, transcript, null, dialog] }), aside, false] });
  const moved = toolbar.relocate(panel);
  const [column, ...kept] = moved.props.children;
  assert.deepEqual(kept, [aside, false]);
  assert.equal(column.props.children[0].props.children, bar, 'Babel’s own toolbar element is what gets shown');
  assert.equal(column.props.children[0].key, 'babel-tiling-toolbar');
  assert.deepEqual(column.props.children.slice(1), [transcript, null, dialog]);
  for (const other of [
    null,
    element('card', { children: element('div', {}) }),
    element('card', { children: [element('div', { children: [bar] }), aside] }),
    element('card', { children: [element('section', { children: [bar, transcript] }), aside] }),
    element('card', { children: [element('div', { children: [null, transcript] })] })
  ]) assert.equal(toolbar.relocate(other), other);
});

test('the Diff View row gets a slot as its last child; a row of another shape is left as Babel rendered it', () => {
  const toolbar = createTilingToolbar(React, jsx, () => null);
  const group = element('div', {});
  const row = toolbar.topRowFor(() => element('div', { children: [false, group, false] }))({ isDiffMode: false });
  assert.deepEqual(row.props.children.slice(0, 3), [false, group, false]);
  assert.equal(row.props.children[3].props['data-babel-tiling-toolbar-slot'], '');
  const unknown = element('section', { children: [group] });
  assert.equal(toolbar.topRowFor(() => unknown)({}), unknown);
});

test('the row is rendered with Babel’s own props, by one component per Babel component: the Diff View bridge finds the row by those props', () => {
  const toolbar = createTilingToolbar(React, jsx, () => null);
  const received = [];
  const native = props => { received.push(props); return element('div', { children: [] }); };
  const props = { isDiffMode: true, onToggleDiffMode() {}, availableReviewActions: [], diffResult: {} };
  const row = toolbar.topRowFor(native);
  row(props);
  assert.equal(received[0], props, 'Babel’s component gets the props object Babel passed');
  assert.equal(toolbar.topRowFor(native), row, 'a new component each render would remount the row');
});
