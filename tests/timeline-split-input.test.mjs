import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const built = await build({
  stdin: { contents: "export { registerTimelineSelection, registerTimelineInput } from './src/features/timeline-selection-feature'; export { createEditorHooks } from './src/core/editor-hooks';", resolveDir: process.cwd() },
  bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent'
});
const { registerTimelineSelection, registerTimelineInput, createEditorHooks } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`
);

const previousHTMLElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
test.before(() => Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class HTMLElement {} }));
test.after(() => previousHTMLElement
  ? Object.defineProperty(globalThis, 'HTMLElement', previousHTMLElement)
  : delete globalThis.HTMLElement);
function harness({ typing = false, interactive = true, shortcuts, selectionSite = {} } = {}) {
  const commits = [];
  const helper = {
    state: {}, config: { shortcuts, hotkeysHelpRows: [] },
    runtime: { isSessionInteractive: () => interactive }
  };
  const selection = registerTimelineSelection(helper, {
    site: { isFeatureEnabled: () => false, getLaneZoomSignature: () => 'zoom', ...selectionSite },
    loop: { SELECTION_LOOP_HOST_ATTR: 'selection-host' }, split: {}
  });
  helper.state.cutPreview = { zoomSignature: 'zoom', container: {} };
  const nativeCommit = helper.commitCutPreview;
  helper.commitCutPreview = options => { commits.push(options?.smartSplit === true ? 'smart' : 'native'); };
  const hooks = createEditorHooks();
  registerTimelineInput(helper, hooks, { isFeatureEnabled: () => true, isTypingInTextControl: () => typing });
  return { helper, commits, nativeCommit, selection, press(overrides = {}) {
    const event = { key: 's', code: 'KeyS', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
      defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {}, ...overrides };
    const captured = hooks.dispatch('capture', event);
    const bubbled = hooks.dispatch('keydown', event);
    return { captured, bubbled, event };
  } };
}

test('S claims a timeline preview before native handlers and commits only once', () => {
  const h = harness();
  const result = h.press();
  assert.equal(result.captured, true);
  assert.equal(result.event.defaultPrevented, true);
  assert.deepEqual(h.commits, ['smart']);
});

test('Shift+S intentionally retains native-text split mode', () => {
  const h = harness();
  assert.equal(h.press({ key: 'S', shiftKey: true }).captured, true);
  assert.deepEqual(h.commits, ['native']);
});

test('focused text keeps s and S as typing even with a preview or pending split', () => {
  const h = harness({ typing: true });
  for (const pending of [false, true]) {
    h.helper.state.cutCommitPending = pending;
    for (const shiftKey of [false, true]) {
      const result = h.press({ shiftKey, key: shiftKey ? 'S' : 's' });
      assert.equal(result.event.defaultPrevented, false);
      assert.equal(result.captured, false);
      assert.equal(result.bubbled, false);
    }
  }
  assert.deepEqual(h.commits, []);
});

test('missing previews, composition, readonly sessions and claimed input never split', () => {
  for (const overrides of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) {
    const h = harness();
    h.press(overrides);
    assert.deepEqual(h.commits, []);
  }
  const readonly = harness({ interactive: false });
  readonly.press();
  assert.deepEqual(readonly.commits, []);
  const empty = harness();
  empty.helper.state.cutPreview = null;
  assert.equal(empty.press().event.defaultPrevented, false);
  assert.deepEqual(empty.commits, []);
});

test('rebound preview split is admitted in capture without retaining S', () => {
  const h = harness({ shortcuts: { 'preview.commitLeft': [{ code: 'KeyX', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }] } });
  assert.equal(h.press().event.defaultPrevented, false);
  assert.equal(h.press({ key: 'x', code: 'KeyX' }).captured, true);
  assert.deepEqual(h.commits, ['smart']);
});

test('a preview invalidated by its originating task or audio source never reaches mutation', async () => {
  const h = harness();
  h.helper.state.cutPreview.isCurrentTask = () => false;
  assert.equal(await h.nativeCommit({ smartSplit: true }), false);
  assert.equal(h.helper.state.cutPreview.failureReason, 'stale-selection-source');
  assert.equal(h.helper.state.cutCommitPending, false);
  assert.deepEqual(h.commits, []);
});

test('preview time admission owns the command before awaiting and releases invalid ranges', async () => {
  const selectionTarget = { hostMarker: 'preview', processedRecordingId: 'recording-a', token: 'bound' };
  const host = { isConnected: true, getAttribute: () => 'preview' };
  const h = harness({ selectionSite: {
    getWaveformHostFromContainer: () => host,
    callSelectionBridge: async () => ({ ok: true, selectionTarget, bounds: [], startSeconds: 1, endSeconds: 1.2 })
  } });
  h.helper.stopSelectionLoop = () => {};
  const preview = h.helper.state.cutPreview;
  Object.assign(preview, { host, hostMarker: 'preview', selectionTarget, leftPx: 100, rightPx: 120,
    container: { isConnected: true }, isCurrentTask: () => true });
  let resolveRange;
  preview.targetRequest = new Promise(resolve => { resolveRange = resolve; });
  const pending = h.nativeCommit({ smartSplit: true });
  assert.equal(h.helper.state.cutCommitPending, true);
  assert.equal(await h.nativeCommit({ smartSplit: true }), false);
  resolveRange({ startSeconds: 1, endSeconds: 1.2 });
  assert.equal(await pending, false);
  assert.equal(h.helper.state.cutCommitPending, false);
  assert.equal(h.helper.state.cutPreview, preview);
});

function measuringHarness(callSelectionBridge) {
  const selectionTarget = { hostMarker: 'preview', processedRecordingId: 'recording-a', token: 'bound' };
  const host = { isConnected: true, getAttribute: () => 'preview' };
  const h = harness({ selectionSite: {
    getWaveformHostFromContainer: () => host,
    clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
    callSelectionBridge
  } });
  const element = Object.assign(new HTMLElement(), { style: {}, querySelector: () => null });
  const preview = Object.assign(h.helper.state.cutPreview, {
    host, hostMarker: 'preview', selectionTarget, targetRequest: Promise.resolve(), failureReason: '',
    leftPx: 100, rightPx: 120, regionLeftPx: 0, regionRightPx: 1000, containerRect: { left: 0 },
    container: { isConnected: true }, element, isCurrentTask: () => true, pointerId: 1
  });
  return { ...h, preview, selectionTarget };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('a superseded failed range request never rejects the newer selection', async () => {
  for (const order of ['newer-first', 'older-first']) {
    const calls = [];
    const h = measuringHarness(() => {
      const reply = Promise.withResolvers();
      calls.push(reply);
      return reply.promise;
    });
    const listeners = {};
    const previousDocument = globalThis.document;
    globalThis.document = { addEventListener: (type, listener) => { listeners[type] = listener; } };
    try {
      h.helper.bindCutPreview();
    } finally {
      globalThis.document = previousDocument;
    }
    void h.selection.ensurePreviewTimeRange(h.preview);
    Object.assign(h.preview, { dragMode: 'resize-right', dragStartClientX: 0, originLeftPx: 100, originRightPx: 120 });
    listeners.pointermove({ pointerId: 1, clientX: 20, preventDefault() {}, stopPropagation() {} });
    assert.equal(calls.length, 2, `${order}: resizing issues a request for the new pixels`);
    assert.equal(h.preview.rightPx, 140);
    const newer = { ok: true, selectionTarget: h.selectionTarget, startSeconds: 1, endSeconds: 2.4 };
    const older = { ok: false, reason: 'bridge-timeout' };
    if (order === 'newer-first') {
      calls[1].resolve(newer);
      await settle();
      calls[0].resolve(older);
    } else {
      calls[0].resolve(older);
      await settle();
      calls[1].resolve(newer);
    }
    await settle();
    assert.equal(h.preview.failureReason, '', order);
    assert.equal(h.preview.timeRange, newer, order);
    assert.equal(calls.length, 2, order);
  }
});

test('a successful measurement with an empty range fails once instead of re-measuring forever', async () => {
  let requests = 0;
  const h = measuringHarness(() => {
    requests++;
    // Bounded so a regression cannot spin the test indefinitely.
    return requests > 20 ? new Promise(() => {}) : Promise.resolve({
      ok: true, selectionTarget: h.selectionTarget, bounds: [], startSeconds: 12, endSeconds: 12
    });
  });
  assert.equal(await h.selection.ensurePreviewTimeRange(h.preview), null);
  await settle();
  assert.equal(requests, 1);
  assert.equal(h.preview.failureReason, 'invalid-time');
  assert.equal(h.preview.timeRange, null);
});
