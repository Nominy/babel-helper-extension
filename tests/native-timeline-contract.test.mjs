import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function loadEntry(entryPoint, plugins = []) {
  const result = await build({ entryPoints: [entryPoint], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent', plugins });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
}

const { createRowTimeApi } = await loadEntry('src/site/row-time.ts');
const { createTimelineSiteApi } = await loadEntry('src/site/timeline.ts');
const { installWaveformQueryResponder } = await loadEntry('src/site/waveform-query.ts');
const { registerSmartSplit } = await loadEntry('src/features/smart-split.ts');
const { registerSelectionLoop } = await loadEntry('src/features/selection-loop.ts');
const { registerSegmentTranscription } = await loadEntry('src/features/segment-transcription.ts');

const { registerAutoSegmentation } = await loadEntry('src/features/auto-segmentation.ts');
const { registerTimelineEdgeAdjustment } = await loadEntry('src/features/timeline-edge-adjustment.ts');
const { registerTimelineSelection } = await loadEntry('src/features/timeline-selection-feature.ts');
class Section {
  constructor(annotationId, speakerKey, startSeconds, endSeconds) {
    this.isConnected = true;
    this.dataset = { annotationId };
    this.identity = { annotationId, speakerKey, reviewActionId: 'task-one', startSeconds, endSeconds, startText: `00:00:${startSeconds.toFixed(3)}`, endText: `00:00:${endSeconds.toFixed(3)}` };
  }
}

function harness(t, rows) {
  let taskId = 'task-one';
  for (const [name, value] of Object.entries({
    HTMLElement: Section,
    window: { devicePixelRatio: 1 },
    document: { documentElement: { getAttribute: name => name === 'data-babel-audio-enhancement' ? null : taskId } },
    location: { pathname: '/tasks/one' }
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  const helper = {
    state: { nativeSessionAdmission: { reviewActionId: taskId }, sessionLifecycleRevision: 1 },
    getTranscriptRows: () => rows,
    getRowIdentity: row => row?.identity || null,
    getRowSpeakerKey: row => row?.identity.speakerKey || '',
    rowMatchesIdentity: (row, identity) => row.identity.annotationId === identity.annotationId && row.identity.reviewActionId === identity.reviewActionId,
    findRowByIdentity: identity => rows.find(row => row.isConnected && row.identity.annotationId === identity.annotationId && row.identity.reviewActionId === identity.reviewActionId) || null,
    getRowTextValue: () => 'alpha beta gamma',
    setTask: value => {
      taskId = value;
      helper.state.nativeSessionAdmission = { reviewActionId: value };
      helper.state.sessionLifecycleRevision++;
    }
  };
  return helper;
}

test('readonly native turns supply exact numeric timing without columns or textboxes', t => {
  const row = new Section('one', 'track-1', 1.234567, 2.345678);
  const helper = harness(t, [row]);
  const time = createRowTimeApi(helper);
  const timeline = createTimelineSiteApi(helper);
  assert.deepEqual(time.getRowTimeRange(row), { startSeconds: 1.234567, endSeconds: 2.345678 });
  assert.deepEqual(timeline.getRowTimeRange(row), time.getRowTimeRange(row));
  assert.equal(timeline.findRowByTimeRange(1.3, 2, { speakerKey: 'track-1' }), row);
  assert.equal(timeline.findRowByTimeRange(1.3, 2, { speakerKey: 'track-2' }), null);
  assert.equal(helper.getTranscriptRows()[0], row);
});

test('middle-turn timing changes invalidate playback cache while lane filtering remains exact', t => {
  const rows = [new Section('one', 'track-1', 0, 2), new Section('two', 'track-1', 3, 4), new Section('three', 'track-2', 3, 8)];
  const helper = harness(t, rows);
  const time = createRowTimeApi(helper);
  assert.equal(time.findRowEntryByPlaybackTime(5, { speakerKey: 'track-1' }), null);
  rows[1].identity.endSeconds = 6;
  helper.invalidateRowTimeCache(); // Native commit invalidation is supplied by the row-site layer.
  assert.equal(time.findRowEntryByPlaybackTime(5, { speakerKey: 'track-1' }).row, rows[1]);
  assert.equal(time.findRowEntryByPlaybackTime(5, { speakerKey: 'track-2' }).row, rows[2]);
  assert.equal(time.findRowEntryByPlaybackTime(6, { speakerKey: 'track-1' }), null);
});

test('empty native tasks stay empty without a secondary DOM scan', t => {
  const helper = harness(t, []);
  const getRows = helper.getTranscriptRows;
  createRowTimeApi(helper);
  const timeline = createTimelineSiteApi(helper);
  assert.equal(helper.getTranscriptRows, getRows);
  assert.deepEqual(helper.getTranscriptRows(), []);
  assert.equal(timeline.findRowByTimeRange(1, 2), null);
});

test('smart split preserves raw native text and estimates missing clocks without using a stale caret', t => {
  const row = new Section('one', 'track-1', 0, 10);
  const helper = harness(t, [row]);
  const editor = { row, element: {}, value: ' [смех] alpha beta ', selectionStart: 8, readOnly: false };
  helper.getRowTextValue = () => editor.value;
  helper.getActiveRowEditor = () => { assert.fail('caret state is not timing evidence'); };
  helper.getGhostCursorTarget = () => { assert.fail('ghost state is not cut timing evidence'); };
  createRowTimeApi(helper);
  const split = registerSmartSplit(helper, {
    site: { getRowTimeRange: helper.getRowTimeRange, clamp: (value, min, max) => Math.max(min, Math.min(max, value)) },
    segmentation: { AUTO_SEGMENT_SPLIT_EDGE_GUARD_SECONDS: 0.01, getL0TimingLaneAliases: () => ({ stableId: 'track-1' }) }
  });
  const plan = split.buildSmartSplitPlanForRow(row, 5);
  assert.equal(split.getSmartSplitTextParts(plan).firstText, '[смех] alpha');
  assert.equal(split.getSmartSplitTextParts(plan).secondText, 'beta');
  assert.equal(plan.sourceText, editor.value, 'native split precondition retains exact unsaved raw text');
  helper.setTask('another-task');
  assert.equal(split.getSmartSplitTextParts(plan), null, 'a retired source plan still cannot mutate another task');
});

test('smart split repairs only Babel’s late duplicate write, never a user edit made after the split text landed', async t => {
  for (const lateChange of ['babel-duplicate', 'user-edit']) {
    const left = new Section('one', 'track-1', 0, 10);
    const right = new Section('two', 'track-1', 5, 10);
    const rows = [left];
    const helper = harness(t, rows);
    const texts = new Map([[left, 'alpha beta gamma delta']]);
    helper.getRowTextValue = row => texts.get(row) || '';
    helper.getRowEditor = row => ({ target: row, readOnly: false });
    helper.setEditableValue = (editor, text) => { texts.set(editor.target, text); return true; };
    helper.rowsShareSpeaker = () => true;
    helper.waitFor = async predicate => predicate();
    helper.sleep = async ms => {
      if (ms !== 140) return;
      if (lateChange === 'user-edit') texts.set(left, 'alpha beta typed');
      else { texts.set(left, 'alpha beta gamma delta'); texts.set(right, 'alpha beta gamma delta'); }
    };
    createRowTimeApi(helper);
    const split = registerSmartSplit(helper, {
      site: { getRowTimeRange: helper.getRowTimeRange, clamp: (value, min, max) => Math.max(min, Math.min(max, value)) },
      segmentation: { AUTO_SEGMENT_SPLIT_EDGE_GUARD_SECONDS: 0.01, getL0TimingLaneAliases: () => ({ stableId: 'track-1' }) },
      edge: { isAltTimelineEdgeClickEvent: () => false }
    });
    helper.state.smartSplitClickDraft = split.buildSmartSplitPlanForRow(left, 5);
    rows.push(right);
    texts.set(right, 'alpha beta gamma delta');
    split.handleSmartSplitClick({ button: 0, shiftKey: true, ctrlKey: true });
    for (let tick = 0; tick < 10; tick++) await Promise.resolve();
    assert.deepEqual([texts.get(left), texts.get(right)],
      lateChange === 'user-edit' ? ['alpha beta typed', 'gamma delta'] : ['alpha beta', 'gamma delta'], lateChange);
  }
});

test('transcription refuses readonly native EditorControls before requesting AI', async t => {
  const row = new Section('one', 'track-1', 0, 10);
  const helper = harness(t, [row]);
  helper.getRowEditor = () => ({ row, readOnly: true });
  registerSegmentTranscription(helper, { site: { findCurrentSegmentTarget: () => ({ row }) } });
  assert.deepEqual(await helper.transcribeCurrentSegmentWithL0(), { ok: false, reason: 'read-only' });
});

test('selection loop does not restart after task navigation during native time resolution', async t => {
  const helper = harness(t, []);
  let resolveRange;
  let starts = 0;
  const preview = {};
  const api = {
    site: { callSelectionBridge: () => { starts++; }, getWaveformHostFromContainer: () => { throw new Error('stale task reached waveform'); } },
    selection: { ensurePreviewTimeRange: () => new Promise(resolve => { resolveRange = resolve; }) }
  };
  registerSelectionLoop(helper, api);
  helper.state.cutPreview = preview;
  const pending = helper.startSelectionLoop();
  helper.setTask('task-two');
  resolveRange({ startSeconds: 1, endSeconds: 2 });
  assert.equal(await pending, false);
  assert.equal(starts, 0);
  assert.equal(helper.state.selectionLoop, null);
});

test('auto segmentation resolves lanes from native metadata without speaker columns', t => {
  const row = new Section('one', 'recording-id', 0, 10);
  row.identity.processedRecordingId = 'recording-id';
  row.identity.trackLabel = 'Speaker 1';
  const helper = harness(t, [row]);
  const segmentation = registerAutoSegmentation(helper, {});
  const aliases = segmentation.getL0TimingLaneAliases(row, 'Speaker 1');
  assert.equal(aliases.stableId, 'recording-id');
  assert.ok(aliases.fallbackAliases.includes('Speaker 1'));
});

test('Alt-click timing response cannot move a boundary after task navigation', async t => {
  const helper = harness(t, []);
  const container = new Section('wave', 'track-1', 0, 10);
  container.getBoundingClientRect = () => ({ left: 0, width: 100 });
  registerTimelineEdgeAdjustment(helper, {
    site: {
      isVisibleWaveformContainer: () => true,
      clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
      callSelectionBridge: async () => {
        helper.setTask('task-two');
        return { ok: true, startSeconds: 2 };
      }
    },
    loop: { ensureSelectionHostMarker: () => 'old-wave' }
  });
  assert.deepEqual(
    await helper.adjustNearestTimelineSegmentEdgeFromAltClick({ container }, { clientX: 20 }),
    { ok: false, reason: 'stale-task' }
  );
});

test('a cancelled Alt-click pointer never edits a timeline boundary; a released one does', t => {
  const helper = harness(t, []);
  const listeners = new Map();
  globalThis.document.addEventListener = (type, listener) => listeners.set(type, listener);
  const edits = [];
  helper.adjustNearestTimelineSegmentEdgeFromAltClick = async (draft, event) => { edits.push(event.type); };
  const suppressed = [];
  registerTimelineSelection(helper, {
    site: { isFeatureEnabled: () => false, clamp: (value, min, max) => Math.max(min, Math.min(max, value)) },
    edge: { suppressAltTimelineEdgeEvent: event => suppressed.push(event.type) },
    loop: {}, split: {}
  });
  helper.bindCutPreview();
  const end = type => {
    helper.state.timelineEdgeClickDraft = {
      pointerId: 3, startClientX: 20, startClientY: 10,
      containerRect: { left: 0, right: 100, top: 0, bottom: 50 }
    };
    listeners.get(type)({ type, pointerId: 3, clientX: 21, clientY: 10, preventDefault() {}, stopPropagation() {} });
    assert.equal(helper.state.timelineEdgeClickDraft, null);
  };
  end('pointercancel');
  assert.deepEqual(edits, []);
  end('pointerup');
  assert.deepEqual(edits, ['pointerup']);
  assert.deepEqual(suppressed, ['pointercancel', 'pointerup']);
});

test('timeline reads lane identity and scale from the MAIN bridge, never from isolated fibers', t => {
  const listeners = new Set();
  class Element extends EventTarget {
    constructor(root = null) { super(); this.root = root; this.isConnected = true; this.attributes = new Map(); }
    getRootNode() { return this.root; }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    removeAttribute(name) { this.attributes.delete(name); }
    dispatchEvent(event) {
      Object.defineProperty(event, 'target', { value: this });
      for (const listener of listeners) listener(event);
      return true;
    }
  }
  class Root { constructor(host) { this.host = host; } }
  const host = new Element(), otherHost = new Element();
  const container = new Element(new Root(host)), otherContainer = new Element(new Root(otherHost));
  const pageWindow = { addEventListener: (_type, listener) => listeners.add(listener), removeEventListener: (_type, listener) => listeners.delete(listener) };
  for (const [name, value] of Object.entries({ HTMLElement: Element, Element, ShadowRoot: Root,
    document: { documentElement: new Element() } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  const timeline = createTimelineSiteApi({ state: {} });
  assert.equal(timeline.getSpeakerKeyForContainer(container), '', 'no MAIN bridge yet: no lane');
  const dispose = installWaveformQueryResponder(pageWindow, target =>
    target === host ? { trackId: 'recording-one', pixelsPerSecond: 80 } : null);
  assert.equal(timeline.getSpeakerKeyForContainer(container), 'recording-one', 'rows carry the processed recording ID as speaker key');
  assert.equal(timeline.getWaveformPixelsPerSecond(container), 80);
  assert.equal(timeline.getSpeakerKeyForContainer(otherContainer), '');
  assert.equal(host.getAttribute('data-babel-helper-waveform-query'), null, 'the reply attribute never lingers');
  dispose();
  assert.equal(timeline.getWaveformPixelsPerSecond(container), 0);
});
