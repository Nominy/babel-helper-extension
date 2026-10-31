import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: ['src/ui/helper-notice.ts'], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent',
  plugins: [{ name: 'theme-fixture', setup(build) {
    build.onResolve({ filter: /^@nominy\/babel-extension-frontend$/ }, () => ({ path: 'theme', namespace: 'fixture' }));
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const themeRoot = (element, accent) => { element.dataset.theme = accent; }; export const applyComponent = (element, name) => { element.dataset.component = name; };' }));
  } }]
});
const source = Buffer.from(bundle.outputFiles[0].contents).toString('utf8');
const load = world => import(`data:text/javascript;base64,${Buffer.from(`${source}\n// ${world}`).toString('base64')}`);
const main = await load('main');
const isolated = await load('isolated');

function page(t) {
  const saved = new Map(['document', 'setTimeout'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => { for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  } });
  const body = { children: [], appendChild(child) { this.children.push(child); child.parentElement = this; return child; } };
  class Element {
    style = {}; dataset = {}; attributes = new Map(); textContent = '';
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    hasAttribute(name) { return this.attributes.has(name); }
    remove() {
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
      this.parentElement = null;
    }
  }
  const timers = [];
  Object.assign(globalThis, {
    document: {
      body, documentElement: {},
      createElement: () => new Element(),
      querySelectorAll(selector) {
        const name = /^\[([^\]=]+)\]$/.exec(selector)?.[1];
        assert.ok(name, `Unexpected selector ${selector}`);
        return body.children.filter(child => child.hasAttribute(name));
      }
    },
    setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; }
  });
  return { body, timers };
}

test('a helper notice is a calm themed status that removes itself after about five seconds', t => {
  const p = page(t);
  const notice = main.showHelperNotice('The task changed. Try again.');
  assert.deepEqual(p.body.children, [notice]);
  assert.equal(notice.getAttribute('role'), 'status');
  assert.equal(notice.getAttribute('aria-live'), 'polite');
  assert.equal(notice.textContent, 'The task changed. Try again.');
  assert.equal(notice.dataset.component, 'toast');
  assert.equal(notice.dataset.theme, 'white');
  assert.equal(notice.style.pointerEvents, 'none', 'non-modal: it never blocks the page');
  assert.equal(notice.style.position, 'fixed');
  assert.deepEqual(p.timers.map(timer => timer.delay), [main.HELPER_NOTICE_DURATION_MS]);
  assert.ok(main.HELPER_NOTICE_DURATION_MS >= 4000 && main.HELPER_NOTICE_DURATION_MS <= 6000);
  p.timers[0].callback();
  assert.deepEqual(p.body.children, []);
});

test('only one notice shows at a time, across both extension worlds', t => {
  const p = page(t);
  const first = main.showHelperNotice('Finish typing first. Your text is kept.');
  const second = isolated.showHelperNotice('This task is read-only.');
  assert.deepEqual(p.body.children, [second], 'a new notice replaces the current one');
  p.timers[0].callback();
  assert.deepEqual(p.body.children, [second], 'the replaced notice’s timer never removes the current one');
  assert.equal(first.parentElement, null);
  p.timers[1].callback();
  assert.deepEqual(p.body.children, []);
});

test('no notice is shown before the document has a root', t => {
  page(t);
  globalThis.document.body = null;
  globalThis.document.documentElement = null;
  assert.equal(main.showHelperNotice('The task changed. Try again.'), null);
});
