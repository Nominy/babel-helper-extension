import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { classicTestOptions } from './fixtures/classic-capture.mjs';

const bundled = classicTestOptions.skip ? null : await build({ stdin: { contents: `
  export { findNativeReactDom } from './src/content/classic-editor';
`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { findNativeReactDom } = bundled ? await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].contents).toString('base64')}`) : {};

const reactDom = { createPortal() {}, flushSync() {} };
const reactDomClient = { createRoot() {}, hydrateRoot() {} };

test('ReactDOM is found in webpack’s module map whatever its module ID', classicTestOptions, () => {
  const exports = { 5: reactDomClient, 812: reactDom, 9: { createPortal() {} } };
  const required = [];
  const require = id => { required.push(id); return exports[id]; };
  require.m = {
    5: function(e) { if (typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ !== 'undefined') __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE(e); },
    9: function() { return 'createPortal'; },
    812: function(e) { if (typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ !== 'undefined') __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE(e); }
  };
  assert.equal(findNativeReactDom(require), reactDom);
  assert.deepEqual(required, [5, 812], 'only react-dom entry factories are required');
});

test('a loader without a module map tries the captured IDs and never probes other members', classicTestOptions, () => {
  const require = new Proxy(id => { if (id !== 40364) throw new Error(`unavailable ${id}`); return reactDom; }, {
    get(target, property) { throw new Error(`Unsupported helper ${String(property)}`); }
  });
  assert.equal(findNativeReactDom(require), reactDom);
  assert.equal(findNativeReactDom(() => { throw new Error('unavailable'); }), null);
});
