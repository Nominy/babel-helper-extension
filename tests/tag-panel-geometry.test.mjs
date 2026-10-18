import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundled = await build({
  entryPoints: ['src/content/tag-panel-geometry.ts'],
  bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent'
});
const { tagPanelViewport, visibleTagPanelAnchor, readTagPanelAnchor, placeTagPanel } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].contents).toString('base64')}`
);

const rect = (left, top, right, bottom) => ({ left, top, right, bottom });
const anchor = (left, top, right, bottom, selection = true) => ({ ...rect(left, top, right, bottom), selection });
const viewport = rect(0, 0, 1000, 700);

// The lease supplies already-shaped browser rectangles. No font-width or
// textarea mirror simulation belongs in the panel's geometry consumer.
function fixture() {
  const document = {
    documentElement: { clientWidth: 1000, clientHeight: 700 },
    defaultView: {
      visualViewport: null,
      getComputedStyle: element => ({
        display: 'block', visibility: 'visible', opacity: '1', contentVisibility: 'visible', ...element.style
      })
    }
  };
  function element(box, parentElement = null, options = {}) {
    const clientLeft = options.clientLeft ?? 1, clientTop = options.clientTop ?? 1;
    return {
      ownerDocument: document, isConnected: true, parentElement,
      style: {}, box, clientLeft, clientTop,
      offsetWidth: box.right - box.left, offsetHeight: box.bottom - box.top,
      clientWidth: box.right - box.left - clientLeft - 1,
      clientHeight: box.bottom - box.top - clientTop - 1,
      getBoundingClientRect() { return this.box; },
      getClientRects() { return [this.box]; },
      closest(selector) {
        assert.equal(selector, '[data-transcript-scroll]');
        return this.scrollport ? this : this.parentElement?.closest(selector) ?? null;
      },
      ...options
    };
  }
  const outer = element(rect(0, 0, 1000, 600), null, { scrollport: true });
  const editor = element(rect(100, 100, 900, 400), outer);
  const calls = [];
  const state = { text: 'selected words', start: 2, end: 10, direction: 'forward' };
  let rectangles = [rect(780, 120, 840, 140)];
  const input = {
    element: editor,
    read() { calls.push('read'); return state; },
    rects(start, end) { calls.push([start, end]); return rectangles; }
  };
  return { document, element, outer, editor, input, state, calls, setRects(value) { rectangles = value; } };
}

test('right-aligned selected text centers on its actual lease rectangles', () => {
  const f = fixture();
  const result = readTagPanelAnchor(f.input, f.document);
  assert.deepEqual(result, anchor(780, 120, 840, 140));
  assert.deepEqual(f.calls, ['read', [2, 10]]);
  assert.deepEqual(placeTagPanel(result, { width: 220, height: 90 }, viewport), {
    left: 700, top: 146, maxWidth: 984, maxHeight: 140
  });
});

test('reversed logical selection and unordered bidi fragments retain visual union', () => {
  const f = fixture();
  f.state.start = 10;
  f.state.end = 2;
  f.state.direction = 'backward';
  f.setRects([rect(320, 140, 280, 120), rect(220, 120, 250, 140), rect(270, 120, 260, 140)]);
  const result = readTagPanelAnchor(f.input, f.document);
  assert.deepEqual(result, anchor(220, 120, 320, 140));
  assert.deepEqual(f.calls, ['read', [2, 10]]);
  assert.equal(placeTagPanel(result, { width: 120, height: 70 }, viewport).left, 210);
});

test('multiline union includes all visible fragments and excludes hidden extremes', () => {
  const clip = rect(100, 100, 500, 180);
  assert.deepEqual(visibleTagPanelAnchor([
    rect(800, 60, 950, 90),
    rect(80, 90, 320, 115),
    rect(240, 120, 450, 145),
    rect(300, 160, 550, 190),
    rect(10, 200, 90, 230)
  ], clip, true), anchor(100, 100, 500, 180));
});

test('collapsed zero-width caret remains a real visible anchor', () => {
  const f = fixture();
  f.state.start = f.state.end = 4;
  f.setRects([rect(460, 150, 460, 170)]);
  const result = readTagPanelAnchor(f.input, f.document);
  assert.deepEqual(result, anchor(460, 150, 460, 170, false));
  assert.deepEqual(f.calls, ['read', [4, 4]]);
  assert.equal(placeTagPanel(result, { width: 100, height: 60 }, viewport).left, 410);
});

test('offscreen, zero-height and nonfinite fragments cannot fabricate an anchor', () => {
  const clip = rect(100, 100, 500, 200);
  for (const rectangles of [
    [], [rect(100, 10, 300, 90)], [rect(100, 200, 300, 230)],
    [rect(500, 120, 550, 150)], [rect(40, 120, 100, 150)],
    [rect(500, 120, 500, 150)], [rect(99, 120, 99, 150)],
    [rect(110, 120, 130, 120)], [rect(NaN, 120, 130, 150)]
  ]) assert.equal(visibleTagPanelAnchor(rectangles, clip, true), null);
  assert.equal(visibleTagPanelAnchor([rect(110, 120, 130, 150)], rect(100, 100, 100, 200), true), null);
});

test('textarea client clipping excludes internally scrolled text and scrollbar gutters', () => {
  const f = fixture();
  // Model a scaled textarea with a left-side RTL scrollbar and a bottom scrollbar.
  Object.assign(f.editor, {
    box: rect(100, 100, 500, 300), offsetWidth: 200, offsetHeight: 100,
    clientLeft: 12, clientTop: 2, clientWidth: 180, clientHeight: 86,
    scrollTop: 80, scrollLeft: 30
  });
  f.setRects([
    rect(140, 80, 300, 103), rect(110, 110, 200, 130),
    rect(400, 260, 510, 290), rect(140, 280, 300, 300)
  ]);
  assert.deepEqual(readTagPanelAnchor(f.input, f.document), anchor(124, 110, 484, 276));
  f.setRects([rect(110, 110, 123, 130), rect(140, 277, 300, 300)]);
  assert.equal(readTagPanelAnchor(f.input, f.document), null);
});

test('the nearest transcript scrollport clips the editor, not a more distant scrollport', () => {
  const f = fixture();
  const inner = f.element(rect(200, 150, 600, 250), f.outer, { scrollport: true });
  f.editor.parentElement = inner;
  f.setRects([rect(120, 120, 180, 140), rect(180, 140, 650, 170), rect(210, 230, 650, 270)]);
  assert.deepEqual(readTagPanelAnchor(f.input, f.document), anchor(201, 151, 599, 249));
});

test('visual viewport offset and dimensions clip anchors in layout-viewport coordinates', () => {
  const f = fixture();
  f.document.defaultView.visualViewport = { offsetLeft: 250, offsetTop: 160, width: 300, height: 180 };
  assert.deepEqual(tagPanelViewport(f.document), rect(250, 160, 550, 340));
  f.setRects([rect(200, 140, 450, 180), rect(300, 300, 600, 360)]);
  assert.deepEqual(readTagPanelAnchor(f.input, f.document), anchor(250, 160, 550, 340));
  f.setRects([rect(200, 120, 230, 140)]);
  assert.equal(readTagPanelAnchor(f.input, f.document), null);
});

test('layout viewport dimensions are used when no visual viewport exists', () => {
  const f = fixture();
  assert.deepEqual(tagPanelViewport(f.document), viewport);
});

test('missing, detached, foreign, hidden and layoutless inputs dismiss instead of falling back', () => {
  const mutations = [
    f => { f.input.element = null; },
    f => { f.editor.isConnected = false; },
    f => { f.editor.ownerDocument = {}; },
    f => { f.editor.getClientRects = () => []; },
    f => { f.editor.style.visibility = 'hidden'; },
    f => { f.outer.style.display = 'none'; },
    f => { f.outer.style.opacity = '0'; },
    f => { f.outer.style.contentVisibility = 'hidden'; },
    f => { f.editor.offsetWidth = 0; },
    f => { f.editor.clientHeight = 0; },
    f => { f.document.defaultView = null; }
  ];
  for (const mutate of mutations) {
    const f = fixture();
    mutate(f);
    assert.equal(readTagPanelAnchor(f.input, f.document), null);
    assert.deepEqual(f.calls, []);
  }
});

test('a wholly out-of-view editor is rejected before reading native state', () => {
  const f = fixture();
  f.editor.box = rect(1100, 100, 1900, 400);
  assert.equal(readTagPanelAnchor(f.input, f.document), null);
  assert.deepEqual(f.calls, []);
});

test('unavailable selection offsets and missing lease rectangles do not use editor bounds', () => {
  const f = fixture();
  f.state.start = NaN;
  assert.equal(readTagPanelAnchor(f.input, f.document), null);
  assert.deepEqual(f.calls, ['read']);
  f.state.start = 2;
  f.setRects([]);
  assert.equal(readTagPanelAnchor(f.input, f.document), null);
});

test('actual popup width, including widths greater than historical defaults, controls centering', () => {
  const target = anchor(430, 100, 470, 120);
  assert.equal(placeTagPanel(target, { width: 320, height: 80 }, viewport).left, 290);
  assert.equal(placeTagPanel(target, { width: 600, height: 80 }, viewport).left, 150);
  assert.deepEqual(placeTagPanel(target, { width: 1500, height: 80 }, viewport), {
    left: 8, top: 126, maxWidth: 984, maxHeight: 140
  });
});

test('horizontal placement clamps at both edges of an offset visual viewport', () => {
  const visible = rect(100, 50, 500, 350);
  assert.equal(placeTagPanel(anchor(100, 100, 110, 120), { width: 180, height: 80 }, visible).left, 108);
  assert.equal(placeTagPanel(anchor(490, 100, 500, 120), { width: 180, height: 80 }, visible).left, 312);
});

test('popup prefers below when it fits exactly and flips above near the viewport bottom', () => {
  assert.equal(placeTagPanel(anchor(300, 586, 350, 606), { width: 180, height: 80 }, viewport).top, 612);
  assert.deepEqual(placeTagPanel(anchor(300, 650, 350, 670), { width: 180, height: 80 }, viewport), {
    left: 235, top: 564, maxWidth: 984, maxHeight: 140
  });
});

test('height cap and measured short popup heights both participate in flipping', () => {
  const target = anchor(400, 520, 440, 540);
  assert.equal(placeTagPanel(target, { width: 200, height: 300 }, viewport).top, 546);
  assert.equal(placeTagPanel(anchor(400, 600, 440, 620), { width: 200, height: 300 }, viewport).top, 454);
  assert.equal(placeTagPanel(anchor(400, 600, 440, 620), { width: 200, height: 40 }, viewport).top, 626);
});

test('tiny viewports constrain popup dimensions and clamp both axes without negative sizes', () => {
  assert.deepEqual(placeTagPanel(anchor(205, 310, 215, 320), { width: 400, height: 200 }, rect(200, 300, 224, 336)), {
    left: 208, top: 308, maxWidth: 8, maxHeight: 20
  });
  assert.deepEqual(placeTagPanel(anchor(201, 301, 202, 302), { width: 400, height: 200 }, rect(200, 300, 210, 306)), {
    left: 205, top: 303, maxWidth: 0, maxHeight: 0
  });
});
