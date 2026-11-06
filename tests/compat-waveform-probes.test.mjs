import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';

// Minimal DOM: elements, open shadow roots, the selectors Helper's waveform code uses, and
// window-level capture listeners (events dispatched on an element reach window listeners).
const windowListeners = new Map();
// Like a browser, a throwing listener never throws into dispatchEvent's caller.
const listenerErrors = [];
function descendants(root) {
  return root.children.flatMap(child => [child, ...descendants(child)]);
}
function matchesCompound(element, compound) {
  const [, tag, classes, attributes] = compound.match(/^([a-z0-9]+)?((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/i);
  if (tag && element.localName !== tag.toLowerCase()) return false;
  const classList = (element.getAttribute('class') || '').split(/\s+/);
  if (!classes.split('.').filter(Boolean).every(name => classList.includes(name))) return false;
  for (const [, name, operator, value] of attributes.matchAll(/\[([\w-]+)(?:(~?=)"([^"]*)")?\]/g)) {
    const actual = element.getAttribute(name);
    if (actual === null) return false;
    if (operator === '=' && actual !== value) return false;
    if (operator === '~=' && !actual.split(/\s+/).includes(value)) return false;
  }
  return true;
}
function matches(element, selector, scope) {
  const scoped = selector.match(/^:scope > (.+)$/);
  if (scoped) return element.parentElement === scope && matchesCompound(element, scoped[1]);
  const [last, ...ancestors] = selector.trim().split(/\s+/).reverse();
  if (!matchesCompound(element, last)) return false;
  let node = element.parentElement;
  for (const compound of ancestors) {
    while (node && !matchesCompound(node, compound)) node = node.parentElement;
    if (!node) return false;
    node = node.parentElement;
  }
  return true;
}
class Container {
  querySelectorAll(selector) { return descendants(this).filter(node => matches(node, selector, this)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}
class FakeShadowRoot extends Container {
  constructor(host) { super(); this.host = host; this.children = []; }
  append(...children) { for (const child of children) { child.parentRoot = this; this.children.push(child); } return this; }
}
class FakeElement extends EventTarget {
  constructor(tag = 'div', attributes = {}, text = '') {
    super();
    Object.assign(this, { localName: tag, tagName: tag.toUpperCase(), attributes: new Map(Object.entries(attributes)), children: [],
      parentElement: null, parentRoot: null, shadowRoot: null, style: {}, textContent: text, width: 100, height: 40,
      scrollLeft: 0, scrollWidth: 0, clientWidth: 0 });
  }
  get isConnected() {
    const root = this.getRootNode();
    return root === pageDocument || (root instanceof FakeShadowRoot && root.host.isConnected);
  }
  getRootNode() {
    let node = this;
    while (node.parentElement) node = node.parentElement;
    return node.parentRoot ?? node;
  }
  append(...children) { for (const child of children) { child.parentElement = this; this.children.push(child); } return this; }
  remove() {
    const siblings = this.parentElement?.children ?? this.parentRoot?.children;
    siblings?.splice(siblings.indexOf(this), 1);
    this.parentElement = this.parentRoot = null;
  }
  attachShadow() { return this.shadowRoot = new FakeShadowRoot(this); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  hasAttribute(name) { return this.attributes.has(name); }
  getBoundingClientRect() { return { left: 0, top: 0, right: this.width, bottom: this.height, width: this.width, height: this.height }; }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (matches(node, selector)) return node;
    return null;
  }
  querySelectorAll(selector) { return Container.prototype.querySelectorAll.call(this, selector); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  dispatchEvent(event) {
    Object.defineProperty(event, 'target', { value: this, configurable: true });
    return pageWindow.dispatchEvent(event);
  }
}
class FakeCanvas extends FakeElement {}
class FakeDocument extends Container {
  constructor() { super(); this.children = []; }
  createElement(tag) { return new FakeElement(tag); }
  // The bridge's waveform-height handlers bind here; probes never trigger them.
  addEventListener() {}
  removeEventListener() {}
}
const pageDocument = new FakeDocument();
const pageWindow = {
  devicePixelRatio: 1,
  setTimeout, clearTimeout,
  // Region DOM observation (settledLanes); tests wake waits through player events instead.
  MutationObserver: class { observe() {} disconnect() {} },
  addEventListener(type, listener) {
    if (!windowListeners.has(type)) windowListeners.set(type, new Set());
    windowListeners.get(type).add(listener);
  },
  removeEventListener(type, listener) { windowListeners.get(type)?.delete(listener); },
  dispatchEvent(event) {
    for (const listener of [...(windowListeners.get(event.type) ?? [])]) {
      try { listener(event); } catch (error) { listenerErrors.push(error); }
    }
    return true;
  },
  getComputedStyle: element => ({ display: element.hidden ? 'none' : 'block', visibility: 'visible' })
};
Object.assign(globalThis, { window: pageWindow, document: pageDocument, HTMLElement: FakeElement, Element: FakeElement,
  ShadowRoot: FakeShadowRoot, HTMLCanvasElement: FakeCanvas });

const runtime = { name: 'waveform-compat-runtime', setup(build) {
  build.onResolve({ filter: /^@nominy\/babel-babel-runtime$/ }, () => ({ path: 'runtime', namespace: 'waveform-compat' }));
  build.onLoad({ filter: /.*/, namespace: 'waveform-compat' }, () => ({ contents: `
    const page = () => globalThis.waveformPage;
    export const AUDIO_ENHANCEMENT_STATE_EVENT = 'babel-helper-audio-enhancement-state';
    export const readAudioEnhancementState = () => null;
    export const readBabelPlaybackBindings = () => page().playback;
    export const readBabelTrackBindings = () => page().trackBindings;
    export const readBabelTranscriptBindings = () => page().transcript;
    export const readBabelAnnotationBindings = () => page().annotationBindings;
    export const subscribeBabelEditorCommits = () => () => {};
  ` }));
} };
const bundle = (entry, fresh = false) => importBundle({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser',
  write: false, logLevel: 'silent', plugins: [runtime] }, { key: `${runtime.name}:${entry}`, fresh });
const { WAVEFORM_COMPAT_PROBES: probes } = await bundle('src/content/compat/waveform-probes.ts');
const { WAVEFORM_COMPAT_CHECKS } = await bundle('src/core/compat/waveform.ts');
const { queryWaveformLane, installWaveformQueryResponder } = await bundle('src/site/waveform-query.ts');

class FakeWave {
  static create() { throw new Error('probes must never create a player'); }
  constructor(host, wrapper, media) {
    this.listeners = new Map();
    this.renderer = { container: host, wrapper, audioData: null, getHeight: () => 40, reRender() {} };
    this.options = { minPxPerSec: 50, height: 40, duration: 10 };
    this.plugins = { regions: { getRegions: () => [], on: () => () => {}, un() {} } };
    this.media = media;
    this.decoded = { length: 80_000, duration: 10, sampleRate: 8_000, numberOfChannels: 1, getChannelData: () => new Float32Array(80_000) };
  }
  getDuration() { return 10; }
  getCurrentTime() { return 0; }
  getWrapper() { return this.renderer.wrapper; }
  getMediaElement() { return this.media; }
  getDecodedData() { return this.decoded; }
  exportPeaks() { return [new Float32Array([0.1, 0.5, 0.2])]; }
  setOptions() {}
  setTime() {}
  play() { throw new Error('probes must never play'); }
  pause() { throw new Error('probes must never pause'); }
  on(event, listener) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(listener);
    return () => this.un(event, listener);
  }
  un(event, listener) { this.listeners.get(event)?.delete(listener); }
  listenerCount() { return [...this.listeners.values()].reduce((sum, set) => sum + set.size, 0); }
}

const el = (tag, attributes, ...children) => new FakeElement(tag, attributes).append(...children);
const text = (tag, attributes, value) => new FakeElement(tag, attributes, value);

/** Two speaker lanes as Babel renders them, one segment in view on the first. */
function buildPage() {
  pageDocument.children.length = 0;
  const toolbar = el('div', { class: 'flex items-center justify-start gap-2' },
    el('div', { role: 'slider', 'data-orientation': 'horizontal', 'aria-valuemin': '10', 'aria-valuemax': '2000', 'aria-valuenow': '100' }));
  const body = el('body', {}, toolbar);
  const html = el('html', {}, body);
  html.parentRoot = pageDocument;
  pageDocument.children.push(html);
  pageDocument.documentElement = html;
  pageDocument.body = body;
  const recordingTracks = [{ id: 'rec-a', label: 'Speaker 1' }, { id: 'rec-b', label: 'Speaker 2' }];
  const laneContainer = el('div', { class: 'flex h-full' });
  body.append(laneContainer);
  const lanes = recordingTracks.map(track => {
    const host = el('div');
    host.__reactFiber$test = { memoizedProps: { track: { id: track.id }, defaultTrackHeight: 40 }, return: null };
    const root = host.attachShadow();
    const wrapper = el('div', { part: 'wrapper' });
    wrapper.scrollWidth = 500;
    const scroll = el('div', { part: 'scroll' }, wrapper);
    scroll.clientWidth = 200;
    const regions = el('div', { part: 'regions-container' });
    root.append(scroll, regions, el('div', { part: 'hover' }));
    const slider = el('div', { role: 'slider', 'data-orientation': 'vertical', 'aria-valuemin': '0.3', 'aria-valuemax': '20', 'aria-valuenow': '1' });
    slider.__reactFiber$test = { memoizedProps: { min: 0.3, max: 20, step: 0.01 }, return: { memoizedProps: { track: { id: track.id } }, return: null } };
    laneContainer.append(el('div', { class: 'flex self-stretch' }, text('h3', {}, track.label), slider), host);
    const media = new EventTarget();
    media.seeking = false;
    return { track, host, regions, slider, wave: new FakeWave(host, wrapper, media) };
  });
  const region = el('div', { part: 'region a1' },
    text('div', { class: 'wavesurfer-region-tooltip wavesurfer-region-tooltip-start' }, '0:01.000'),
    text('div', { class: 'wavesurfer-region-tooltip wavesurfer-region-tooltip-end' }, '0:02.000'),
    el('div', { part: 'region-handle region-handle-left' }), el('div', { part: 'region-handle region-handle-right' }));
  lanes[0].regions.append(region);
  body.append(el('div', { class: 'wavesurfer-region-label-tooltip text-sm' }, text('span', {}, 'Long segment text')));
  const annotations = [{ id: 'a1', type: 'transcription', processedRecordingId: 'rec-a', startTimeInSeconds: 1, endTimeInSeconds: 2 }];
  const page = globalThis.waveformPage = {
    lanes, region, toolbar,
    playback: { reviewActionId: 'task-one', isCurrent: () => true, recordingTracks, waves: lanes.map(lane => lane.wave),
      waveTracks: lanes.map(lane => ({ trackId: lane.track.id, wave: lane.wave })), setZoom() {}, seekToTime() {} },
    trackBindings: { reviewActionId: 'task-one', isCurrent: () => true,
      tracks: recordingTracks.map(track => ({ ...track, collapsed: false, verticalZoom: 1, adjustVerticalZoom() {} })) },
    transcript: { reviewActionId: 'task-one', annotations, tracks: recordingTracks },
    annotationBindings: { annotations }
  };
  return page;
}

const services = new Map();
pageWindow.BabelMods = { unsafe: { services: {
  provide(id, service) { services.set(id, service); return { dispose() { services.delete(id); } }; },
  invoke(id, method, ...args) {
    if (!services.has(id)) throw new Error(`Service ${id} is unavailable`);
    return services.get(id)[method](...args);
  }
} } };

let page = buildPage();
// The real MAIN bridge, as injected by Helper's waveform features.
await bundle('src/site/page-waveforms.ts');

/** The runner's waitFor contract: evaluate after every wake, or onTimeout() at the (shortened) deadline. */
function context({ deadline = Infinity } = {}) {
  return {
    reviewActionId: 'task-one', readOnly: false, mode: 'native', route: 'task',
    documentRef: pageDocument, windowRef: pageWindow, session: {}, playback: page.playback, waves: [],
    cancelled: false, progress() {},
    waitFor(evaluate, deadlineMs, onTimeout, attach = () => []) {
      return new Promise((resolve, reject) => {
        let done = false;
        const releases = [];
        const finish = action => { if (done) return; done = true; clearTimeout(timer); releases.forEach(release => release()); action(); };
        const wake = () => {
          if (done) return;
          let value;
          try { value = evaluate(); } catch (error) { finish(() => reject(error)); return; }
          if (value !== undefined) finish(() => resolve(value));
        };
        const timer = setTimeout(() => finish(() => resolve(onTimeout())), Math.min(deadlineMs, deadline));
        releases.push(...attach(wake));
        wake();
      });
    }
  };
}

async function reset(t) {
  page = buildPage();
  t.after(() => { page = buildPage(); });
}

test('every declared waveform check has a probe and an audio-phase spec', () => {
  assert.deepEqual(Object.keys(probes).sort(), Object.keys(WAVEFORM_COMPAT_CHECKS).sort());
  for (const spec of Object.values(WAVEFORM_COMPAT_CHECKS)) assert.equal(spec.phase, 'audio');
});

test('sync lane query: MAIN answers during dispatch, ignores stale replies and leaves no attribute', async () => {
  // Only this test's responder answers here.
  pageWindow.__babelHelperMagnifierBridge.dispose();
  const host = new FakeElement();
  host.parentRoot = pageDocument;
  pageDocument.children.push(host);
  try {
    const own = [];
    const dispose = installWaveformQueryResponder(pageWindow, target => {
      own.push(target);
      if (target.throws) throw new Error('resolver failed');
      return target.lane ?? null;
    });
    host.lane = { trackId: 'rec-x', pixelsPerSecond: 42.5 };
    assert.deepEqual(queryWaveformLane(host), { trackId: 'rec-x', pixelsPerSecond: 42.5 });
    assert.equal(own.at(-1), host, 'MAIN resolves the element the isolated side dispatched on');
    assert.equal(host.getAttribute('data-babel-helper-waveform-query'), null);
    host.lane = { trackId: '', pixelsPerSecond: 1 };
    assert.equal(queryWaveformLane(host), null, 'a lane without a recording ID is no lane');
    host.throws = true;
    assert.equal(queryWaveformLane(host), null, 'a throwing resolver answers null, never a stale value');
    dispose();
    host.throws = false;
    host.setAttribute('data-babel-helper-waveform-query', JSON.stringify({ id: 'waveform-query-1', lane: { trackId: 'stale', pixelsPerSecond: 1 } }));
    assert.equal(queryWaveformLane(host), null, 'no responder: a stale attribute from another request is ignored');
    host.remove();
    assert.equal(queryWaveformLane(host), null, 'detached hosts are never queried');
  } finally {
    host.remove();
    await bundle('src/site/page-waveforms.ts', true);
  }
});

test('the isolated timeline query reaches the real MAIN bridge for each lane (finding 6)', () => {
  for (const { host, track } of page.lanes) {
    assert.deepEqual(queryWaveformLane(host), { trackId: track.id, pixelsPerSecond: 50 });
  }
  assert.equal(queryWaveformLane(page.toolbar), null, 'a non-waveform element has no lane');
});

test('every waveform probe passes on a compatible page without touching players or the page', async () => {
  const before = pageDocument.querySelectorAll('div').map(node => [...node.attributes]);
  listenerErrors.length = 0;
  for (const [id, probe] of Object.entries(probes)) {
    const outcome = await probe(context());
    assert.equal(outcome.status, 'pass', `${id}: ${outcome.detail} ${outcome.debug ?? ''}`);
  }
  assert.ok(page.lanes.every(lane => lane.wave.listenerCount() === 0), 'every probe listener was removed');
  assert.deepEqual(pageDocument.querySelectorAll('div').map(node => [...node.attributes]), before, 'no attribute changed');
  assert.deepEqual(listenerErrors, []);
});

test('waveform-site fails when a host maps to another recording or the bridge never answers', async t => {
  await reset(t);
  page.lanes[0].host.__reactFiber$test.memoizedProps.track.id = 'rec-other';
  assert.equal((await probes['waveform-site'](context())).detail, 'Helper couldn’t match a waveform to its speaker.');
  page = buildPage();
  const bridge = pageWindow.__babelHelperMagnifierBridge;
  bridge.dispose();
  try {
    const outcome = await probes['waveform-site'](context({ deadline: 20 }));
    assert.equal(outcome.detail, 'Helper’s waveform tools didn’t load.');
  } finally {
    await bundle('src/site/page-waveforms.ts', true);
  }
  assert.ok(pageWindow.__babelHelperMagnifierBridge);
});

test('waveform-site waits for the bridge to load, then checks it reports this task', async t => {
  await reset(t);
  pageWindow.__babelHelperMagnifierBridge.dispose();
  const pending = probes['waveform-site'](context());
  await bundle('src/site/page-waveforms.ts', true);
  assert.equal((await pending).status, 'pass');
  page.playback.reviewActionId = 'task-two';
  const outcome = await probes['waveform-site'](context());
  assert.equal(outcome.detail, 'The task reloaded during the check. Run it again.');
});

test('timeline selection fails on unreadable segment times or a missing selection service', async t => {
  await reset(t);
  page.region.children[0].textContent = '';
  assert.equal((await probes['timeline-selection'](context())).detail, 'Helper couldn’t read segment times on the timeline.');
  page = buildPage();
  const service = services.get('page.magnifier');
  // Babel's page services without the selection check the timestamp bridge relies on.
  services.set('page.magnifier', { ...service, validateSelectionTarget: undefined });
  try {
    assert.equal((await probes['timeline-selection'](context())).detail, 'Helper couldn’t check timeline selections before editing.');
  } finally {
    services.set('page.magnifier', service);
  }
});

test('timeline selection and double-click fail when segments in view are not rendered', async t => {
  await reset(t);
  page.region.remove();
  assert.equal((await probes['timeline-selection'](context({ deadline: 20 }))).detail, 'Helper couldn’t find segments on the timeline.');
  assert.equal((await probes['timeline-double-click'](context({ deadline: 20 }))).detail, 'Helper couldn’t find segments on the timeline.');
  page.annotationBindings.annotations = [];
  const outcome = await probes['timeline-double-click'](context());
  assert.equal(outcome.status, 'pass');
  assert.match(outcome.debug, /unverified/, 'an empty viewport is reported as unproven, not silently passed');
});

test('selection loop fails when a player event gives no disposer', async t => {
  await reset(t);
  const wave = page.lanes[1].wave;
  wave.on = () => undefined;
  const outcome = await probes['selection-loop'](context());
  assert.equal(outcome.detail, 'Helper can’t stop listening to the player after a loop.');
  assert.match(outcome.debug, /timeupdate/);
});

test('silence detection fails without decoded audio or exported peaks', async t => {
  await reset(t);
  const wave = page.lanes[0].wave;
  wave.decoded = null;
  assert.equal((await probes['waveform-audio'](context())).status, 'pass', 'exported peaks are the runtime fallback');
  wave.exportPeaks = () => [];
  assert.equal((await probes['waveform-audio'](context({ deadline: 20 }))).detail, 'Helper couldn’t read the audio behind a waveform.');
});

test('waveform tools wait for a lane that is still loading its audio, then pass on its ready event', async t => {
  await reset(t);
  const wave = page.lanes[0].wave;
  const decoded = wave.decoded, exportPeaks = wave.exportPeaks;
  wave.decoded = null;
  wave.exportPeaks = () => [];
  const pending = Promise.all(['waveform-audio', 'magnifier', 'minimap'].map(id => probes[id](context())));
  await new Promise(resolve => setImmediate(resolve));
  wave.decoded = decoded;
  wave.exportPeaks = exportPeaks;
  for (const listener of [...(wave.listeners.get('ready') ?? [])]) listener();
  for (const outcome of await pending) assert.equal(outcome.status, 'pass', outcome.detail);
  assert.equal(wave.listenerCount(), 0, 'the wait releases every player listener');
});

test('timeline zoom fails without the slider or the native zoom callback', async t => {
  await reset(t);
  delete page.playback.setZoom;
  assert.equal((await probes['timeline-zoom'](context())).detail, 'Helper can’t set Babel’s zoom.');
  page = buildPage();
  page.toolbar.children[0].setAttribute('aria-valuemax', '4000');
  assert.equal((await probes['timeline-zoom'](context())).detail, 'Helper couldn’t find Babel’s zoom slider.');
});

test('waveform height fails on missing slider limits or a lane heading for another speaker', async t => {
  await reset(t);
  delete page.lanes[0].slider.__reactFiber$test.memoizedProps.step;
  assert.equal((await probes['waveform-scale'](context())).detail, 'Helper couldn’t read a height slider’s range.');
  page = buildPage();
  page.lanes[1].slider.parentElement.children[0].textContent = 'Speaker 9';
  assert.equal((await probes['waveform-scale'](context())).detail, 'Helper couldn’t tell which speaker a height slider belongs to.');
});

test('magnifier and minimap fail on their own Babel dependencies', async t => {
  await reset(t);
  page.lanes[0].host.shadowRoot.children.pop();
  assert.equal((await probes.magnifier(context())).detail, 'Helper couldn’t find the parts of a waveform the magnifier follows.');
  page = buildPage();
  page.toolbar.setAttribute('class', 'flex items-center gap-2');
  assert.equal((await probes.minimap(context())).detail, 'Helper couldn’t find the toolbar the minimap goes in.');
});

test('segment tooltip probe requires the label tooltip in the light DOM with a span', async t => {
  await reset(t);
  const tooltip = pageDocument.querySelector('.wavesurfer-region-label-tooltip');
  tooltip.remove();
  page.lanes[0].host.shadowRoot.append(tooltip);
  assert.equal((await probes['region-label-tooltip'](context())).detail, 'Babel moved segment tooltips where Helper’s style can’t reach them.');
  page = buildPage();
  pageDocument.querySelector('.wavesurfer-region-label-tooltip').children.length = 0;
  assert.equal((await probes['region-label-tooltip'](context())).detail, 'Helper couldn’t find the text in Babel’s segment tooltips.');
});

test('probes that need a visible waveform say so when every lane is hidden', async t => {
  await reset(t);
  for (const lane of page.lanes) lane.host.hidden = true;
  assert.equal((await probes.minimap(context())).detail, 'No waveform is showing. Show a speaker track and run the check again.');
});
