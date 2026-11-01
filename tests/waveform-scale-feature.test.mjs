import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const SELECTOR = '[role="slider"][data-orientation="vertical"]';
const stubs = new Map([
  ['@nominy/babel-extension-frontend', 'export const themeRoot = () => {}; export const applyComponent = () => {};'],
  ['../services/bridge-client-service',
    'export const createMagnifierBridgeClient = () => (operation, payload) => globalThis.__waveformScaleBridge(operation, payload);'],
  ['../site/waveform-resolvers',
    `export const WAVEFORM_SCALE_SELECTOR = '${SELECTOR}'; export const getWaveformScaleLane = slider => slider.laneInfo;`],
  ['../services/l0-timing-identity', 'export const captureL0TaskGuard = () => () => true;'],
  // One shared record, as chrome.storage.local is shared by every Babel tab.
  ['../core/workflow-defaults', `
    const read = () => structuredClone(globalThis.__workflowDefaults ?? { waveformScales: {} });
    export const loadWorkflowDefaults = async () => read();
    export const updateWorkflowDefaults = async update => { const saved = await update(read()); globalThis.__workflowDefaults = structuredClone(saved); return saved; };
    export const normalizeWaveformScaleValue = value => value == null || !Number.isFinite(Number(value)) ? null : Number(value);`]
]);

const result = await build({
  entryPoints: ['src/features/waveform-scale-feature.ts'], bundle: true, format: 'esm', platform: 'browser',
  write: false, logLevel: 'silent',
  plugins: [{ name: 'waveform-scale-stubs', setup(builder) {
    builder.onResolve({ filter: /.*/ }, args => stubs.has(args.path) ? { path: args.path, namespace: 'stub' } : null);
    builder.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs.get(args.path), loader: 'js' }));
  } }]
});
const { registerWaveformScaleService } = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);

function globals(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => prior ? Object.defineProperty(globalThis, key, prior) : delete globalThis[key]);
  }
}

const settle = () => new Promise(resolve => setImmediate(resolve));

function scaleFixture(t, { stored, windowRef = { setTimeout, clearTimeout } } = {}) {
  const documentListeners = new Map();
  const pageDocument = {
    activeElement: null,
    addEventListener: (type, listener) => documentListeners.set(type, listener),
    removeEventListener: type => documentListeners.delete(type),
    querySelector: () => null,
    querySelectorAll: () => [slider],
    createElement: tag => tag === 'input' ? new FakeInput() : new FakeElement()
  };
  class FakeElement {
    style = {};
    children = [];
    parentElement = null;
    isConnected = true;
    listeners = new Map();
    attributes = new Map();
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    append(...nodes) { nodes.forEach(node => this.appendChild(node)); }
    appendChild(node) { node.parentElement = this; this.children.push(node); return node; }
    contains(node) { return this.children.some(child => child === node || child.contains(node)); }
    matches(selector) { return selector === SELECTOR && this === slider; }
    closest(selector) { return this.matches(selector) ? this : null; }
    focus() { pageDocument.activeElement = this; }
    select() {}
    // Chrome dispatches blur when the focused element is removed from the document.
    remove() {
      this.parentElement?.children.splice(this.parentElement.children.indexOf(this), 1);
      this.parentElement = null;
      const focused = pageDocument.activeElement;
      if (focused && (focused === this || this.contains(focused))) {
        pageDocument.activeElement = null;
        focused.listeners.get('blur')?.();
      }
    }
  }
  class FakeInput extends FakeElement {}
  const wrapper = new FakeElement();
  const slider = wrapper.appendChild(new FakeElement());
  slider.setAttribute('aria-valuenow', '20');
  slider.laneInfo = { lane: new FakeElement(), heading: 'Speaker 1' };
  const calls = [];
  const snapshot = { reviewActionId: 'task', tracks: [{ id: 'track-1', label: 'Speaker 1' }] };
  const helper = {
    isFeatureEnabled: () => true,
    normalizeText: text => text.trim(),
    getEditorSnapshot: () => snapshot,
    refreshEditorSnapshot: async () => snapshot
  };
  // After-hooks run in registration order: unbind while the fake globals still exist.
  t.after(() => helper.unbindWaveformScaleUnlock?.());
  globals(t, {
    window: windowRef,
    document: pageDocument,
    HTMLElement: FakeElement,
    HTMLInputElement: FakeInput,
    __workflowDefaults: stored,
    __waveformScaleBridge: async (operation, payload) => { calls.push({ operation, payload }); return { ok: true }; }
  });
  registerWaveformScaleService(helper);
  const openEditor = value => {
    documentListeners.get('dblclick')({ target: slider, preventDefault() {}, stopPropagation() {} });
    const input = wrapper.children[1].children[0];
    assert.equal(pageDocument.activeElement, input);
    input.value = value;
    return input;
  };
  const setCalls = () => calls.filter(call => call.operation === 'waveform-scale-set');
  return { helper, wrapper, openEditor, setCalls };
}

test('the scale editor commits once on Enter and Escape cancels even when removal blurs the input', async t => {
  const { helper, wrapper, openEditor, setCalls } = scaleFixture(t);
  assert.equal(helper.bindWaveformScaleUnlock(), true);
  await settle();

  openEditor('55').listeners.get('keydown')({ key: 'Escape', preventDefault() {} });
  await settle();
  assert.equal(wrapper.children.length, 1, 'Escape removes the editor');
  assert.deepEqual(setCalls(), [], 'Escape must not commit the typed scale');

  openEditor('55').listeners.get('keydown')({ key: 'Enter', preventDefault() {} });
  await settle();
  assert.equal(wrapper.children.length, 1, 'Enter removes the editor');
  assert.deepEqual(setCalls().map(call => call.payload),
    [{ trackId: 'track-1', reviewActionId: 'task', value: 55, max: 1000 }]);
});

test('scales saved by another tab are restored and never overwritten with this tab’s older copy', async t => {
  const timers = new Map();
  let timerId = 0;
  const windowRef = {
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); }
  };
  const flushTimers = async () => {
    for (const [id, callback] of [...timers]) { timers.delete(id); callback(); }
    await settle();
  };
  const { helper, openEditor, setCalls } = scaleFixture(t, {
    stored: { waveformScales: { 'Speaker 1': 2, 'Speaker 2': 3 } },
    windowRef
  });
  helper.bindWaveformScaleUnlock();
  await settle();
  await flushTimers();
  assert.equal(setCalls().at(-1).payload.value, 2);

  // Another tab saves the lane this task does not show, then this tab saves its own lane.
  globalThis.__workflowDefaults.waveformScales['Speaker 2'] = 7;
  openEditor('4').listeners.get('keydown')({ key: 'Enter', preventDefault() {} });
  await settle();
  await flushTimers();
  assert.equal(globalThis.__workflowDefaults.waveformScales['Speaker 2'], 7);

  // The next binding restores what is saved now, not the copy read when this tab first bound.
  globalThis.__workflowDefaults.waveformScales['Speaker 1'] = 9;
  helper.unbindWaveformScaleUnlock();
  helper.bindWaveformScaleUnlock();
  await settle();
  assert.equal(setCalls().at(-1).payload.value, 9);
});
