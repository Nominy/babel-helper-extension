import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function loadEntry(entryPoint) {
  const result = await build({ entryPoints: [entryPoint], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
}

const {
  holdOverallProgress, phasedFraction, audioEnhancementOverallFraction, l0SegmentTranscriptionFraction
} = await loadEntry('src/core/overall-progress.ts');
const { createLongTaskProgress } = await loadEntry('src/ui/long-task-progress.ts');

/** Folds reports through the hold rule the way a bar shows them. */
function shown(fractions) {
  const values = [];
  let current = null;
  for (const fraction of fractions) values.push(current = holdOverallProgress(current, fraction));
  return values;
}

function assertNeverDecreases(values) {
  for (let index = 1; index < values.length; index += 1) {
    if (values[index - 1] !== null) assert.ok(values[index] >= values[index - 1], `step ${index}: ${values[index - 1]} → ${values[index]}`);
  }
}

const lane = (trackIndex, phase, completedChunks = 0, totalChunks = 0) =>
  ({ phase, trackId: `track-${trackIndex}`, trackIndex, trackCount: 2, completedChunks, totalChunks });

// Gold's local order: host admission, per-lane cache lookup, model load, per-lane windows and
// encoding, then per-lane transfer to the page.
const localRun = [
  lane(0, 'queued'), lane(0, 'cache-lookup'), lane(1, 'cache-lookup'), lane(0, 'loading-model'),
  lane(0, 'enhancing', 0, 22), lane(0, 'enhancing', 11, 22), lane(0, 'enhancing', 22, 22), lane(0, 'encoding', 22, 22),
  lane(1, 'enhancing', 0, 22), lane(1, 'enhancing', 21, 22), lane(1, 'enhancing', 22, 22), lane(1, 'encoding', 22, 22),
  lane(0, 'transferring'), lane(1, 'transferring')
];

test('denoise overall progress never decreases across phase and speaker transitions', () => {
  const values = shown(localRun.map(audioEnhancementOverallFraction));
  assertNeverDecreases(values);
  assert.equal(values.at(-1), 0.9);
  // The second speaker's first window starts where the first speaker ended, not at zero.
  assert.equal(audioEnhancementOverallFraction(lane(1, 'enhancing', 0, 22)), audioEnhancementOverallFraction(lane(0, 'encoding', 22, 22)));
});

test('denoise overall progress stays indeterminate until the first window, then holds through uncounted phases', () => {
  const values = shown(localRun.map(audioEnhancementOverallFraction));
  assert.deepEqual(values.slice(0, 4), [null, null, null, null], 'admission, cache lookup and model loading have no counts');
  assert.equal(values[4], 0);
  assert.ok(values.slice(4).every(value => value !== null), 'once determinate, never indeterminate again');
  const remote = [lane(0, 'uploading'), lane(0, 'queued'), lane(0, 'enhancing', 1, 4), lane(1, 'enhancing', 4, 4), lane(0, 'transferring')]
    .map(progress => ({ ...progress, backend: 'swarm' }));
  assert.deepEqual(shown(remote.map(audioEnhancementOverallFraction)), [null, null, 0.1125, 0.9, 0.9]);
  assert.deepEqual(shown([lane(0, 'cache-lookup'), lane(0, 'cache-hit'), lane(1, 'cache-hit'), lane(0, 'transferring')]
    .map(audioEnhancementOverallFraction)), [null, null, null, null], 'cache reuse has no counted work');
});

test('denoise overall progress reaches 100% only when the run completes', () => {
  for (const progress of localRun) assert.ok((audioEnhancementOverallFraction(progress) ?? 0) < 1);
  assert.equal(audioEnhancementOverallFraction(undefined), null);
  assert.equal(holdOverallProgress(0.9, 1), 1);
});

test('phased fractions weight sequential phases and clamp their inner counts', () => {
  assert.equal(phasedFraction([1, 3], 0, 0, 2), 0);
  assert.equal(phasedFraction([1, 3], 0, 2, 2), 0.25);
  assert.equal(phasedFraction([1, 3], 1, 0, 2), 0.25, 'the next phase starts where the previous ended');
  assert.equal(phasedFraction([1, 3], 1, 1, 2), 0.625);
  assert.equal(phasedFraction([1, 3], 1, 2, 2), 1);
  assert.equal(phasedFraction([1, 3], 1, 0, 0), 0.25, 'a phase without counts contributes nothing yet');
});

test('L0 segment transcription is one bar from admission to the written text', () => {
  const events = ['', 'accepted', 'capturing-audio', 'calling-backend', 'backend-waiting', 'backend-waiting'];
  const values = shown(events.map(l0SegmentTranscriptionFraction));
  assert.deepEqual(values, [null, 0.05, 0.05, 0.25, 0.25, 0.25], 'heartbeats hold; elapsed time never adds progress');
  assert.ok(values.every(value => value === null || value < 1));
});

class FakeElement {
  constructor(document, tagName) {
    this.ownerDocument = document;
    this.tagName = tagName;
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.attributes = new Map();
    this.classList = { add() {} };
    this.style = { removeProperty() {}, setProperty() {} };
    this.textContent = '';
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
    this.parentElement = null;
  }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
}

function longTaskHarness(t) {
  const timers = [];
  const document = { querySelector: () => ({}), getElementById: () => ({}) };
  document.createElement = tag => new FakeElement(document, tag);
  document.documentElement = new FakeElement(document, 'html');
  document.body = document.documentElement.appendChild(new FakeElement(document, 'body'));
  const previous = Object.fromEntries(['document', 'window', 'HTMLElement'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.assign(globalThis, { document, HTMLElement: FakeElement, window: { setTimeout: callback => timers.push(callback) } });
  t.after(() => {
    for (const [name, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
    }
  });
  const helper = { state: {} };
  const progress = createLongTaskProgress(helper, { site: { clamp: (value, min, max) => Math.min(max, Math.max(min, value)) } });
  const toast = () => helper.state.longTaskProgress;
  const view = () => ({
    width: toast().fill.style.width,
    indeterminate: toast().fill.parentElement.dataset.indeterminate,
    label: toast().label.textContent
  });
  return { progress, toast, view, timers };
}

test('long-task toast holds one monotonic overall bar per operation', t => {
  const { progress, view } = longTaskHarness(t);
  progress.updateLongTaskProgress({ label: 'Getting ready…', current: 0, total: 0, percent: null, detail: 'Waiting for timestamps…' });
  assert.deepEqual(view(), { width: '0%', indeterminate: 'true', label: 'Getting ready…' });
  progress.updateLongTaskProgress({ label: 'Trimming…', current: 0, total: 10, percent: 4 });
  assert.deepEqual(view(), { width: '4%', indeterminate: 'false', label: 'Trimming… 4%' });
  progress.updateLongTaskProgress({ label: 'Removing silent segments…', current: 0, total: 3, percent: 2 });
  assert.equal(view().width, '4%', 'a lower report cannot move the bar back within one operation');
  progress.updateLongTaskProgress({ label: 'Placing text…', current: 0, total: 0, percent: null });
  assert.deepEqual(view(), { width: '4%', indeterminate: 'false', label: 'Placing text… 4%' }, 'uncounted sub-steps hold');
  progress.updateLongTaskProgress({ label: 'Trimming…', current: 5, total: 10 });
  assert.equal(view().width, '50%', 'without a percent, current/total is the overall share');
  progress.dismissLongTaskProgress();
  progress.updateLongTaskProgress({ label: 'Trimming…', current: 1, total: 10 });
  assert.equal(view().width, '10%', 'a new operation starts over');
});

test('L0 segment toast: indeterminate start, held backend wait, full only at completion or failure', t => {
  const { progress, toast, view } = longTaskHarness(t);
  const range = { startSeconds: 1, endSeconds: 4 };
  progress.updateL0SegmentTranscriptionProgress(null, range);
  assert.equal(view().indeterminate, 'true');
  progress.updateL0SegmentTranscriptionProgress({ event: 'calling-backend' }, range);
  assert.equal(view().width, '25%');
  progress.updateL0SegmentTranscriptionProgress({ event: 'backend-waiting', elapsedMs: 120000 }, range);
  assert.equal(view().width, '25%');
  assert.equal(toast().detail.textContent, 'Writing text… 120s');
  progress.showL0SegmentTranscriptionFailure({ ok: false });
  assert.deepEqual(view(), { width: '100%', indeterminate: 'false', label: 'Couldn’t transcribe' });
  assert.equal(toast().fill.dataset.tone, 'danger');
  progress.updateL0SegmentTranscriptionProgress(null, range);
  assert.equal(view().indeterminate, 'true', 'a new transcription replaces a lingering failure from zero');
  assert.equal(toast().fill.dataset.tone, undefined);
});

test('L0 segment failure says why a stale result was refused instead of reporting no text', t => {
  const { progress, toast } = longTaskHarness(t);
  const detail = result => { progress.showL0SegmentTranscriptionFailure(result); return toast().detail.textContent; };
  const noText = detail({ ok: false, reason: 'empty-transcription', broker: { ok: true } });
  const stale = ['segment-no-longer-empty', 'segment-no-longer-current', 'segment-boundaries-changed', 'task-changed',
    'transcription-write-failed'].map(reason => detail({ ok: false, reason }));
  for (const message of stale) assert.ok(message && message !== noText, 'a refused result is not reported as missing text');
  assert.equal(new Set(stale).size, stale.length, 'each refusal says what changed');
  assert.equal(detail({ ok: false, reason: 'l0-transcription-failed', broker: { message: 'Server is busy.' } }), 'Server is busy.');
  assert.equal(detail({ ok: false, reason: 'toString' }), noText, 'only own reasons select a refusal message');
});
