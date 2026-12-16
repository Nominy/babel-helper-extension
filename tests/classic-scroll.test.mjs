import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundled = await build({ entryPoints: ['src/content/classic-scroll.ts'], bundle: true,
  format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { createClassicScrollPolicy, isClassicNativeFollowEffect } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].contents).toString('base64')}`);

function fixture(options = {}) {
  const events = new Map(), calls = [];
  const doc = { activeElement: null, defaultView: { matchMedia: () => ({ matches: true }), CSS: { escape: value => value }, getComputedStyle: () => ({ overflowY: 'auto' }) } };
  let rect = { top: 50, bottom: 80, height: 30 }, scrollTop = 0;
  const container = { ownerDocument: doc, get scrollTop() { return scrollTop; }, set scrollTop(value) { calls.push(value); scrollTop = value; }, scrollHeight: 1000, clientHeight: 200, clientTop: 0,
    dispatchEvent(event) { events.get(event.type)?.(event); return true; },
    addEventListener: (name, callback) => events.set(name, callback),
    removeEventListener: name => events.delete(name),
    getBoundingClientRect: () => ({ top: 0, bottom: 200 }) };
  container.querySelector = selector => surface.querySelector(selector);
  container.contains = active => active.container === container;
  const row = { getAttribute: () => 'row', getBoundingClientRect: () => rect };
  const surface = { isConnected: true, parentElement: container,
    querySelector: selector => selector === 'thead' ? { getBoundingClientRect: () => ({ height: 20 }) } : row };
  const policy = createClassicScrollPolicy(options); policy.setSurface(surface);
  return { policy, calls, container, doc, events, surface, move(value) { rect = value; } };
}

test('Classic leaves near-start rows visible, centers reachable rows, and never follows paused restoration', () => {
  const h = fixture();
  h.policy.setPlaying(true); h.policy.follow('row');
  assert.equal(h.calls.length, 0);
  h.move({ top: 250, bottom: 280, height: 30 }); h.policy.follow('row');
  assert.equal(h.container.scrollTop, 155);
  h.events.get('scroll')(); // Own scroll event does not suspend subsequent follow.
  h.move({ top: 95, bottom: 125, height: 30 });
  h.policy.follow('row'); assert.equal(h.calls.length, 1, 'already centered is stable');
  h.policy.setPlaying(false); h.move({ top: 250, bottom: 280, height: 30 }); h.policy.follow('row');
  assert.equal(h.calls.length, 1);
  h.policy.release(); assert.equal(h.events.size, 0);
});

test('Classic centers visible later rows, clamps at the bottom, and leaves oversized visible rows readable', () => {
  const h = fixture();
  h.container.scrollTop = 200;
  h.policy.setPlaying(true);
  h.policy.follow('row');
  assert.equal(h.container.scrollTop, 155);
  h.events.get('scroll')();
  h.container.scrollTop = 790;
  h.move({ top: 150, bottom: 180, height: 30 });
  h.policy.follow('row');
  assert.equal(h.container.scrollTop, 800);
  h.events.get('scroll')();
  h.move({ top: -50, bottom: 250, height: 300 });
  h.policy.follow('row');
  assert.equal(h.container.scrollTop, 800);
});

test('textarea, input and contenteditable ownership suppress native follow', () => {
  const h = fixture(); h.policy.setPlaying(true); h.move({ top: 250, bottom: 280, height: 30 });
  for (const activeElement of [{ matches: selector => selector.includes('textarea') },
    { matches: selector => selector.includes('input') }, { isContentEditable: true }]) {
    h.doc.activeElement = activeElement; h.policy.follow('row');
  }
  assert.equal(h.calls.length, 0);
  h.doc.activeElement = null; h.policy.follow('row'); assert.equal(h.calls.length, 1);
});

test('manual wheel and scrollbar scrolling suspend follow until playback restarts', () => {
  for (const event of ['wheel', 'touchmove', 'scroll']) {
    const h = fixture(); h.policy.setPlaying(true); h.policy.follow('row');
    if (event === 'scroll') h.container.scrollTop = 40;
    const before = h.container.scrollTop;
    h.events.get(event)(); h.move({ top: 250, bottom: 280, height: 30 });
    h.policy.follow('row'); assert.equal(h.container.scrollTop, before);
    h.policy.setPlaying(false); h.policy.setPlaying(true); h.policy.follow('row');
    assert.equal(h.container.scrollTop, before + 155);
  }
});

test('Tiling suppresses only its own editing/manual pane and never follows hidden panes', () => {
  const left = fixture({ independent: true }), right = fixture({ independent: true });
  const editor = { container: left.container, matches: () => true };
  for (const pane of [left, right]) {
    pane.doc.activeElement = editor;
    pane.policy.setPlaying(true);
    pane.move({ top: 250, bottom: 280, height: 30 });
    pane.policy.follow('row');
  }
  assert.equal(left.container.scrollTop, 0);
  assert.equal(right.container.scrollTop, 155);
  right.events.get('scroll')();
  right.events.get('wheel')();
  right.move({ top: 450, bottom: 480, height: 30 });
  right.policy.follow('row');
  assert.equal(right.container.scrollTop, 155);
  left.doc.activeElement = null;
  left.surface.closest = () => ({ hidden: true });
  left.policy.follow('row');
  assert.equal(left.container.scrollTop, 0);
  left.surface.closest = () => null;
  left.policy.setContainer(left.container);
  left.policy.restore(300);
  left.events.get('scroll')();
  left.policy.follow('row');
  assert.equal(left.container.scrollTop, 455, 'restoring a pane must not count as manual scroll');
  left.policy.release(); right.policy.release();
});

test('restoring a pane retires an in-flight follow animation instead of letting it overwrite the restored position', () => {
  const frames = new Map(), listeners = new Map();
  let nextFrame = 0, now = 0, scrollTop = 0, rect = { top: 250, bottom: 280, height: 30 };
  const view = { matchMedia: () => ({ matches: false }), CSS: { escape: value => value },
    getComputedStyle: () => ({ overflowY: 'auto' }), performance: { now: () => now },
    requestAnimationFrame: callback => { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame: id => frames.delete(id) };
  const container = { ownerDocument: { activeElement: null, defaultView: view }, isConnected: true,
    get scrollTop() { return scrollTop; }, set scrollTop(value) { scrollTop = value; },
    scrollHeight: 1000, clientHeight: 200, clientTop: 0, contains: () => false,
    getBoundingClientRect: () => ({ top: 0, bottom: 200 }),
    querySelector: selector => surface.querySelector(selector),
    addEventListener(type, listener) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(listener); },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    dispatchEvent(event) { for (const listener of [...listeners.get(event.type) ?? []]) listener(event); return true; } };
  const row = { getBoundingClientRect: () => rect };
  const surface = { isConnected: true, parentElement: container,
    querySelector: selector => selector === 'thead' ? { getBoundingClientRect: () => ({ height: 20 }) } : row };
  const runFrames = () => { now += 200; for (const [id, callback] of [...frames]) { frames.delete(id); callback(now); } };
  const policy = createClassicScrollPolicy({ independent: true });
  policy.setSurface(surface); policy.setContainer(container); policy.setPlaying(true);
  policy.follow('row');
  assert.equal(frames.size, 1, 'follow animates toward the active row');
  policy.restore(300);
  runFrames();
  assert.equal(container.scrollTop, 300, 'a stale follow frame must not overwrite the restored pane position');
  container.dispatchEvent({ type: 'scroll' });
  rect = { top: 450, bottom: 480, height: 30 };
  policy.follow('row');
  runFrames();
  assert.equal(container.scrollTop, 655, 'restoring a pane must not suspend follow as a manual scroll');
  policy.release();
});

test('only the native panel follow dependency and callback contract is replaced', () => {
  function nativeFollow() { container.querySelector('[data-annotation-id="row"]');
    if (document.activeElement.isContentEditable) return;
    container.querySelector('thead'); container.scrollTo({ top: 0 }); }
  assert.equal(isClassicNativeFollowEffect(nativeFollow, ['row', { current: true }]), true);
  assert.equal(isClassicNativeFollowEffect(nativeFollow, ['row']), false);
  assert.equal(isClassicNativeFollowEffect(() => {}, ['row', { current: true }]), false);
});
