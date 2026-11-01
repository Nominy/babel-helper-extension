import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function loadModule(entryPoint) {
  const result = await build({
    entryPoints: [entryPoint],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    logLevel: 'silent'
  });
  const source = Buffer.from(result.outputFiles[0].contents).toString('base64');
  return import(`data:text/javascript;base64,${source}`);
}

class FakeHTMLElement {}

function installPage(t) {
  const appended = [];
  const root = new FakeHTMLElement();
  root.appendChild = (script) => {
    appended.push(script);
  };
  root.setAttribute = () => {};
  root.removeAttribute = () => {};
  let urlFailures = 0;
  const runtime = {
    getURL(path) {
      if (urlFailures > 0) {
        urlFailures -= 1;
        throw new Error('extension context invalidated');
      }
      return `chrome-extension://helper/${path}`;
    }
  };
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    chrome: globalThis.chrome,
    HTMLElement: globalThis.HTMLElement
  };
  globalThis.window = globalThis;
  globalThis.HTMLElement = FakeHTMLElement;
  globalThis.chrome = { runtime };
  globalThis.document = {
    documentElement: root,
    querySelector: () => null,
    createElement: () => ({
      attributes: {},
      setAttribute(name, value) { this.attributes[name] = value; },
      remove() { this.removed = true; }
    })
  };
  t.after(() => Object.assign(globalThis, saved));
  return { appended, failNextUrls: (count) => { urlFailures = count; } };
}

test('a synchronous bridge injection failure is retried by the next load', async (t) => {
  const page = installPage(t);
  const { createBridgeScriptLoader } = await loadModule('src/services/bridge-script-loader.ts');
  const loader = createBridgeScriptLoader('dist/content/x-bridge.js', () => false, 'data-x-bridge');

  page.failNextUrls(1);
  assert.equal(await loader.load(), false);
  assert.equal(page.appended.length, 0);

  const second = loader.load();
  assert.equal(page.appended.length, 1);
  assert.equal(page.appended[0].src, 'chrome-extension://helper/dist/content/x-bridge.js');
  assert.equal(page.appended[0].attributes['data-x-bridge'], 'true');
  assert.equal(loader.load(), second, 'an in-flight load is shared');
  page.appended[0].onload();
  assert.equal(await second, true);
  assert.equal(page.appended[0].removed, true);

  assert.equal(await loader.load(), true);
  assert.equal(page.appended.length, 1, 'a loaded bridge is not injected again');
  loader.reset();
  void loader.load();
  assert.equal(page.appended.length, 2, 'reset forgets the loaded bridge');
});

test('a failed bridge script load is retried by the next load', async (t) => {
  const page = installPage(t);
  const { createBridgeScriptLoader } = await loadModule('src/services/bridge-script-loader.ts');
  const loader = createBridgeScriptLoader('dist/content/x-bridge.js', () => false);

  const first = loader.load();
  page.appended[0].onerror();
  assert.equal(await first, false);
  await Promise.resolve();
  void loader.load();
  assert.equal(page.appended.length, 2);
});

test('the linter bridge retries injection after a synchronous getURL failure', async (t) => {
  const page = installPage(t);
  const { preloadCustomLinterBridge } = await loadModule('src/features/custom-linter/feature.ts');

  page.failNextUrls(1);
  assert.equal(await preloadCustomLinterBridge(), false);
  await Promise.resolve();

  const retry = preloadCustomLinterBridge();
  assert.equal(page.appended.length, 1, 'the second call injects a fresh script');
  page.appended[0].onload();
  assert.equal(await retry, true);
});

test('a replaced magnifier bridge client generation never shares a request id with the next one', async (t) => {
  const page = new EventTarget();
  Object.assign(page, { __babelHelperMagnifierBridge: true, setTimeout, clearTimeout });
  const saved = globalThis.window;
  globalThis.window = page;
  t.after(() => { globalThis.window = saved; });
  const { createMagnifierBridgeClient } = await loadModule('src/services/bridge-client-service.ts');
  const requests = [];
  page.addEventListener('babel-helper-magnifier-request', event => requests.push(event.detail));
  const respond = (request, result) => page.dispatchEvent(
    new CustomEvent('babel-helper-magnifier-response', { detail: { id: request.id, result } }));

  const retired = createMagnifierBridgeClient('minimap-request-')('snapshot');
  await new Promise(resolve => setTimeout(resolve, 0));
  const current = createMagnifierBridgeClient('minimap-request-')('state');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(requests.length, 2);
  // MAIN answers the retired generation's request late, after the next one was sent.
  respond(requests[0], { operation: 'snapshot' });
  respond(requests[1], { operation: 'state' });
  assert.deepEqual(await retired, { operation: 'snapshot' });
  assert.deepEqual(await current, { operation: 'state' });
});
