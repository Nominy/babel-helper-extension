import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/features/audio-trim.ts', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
  plugins: [{
    name: 'task-guard',
    setup(build) {
      build.onResolve({ filter: /l0-timing-identity$/ }, () => ({ path: 'guard', namespace: 'test' }));
      build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
        contents: 'export const captureL0TaskGuard = () => globalThis.audioTrimTaskGuard;', loader: 'js'
      }));
    }
  }]
});
const { registerAudioTrim } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const label = seconds => `0:${seconds.toFixed(3)}`;

/** `responses` maps each bridge operation to the queue of replies it gives, in call order. */
function fixture(t, responses, { outward = true } = {}) {
  class Row {
    isConnected = true;
    constructor(speaker, startSeconds, endSeconds) { Object.assign(this, { speaker, startSeconds, endSeconds }); }
  }
  const oldElement = globalThis.HTMLElement;
  const oldGuard = globalThis.audioTrimTaskGuard;
  globalThis.HTMLElement = Row;
  globalThis.audioTrimTaskGuard = () => () => true;
  t.after(() => {
    globalThis.HTMLElement = oldElement;
    globalThis.audioTrimTaskGuard = oldGuard;
  });
  const previous = new Row('a', 0, 1.5);
  const row = new Row('a', 2, 6);
  const next = new Row('a', 7, 9);
  const other = new Row('b', 1.7, 8);
  const bridgeCalls = [];
  const moves = [];
  const progress = [];
  const labelsOf = target => ({ startText: label(target.startSeconds), endText: label(target.endSeconds) });
  const helper = {
    state: {},
    sleep: async () => {},
    getRowIdentity: target => ({ annotationId: target === row ? 'row' : 'other' }),
    getRowSpeakerKey: target => target.speaker,
    getTranscriptRows: () => [previous, other, row, next],
    setSegmentBoundaryTime: async move => {
      moves.push([move.side, move.targetSeconds, move.startText, move.endText, move.annotationId]);
      row[move.side === 'left' ? 'startSeconds' : 'endSeconds'] = move.targetSeconds;
      return { ok: true };
    }
  };
  const api = {
    loop: { ensureSelectionHostMarker: () => 'host' },
    segmentation: {
      AUTO_SEGMENT_STRUCTURAL_SILENCE_THRESHOLD: 0.02,
      updateAutoSegmentProgress: detail => progress.push(['segmentation', detail])
    },
    progress: {
      updateLongTaskProgress: detail => progress.push(['long-task', detail]),
      dismissLongTaskProgress: () => progress.push(['dismiss'])
    },
    site: {
      callSelectionBridge: async (operation, payload) => {
        bridgeCalls.push([operation, payload]);
        return responses[operation]?.shift() ?? null;
      },
      findRowByTimeLabels: () => row,
      findRowByTimeRange: () => row,
      findRegionEntryForRow: () => null,
      getRowTimeLabels: target => labelsOf(target),
      getRowTimeRange: target => ({ startSeconds: target.startSeconds, endSeconds: target.endSeconds }),
      isFeatureEnabled: name => name === 'audioTrimOutwardPass' && outward,
      collectAllSegmentTargets: () => [target]
    }
  };
  const target = { container: new Row('a', 0, 0), entry: labelsOf(row), speakerKey: 'a', row };
  const trim = registerAudioTrim(helper, api);
  return { helper, trim, target, bridgeCalls, moves, progress };
}

test('trim, outward pass capped by the same-speaker neighbour, then a final trim', async t => {
  const f = fixture(t, {
    'trim-segment-audio': [{ ok: true, foundAudio: true, targetStartSeconds: 1.9, targetEndSeconds: 5.5 }],
    'extend-segment-audio-to-silence': [{ ok: true, targetStartSeconds: 1, targetEndSeconds: 8 }],
    'trim-segment-audio-for-speaker': [{ ok: true, foundAudio: true, targetStartSeconds: 1.6, targetEndSeconds: 5.4 }]
  });
  const result = await f.trim.trimSegmentTarget(f.target);
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.deepEqual(f.bridgeCalls, [
    ['trim-segment-audio', { hostMarker: 'host', startSeconds: 2, endSeconds: 6, amplitudeThreshold: 0.02, paddingSeconds: 0.005 }],
    ['extend-segment-audio-to-silence', { hostMarker: 'host', startSeconds: 2, endSeconds: 5.5, amplitudeThreshold: 0.02, stepSeconds: 0.05 }],
    ['trim-segment-audio-for-speaker', { speakerKey: 'a', startSeconds: 1.51, endSeconds: 5.5, amplitudeThreshold: 0.02, paddingSeconds: 0.005 }]
  ]);
  assert.deepEqual(f.moves, [
    ['right', 5.5, '0:2.000', '0:6.000', 'row'],
    ['left', 1.51, '0:2.000', '0:5.500', 'row'],
    ['right', 5.4, '0:1.510', '0:5.500', 'row'],
    ['left', 1.6, '0:1.510', '0:5.400', 'row']
  ]);
});

test('a failed waveform-host trim falls back to the speaker lane', async t => {
  const f = fixture(t, {
    'trim-segment-audio': [{ ok: false, reason: 'missing-host' }],
    'trim-segment-audio-for-speaker': [{ ok: true, foundAudio: false }]
  });
  const result = await f.trim.trimSegmentTarget(f.target, { amplitudeThreshold: 0.1 });
  assert.deepEqual(result, { ok: true, changed: false, reason: 'no-audio-above-threshold' });
  assert.deepEqual(f.bridgeCalls.map(([operation, payload]) => [operation, payload.amplitudeThreshold]),
    [['trim-segment-audio', 0.1], ['trim-segment-audio-for-speaker', 0.1]]);
});

test('an inward trim stays reported as a change when the outward bridge fails', async t => {
  const f = fixture(t, {
    'trim-segment-audio': [{ ok: true, foundAudio: true, targetStartSeconds: 1.9, targetEndSeconds: 5.5 }],
    'extend-segment-audio-to-silence': [{ ok: false, reason: 'missing-audio' }],
    'extend-segment-audio-to-silence-for-speaker': [{ ok: false, reason: 'missing-audio' }]
  });
  const result = await f.trim.trimSegmentTarget(f.target);
  assert.equal(result.ok, true);
  assert.equal(result.changed, true, 'the right edge already moved');
  assert.deepEqual(f.moves, [['right', 5.5, '0:2.000', '0:6.000', 'row']]);
});

test('an inward-only change still gets the final trim pass', async t => {
  const f = fixture(t, {
    'trim-segment-audio': [{ ok: true, foundAudio: true, targetStartSeconds: 1.9, targetEndSeconds: 5.5 }],
    'extend-segment-audio-to-silence': [{ ok: true, targetStartSeconds: 2, targetEndSeconds: 5 }],
    'trim-segment-audio-for-speaker': [{ ok: true, foundAudio: false }]
  });
  const result = await f.trim.trimSegmentTarget(f.target);
  assert.equal(result.changed, true);
  assert.deepEqual(result.finalTrim, { ok: true, foundAudio: false });
  assert.deepEqual(f.bridgeCalls.map(([operation]) => operation),
    ['trim-segment-audio', 'extend-segment-audio-to-silence', 'trim-segment-audio-for-speaker']);
});

test('trimming every segment reports phase progress and counts changed rows', async t => {
  const f = fixture(t, {
    'trim-segment-audio': [{ ok: true, foundAudio: true, targetStartSeconds: 2.5, targetEndSeconds: 5.5 }]
  });
  const result = await f.helper.trimAllSegmentsToAudio({ progressPhase: 'preTrim', progressLabel: ' Trimming… ', keepProgress: true });
  assert.deepEqual(result, { ok: true, changedCount: 1 });
  assert.deepEqual(f.progress.map(([kind, detail]) => [kind, detail.phase, detail.label, detail.detail]), [
    ['segmentation', 'preTrim', 'Trimming…', '0 / 1 segments'],
    ['segmentation', 'preTrim', 'Trimming…', '0 / 1 segments'],
    ['segmentation', 'preTrim', 'Trimming…', '1 / 1 segments']
  ]);
});
