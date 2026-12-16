import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function loadEntry(entryPoint) {
  const result = await build({ entryPoints: [entryPoint], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
  return `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`;
}
const scrollUrl = await loadEntry('src/services/transcript-scroll.ts');
const { getClassicTranscriptScrollTop, getTranscriptProgressScrollTop, revealTranscriptCaret, watchTranscriptScrollIntent } = await import(scrollUrl);
const isolated = await import(`${scrollUrl}#isolated-world`);
const { registerRowProgressScroll } = await import(await loadEntry('src/features/row-progress-scroll.ts'));

const SCROLLPORT = '[data-transcript-scroll]';

/** A 200px-tall scrollport, drawn at `scale` (transform or CSS zoom), holding one 600px row at y=100
 * whose text wraps 10 characters to a 20px line. Client rects scale; scrollTop does not. */
function fixture({ scale = 1 } = {}) {
  const listeners = new Map();
  let scrollTop = 0;
  const view = { matchMedia: () => ({ matches: true }), performance: { now: () => 0 } };
  const container = {
    ownerDocument: { defaultView: view }, isConnected: true, clientTop: 0, clientHeight: 200, offsetHeight: 200, scrollHeight: 2000,
    get scrollTop() { return scrollTop; },
    set scrollTop(value) { scrollTop = Math.max(0, Math.min(this.scrollHeight - this.clientHeight, value)); },
    getBoundingClientRect: () => ({ top: 0, height: 200 * scale }),
    querySelector: () => null,
    contains: node => node?.container === container,
    addEventListener(type, listener) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(listener); },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    dispatchEvent(event) { for (const listener of [...listeners.get(event.type) ?? []]) listener(event); return true; },
    fire(type) { this.dispatchEvent({ type }); },
    listenerCount: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0)
  };
  const client = y => (y - container.scrollTop) * scale;
  const row = {
    isConnected: true,
    closest: selector => selector === SCROLLPORT ? container : null,
    hasAttribute: () => false,
    getBoundingClientRect: () => ({ top: client(100), height: 600 * scale })
  };
  const lineAt = offset => ({ top: client(100 + Math.floor(offset / 10) * 20), height: 20 * scale });
  return { container, row, lineAt };
}

test('an oversized row centers its spoken line between its own edges, in scroll pixels at any scale', () => {
  for (const scale of [1, 0.5, 1.75]) {
    const { container, row, lineAt } = fixture({ scale });
    assert.equal(getTranscriptProgressScrollTop(container, row, () => lineAt(150)), 310, `middle line centered at scale ${scale}`);
    assert.equal(getTranscriptProgressScrollTop(container, row, () => lineAt(0)), 96, `first line keeps the row top at the band top at scale ${scale}`);
    assert.equal(getTranscriptProgressScrollTop(container, row, () => lineAt(299)), 504, `last line keeps the row bottom at the band bottom at scale ${scale}`);
  }
  const { container, row } = fixture();
  row.getBoundingClientRect = () => ({ top: 20, height: 150 });
  let measured = false;
  assert.equal(getTranscriptProgressScrollTop(container, row, () => { measured = true; return null; }), null);
  assert.equal(measured, false, 'a row that fits stays with whole-row follow and is never measured');
});

test('contract C-SCROLL-1: restoring a visible caret after playback keeps the position playback computed', () => {
  for (const scale of [1, 0.5]) {
    const { container, row, lineAt } = fixture({ scale });
    container.scrollTop = getTranscriptProgressScrollTop(container, row, () => lineAt(150));
    // Escape's caret lags the spoken line by the reaction time: a line earlier, still in view.
    assert.equal(getClassicTranscriptScrollTop(container, row, lineAt(140)), null, `Escape does not scroll at scale ${scale}`);
    assert.equal(getClassicTranscriptScrollTop(container, row, lineAt(0)), 10, 'a caret out of view is still centered');
    container.scrollTop = getTranscriptProgressScrollTop(container, row, () => lineAt(150));
    revealTranscriptCaret(container, row, lineAt(140));
    assert.equal(container.scrollTop, 310, 'native Escape preserves a visible playback caret too');
    revealTranscriptCaret(container, row, lineAt(0));
    assert.equal(container.scrollTop, 10, 'native reveal converts scaled distances to scroll pixels');
  }
  const { container, row, lineAt } = fixture();
  container.scrollTop = 310;
  assert.equal(getClassicTranscriptScrollTop(container, row, lineAt(140)), 290, 'without playback, a caret is centered as before');
  const tracked = fixture();
  tracked.container.scrollTop = getTranscriptProgressScrollTop(tracked.container, tracked.row, () => tracked.lineAt(150));
  const other = { getBoundingClientRect: () => ({ top: 150, height: 20 }) };
  getClassicTranscriptScrollTop(tracked.container, other);
  assert.equal(getClassicTranscriptScrollTop(tracked.container, tracked.row, tracked.lineAt(140)), 290,
    'focus elsewhere retires the playback position');
});

test('scroll intent ignores writes from either world and reflow, but not the user', () => {
  const { container } = fixture();
  let manual = 0;
  container.scrollTop = 35;
  const unwatch = watchTranscriptScrollIntent(container, () => { manual += 1; });
  container.fire('scroll');
  assert.equal(manual, 0, 'a pending scroll from before playback cannot suspend the new run');
  isolated.writeTranscriptScrollTop(container, 300);
  container.fire('scroll');
  assert.equal(manual, 0, 'the other world’s write is not the user’s');
  // Larger text: the content grows and the browser anchors the scroll position.
  container.scrollHeight = 2600; container.scrollTop = 390; container.fire('scroll');
  // A narrower pane or zoom: the viewport changes and the position clamps.
  container.clientHeight = 150; container.scrollTop = 380; container.fire('scroll');
  assert.equal(manual, 0, 'reflow scrolling is not the user’s');
  container.scrollTop = 100; container.fire('scroll');
  assert.equal(manual, 1, 'scrollbar or keyboard scrolling is');
  container.fire('wheel');
  assert.equal(manual, 2);
  unwatch();
  assert.equal(container.listenerCount(), 0);
});

function tracker({ wordOffset = null } = {}) {
  const h = fixture();
  const text = 'x'.repeat(300);
  const entry = { row: h.row, startSeconds: 10, endSeconds: 40 };
  const timing = [];
  const helper = {
    getRowEditor: row => row === h.row ? { value: text, getCaretRect: h.lineAt } : null,
    getL0OffsetForRowTime(row, time, value) { timing.push([row, time, value]); return wordOffset; }
  };
  const api = { time: {
    getRowTimeEntries: () => [entry],
    findRowEntryByPlaybackTime: (time, options, entries) => options.speakerKey === 'lane' && entries[0] === entry &&
      time >= entry.startSeconds && time < entry.endSeconds ? entry : null
  } };
  globalThis.document = { activeElement: null, querySelectorAll: selector => selector === SCROLLPORT ? [h.container] : [] };
  registerRowProgressScroll(helper, api);
  const sample = (currentTime, paused = false) =>
    helper.followRowProgress({ ok: true, paused, currentTime, recordingTracks: [{ id: 'lane' }] });
  return { ...h, helper, sample, timing, text };
}

test('contract C-SCROLL-1: word timestamps place the spoken line; the annotation timestamps spread it without them', () => {
  const timed = tracker({ wordOffset: 60 });
  timed.sample(25);
  assert.deepEqual(timed.timing, [[timed.row, 25, timed.text]]);
  assert.equal(timed.container.scrollTop, 130, 'word 60 sits on line 6');
  const even = tracker();
  even.sample(25);
  assert.equal(even.container.scrollTop, 310, 'halfway through 10–40 s is character 150, line 15');
  even.sample(39.9);
  assert.equal(even.container.scrollTop, 504);
});

test('contract C-SCROLL-1: reflow keeps following; manual scrolling yields until playback restarts', () => {
  const t = tracker();
  t.sample(25);
  t.container.fire('scroll');
  t.container.scrollHeight = 2400; t.container.scrollTop = 200; t.container.fire('scroll');
  t.sample(25);
  assert.equal(t.container.scrollTop, 310, 'a reflow does not suspend following');
  t.container.scrollTop = 0; t.container.fire('scroll');
  t.sample(30);
  assert.equal(t.container.scrollTop, 0, 'the user scrolled away during this run');
  t.sample(30, true);
  assert.equal(t.container.listenerCount(), 0, 'pausing releases the scrollport');
  t.sample(30);
  assert.equal(t.container.scrollTop, 410, 'a new run follows again');
  document.activeElement = { isContentEditable: true, container: t.container, closest: () => t.container };
  t.sample(35);
  assert.equal(t.container.scrollTop, 410, 'editing in this viewport owns it');
  t.helper.stopRowProgress();
});

test('a pause or manual scroll retires the in-flight movement before it can overwrite the viewport', () => {
  for (const action of ['pause', 'scroll']) {
    const t = tracker();
    let tick;
    Object.assign(t.container.ownerDocument.defaultView, {
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame(fn) { tick = fn; return 1; },
      cancelAnimationFrame() { tick = null; }
    });
    t.sample(25);
    tick(50);
    const stale = tick;
    if (action === 'pause') t.sample(25, true);
    else { t.container.scrollTop = 60; t.container.fire('scroll'); }
    const held = t.container.scrollTop;
    stale(100);
    assert.equal(t.container.scrollTop, held, action);
    t.helper.stopRowProgress();
    assert.equal(t.container.listenerCount(), 0);
  }
});
