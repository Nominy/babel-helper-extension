import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: ['src/ui/native-automation-failure.ts'], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent'
});
const source = Buffer.from(bundle.outputFiles[0].contents).toString('utf8');
// Each extension world bundles its own copy; a distinct module instance stands in for the other world.
const load = world => import(`data:text/javascript;base64,${Buffer.from(`${source}\n// ${world}`).toString('base64')}`);
const main = await load('main');
const isolated = await load('isolated');

function page(t, { documentElement = true } = {}) {
  const saved = new Map(['window', 'document'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => { for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  } });
  const attributes = new Map();
  const html = { getAttribute: name => attributes.get(name) ?? null, setAttribute: (name, value) => attributes.set(name, String(value)) };
  const doc = Object.assign(new EventTarget(), {
    documentElement: documentElement ? html : null,
    body: { appendChild() { assert.fail('A compatibility failure never renders UI'); } },
    createElement() { assert.fail('A compatibility failure never renders UI'); }
  });
  const win = new EventTarget();
  const events = [];
  win.addEventListener(main.NATIVE_AUTOMATION_FAILURE_EVENT, event => events.push({
    detail: JSON.parse(event.detail),
    // What a late reader sees at the moment the event arrives.
    recorded: main.readCompatibilityFailures(doc).length
  }));
  Object.assign(globalThis, { window: win, document: doc });
  const errors = t.mock.method(console, 'error', () => {});
  return { doc, html, attributes, events, errors };
}

test('a compatibility failure is logged, published as an event and accumulated on <html> across worlds', t => {
  const p = page(t);
  main.reportCompatibilityFailure('Merge across gaps', 'native-merge-panel-unsupported');
  isolated.reportCompatibilityFailure('Helper', 'kernel start failed', 'Helper couldn’t start.');
  main.reportCompatibilityFailure('Merge across gaps', 'native-merge-panel-unsupported');

  assert.deepEqual(p.events.map(event => event.detail), [
    { feature: 'Merge across gaps', reason: 'native-merge-panel-unsupported', title: 'Merge across gaps stopped working.' },
    { feature: 'Helper', reason: 'kernel start failed', title: 'Helper couldn’t start.' },
    { feature: 'Merge across gaps', reason: 'native-merge-panel-unsupported', title: 'Merge across gaps stopped working.' }
  ], 'every report, including repeats, reaches listeners in both worlds');
  assert.deepEqual(p.events.map(event => event.recorded), [1, 2, 2],
    'the shared record is written before the event, so read-then-listen never misses or double-counts');
  assert.deepEqual(isolated.readCompatibilityFailures(p.doc), [
    { feature: 'Merge across gaps', reason: 'native-merge-panel-unsupported', title: 'Merge across gaps stopped working.' },
    { feature: 'Helper', reason: 'kernel start failed', title: 'Helper couldn’t start.' }
  ], 'the other world reads earlier reports in order; identical repeats are stored once');
  assert.deepEqual(p.errors.mock.calls.map(call => call.arguments.slice(1)), [
    ['native-merge-panel-unsupported'], ['kernel start failed'], ['native-merge-panel-unsupported']
  ]);
});

test('reports made before <html> exists are published once the document has loaded', t => {
  const p = page(t, { documentElement: false });
  main.reportCompatibilityFailure('Native rendering hooks', 'push is not Array.prototype.push', 'The editor stopped working.');
  assert.equal(p.events.length, 0);
  assert.equal(p.errors.mock.callCount(), 1, 'the console gets the cause immediately');
  p.doc.documentElement = p.html;
  p.doc.dispatchEvent(new Event('DOMContentLoaded'));
  p.doc.dispatchEvent(new Event('DOMContentLoaded'));
  assert.deepEqual(p.events.map(event => event.detail), [
    { feature: 'Native rendering hooks', reason: 'push is not Array.prototype.push', title: 'The editor stopped working.' }
  ]);
  assert.equal(main.readCompatibilityFailures(p.doc).length, 1);
});

test('parsing accepts records without a title and rejects malformed ones', t => {
  const p = page(t);
  assert.deepEqual(main.parseNativeAutomationFailure(JSON.stringify({ feature: 'Playback', reason: 'old' })),
    { feature: 'Playback', reason: 'old', title: 'Playback stopped working.' });
  assert.equal(main.parseNativeAutomationFailure(JSON.stringify({ feature: 'Playback' })), null);
  assert.equal(main.parseNativeAutomationFailure('{not json'), null);
  assert.equal(main.parseNativeAutomationFailure({ feature: 'Playback', reason: 'object detail' }), null);
  assert.deepEqual(main.readCompatibilityFailures(p.doc), []);
  p.attributes.set(main.COMPATIBILITY_FAILURES_ATTRIBUTE, '{broken');
  assert.deepEqual(main.readCompatibilityFailures(p.doc), []);
  p.attributes.set(main.COMPATIBILITY_FAILURES_ATTRIBUTE, JSON.stringify([{ feature: 'Helper' }, { feature: 'Helper', reason: 'x' }]));
  assert.deepEqual(main.readCompatibilityFailures(p.doc), [{ feature: 'Helper', reason: 'x', title: 'Helper stopped working.' }]);
});
