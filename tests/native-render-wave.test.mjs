import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import ts from 'typescript';
import { nativeFactoryOptions, nativeFactorySource, nativeTimelineModuleId, nativeRegionsModuleId, nativeWaveModuleId, nativeStreamingModuleId } from './fixtures/native-factory-source.mjs';
import { nativeCapture } from './fixtures/native-render-capture.mjs';

const bundle = await build({ entryPoints: ['src/content/native-render-wave.ts'], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { createNativeWaveAdapters } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
function nativeClass(id) {
  const exports = {};
  const require = () => { throw new Error('Unexpected native dependency'); };
  require.d = (target, entries) => { for (const [key, value] of Object.entries(entries)) Object.defineProperty(target, key, { get: value }); };
  // Only the test oracle evaluates captured native source.
  new Function(`return (${nativeFactorySource(id)})`)()({}, exports, require);
  return exports.A;
}
function nativeNode(id, accepts) {
  const ast = ts.createSourceFile('native.js', nativeFactorySource(id), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const matches = [];
  const visit = node => { if (accepts(node, node.getText(ast))) matches.push(node.getText(ast)); ts.forEachChild(node, visit); };
  visit(ast);
  assert.ok(matches.length, 'Captured native boundary exists');
  return matches.sort((left, right) => left.length - right.length)[0];
}
const editorCapture = nativeFactoryOptions.skip ? undefined : nativeCapture();
// The compiled tracks hook creates one wave per track; the workbench's track initializer
// (a compiled scope kept in a ref) hands it the per-track handlers, onTimeUpdate among them.
const createNode = nativeFactoryOptions.skip ? undefined : editorCapture.one(node => ts.isArrowFunction(node) && editorCapture.hasMembers(node, 'onTimeUpdate', 'onReady') && editorCapture.hasProperties(node, 'wavesurfer', 'regions'));
const timeNode = nativeFactoryOptions.skip ? undefined : editorCapture.one(node => ts.isArrowFunction(node) && ts.isPropertyAssignment(node.parent) && node.parent.name.text === 'onTimeUpdate' && editorCapture.hasMembers(node, 'recordTime', 'getRegions'));
const initNode = nativeFactoryOptions.skip ? undefined : editorCapture.one(node => ts.isArrowFunction(node) && node !== timeNode && node.pos <= timeNode.pos && timeNode.end <= node.end && editorCapture.hasProperties(node, 'onReady'));
const currentTimeSource = nativeFactoryOptions.skip ? undefined : timeNode.getText(editorCapture.ast);
function transformCurrent(visitor, printOptions = {}) {
  const ast = ts.createSourceFile('current-time.js', `(${currentTimeSource})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const transformed = ts.transform(ast, [context => root => {
    const visit = node => visitor(node, child => ts.visitEachChild(child, visit, context));
    return ts.visitNode(root, visit);
  }]);
  try {
    return ts.createPrinter(printOptions).printNode(ts.EmitHint.Expression, transformed.transformed[0].statements[0].expression.expression, ast);
  } finally { transformed.dispose(); }
}
const scrollSource = nativeFactoryOptions.skip ? undefined : nativeNode(nativeWaveModuleId, node => ts.isMethodDeclaration(node) && node.name.getText() === 'scrollIntoView');
const nativeScroll = nativeFactoryOptions.skip ? undefined : new Function(`return ({${scrollSource}}).scrollIntoView`)();
const waveCapture = nativeFactoryOptions.skip ? undefined : nativeCapture(nativeWaveModuleId);
const signalNode = nativeFactoryOptions.skip ? undefined : waveCapture.one(node => ts.isFunctionDeclaration(node) && waveCapture.hasProperties(node, 'subscribe') && waveCapture.hasMembers(node, 'is', 'forEach', 'set', 'add', 'delete'));
const nativeSignal = nativeFactoryOptions.skip ? undefined : waveCapture.evaluate(signalNode);
function evaluate(source, scope) { return new Function(...Object.keys(scope), `return (${source})`)(...Object.values(scope)); }
/** Workbench state the track initializer only passes through: callable, iterable, writable, inert. */
const inert = new Proxy(function() {}, {
  get: (_target, key) => key === Symbol.iterator ? function* () {} : key === 'then' ? undefined : inert,
  apply: () => inert, construct: () => inert, set: () => true
});
const withInert = values => new Proxy(values, { get: (target, key) => key in target ? target[key] : inert });
/** Evaluates the track initializer's source over the workbench: named values, and inert state for the rest. */
function evaluateInit(source, values) {
  const scope = new Proxy(values, {
    has: (_target, key) => typeof key === 'string' && !(key in globalThis),
    get: (target, key) => key === Symbol.unscopables ? undefined : key in target ? target[key] : inert
  });
  return new Function('scope', `with (scope) return (${source});`)(scope);
}

class Emitter {
  listeners = new Map();
  on(name, callback) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(callback);
    return () => this.listeners.get(name).delete(callback);
  }
  once(name, callback) { const release = this.on(name, (...args) => { release(); callback(...args); }); return release; }
  emit(name, ...args) { for (const callback of this.listeners.get(name) || []) callback(...args); }
  count(name) { return this.listeners.get(name)?.size || 0; }
}
class Element {
  style = { setProperty(name, value) { this[name] = value; } };
  children = [];
  attributes = {};
  clientWidth = 1000;
  scrollWidth = 1000;
  parentElement = null;
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name]; }
  appendChild(element) { element.remove(); element.parentElement = this; this.children.push(element); return element; }
  removeChild(element) { element.remove(); }
  remove() { if (this.parentElement) this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1); this.parentElement = null; }
  addEventListener() {}
  removeEventListener() {}
  querySelector() { return null; }
  cloneNode() { const element = new Element(); Object.assign(element.style, this.style); return element; }
  getBoundingClientRect() { return { left: 0, right: this.clientWidth, width: this.clientWidth, height: 20 }; }
}
let globals;
beforeEach(() => {
  globals = new Map(['document', 'Node', 'HTMLElement', 'matchMedia'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  globalThis.Node = Element;
  globalThis.HTMLElement = Element;
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.document = { createElement: () => new Element(), createElementNS: () => new Element(), documentElement: new Element(), addEventListener() {}, removeEventListener() {} };
});
afterEach(() => { for (const [key, descriptor] of globals) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; } });
const defer = () => new Promise(resolve => setTimeout(resolve, 5));
function waveFixture() {
  const wave = new Emitter(), wrapper = new Element();
  return Object.assign(wave, { left: 0, width: 100, duration: 100,
    getWrapper: () => wrapper, getDuration() { return this.duration; }, getWidth() { return this.width; }, getScroll() { return this.left; },
    getDecodedData: () => ({ numberOfChannels: 1 }), getCurrentTime: () => 0, play() {},
    getVolume: () => 1, isPlaying: () => true, getPlaybackRate: () => 1
  });
}
function addRegion(plugin, id, start, end) { return plugin.addRegion({ id, start, end, drag: false, resize: false }); }
function notice(notices, boundary, state) { return notices.some(value => value.boundary === boundary && value.state === state); }

// The harness isolates browser/media construction; real captured region and timeline
// constructors and the renderer method still execute unchanged inside the adapters.
class WaveHarness extends Emitter {
  static creates = 0;
  static create(options) { this.creates++; return new WaveHarness(options); }
  constructor(options) {
    super(); Object.assign(this, waveFixture()); this.options = options;
    this.renderer = { scrollContainer: { scrollLeft: 0, clientWidth: 100, scrollWidth: 1000 }, options, isDragging: false, scrollIntoView: nativeScroll };
    for (const plugin of options.plugins) if (plugin.getRegions) this.registerPlugin(plugin);
  }
  registerPlugin(plugin) { plugin._init(this); return plugin; }
  load() { this.emit('ready'); return Promise.resolve(); }
  getDuration() { return this.duration; }
  getCurrentTime() { return 0; }
  getWrapper() { return this.wrapper; }
  zoom() {}
  destroy() { for (const plugin of this.options.plugins) plugin.destroy?.(); this.emit('destroy'); }
}
function editorFixture(adapter, Wave = WaveHarness, options = {}) {
  const Regions = nativeClass(nativeRegionsModuleId), Timeline = nativeClass(nativeTimelineModuleId), tracks = { current: {} }, effects = [];
  const trackId = options.trackId ?? 'track', trackIds = options.trackIds ?? [trackId];
  const playback = Object.fromEntries(trackIds.map(id => [id, { playing: true, volume: 1, rate: 1, duration: 100 }]));
  const player = id => ({
    isPlaying: () => playback[id].playing, getVolume: () => playback[id].volume,
    getPlaybackRate: () => playback[id].rate, getDuration: () => playback[id].duration
  });
  for (const id of trackIds) tracks.current[id] = { wavesurfer: player(id) };
  const adaptImport = value => options.optimized === false ? value : adapter.adaptImport(value);
  const imported = (id, value) => {
    const declaration = editorCapture.one(node => ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.arguments[0] && ts.isNumericLiteral(node.initializer.arguments[0]) && Number(node.initializer.arguments[0].text) === id);
    return [declaration.name, value];
  };
  const trackWrite = editorCapture.one(node => ts.isElementAccessExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'current' && ts.isBinaryExpression(node.parent) && node.parent.left === node && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken, createNode);
  const clockWrite = editorCapture.one(node => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isNewExpression(node.right) && ts.isPropertyAccessExpression(node.left), createNode);
  const setterCall = editorCapture.one(node => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments.length === 1 && ts.isArrowFunction(node.arguments[0]), createNode);
  const wheelSetter = editorCapture.one(node => ts.isCallExpression(node) && node.arguments[1] && ts.isStringLiteral(node.arguments[1]) && node.arguments[1].text === 'onWheel', createNode);
  const wheelFactory = editorCapture.one(node => ts.isCallExpression(node) && ts.isIdentifier(node.expression), wheelSetter);
  const plugin = () => ({ A: { create: () => ({}) } });
  const nativeInit = editorCapture.evaluate(createNode, editorCapture.bindings([
    [trackWrite.expression.expression, tracks], [clockWrite.left.expression, { current: null }],
    [setterCall.expression, updater => effects.push(['state', typeof updater])],
    imported(nativeRegionsModuleId, adaptImport({ A: Regions })), imported(nativeTimelineModuleId, adaptImport({ A: Timeline })), imported(nativeWaveModuleId, adaptImport({ A: Wave })),
    // Zoom, hover and spectrogram plugins.
    imported(26479, plugin()), imported(21236, plugin()), imported(26375, plugin()),
    // This oracle isolates browser/media construction and transport bytes, not native wave callbacks.
    // Streamed SoundTouch playback itself is exercised by the current-native browser smoke.
    imported(nativeStreamingModuleId, { hj: () => clockMedia(), J$: class {}, SM: () => ({ cancel() {}, fullyLoaded: new Promise(() => {}) }) }),
    [wheelFactory.expression, () => () => {}]
  ]));
  const excluded = { id: 'loop', prefix: 'overlay-' }, playFromTime = () => {};
  const clock = { update: time => effects.push(['clock', time]) };
  const coverage = {
    recordTime: (...args) => effects.push(['coverage', ...args]),
    recordEligible: regions => effects.push(['eligible', ...regions.map(region => region.id)]),
    setTrackDuration: (...args) => effects.push(['duration', ...args])
  };
  const active = (...args) => effects.push(['active', ...args]), loop = (...args) => effects.push(['loop', ...args]);
  const excludes = id => id.startsWith(excluded.prefix);
  const recordCall = editorCapture.member(timeNode, 'recordTime').parent;
  const leader = editorCapture.one(node => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'find' && editorCapture.hasMembers(node, 'isPlaying'), timeNode);
  const trackTable = editorCapture.one(node => ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && ts.isIdentifier(node.argumentExpression), leader).expression;
  // The compiled workbench hoists the eligibility predicate out of the callback: `.filter(predicate)`,
  // where the predicate compares ids with the overlay id and asks the prefix test. Both stay native.
  const eligibility = editorCapture.member(timeNode, 'filter').parent.arguments[0];
  const eligibilityDeclaration = editorCapture.declaration(eligibility);
  const excludedId = editorCapture.one(node => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken && ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'id', eligibilityDeclaration);
  const exclusionCall = editorCapture.one(node => ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken && ts.isCallExpression(node.operand) && ts.isIdentifier(node.operand.expression), eligibilityDeclaration).operand;
  // `options.predicate` replaces the hoisted function with equivalent or changed source over the same closure.
  const eligibleRegion = options.predicate === undefined
    ? editorCapture.evaluate(eligibilityDeclaration, editorCapture.bindings([[excludedId.right, 'loop'], [exclusionCall.expression, excludes]]))
    : evaluate(options.predicate, { overlay: 'loop', isOverlay: excludes, other: { id: 'other' } });
  const activeCall = editorCapture.one(node => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments.length === 2 && ts.isPropertyAccessExpression(node.arguments[0]) && node.arguments[0].name.text === 'id', timeNode);
  const loopCall = editorCapture.one(node => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments.length === 5 && ts.isPropertyAccessExpression(node.arguments[4]) && node.arguments[4].name.text === 'playFromTime', timeNode);
  // eV(track, container, handlers, spectrogramContainer, spectrogramHeight(nK, mode, height), readOnly, height)
  const createCall = editorCapture.one(node => ts.isCallExpression(node) && node.arguments.length === 7 && ts.isObjectLiteralExpression(node.arguments[2]), initNode);
  const spectrogram = createCall.arguments[4];
  const containers = initNode.body.statements[0].declarationList.declarations[0].initializer.expression.expression;
  const name = reference => reference.getText(editorCapture.ast);
  const workbench = {
    [name(containers)]: { current: Object.fromEntries(trackIds.map(id => [id, new Element()])) },
    [name(createCall.expression)]: nativeInit,
    [name(spectrogram.arguments[0])]: false, [name(spectrogram.arguments[1])]: 'transcription',
    [name(createCall.arguments[5])]: true, [name(createCall.arguments[6])]: 150,
    [name(leader.expression.expression)]: trackIds, [name(trackTable)]: tracks.current,
    [name(editorCapture.member(timeNode, 'update').expression)]: clock, [name(recordCall.expression.expression)]: coverage,
    [name(eligibility)]: eligibleRegion,
    [name(activeCall.expression)]: active, [name(loopCall.expression)]: loop,
    [name(editorCapture.member(timeNode, 'playFromTime').expression)]: withInert({ playFromTime }),
    ...options.scope
  };
  const initSource = name(initNode), offset = initNode.getStart(editorCapture.ast);
  const source = options.source === undefined ? initSource
    : initSource.slice(0, timeNode.getStart(editorCapture.ast) - offset) + options.source + initSource.slice(timeNode.end - offset);
  // Babel's `useRef(init)` at mount, the effect's `ref.current = init`, then the track effect's `ref.current(track)`.
  const nativeCreate = evaluateInit(source, workbench), ref = { current: nativeCreate };
  if (options.optimized !== false) adapter.adaptRef(ref);
  ref.current = nativeCreate;
  const create = ref.current;
  const track = { id: trackId, label: 'Native', colors: { wave: 'blue', progress: 'red', region: 'gray' }, audioUrl: '/native.wav' };
  ref.current(track);
  const result = tracks.current[trackId];
  if (Wave === WaveHarness) Object.assign(result.wavesurfer, player(trackId));
  return { result, plugin: result.plugins.regions, wave: result.wavesurfer, ref, create, nativeCreate,
    effects, excluded, tracks, playback, playFromTime };
}

function clockMedia() {
  const media = new Emitter();
  return Object.assign(media, {
    currentTime: 0, duration: 100, volume: 1, muted: false, playbackRate: 1, paused: true, ended: false,
    pauseCalls: 0, playCalls: 0,
    addEventListener: media.on, removeEventListener(name, callback) { this.listeners.get(name)?.delete(callback); },
    play() { this.playCalls++; this.paused = false; this.emit('play'); return Promise.resolve(); },
    pause() { this.pauseCalls++; if (!this.paused) { this.paused = true; this.emit('pause'); } }
  });
}
function clockWave(options = { plugins: [] }) {
  const NativeWave = nativeClass(nativeWaveModuleId), Player = Object.getPrototypeOf(NativeWave);
  const wave = new Player({ media: clockMedia() }), wrapper = new Element();
  // Keep the captured player, signals, reactive effects and event methods intact;
  // only isolate DOM rendering and the browser's RAF scheduling.
  Object.setPrototypeOf(wave, NativeWave.prototype);
  Object.assign(wave, {
    options, plugins: [], subscriptions: [], mediaSubscriptions: [], reactiveCleanups: [],
    decodedData: null, stopAtPosition: null,
    renderer: Object.assign(new Emitter(), {
      options, scrollContainer: { scrollLeft: 0, clientWidth: 100, scrollWidth: 1000 }, isDragging: false,
      scrollIntoView: nativeScroll, renderProgress() {}, getWrapper: () => wrapper,
      getWidth: () => 100, getScroll: () => 0, destroy() {}
    }),
    timer: Object.assign(new Emitter(), { start() {}, stop() {}, destroy() {} }),
    load() { this.emit('ready'); return Promise.resolve(); },
    wavesurferState: {
      currentTime: wave.currentTimeSignal, isPlaying: wave.isPlayingSignal, isSeeking: wave.seekingSignal,
      duration: wave.durationSignal, isReady: nativeSignal(false), zoom: nativeSignal(0)
    }
  });
  wave.initPlayerEvents(); wave.initTimerEvents(); wave.initReactiveState();
  for (const plugin of options.plugins) if (plugin.getRegions) wave.registerPlugin(plugin);
  return wave;
}
const ClockWaveHarness = nativeFactoryOptions.skip ? undefined : class ClockWaveHarness extends WaveHarness {
  static create(options) { return clockWave(options); }
}

test('native pause refreshes the reactive clock before editor and pause consumers can rewind', nativeFactoryOptions, async () => {
  const notices = [], adapter = createNativeWaveAdapters(value => notices.push(value));
  const fixture = editorFixture(adapter, ClockWaveHarness);
  const { wave, plugin, effects } = fixture, media = wave.getMediaElement();
  addRegion(plugin, 'initial', 0, 1); addRegion(plugin, 'paused', 1, 2);
  const times = [], pauseTimes = [];
  wave.on('timeupdate', time => times.push(time));
  wave.on('pause', () => pauseTimes.push(wave.currentTimeSignal.value));
  const updateProgress = Object.getPrototypeOf(wave).updateProgress, pause = Object.getPrototypeOf(wave).pause;
  for (const time of [1.53, 1.75]) {
    const previous = wave.currentTimeSignal.value;
    await wave.play();
    media.currentTime = time; wave.timer.emit('tick');
    assert.equal(wave.currentTimeSignal.value, previous, 'Captured RAF emits live time but leaves its signal stale');
    assert.equal(times.at(-1), time);
    assert.deepEqual(effects.findLast(value => value[0] === 'active'), ['active', 'track', 'paused']);
    times.length = 0; pauseTimes.length = 0; effects.length = 0;
    wave.pause();
    assert.equal(wave.currentTimeSignal.value, time);
    assert.deepEqual(times, [time, time], 'Signal refresh and native pause both publish only the stopped clock');
    assert.ok(pauseTimes.length > 0);
    assert.ok(pauseTimes.every(value => value === time));
    assert.ok(effects.filter(value => value[0] === 'active').every(value => value[2] === 'paused'));
    assert.ok(effects.filter(value => value[0] === 'clock').every(value => value[1] === time));
  }
  assert.equal(media.pauseCalls, 2);
  assert.equal(media.playCalls, 2);
  assert.equal(wave.updateProgress, updateProgress, 'No per-frame hook');
  assert.equal(wave.pause, pause, 'No replacement or duplicate playback command');
  assert.ok(notice(notices, 'wave-pause-clock', 'installed'));
  adapter.release(); await defer(); wave.destroy();
});

test('pause clock correction follows direct media stops and replacement, and releases with its instance', nativeFactoryOptions, async () => {
  const adapter = createNativeWaveAdapters(() => {}), wave = clockWave(), originalSet = wave.isPlayingSignal.set;
  class Wave extends ClockWaveHarness { static create() { return wave; } }
  adapter.adaptImport({ Wave }).Wave.create();
  assert.notEqual(wave.isPlayingSignal.set, originalSet);
  await wave.media.play(); wave.media.currentTime = 3.25; wave.media.pause();
  assert.equal(wave.currentTimeSignal.value, 3.25, 'Direct media pause bypasses wave.pause');
  const replacement = clockMedia();
  wave.setMediaElement(replacement);
  await replacement.play(); replacement.currentTime = 100; replacement.paused = true; replacement.ended = true;
  const times = [];
  wave.on('timeupdate', time => times.push(time));
  replacement.emit('ended');
  assert.equal(wave.currentTimeSignal.value, 100);
  assert.ok(times.length > 0 && times.every(time => time === 100));
  assert.equal(replacement.pauseCalls, 0, 'Ended does not issue a pause or seek command');
  wave.destroy();
  assert.equal(wave.isPlayingSignal.set, originalSet);
  adapter.release();

  const released = createNativeWaveAdapters(() => {}), live = clockWave(), liveSet = live.isPlayingSignal.set;
  class Live extends ClockWaveHarness { static create() { return live; } }
  released.adaptImport({ Live }).Live.create();
  released.release();
  assert.equal(live.isPlayingSignal.set, liveSet);
  await live.media.play(); live.media.currentTime = 8; live.media.pause();
  assert.equal(live.currentTimeSignal.value, 0, 'Release restores native signal behavior');
  live.destroy();
});

test('pause clock contracts decline changed or locked setters and preserve newer owners on release', nativeFactoryOptions, () => {
  for (const mode of ['changed', 'locked', 'newer']) {
    const notices = [], adapter = createNativeWaveAdapters(value => notices.push(value)), wave = clockWave();
    const nativeSet = wave.isPlayingSignal.set;
    if (mode === 'changed') wave.isPlayingSignal.set = function(value) { return nativeSet.call(this, value); };
    if (mode === 'locked') Object.defineProperty(wave.isPlayingSignal, 'set', { configurable: false, writable: false });
    const before = wave.isPlayingSignal.set;
    class Wave extends ClockWaveHarness { static create() { return wave; } }
    adapter.adaptImport({ Wave }).Wave.create();
    if (mode === 'newer') {
      let reads = 0;
      const newer = () => { reads++; return nativeSet; };
      Object.defineProperty(wave.isPlayingSignal, 'set', { configurable: true, get: newer });
      adapter.release();
      assert.equal(reads, 0);
      assert.equal(Object.getOwnPropertyDescriptor(wave.isPlayingSignal, 'set').get, newer);
    } else {
      assert.equal(wave.isPlayingSignal.set, before);
      assert.ok(notice(notices, 'wave-pause-clock', 'unsupported'));
      assert.ok(notice(notices, 'wave-scroll', 'installed'), 'Only the changed boundary is disabled');
      adapter.release();
    }
    wave.destroy();
  }
});

test('factory-local native class facades preserve constructors, initialization and unrelated exports', nativeFactoryOptions, async () => {
  const notices = [], adapter = createNativeWaveAdapters(value => notices.push(value));
  const Regions = nativeClass(nativeRegionsModuleId), Timeline = nativeClass(nativeTimelineModuleId);
  const regionsPrototype = Regions.prototype.virtualAppend, timelinePrototype = Timeline.prototype.updateVisibleNotches;
  const exports = Object.freeze({ renamedRegions: Regions, unrelated: () => 'native' });
  const facade = adapter.adaptImport(exports);
  assert.notEqual(facade, exports);
  assert.equal(adapter.adaptImport(exports), facade);
  assert.equal(facade.unrelated, exports.unrelated);
  const plugin = facade.renamedRegions.create({ custom: 'untouched' });
  const constructed = new facade.renamedRegions({ other: true });
  assert.ok(plugin instanceof Regions);
  assert.ok(constructed instanceof Regions);
  assert.equal(plugin.options.custom, 'untouched');
  assert.equal(Regions.prototype.virtualAppend, regionsPrototype);
  const timeline = adapter.adaptImport({ renamedTimeline: Timeline }).renamedTimeline.create({ height: 37 });
  assert.ok(timeline instanceof Timeline);
  assert.equal(timeline.options.height, 37);
  assert.equal(Timeline.prototype.updateVisibleNotches, timelinePrototype);
  const wave = waveFixture(); plugin._init(wave);
  assert.equal(plugin.regionsContainer.parentElement, wave.getWrapper());
  assert.equal(wave.count('ready'), 1);
  addRegion(plugin, 'visible', 0, 2);
  addRegion(plugin, 'hidden', 50, 52);
  await Promise.resolve();
  assert.equal(wave.count('scroll'), 1);
  assert.equal(plugin.regions[0].element.parentElement, plugin.regionsContainer);
  assert.equal(plugin.regions[1].element.parentElement, null);
  wave.left = 500; wave.emit('scroll');
  assert.equal(plugin.regions[0].element.parentElement, null);
  assert.equal(plugin.regions[1].element.parentElement, plugin.regionsContainer);
  assert.ok(notice(notices, 'wave-regions-viewport', 'installed'));
  assert.ok(notice(notices, 'wave-regions-events', 'installed'));
  assert.ok(notice(notices, 'wave-timeline', 'installed'));
  adapter.release(); await defer();
  assert.equal(plugin.virtualAppend, regionsPrototype);
  assert.equal(timeline.updateVisibleNotches, timelinePrototype);
  assert.equal(wave.count('scroll'), 2, 'Release reinstates the native per-region listeners');
  wave.left = 0; wave.emit('scroll');
  assert.equal(plugin.regions[0].element.parentElement, plugin.regionsContainer);
  assert.equal(plugin.regions[1].element.parentElement, null);
  plugin.destroy(); constructed.destroy(); timeline.destroy();
  assert.equal(wave.count('scroll'), 0);
});

test('native event callback keeps overlap order, marker endpoints and private previous state through release', nativeFactoryOptions, async () => {
  const run = async optimized => {
    const adapter = createNativeWaveAdapters(() => {}), Regions = nativeClass(nativeRegionsModuleId);
    const Plugin = optimized ? adapter.adaptImport({ arbitrary: Regions }).arbitrary : Regions;
    const plugin = Plugin.create(), wave = waveFixture(), events = [];
    plugin._init(wave);
    for (const [id, start, end] of [['first', 1, 4], ['second', 0, 2], ['point', 3, 3]]) addRegion(plugin, id, start, end);
    plugin.on('region-in', region => events.push(['in', region.id]));
    plugin.on('region-out', region => events.push(['out', region.id]));
    for (const time of [0, 1, 2, 2.01, 3, 3.05]) wave.emit('timeupdate', time);
    adapter.release();
    for (const time of [3.051, 4, 4.1, 1, 1]) wave.emit('timeupdate', time);
    assert.equal(Object.hasOwn(plugin.regions, 'filter'), false);
    await defer(); plugin.destroy();
    assert.equal(wave.count('timeupdate'), 0);
    return events;
  };
  assert.deepEqual(await run(true), await run(false));
});

test('indexed native callbacks retain coverage, clock, loop, active setter and current exclusion closures', nativeFactoryOptions, async () => {
  const notices = [], adapter = createNativeWaveAdapters(value => notices.push(value)), fixture = editorFixture(adapter);
  const { plugin, wave, effects } = fixture;
  assert.notEqual(fixture.create, fixture.nativeCreate);
  assert.equal(fixture.ref.current, fixture.create, 'Every read of the initializer ref yields one adapted callback');
  assert.equal(fixture.tracks.current.track, fixture.result);
  wave.emit('ready', 100);
  for (const values of [['first', 2, 8], ['second', 0, 4], ['loop', 0, 100], ['overlay-a', 0, 100], ['last', 4, 6], ['overlay-tail', 50, 60]]) addRegion(plugin, ...values);
  const expected = time => {
    const eligible = plugin.regions.filter(region => region.id !== 'loop' && !region.id.startsWith(fixture.excluded.prefix));
    return eligible.find(region => time >= region.start && time < region.end) || eligible.find(region => time >= region.start && time === region.end && region === eligible.at(-1));
  };
  for (const time of [0, 2, 4, 6, 8, 10, 60]) {
    wave.emit('timeupdate', time);
    assert.deepEqual(effects.findLast(value => value[0] === 'active'), ['active', 'track', expected(time)?.id ?? null]);
  }
  fixture.excluded.prefix = 'different-';
  wave.emit('timeupdate', 60);
  assert.deepEqual(effects.findLast(value => value[0] === 'active'), ['active', 'track', expected(60)?.id ?? null]);
  plugin.regions[0].setOptions({ start: 20, end: 24, id: 'changed' });
  wave.emit('timeupdate', 21);
  assert.deepEqual(effects.findLast(value => value[0] === 'active'), ['active', 'track', 'changed']);
  assert.equal(effects.filter(value => value[0] === 'clock').length, 9);
  assert.equal(effects.filter(value => value[0] === 'coverage').length, 9);
  assert.equal(effects.filter(value => value[0] === 'loop').length, 9);
  assert.deepEqual(effects.find(value => value[0] === 'duration'), ['duration', 'track', 100], 'Native onReady runs through the wave');
  assert.ok(notice(notices, 'wave-active-query', 'installed'));
  adapter.release();
  assert.equal(fixture.ref.current, fixture.nativeCreate, 'Teardown hands Babel its own initializer back');
  assert.ok(Object.getOwnPropertyDescriptor(fixture.ref, 'current').writable);
  wave.emit('timeupdate', 2);
  assert.equal(effects.filter(value => value[0] === 'coverage').length, 10);
  assert.equal(Object.hasOwn(wave, 'on'), false, 'Event registration is wrapped only while the track initializer runs');
  await defer(); wave.destroy();
});

async function currentQueryScenario({ optimized, source = currentTimeSource, predicate, trackId = 'track', trackIds = ['track'] }) {
  const notices = [], adapter = createNativeWaveAdapters(value => notices.push(value));
  const fixture = editorFixture(adapter, WaveHarness, { optimized, source, predicate, trackId, trackIds });
  const { plugin, wave, effects, playback } = fixture, snapshots = [];
  const step = (label, time) => {
    effects.length = 0;
    wave.emit('timeupdate', time);
    const loop = effects.find(value => value[0] === 'loop');
    assert.equal(loop?.at(-1), fixture.playFromTime, 'Native loop receives the original synchronization function');
    snapshots.push({ label, effects: effects.map(values => values.map(value => typeof value === 'function' ? 'playFromTime' : value)) });
  };
  try {
    for (const values of [['first', 2, 8], ['second', 0, 4], ['loop', 0, 100], ['overlay-a', 0, 1], ['last', 9, 10], ['overlay-tail', 50, 60]]) addRegion(plugin, ...values);
    for (const [label, time] of [['start', 0], ['overlap', 3], ['half-open-end', 8], ['gap', 8.5], ['eligible-tail-end', 10], ['excluded-tail-end', 60], ['backwards', 1]]) step(label, time);
    fixture.excluded.prefix = 'different-';
    step('changed-exclusion', 60);
    fixture.excluded.prefix = 'overlay-';
    plugin.regions.find(region => region.id === 'last').setOptions({ id: 'moved', start: 11, end: 12 });
    step('mutated-region', 11.5);
    step('mutated-tail-end', 12);
    addRegion(plugin, 'added', 14, 15);
    step('added-tail', 15);
    plugin.regions.find(region => region.id === 'added').remove();
    step('removed-tail', 15);
    playback[trackId].volume = 0; playback[trackId].rate = 1.75;
    step('muted-playing', 3);
    playback[trackId].playing = false;
    step('not-playing', 3);
    for (const state of Object.values(playback)) state.playing = false;
    step('all-paused-fallback', 100);
    adapter.release();
    step('released', 3);
    assert.equal(Object.hasOwn(plugin.regions, 'filter'), false);
    assert.equal(Object.hasOwn(plugin.regions, 'find'), false);
    return { snapshots, notices };
  } finally {
    adapter.release();
    for (const release of fixture.result.cleanup.listeners) release();
    await defer(); wave.destroy();
    assert.equal(wave.count('timeupdate'), 0);
  }
}

test('current native active query preserves leadership, coverage, loop and tail semantics with an unrelated third find', nativeFactoryOptions, async () => {
  for (const trackId of ['track', 'peer']) {
    const options = { trackId, trackIds: ['peer', 'track'] };
    const native = await currentQueryScenario({ ...options, optimized: false });
    const adapted = await currentQueryScenario({ ...options, optimized: true });
    assert.deepEqual(adapted.snapshots, native.snapshots, `${trackId}: native callback side effects must remain unchanged`);
    assert.ok(notice(adapted.notices, 'wave-active-query', 'installed'), 'The unrelated leadership find must not disable active indexing');
    const snapshot = label => adapted.snapshots.find(value => value.label === label).effects;
    const active = label => snapshot(label).find(value => value[0] === 'active');
    for (const [label, id] of [['start', 'second'], ['overlap', 'first'], ['half-open-end', null], ['gap', null], ['eligible-tail-end', 'last'], ['excluded-tail-end', null], ['backwards', 'second'], ['changed-exclusion', 'overlay-tail'], ['mutated-region', 'moved'], ['mutated-tail-end', 'moved'], ['added-tail', 'added'], ['removed-tail', null]]) {
      assert.deepEqual(active(label), ['active', trackId, id], label);
    }
    assert.deepEqual(snapshot('start').find(value => value[0] === 'coverage'), ['coverage', trackId, 0, 100, true]);
    assert.deepEqual(snapshot('muted-playing').find(value => value[0] === 'coverage'), ['coverage', trackId, 3, 100, false]);
    assert.deepEqual(snapshot('muted-playing').find(value => value[0] === 'loop'), ['loop', trackId, 3, true, 1.75, 'playFromTime']);
    assert.deepEqual(snapshot('not-playing').find(value => value[0] === 'loop'), ['loop', trackId, 3, false, 1.75, 'playFromTime']);
    assert.deepEqual(snapshot('all-paused-fallback').find(value => value[0] === 'loop'), ['loop', trackId, 100, true, 1.75, 'playFromTime']);
    assert.equal(snapshot('start').some(value => value[0] === 'clock'), trackId === 'peer');
    assert.equal(snapshot('all-paused-fallback').some(value => value[0] === 'clock'), trackId === 'peer');
  }
});

test('current native active query supports AST-equivalent names, formatting, comments and function callbacks', nativeFactoryOptions, async () => {
  const eligible = editorCapture.one(node => ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer) && ts.isPropertyAccessExpression(node.initializer.expression) && node.initializer.expression.name.text === 'filter' && editorCapture.hasMembers(node, 'getRegions'), timeNode);
  const selection = editorCapture.one(node => ts.isVariableDeclaration(node) && node.initializer && ts.isBinaryExpression(node.initializer) && editorCapture.hasMembers(node, 'find', 'start', 'end'), timeNode);
  const plugin = editorCapture.one(node => ts.isVariableDeclaration(node) && node.initializer && editorCapture.hasMembers(node.initializer, 'plugins', 'regions'), timeNode);
  const rename = new Map([[timeNode.parameters[0].name.text, 'seconds'], [eligible.name.text, 'eligibleRegions'], [selection.name.text, 'activeRegion'], [plugin.name.text, 'regionPlugin']]);
  const renamed = transformCurrent((node, children) => ts.isIdentifier(node) && rename.has(node.text) ? ts.factory.createIdentifier(rename.get(node.text)) : children(node));
  const formatted = transformCurrent((node, children) => {
    if (ts.isVariableStatement(node) && node.declarationList.declarations.some(value => value.initializer && editorCapture.hasMembers(value.initializer, 'find', 'isPlaying'))) {
      ts.addSyntheticLeadingComment(node, ts.SyntaxKind.MultiLineCommentTrivia, ' Leadership .find() is unrelated to the active-region query. ', true);
    }
    return children(node);
  });
  const functions = transformCurrent((node, children) => {
    const next = children(node);
    if (!ts.isArrowFunction(next)) return next;
    return ts.factory.createFunctionExpression(undefined, undefined, undefined, undefined, next.parameters, undefined,
      ts.isBlock(next.body) ? next.body : ts.factory.createBlock([ts.factory.createReturnStatement(next.body)], true));
  });
  // Babel hoists its eligibility predicate out of the handler; any function with that meaning is the same query.
  const predicates = {
    arrow: 'region => region.id !== overlay && !isOverlay(region.id)',
    'block-comments': 'function(candidate) { /* overlay regions never answer */ return !isOverlay(candidate.id) && candidate.id !== overlay; }',
    'named-mirrored': 'function eligible(region) { return region.id !== overlay\n    && !isOverlay(region.id); }'
  };
  const variants = [['renamed', renamed], ['formatted-comments', formatted], ['function-equivalent', functions],
    ...Object.entries(predicates).map(([name, predicate]) => [`hoisted-predicate-${name}`, currentTimeSource, predicate])];
  for (const [name, source, predicate] of variants) {
    const native = await currentQueryScenario({ source, predicate, optimized: false });
    const adapted = await currentQueryScenario({ source, predicate, optimized: true });
    assert.deepEqual(adapted.snapshots, native.snapshots, name);
    assert.ok(notice(adapted.notices, 'wave-active-query', 'installed'), name);
  }
});

test('current native active query rejects changed endpoints, shadowed bindings and escaping or mutated eligible arrays', nativeFactoryOptions, async () => {
  const endpoint = (operator, replacement) => transformCurrent((node, children) => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === operator && ts.isPropertyAccessExpression(node.right) && node.right.name.text === 'end') {
      return ts.factory.updateBinaryExpression(node, node.left, ts.factory.createToken(replacement), node.right);
    }
    return children(node);
  });
  const beforeSelection = expression => transformCurrent((node, children) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isBinaryExpression(node.initializer) && editorCapture.hasMembers(node.initializer, 'find', 'start', 'end')) {
      return ts.factory.updateVariableDeclaration(node, node.name, node.exclamationToken, node.type,
        ts.factory.createCommaListExpression([expression, node.initializer]));
    }
    return children(node);
  });
  const eligibleCall = editorCapture.member(timeNode, 'filter').parent;
  const eligibleName = eligibleCall.parent.name.text;
  const coverageName = editorCapture.member(timeNode, 'recordTime').expression.getText(editorCapture.ast);
  const escaping = beforeSelection(ts.factory.createCallExpression(
    ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier(coverageName), 'recordEligible'), undefined, [ts.factory.createIdentifier(eligibleName)]));
  const mutated = beforeSelection(ts.factory.createCallExpression(
    ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier(eligibleName), 'reverse'), undefined, []));
  const shadowed = transformCurrent((node, children) => {
    if (ts.isArrowFunction(node) && ts.isBinaryExpression(node.body) && ts.isBinaryExpression(node.body.right) && ts.isElementAccessExpression(node.body.right.right)) {
      return ts.factory.updateArrowFunction(node, node.modifiers, node.typeParameters, node.parameters, node.type, node.equalsGreaterThanToken,
        ts.factory.createBlock([
          ts.factory.createVariableStatement(undefined, ts.factory.createVariableDeclarationList([
            ts.factory.createVariableDeclaration(eligibleName, undefined, undefined, ts.factory.createArrayLiteralExpression([ts.factory.createIdentifier(node.parameters[0].name.text)]))
          ], ts.NodeFlags.Let)),
          ts.factory.createReturnStatement(node.body)
        ], true));
    }
    return children(node);
  });
  const cases = [
    ['inclusive-primary-end', endpoint(ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken), 'half-open-end', 'first'],
    ['exclusive-tail-end', endpoint(ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.LessThanToken), 'eligible-tail-end', null],
    ['shadowed-eligible-binding', shadowed, 'half-open-end', 'first'],
    ['escaping-eligible-array', escaping, 'overlap', 'first'],
    ['mutated-eligible-array', mutated, 'overlap', 'second'],
    // The hoisted predicate is only visible when it runs: the handler is accepted, the changed function is not.
    ['hoisted-without-overlay-prefix', currentTimeSource, 'overlap', 'first', 'region => region.id !== overlay'],
    ['hoisted-equality-instead-of-inequality', currentTimeSource, 'overlap', 'loop', 'region => region.id === overlay && !isOverlay(region.id)'],
    ['hoisted-foreign-region', currentTimeSource, 'overlap', 'first', 'region => other.id !== overlay && !isOverlay(region.id)'],
    ['hoisted-extra-clause', currentTimeSource, 'overlap', 'first', 'region => region.id !== overlay && !isOverlay(region.id) && region.start >= 0']
  ];
  for (const [name, source, label, expected, predicate] of cases) {
    const native = await currentQueryScenario({ source, predicate, optimized: false });
    const adapted = await currentQueryScenario({ source, predicate, optimized: true });
    assert.deepEqual(adapted.snapshots, native.snapshots, `${name}: declined callback must still execute unchanged`);
    assert.ok(notice(adapted.notices, 'wave-active-query', 'unsupported'), name);
    if (predicate === undefined) assert.equal(notice(adapted.notices, 'wave-active-query', 'installed'), false, name);
    const effects = adapted.snapshots.find(value => value.label === label).effects;
    assert.deepEqual(effects.find(value => value[0] === 'active'), ['active', 'track', expected], name);
    if (name === 'escaping-eligible-array') assert.deepEqual(effects.find(value => value[0] === 'eligible'), ['eligible', 'first', 'second', 'last']);
  }
});

test('native renderer clamping and drag rules use a single write without shared prototype changes', nativeFactoryOptions, () => {
  for (const [left, progress, playing, autoCenter, dragging] of [[0, 0.9, true, true, false], [850, 0.01, false, true, false], [0, 0.9, false, false, false], [890, 1, true, true, true], [0, 0, false, true, true], [100, 0.15, true, true, false]]) {
    const make = () => {
      let value = left, writes = 0;
      return { container: { clientWidth: 100, scrollWidth: 1000, get scrollLeft() { return value; }, set scrollLeft(next) { writes++; value = Math.max(0, Math.min(900, next)); } }, writes: () => writes };
    };
    const native = make(), optimized = make(), adapter = createNativeWaveAdapters(() => {});
    const renderer = { scrollContainer: optimized.container, options: { autoCenter }, isDragging: dragging, scrollIntoView: nativeScroll };
    class Wave extends WaveHarness { static create() { const wave = new WaveHarness({ plugins: [] }); wave.renderer = renderer; return wave; } }
    const instance = adapter.adaptImport({ renamed: Wave }).renamed.create();
    nativeScroll.call({ scrollContainer: native.container, options: { autoCenter }, isDragging: dragging }, progress, playing);
    instance.renderer.scrollIntoView(progress, playing);
    assert.equal(optimized.container.scrollLeft, native.container.scrollLeft);
    assert.ok(optimized.writes() <= 1);
    adapter.release();
    assert.equal(renderer.scrollIntoView, nativeScroll);
  }
});

test('timeline visibility keeps native edge widths and restores live methods without undoing a newer owner', nativeFactoryOptions, () => {
  const run = optimized => {
    const adapter = createNativeWaveAdapters(() => {}), Timeline = nativeClass(nativeTimelineModuleId);
    const plugin = (optimized ? adapter.adaptImport({ timeline: Timeline }).timeline : Timeline).create();
    const container = new Element();
    for (let index = 0; index < 100; index++) {
      const element = new Element(); element.id = index;
      plugin.notchElements.set(element, { start: index * 10, width: index % 3 * 3, wasVisible: false });
    }
    const snapshots = [];
    for (const [left, right] of [[0, 100], [9, 109], [500, 600], [400, 401], [0, 1000]]) {
      plugin.updateVisibleNotches(left, right, container);
      snapshots.push(container.children.map(element => element.id).sort((a, b) => a - b));
    }
    const installed = plugin.updateVisibleNotches;
    let getterReads = 0;
    const newerGetter = () => { getterReads++; return installed; };
    Object.defineProperty(plugin, 'updateVisibleNotches', { configurable: true, get: newerGetter });
    adapter.release();
    assert.equal(getterReads, 0, 'Teardown must not invoke a newer owner getter');
    assert.equal(Object.getOwnPropertyDescriptor(plugin, 'updateVisibleNotches').get, newerGetter);
    plugin.destroy();
    return snapshots;
  };
  assert.deepEqual(run(true), run(false));
});

test('unknown query and event shapes leave native side effects intact and disable only their boundaries', nativeFactoryOptions, async () => {
  const notices = [], adapter = createNativeWaveAdapters(value => notices.push(value)), calls = [];
  const fixture = editorFixture(adapter, WaveHarness, { source: 'function(time) { calls.push([time, this]); }', scope: { calls } });
  fixture.wave.emit('timeupdate', 2);
  assert.equal(calls.length, 1);
  assert.equal(typeof calls[0][1].onReady, 'function', 'The native handler keeps its handlers receiver');
  assert.ok(notice(notices, 'wave-active-query', 'unsupported'));
  assert.ok(notice(notices, 'wave-regions-viewport', 'installed'));
  assert.ok(notice(notices, 'wave-scroll', 'installed'));
  const Regions = nativeClass(nativeRegionsModuleId);
  class Changed extends Regions {
    static create() { return new Changed(); }
    onInit() { this.subscriptions.push(this.wavesurfer.on('timeupdate', time => { calls.push(['changed', time]); this.getRegions().filter(region => region.start < time); })); }
  }
  const plugin = adapter.adaptImport({ changed: Changed }).changed.create(), wave = waveFixture();
  plugin._init(wave); wave.emit('timeupdate', 5); wave.emit('timeupdate', 6);
  assert.deepEqual(calls.slice(-2), [['changed', 5], ['changed', 6]]);
  assert.equal(notices.filter(value => value.boundary === 'wave-regions-events' && value.state === 'unsupported').length, 1);
  adapter.release(); await defer(); fixture.wave.destroy(); plugin.destroy();
});

test('warm playback queries inspect interval candidates rather than every native region', nativeFactoryOptions, async () => {
  const adapter = createNativeWaveAdapters(() => {}), fixture = editorFixture(adapter);
  for (let index = 0; index < 300; index++) addRegion(fixture.plugin, `region-${index}`, index / 10, index / 10 + 0.05);
  await Promise.resolve();
  let reads = 0;
  for (const region of fixture.plugin.regions) {
    for (const key of ['start', 'end']) {
      let value = region[key];
      Object.defineProperty(region, key, { configurable: true, get() { reads++; return value; }, set(next) { value = next; } });
    }
  }
  fixture.wave.emit('timeupdate', 10);
  reads = 0;
  for (let index = 0; index < 50; index++) fixture.wave.emit('timeupdate', 10 + index / 10000);
  assert.ok(reads < 1000, `Expected bounded candidate reads, got ${reads}`);
  assert.equal(fixture.effects.findLast(value => value[0] === 'active')[2], 'region-100');
  assert.equal(Object.hasOwn(fixture.plugin.regions, 'filter'), false);
  assert.equal(Object.hasOwn(fixture.plugin.regions, 'forEach'), false);
  adapter.release(); await defer(); fixture.wave.destroy();
});

test('coverage subscribers retain native array identity and unrelated full-array filters', nativeFactoryOptions, async () => {
  const adapter = createNativeWaveAdapters(() => {}), fixture = editorFixture(adapter);
  for (let index = 0; index < 20; index++) addRegion(fixture.plugin, `region-${index}`, index, index + 0.5);
  const push = fixture.effects.push;
  let observed = 0;
  fixture.effects.push = function(...values) {
    if (values[0]?.[0] === 'coverage') {
      const regions = fixture.plugin.getRegions();
      assert.equal(regions, fixture.plugin.regions);
      assert.equal(regions.filter(region => region.id !== null).length, 20);
      observed++;
    }
    return Reflect.apply(push, this, values);
  };
  fixture.wave.emit('timeupdate', 1.25);
  assert.equal(observed, 1);
  assert.equal(fixture.effects.findLast(value => value[0] === 'active')[2], 'region-1');
  adapter.release(); await defer(); fixture.wave.destroy();
});
