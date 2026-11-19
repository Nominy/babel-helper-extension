import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { build } from 'esbuild';

const bundled = await build({
  entryPoints: ['src/features/extended-diff-view-feature.ts'], bundle: true,
  format: 'iife', globalName: 'diffFeature', platform: 'browser', write: false, logLevel: 'silent',
  plugins: [{ name: 'style-boundary', setup(builder) {
    builder.onResolve({ filter: /^@nominy\/babel-extension-frontend$/ }, () => ({ path: 'styles', namespace: 'unit' }));
    builder.onLoad({ filter: /.*/, namespace: 'unit' }, () => ({ contents: 'export const themeRoot = () => {}; export const applyComponent = () => {};' }));
  } }]
});

class Element extends EventTarget {
  constructor(tag = 'div') {
    super();
    this.tagName = tag.toUpperCase(); this.attributes = new Map(); this.children = [];
    this.dataset = {}; this.style = {}; this.className = ''; this.textContent = ''; this.innerText = '';
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  appendChild(node) { node.remove(); this.children.push(node); node.parentElement = this; return node; }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  replaceChildren(...nodes) { for (const child of this.children) child.parentElement = null; this.children = []; this.append(...nodes); }
  insertAdjacentElement(_position, node) { this.parentElement.appendChild(node); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null; }
  matches(selector) {
    return selector.split(',').some(part => {
      part = part.trim();
      if (part.startsWith('[id^="')) return (this.id || '').startsWith(part.slice(6, -2));
      if (part === '[role="combobox"]') return this.getAttribute('role') === 'combobox';
      if (part.startsWith('#')) return this.id === part.slice(1).split('[')[0];
      if (part.startsWith('.')) return this.className.split(' ').includes(part.slice(1));
      return this.tagName.toLowerCase() === part;
    });
  }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function payload(task = 'task', comparison = 'comparison', text = 'new words') {
  return { referenceReviewActionId: comparison, currentReviewActionId: task, referenceLevel: 1, currentLevel: 2,
    speakerDiffs: [{ processedRecordingId: 'speaker-1', segmentMappings: [{ relationship: 'modified',
      referenceText: 'old words', hypothesisText: text,
      segmentsA: [{ text: 'old words', startTimeInSeconds: 0, endTimeInSeconds: 1 }],
      segmentsB: [{ text, startTimeInSeconds: 0, endTimeInSeconds: 1 }], substitutions: 1
    }] }] };
}

function harness({ status = 'ready', observeFailure = false, read, url = 'https://babel.test/transcription/task?reviewActionId=task', bodyText = '' } = {}) {
  const root = new Element('html'), body = new Element('body'), toggle = new Element('button');
  root.appendChild(body); body.appendChild(toggle); toggle.id = 'diff-mode';
  toggle.setAttribute('role', 'switch'); toggle.setAttribute('aria-checked', 'true'); body.innerText = bodyText;
  const document = {
    documentElement: root, body,
    getElementById: id => root.querySelector(`#${id}`),
    createElement: tag => new Element(tag),
    querySelector: selector => root.querySelector(selector),
    querySelectorAll: selector => root.querySelectorAll(selector)
  };
  const window = new EventTarget();
  window.location = new URL(url);
  let reloads = 0;
  window.location.reload = () => { reloads++; };
  window.setTimeout = window.setInterval = () => { throw new Error('Diff automation must not schedule timer retries'); };
  const observers = [], performanceObservers = [], calls = [], fetches = [];
  class MutationObserver {
    constructor(callback) { this.callback = callback; this.connected = false; observers.push(this); }
    observe(target) { this.target = target; this.connected = true; }
    disconnect() { this.connected = false; }
    emit(records) { if (this.connected) this.callback(records); }
  }
  class PerformanceObserver {
    constructor(callback) { this.callback = callback; this.connected = false; performanceObservers.push(this); }
    observe() { if (observeFailure) throw new Error('Resource observer rejected'); this.connected = true; }
    disconnect() { this.connected = false; }
    emit(name) { if (this.connected) this.callback({ getEntries: () => [{ name }] }); }
  }
  let native = { ok: true, status, generation: 1, editorGeneration: 1, routeKey: `${window.location.pathname}${window.location.search}`, reviewActionId: 'task',
    selectedCompareActionId: 'comparison', availableReviewActions: [{ id: 'comparison', level: 1 }], payload: payload(),
    recordings: [{ processedRecordingId: 'rec-1', speaker: 1 }, { processedRecordingId: 'rec-2', speaker: 2 }] };
  let reads = 0, clears = 0;
  const helper = {
    state: {},
    readExtendedDiffState: async () => { reads++; return read ? read(native) : structuredClone(native); },
    getEditorSnapshot: () => ({ rows: [], capturedAt: 1 }),
    applyRecoveredEditorDiffState: async state => { calls.push(state); return { ok: true }; },
    clearRecoveredEditorDiffState: async () => { clears++; return { ok: true }; }
  };
  const context = { window, document, console, URL, URLSearchParams, queueMicrotask, MutationObserver, PerformanceObserver, CustomEvent,
    Element, HTMLElement: Element, HTMLDivElement: Element, ShadowRoot: class {},
    fetch: async url => { fetches.push(url); throw new Error('Unexpected network request'); }
  };
  vm.runInNewContext(bundled.outputFiles[0].text, context);
  context.diffFeature.registerExtendedDiffViewService(helper);
  return {
    window, document, toggle, helper, observers, performanceObservers, calls, fetches, feature: context.diffFeature,
    get native() { return native; }, set native(value) { native = value; },
    get reads() { return reads; }, get clears() { return clears; },
    get reloads() { return reloads; },
    event(name = 'babel-helper:native-editor-commit') { window.dispatchEvent(new Event(name)); },
    mutation(target = toggle, type = 'attributes') { observers[0].emit([{ target, type, addedNodes: [], removedNodes: [] }]); },
    debug() { return JSON.parse(root.dataset.bhExtendedDiffDebug || 'null'); },
    async settle() { for (let index = 0; index < 12; index++) await Promise.resolve(); }
  };
}

test('diff projection activates on both editor routes and never on project navigation pages', async () => {
  for (const path of ['/transcription/task', '/projects/project-id/work', '/projects/project-id/work/']) {
    const h = harness({ url: `https://babel.test${path}?reviewActionId=task` });
    await h.settle();
    assert.equal(h.calls.length, 1, path);
    assert.equal(h.calls[0].currentReviewActionId, 'task');
    h.window.location = new URL('https://babel.test/projects/project-id?reviewActionId=task');
    h.event('popstate'); await h.settle();
    assert.equal(h.document.getElementById('bh-segmentation-mode-controls'), null);
    h.helper.unbindExtendedDiffView();
  }
  for (const path of ['/projects', '/projects/project-id', '/projects/project-id/work/history']) {
    const h = harness({ url: `https://babel.test${path}?reviewActionId=task` });
    await h.settle();
    assert.equal(h.reads, 0, path);
    assert.equal(h.calls.length, 0, path);
    h.helper.unbindExtendedDiffView();
  }
});

test('native pending data waits for notifications, cached arrival and turn changes refresh without timers or fetch', async () => {
  const h = harness({ status: 'loading' });
  await h.settle();
  assert.equal(h.calls.length, 0);
  const reads = h.reads;
  await h.settle();
  assert.equal(h.reads, reads, 'waiting does not poll');
  h.native.status = 'ready'; h.event(); await h.settle();
  assert.equal(h.calls.length, 1);
  assert.equal(h.debug().diff.currentReviewActionId, 'task');
  assert.equal(h.fetches.length, 0);
  h.native.payload = payload('task', 'comparison', 'cached update'); h.event(); await h.settle();
  assert.equal(h.calls.length, 2, 'cache-only native changes reapply the projection');
  h.event(); await h.settle();
  assert.equal(h.calls.length, 2, 'turn commits rerender without a redundant query write');
  const controls = h.document.getElementById('bh-segmentation-mode-controls');
  for (const mode of ['reference', 'current', 'fusion']) {
    controls.children.find(button => button.dataset.mode === mode).dispatchEvent(new Event('click'));
    await h.settle();
    assert.equal(h.calls.at(-1).textMode, mode);
  }
  h.toggle.setAttribute('aria-checked', 'false'); h.mutation(); await h.settle();
  assert.equal(h.document.getElementById('bh-segmentation-mode-controls'), null);
  h.toggle.setAttribute('aria-checked', 'true'); h.mutation(); await h.settle();
  assert.equal(h.debug().diff.currentReviewActionId, 'task');
  h.helper.unbindExtendedDiffView();
  assert.equal(h.observers[0].connected, false);
  assert.equal(h.performanceObservers[0].connected, false);
  const disposedReads = h.reads; h.event(); h.mutation(); await h.settle();
  assert.equal(h.reads, disposedReads);
});

test('text patch counts include every changed mapping and skip unchanged ones', async () => {
  const h = harness();
  const mapping = (relationship, referenceText, hypothesisText, extra = {}) => ({ relationship, referenceText, hypothesisText,
    segmentsA: [{ text: referenceText, startTimeInSeconds: 0, endTimeInSeconds: 1 }],
    segmentsB: [{ text: hypothesisText, startTimeInSeconds: 0, endTimeInSeconds: 1 }], ...extra });
  h.native.payload = { ...payload(), speakerDiffs: [
    { processedRecordingId: 'speaker-1', segmentMappings: [
      mapping('unchanged', 'same words', 'same  words'),
      mapping('modified', 'old words here', 'new words here', { substitutions: 1 }),
      mapping('unchanged', 'same', 'same', { insertions: 1 }),
      mapping('merged', 'a b', 'a b')
    ] },
    { processedRecordingId: 'speaker-2', segmentMappings: [
      mapping('unchanged', 'kept', 'kept'),
      mapping('unchanged', 'first', 'second'),
      { relationship: 'unchanged', referenceText: 'split', hypothesisText: 'split', segmentsA: [], segmentsB: [{ text: 'split', startTimeInSeconds: 0, endTimeInSeconds: 1 }] }
    ] }
  ] };
  h.event(); await h.settle();
  const debug = h.debug();
  assert.equal(debug.diff.textPatchCount, 5);
  assert.equal(debug.textDiff.patchCount, 5);
  assert.equal(debug.textDiff.tagCount, 5);
  h.helper.unbindExtendedDiffView();
});

test('other Compare levels are left to Babel and historical resource URLs never choose another task', async () => {
  const h = harness();
  h.native.availableReviewActions.push({ id: 'older', level: 0 });
  h.event();
  await h.settle();
  h.native.payload = payload('task', 'older'); h.native.selectedCompareActionId = 'older';
  h.event(); await h.settle();
  assert.equal(h.calls.at(-1).selectedCompareActionId, 'older');
  h.performanceObservers[0].emit('https://babel.test/api/trpc/transcriptions.getTranscriptionDiff?input=old-unrelated-task');
  await h.settle();
  assert.equal(h.fetches.length, 0, 'Babel loads a selected comparison itself; resource names do not supply ownership');
  h.window.location = new URL('https://babel.test/transcription/next?reviewActionId=next');
  h.native = { ...h.native, generation: 2, routeKey: '/transcription/next?reviewActionId=next', reviewActionId: 'next',
    selectedCompareActionId: 'comparison', availableReviewActions: [{ id: 'comparison', level: 1 }], payload: payload('next') };
  h.event('babel-helper:native-route-change'); await h.settle();
  assert.equal(h.calls.at(-1).currentReviewActionId, 'next');
  assert.equal(h.debug().diff.currentReviewActionId, 'next', 'the previous task’s diff is not kept');
  h.helper.unbindExtendedDiffView();
});

test('unsupported native readiness and observer failures stop automation and are reported without UI or retries', async () => {
  for (const options of [{ read: () => ({ ok: false, reason: 'transcription-diff-query-not-found' }) }, { observeFailure: true }]) {
    const h = harness(options);
    await h.settle();
    // Read as the startup check does: the shared record covers reports made before anyone listened.
    const recorded = () => JSON.parse(h.document.documentElement.getAttribute('data-babel-helper-compat-failures') || '[]');
    assert.equal(recorded().length, 1);
    assert.equal(recorded()[0].feature, 'Extended diff view');
    assert.equal(recorded()[0].title, 'Extended diff view stopped working.');
    assert.equal(h.document.body.querySelectorAll('div').length, 0, 'no failure UI is rendered');
    const later = [];
    h.window.addEventListener('babel-helper:native-automation-failure', event => later.push(event.detail));
    const reads = h.reads; h.native.status = 'ready'; h.event(); h.mutation(); await h.settle();
    assert.equal(h.reads, reads, 'stopped automation does not restart on events');
    assert.equal(h.observers[0].connected, false);
    assert.equal(h.calls.length, 0, 'failed automation never applies a projection');
    assert.equal(h.fetches.length, 0, 'failed automation never falls back to network requests');
    assert.deepEqual(later, [], 'it is reported once');
    h.helper.unbindExtendedDiffView();
  }
});

test('a slow bridge and Babel’s own failed diff request wait for the next native signal', async () => {
  const responses = [null, { ok: false, transient: true, reason: 'HTTP 502' }];
  const h = harness({
    read: native => responses.length ? responses.shift() : structuredClone(native)
  });
  const reported = [];
  h.window.addEventListener('babel-helper:native-automation-failure', event => reported.push(JSON.parse(event.detail)));
  await h.settle();
  assert.equal(h.calls.length, 0, 'no answer: nothing applied');
  h.event(); await h.settle();
  assert.equal(h.calls.length, 0, 'Babel’s own request failed: nothing applied');
  h.event(); await h.settle();
  assert.equal(h.calls.length, 1, 'the next native signal applies the diff');
  assert.equal(h.debug().diff.currentReviewActionId, 'task');
  assert.equal(h.observers[0].connected, true);
  assert.deepEqual(reported, []);
  h.helper.unbindExtendedDiffView();
});

test('an unanswered or stale projection is applied again on the next render, not reported', async () => {
  const results = [null, { ok: false, reason: 'stale-task' }];
  const h = harness({ status: 'loading' });
  const reported = [];
  h.window.addEventListener('babel-helper:native-automation-failure', event => reported.push(JSON.parse(event.detail)));
  const apply = h.helper.applyRecoveredEditorDiffState;
  h.helper.applyRecoveredEditorDiffState = async state => results.length ? (h.calls.push(state), results.shift()) : apply(state);
  await h.settle();
  h.native.status = 'ready';
  for (let attempt = 0; attempt < 3; attempt++) { h.event(); await h.settle(); }
  assert.equal(h.calls.length, 3, 'each render re-applies until Babel accepts it');
  h.event(); await h.settle();
  assert.equal(h.calls.length, 3, 'once applied, the same diff is not written again');
  assert.deepEqual(reported, []);
  h.helper.unbindExtendedDiffView();
});

test('an in-flight native read cannot repaint after task navigation or teardown', async () => {
  let resolve;
  const h = harness({ read: () => new Promise(done => { resolve = done; }) });
  h.window.location = new URL('https://babel.test/queue');
  h.event('babel-helper:native-route-change'); await h.settle();
  resolve(h.native); await h.settle();
  assert.equal(h.calls.length, 0);
  h.helper.unbindExtendedDiffView();
  assert.equal(h.document.getElementById('bh-segmentation-mode-controls'), null);
});

test('same-route editor remount invalidates previous native projection identity', async () => {
  const h = harness(); await h.settle();
  assert.equal(h.calls.length, 1);
  h.native.editorGeneration = 2;
  h.event(); await h.settle();
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls.at(-1).editorGeneration, 2);
  assert.equal(h.clears, 1);
  h.helper.unbindExtendedDiffView();
});

test('a commit arriving during native read supersedes the stale snapshot instead of applying then retrying', async () => {
  const pending = [];
  const h = harness({ read: native => {
    const snapshot = structuredClone(native);
    return new Promise(resolve => pending.push(() => resolve(snapshot)));
  } });
  h.native.editorGeneration = 2;
  h.event(); await h.settle();
  pending.shift()(); await h.settle();
  assert.equal(h.calls.length, 0);
  assert.equal(pending.length, 1, 'only the observed commit requests the next snapshot');
  pending.shift()(); await h.settle();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].editorGeneration, 2);
  h.helper.unbindExtendedDiffView();
});

test('switching back to the applied mode while another mode is in flight projects the selected mode', async () => {
  const h = harness(); await h.settle();
  assert.equal(h.calls.at(-1).textMode, 'fusion');
  const pending = [];
  h.helper.applyRecoveredEditorDiffState = state => { h.calls.push(state); return new Promise(resolve => pending.push(resolve)); };
  const click = mode => h.document.getElementById('bh-segmentation-mode-controls').children
    .find(button => button.dataset.mode === mode).dispatchEvent(new Event('click'));
  click('reference'); await h.settle();
  click('fusion'); await h.settle();
  pending.shift()({ ok: true }); await h.settle();
  assert.equal(h.calls.at(-1).textMode, 'fusion', 'the superseded reference projection is followed by the selected one');
  pending.shift()({ ok: true }); await h.settle();
  const calls = h.calls.length;
  h.event(); await h.settle();
  assert.equal(h.calls.length, calls, 'the selected projection is recorded as applied');
  h.helper.unbindExtendedDiffView();
});

test('a superseded projection that Babel applied is cleared even when the newer one gets no answer', async () => {
  const h = harness();
  const pending = [];
  h.helper.applyRecoveredEditorDiffState = state => { h.calls.push(state); return new Promise(resolve => pending.push(resolve)); };
  await h.settle();
  assert.equal(h.calls.at(-1).textMode, 'fusion');
  h.document.getElementById('bh-segmentation-mode-controls').children
    .find(button => button.dataset.mode === 'reference').dispatchEvent(new Event('click'));
  await h.settle();
  pending.shift()({ ok: true }); await h.settle();
  pending.shift()(null); await h.settle();
  h.toggle.setAttribute('aria-checked', 'false'); h.mutation(); await h.settle();
  assert.equal(h.clears, 1, 'the fusion projection Babel applied is cleared when the diff turns off');
  h.helper.unbindExtendedDiffView();
});

test('a Compare label without the page review action never reads native diff state', async () => {
  for (const bodyText of ['Show Reviewers Compare: L1', 'Show Reviewers Compare:L1']) {
    const h = harness({ url: 'https://babel.test/transcription/task', bodyText });
    await h.settle();
    assert.equal(h.reads, 0, bodyText);
    h.helper.unbindExtendedDiffView();
  }
});

test('comparison marks belong to the lane of the recording Babel’s speaker number names, never to a label or position', async () => {
  const h = harness();
  await h.settle();
  const split = speaker => ({ processedRecordingId: speaker, segmentMappings: [{ relationship: 'split', referenceText: 'one two', hypothesisText: 'one two',
    segmentsA: [{ startTimeInSeconds: 0, endTimeInSeconds: 2 }],
    segmentsB: [{ startTimeInSeconds: 0, endTimeInSeconds: 1 }, { startTimeInSeconds: 1, endTimeInSeconds: 2 }] }] });
  // Recording order is not speaker order, and the comparison lists speaker 2 first.
  const recordings = [{ processedRecordingId: 'rec-b', speaker: 2 }, { processedRecordingId: 'rec-a', speaker: 1 }];
  const diff = h.feature.buildLoadedDiff({ ...payload(), speakerDiffs: [split('speaker-2'), split('speaker-1')] }, recordings);
  const marks = trackId => h.feature.getLaneOverlayItems({ trackId }, diff.overlays, 'fusion').map(item => item.id);
  assert.equal(marks('rec-b').length, 3);
  assert.ok(marks('rec-b').every(id => /-0-0-\d$/.test(id)), 'speaker 2’s marks are the first speaker diff’s');
  assert.equal(marks('rec-a').length, 3);
  assert.ok(marks('rec-a').every(id => /-1-0-\d$/.test(id)));
  assert.equal(marks('').length, 0, 'a lane the MAIN responder has not named yet shows no speaker’s marks');
  assert.throws(() => h.feature.buildLoadedDiff({ ...payload(), speakerDiffs: [split('speaker-3')] }, recordings),
    /Comparison speaker "speaker-3" names no current recording/);
  h.helper.unbindExtendedDiffView();
});
