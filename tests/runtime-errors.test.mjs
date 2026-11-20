import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';

const options = entry => ({ entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'silent' });
const {
  MAX_RUNTIME_ERRORS_PER_PAGE, RUNTIME_ERROR_EVENT, RUNTIME_ERRORS_ATTRIBUTE, captureRuntimeErrors, errorEventCode,
  extensionOrigin, publishRuntimeError, rejectionCode
} = await importBundle(options('src/core/runtime-errors.ts'));
const { installRuntimeErrorReports } = await importBundle(options('src/content/runtime-error-reports.ts'));
const { buildDiagnosticsReport } = await importBundle(options('src/core/helper-diagnostics.ts'));

const ORIGIN = 'chrome-extension://dldjgploldmldipplklepcpjdjhehald/';
const ENTRY = `${ORIGIN}dist/content/entry.js`;
const SECRET = 'Иван Петров сказал двадцать пять';

function fakeDocument() {
  const attributes = new Map();
  return { documentElement: { getAttribute: name => attributes.get(name) ?? null, setAttribute: (name, value) => attributes.set(name, value) } };
}
const uncaught = (target, fields) => target.dispatchEvent(Object.assign(new Event('error'), fields));
const rejected = (target, reason) => target.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));
function thrown(name, message, frames) {
  const error = new Error(message);
  error.name = name;
  error.stack = `${name}: ${message}\n${frames.map(frame => `    at ${frame}`).join('\n')}`;
  return error;
}
const flush = () => new Promise(resolve => setImmediate(resolve));

function reports({ enabled = true, doc = fakeDocument() } = {}) {
  const target = new EventTarget();
  const sent = [];
  const release = installRuntimeErrorReports({
    target, doc, origin: ORIGIN, enabled: async () => enabled, goldVersion: () => '0.4.11', send: request => sent.push(request)
  });
  return { target, doc, sent, release };
}

test('contract C-DIAG-2: an error in Helper’s own script is reported as its class and place, never its message', async () => {
  const h = reports();
  uncaught(h.target, { filename: ENTRY, lineno: 120, colno: 9, message: `Uncaught TypeError: ${SECRET}`, error: thrown('TypeError', SECRET, [`run (${ENTRY}:120:9)`]) });
  rejected(h.target, thrown('RangeError', SECRET, [`async lookup (${ORIGIN}dist/content/lazy-session.js:4410:17)`, 'https://dashboard.babel.audio/app.js:1:1']));
  await flush();
  assert.deepEqual(h.sent, [
    { goldVersion: '0.4.11', checks: [{ id: 'helper-error', status: 'failed', reason: 'typeerror-entry-l120-c9' }] },
    { goldVersion: '0.4.11', checks: [{ id: 'helper-error', status: 'failed', reason: 'rangeerror-lazy-session-l4410-c17' }] }
  ]);
  assert.ok(!JSON.stringify(h.sent).includes('Иван'), 'no part of the message leaves the page');
  const report = buildDiagnosticsReport({ helperVersion: '1.0.331', goldVersion: '0.4.11', browserMajor: 153, checks: h.sent[1].checks });
  assert.deepEqual(report.checks, h.sent[1].checks, 'the background’s allow-list accepts the code as it is');
});

test('contract C-DIAG-2: errors of Babel’s scripts and of other extensions are not reported, and nothing is sent with the setting off', async () => {
  const h = reports();
  uncaught(h.target, { filename: 'https://dashboard.babel.audio/_next/static/chunks/app.js', lineno: 1, colno: 62, error: new TypeError(SECRET) });
  uncaught(h.target, { filename: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/content.js', lineno: 3, colno: 4, error: new TypeError('x') });
  uncaught(h.target, { filename: '', lineno: 0, colno: 0, message: 'Script error.' });
  rejected(h.target, thrown('Error', 'page', ['https://dashboard.babel.audio/app.js:1:110', `helper (${ENTRY}:5:5)`]));
  rejected(h.target, 'a string, not an error');
  rejected(h.target, undefined);
  await flush();
  assert.deepEqual(h.sent, [], 'only an error thrown in Helper’s own script counts; a Helper frame further down does not');

  const off = reports({ enabled: false });
  uncaught(off.target, { filename: ENTRY, lineno: 120, colno: 9, error: new TypeError('x') });
  await flush();
  assert.deepEqual(off.sent, []);
});

test('an error storm reports each place once and only its first few places', async () => {
  const h = reports();
  for (let round = 0; round < 3; round++) {
    for (let line = 1; line <= MAX_RUNTIME_ERRORS_PER_PAGE + 4; line++) {
      uncaught(h.target, { filename: ENTRY, lineno: line, colno: 1, error: new TypeError('x') });
    }
  }
  await flush();
  assert.deepEqual(h.sent.map(request => request.checks[0].reason),
    Array.from({ length: MAX_RUNTIME_ERRORS_PER_PAGE }, (_, index) => `typeerror-entry-l${index + 1}-c1`));
  h.release();
  uncaught(h.target, { filename: `${ORIGIN}dist/content/other.js`, lineno: 1, colno: 1, error: new TypeError('x') });
  await flush();
  assert.equal(h.sent.length, MAX_RUNTIME_ERRORS_PER_PAGE, 'released: no longer listening');
});

test('a MAIN-world error reaches the report: published before the content script started, or after', async () => {
  const doc = fakeDocument();
  const main = new EventTarget();
  // The MAIN world hears the page's errors too; it publishes only Helper's.
  captureRuntimeErrors(main, ORIGIN, code => publishRuntimeError(doc, main, code));
  uncaught(main, { filename: `${ORIGIN}dist/content/native-performance-entry.js`, lineno: 88, colno: 3, error: new TypeError(SECRET) });
  uncaught(main, { filename: 'https://dashboard.babel.audio/app.js', lineno: 1, colno: 1, error: new TypeError(SECRET) });
  assert.equal(doc.documentElement.getAttribute(RUNTIME_ERRORS_ATTRIBUTE), '["typeerror-native-performance-entry-l88-c3"]');

  const sent = [];
  installRuntimeErrorReports({ target: main, doc, origin: 'chrome-extension://isolatedworldhasitsownlisteners/', enabled: async () => true, goldVersion: () => null, send: request => sent.push(request) });
  uncaught(main, { filename: `${ORIGIN}dist/content/recovered-editor-bridge.js`, lineno: 7, colno: 2, error: new SyntaxError('x') });
  main.dispatchEvent(new CustomEvent(RUNTIME_ERROR_EVENT, { detail: `the page says: ${SECRET}` }));
  main.dispatchEvent(new CustomEvent(RUNTIME_ERROR_EVENT, { detail: { reason: 'typeerror-entry-l1-c1' } }));
  await flush();
  assert.deepEqual(sent.map(request => request.checks[0].reason),
    ['typeerror-native-performance-entry-l88-c3', 'syntaxerror-recovered-editor-bridge-l7-c2'],
    'anything on the event that is not a code is ignored: a page script can dispatch it too');
});

test('codes: the script’s own origin from a stack, odd names and files, and nothing for a place that is not one', () => {
  assert.equal(extensionOrigin(`Error\n    at ${ENTRY}:1:1`), ORIGIN);
  assert.equal(extensionOrigin('Error\n    at https://dashboard.babel.audio/app.js:1:1'), null);
  assert.equal(extensionOrigin(undefined), null);
  assert.equal(errorEventCode(ORIGIN, { filename: `${ORIGIN}dist/content/Mod_Host2.min.js`, lineno: 5, colno: 6, error: { name: 'DOMException [NotFoundError]' } }),
    'domexceptionnotfounderror-mod-host-min-l5-c6');
  assert.equal(errorEventCode(ORIGIN, { filename: ENTRY, lineno: 5, colno: 6, error: 'thrown string' }), 'error-entry-l5-c6');
  assert.equal(errorEventCode(ORIGIN, { filename: ENTRY, lineno: 0, colno: 0, error: new TypeError('x') }), null, 'no position, no place');
  assert.equal(errorEventCode(ORIGIN, { filename: `${ORIGIN}dist/${'a'.repeat(200)}.js`, lineno: 1, colno: 1 })?.length <= 80, true);
  assert.equal(rejectionCode(ORIGIN, { name: 'TypeError', stack: 'TypeError: x' }), null, 'a stack without frames');
});
