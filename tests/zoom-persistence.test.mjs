import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const stubs = new Map([
  ['../services/l0-timing-identity', 'export const captureL0TaskGuard = () => () => true;'],
  // One shared record, as chrome.storage.local is shared by every Babel tab.
  ['../core/workflow-defaults', `
    const read = () => structuredClone(globalThis.__workflowDefaults);
    export const loadWorkflowDefaults = async () => read();
    export const updateWorkflowDefaults = async update => {
      const saved = await update(read());
      globalThis.__workflowDefaults = structuredClone(saved);
      return saved;
    };
    export const normalizeZoomValue = value => value == null || !Number.isFinite(Number(value)) ? null : Math.round(Number(value));`]
]);

const result = await build({
  entryPoints: ['src/features/zoom-persistence.ts'], bundle: true, format: 'esm', platform: 'browser',
  write: false, logLevel: 'silent',
  plugins: [{ name: 'zoom-persistence-stubs', setup(builder) {
    builder.onResolve({ filter: /.*/ }, args => stubs.has(args.path) ? { path: args.path, namespace: 'stub' } : null);
    builder.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs.get(args.path), loader: 'js' }));
  } }]
});
const { registerZoomPersistence } = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);

function globals(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => prior ? Object.defineProperty(globalThis, key, prior) : delete globalThis[key]);
  }
}

test('contract C-ZOOM-1: Remember zoom applies and saves against the record as stored now, including another tab’s save', async t => {
  class Slider {
    isConnected = true;
    attributes = new Map([['aria-valuemin', '10'], ['aria-valuemax', '2000'], ['aria-valuenow', '50']]);
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
      for (const observer of observers) observer.callback([{ type: 'attributes', attributeName: name }]);
    }
  }
  const observers = [];
  const timers = new Map();
  let timerId = 0;
  globals(t, {
    HTMLElement: Slider,
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe() { observers.push(this); }
      disconnect() { observers.splice(observers.indexOf(this) >>> 0, 1); }
    },
    window: {
      setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
      clearTimeout(id) { timers.delete(id); }
    },
    document: {},
    __workflowDefaults: { lastZoomValue: 100, waveformScales: {} }
  });
  const flushTimers = async () => {
    for (const [id, callback] of [...timers]) { timers.delete(id); callback(); }
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  };
  const slider = new Slider();
  const zoomSets = [];
  const helper = { waitFor: async predicate => predicate(), sleep: async () => {} };
  registerZoomPersistence(helper, { site: {
    isFeatureEnabled: () => true,
    getZoomSliderElement: () => slider,
    callSelectionBridge: async (operation, payload) => {
      if (operation === 'zoom-set') { zoomSets.push(payload.value); slider.setAttribute('aria-valuenow', payload.value); }
      return { ok: true };
    }
  } });
  t.after(() => helper.unbindZoomPersistence());

  assert.equal(await helper.applySavedZoomDefault(), true);
  await flushTimers();
  assert.deepEqual(zoomSets, [100]);

  // Another tab saves 200; this tab's user then picks 100 again.
  globalThis.__workflowDefaults = { lastZoomValue: 200, waveformScales: {} };
  slider.setAttribute('aria-valuenow', '100');
  await flushTimers();
  assert.equal(globalThis.__workflowDefaults.lastZoomValue, 100, 'the latest choice is saved');

  // Another tab saves 300 before this tab's next task applies its default.
  globalThis.__workflowDefaults = { lastZoomValue: 300, waveformScales: {} };
  assert.equal(await helper.applySavedZoomDefault(), true);
  assert.deepEqual(zoomSets, [100, 300]);
});
