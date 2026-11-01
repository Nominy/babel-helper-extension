import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const stubs = {
  '@nominy/babel-extension-frontend': 'export const applyComponent = () => {};',
  '../services/bridge-client-service': 'export const createMagnifierBridgeClient = () => (operation, payload) => globalThis.minimapFixture.bridge(operation, payload);',
  '../site/waveform-resolvers': 'export const getZoomToolbarElement = () => globalThis.minimapFixture.toolbar;',
  './page-switch-features': 'export const createSwitchFeature = () => ({});'
};
const bundle = await build({
  entryPoints: ['src/features/minimap-feature.ts'], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent',
  plugins: [{
    name: 'minimap-stubs',
    setup(build) {
      build.onResolve({ filter: /.*/ }, args => Object.hasOwn(stubs, args.path) ? { path: args.path, namespace: 'minimap-stub' } : undefined);
      build.onLoad({ filter: /.*/, namespace: 'minimap-stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
    }
  }]
});
const { registerMinimapService } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

class FakeElement {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.style = {};
    this.attributes = new Map();
    this.children = [];
    this.parentElement = null;
    this.listeners = new Map();
    this.isConnected = true;
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  appendChild(node) { node.parentElement = this; this.children.push(node); return node; }
  insertBefore(node, before) {
    node.parentElement = this;
    const index = this.children.indexOf(before);
    this.children.splice(index < 0 ? this.children.length : index, 0, node);
    return node;
  }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  remove() { this.parentElement?.children.splice(this.parentElement.children.indexOf(this), 1); this.parentElement = null; }
  querySelector(selector) {
    const attribute = selector.match(/^\[([\w-]+)\]$/)?.[1];
    for (const child of this.children) {
      if (attribute && child.attributes.has(attribute)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
  querySelectorAll() { return []; }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  closest() { return null; }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  removeEventListener(type) { this.listeners.delete(type); }
  getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 44 }; }
  getContext() { return { clearRect() {}, fillRect() {} }; }
  setPointerCapture() {}
  releasePointerCapture() {}
}
class FakeDiv extends FakeElement {}
class FakeShadowRoot {
  constructor(parts) { this.parts = parts; }
  querySelector(selector) { return this.parts[selector.match(/part="(\w+)"/)?.[1]] ?? null; }
}

function createFixture(t) {
  const saved = new Map();
  const install = (key, value) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  t.after(() => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const frames = new Map();
  let nextFrame = 0;
  const scroll = new FakeElement();
  const host = new FakeDiv();
  host.shadowRoot = new FakeShadowRoot({ wrapper: new FakeElement(), scroll });
  const requests = [];
  const fixture = {
    toolbar: new FakeElement(),
    requests,
    bridge(operation, payload) {
      const { promise, resolve } = Promise.withResolvers();
      requests.push({ operation, payload, resolve });
      return promise;
    }
  };
  const windowFixture = {
    devicePixelRatio: 1,
    requestAnimationFrame: callback => { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: () => 0,
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; }
  };
  install('minimapFixture', fixture);
  install('window', windowFixture);
  install('location', { href: 'https://babel.test/transcription/task' });
  install('document', {
    createElement: tag => new FakeElement(tag),
    querySelector: () => null,
    querySelectorAll: selector => selector === 'div' ? [host] : []
  });
  install('HTMLElement', FakeElement);
  install('HTMLDivElement', FakeDiv);
  install('ShadowRoot', FakeShadowRoot);
  install('CustomEvent', class { constructor(type, init) { this.type = type; this.detail = init?.detail; } });
  install('ResizeObserver', class { observe() {} disconnect() {} });
  install('MutationObserver', class { observe() {} disconnect() {} });
  const helper = { state: {}, isVisible: () => true };
  registerMinimapService(helper);
  return {
    helper, requests, scroll,
    runFrames() {
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback();
    }
  };
}

const flush = async () => { for (let count = 0; count < 10; count += 1) await Promise.resolve(); };
const track = scrollLeft => ({ ok: true, duration: 100, peaks: [], regions: [], totalWidth: 1000, visibleWidth: 100, scrollLeft });

test('minimap viewport follows a scroll made while the previous viewport read was in flight', async t => {
  const f = createFixture(t);
  f.helper.bindMinimap();
  f.runFrames();
  await flush();
  f.requests.shift().resolve(track(0));
  await flush();
  assert.equal(f.helper.state.minimap.fullSyncOk, true);

  f.scroll.listeners.get('scroll')();
  f.runFrames();
  await flush();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].payload.viewportOnly, true);

  // The user keeps scrolling while that read is answered.
  f.scroll.listeners.get('scroll')();
  f.runFrames();
  await flush();
  f.requests.shift().resolve(track(100));
  await flush();
  assert.equal(f.helper.state.minimap.viewport.style.left, '10%');

  f.runFrames();
  await flush();
  assert.equal(f.requests.length, 1, 'the later scroll position is read once the earlier read settles');
  f.requests.shift().resolve(track(500));
  await flush();
  assert.equal(f.helper.state.minimap.viewport.style.left, '50%');
});
