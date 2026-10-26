import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const built = await build({ entryPoints: ['src/content/native-error-focus.ts'], bundle: true,
  format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { resolveErrorCategorizationFocus } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);

function task() {
  return { projectCategory: 'error-categorization', reviewActionId: 'task', focusSegmentId: 'target',
    features: { editing: false }, playerBar: { props: { diff: { source: 'real', segmentId: 'target' } } },
    annotations: [{ id: 'same-text', processedRecordingId: 'speaker-1', content: 'same words', startTimeInSeconds: 1, endTimeInSeconds: 3 },
      { id: 'target', processedRecordingId: 'speaker-2', content: 'same words', startTimeInSeconds: 8, endTimeInSeconds: 10 }],
    transcriptionChunkProcessedRecordings: [{ processedRecordingId: 'speaker-1' }, { processedRecordingId: 'speaker-2' }] };
}

test('focus follows the explicit native target across tasks, never matching transcript text', () => {
  const props = task();
  const original = structuredClone(props);
  assert.deepEqual(resolveErrorCategorizationFocus(props), { annotationId: 'target', trackId: 'speaker-2', reviewActionId: 'task', start: 8, end: 10 });
  assert.deepEqual(props, original, 'focus must not reduce or change the authoritative task model');
  props.reviewActionId = 'next-task';
  props.focusSegmentId = props.playerBar.props.diff.segmentId = 'same-text';
  assert.deepEqual(resolveErrorCategorizationFocus(props), { annotationId: 'same-text', trackId: 'speaker-1', reviewActionId: 'next-task', start: 1, end: 3 });
});

test('ordinary and synthetic projects never acquire real-audio focus', () => {
  const props = task();
  props.projectCategory = 'transcription';
  assert.equal(resolveErrorCategorizationFocus(props), null);
  props.projectCategory = 'error-categorization';
  props.playerBar.props.diff.source = 'synthetic';
  assert.equal(resolveErrorCategorizationFocus(props), null);
  delete props.playerBar;
  assert.equal(resolveErrorCategorizationFocus(props), null, 'a category without a current diff stays native and unfocused');
});

test('mismatched diff, missing target, missing speaker and editable contracts cannot focus another row', () => {
  for (const mutate of [
    props => { props.playerBar.props.diff.segmentId = 'same-text'; },
    props => { props.annotations = props.annotations.filter(turn => turn.id !== 'target'); },
    props => { props.transcriptionChunkProcessedRecordings = [{ processedRecordingId: 'speaker-1' }]; },
    props => { props.annotations[1].endTimeInSeconds = props.annotations[1].startTimeInSeconds; },
    props => { props.features.editing = true; }
  ]) {
    const props = task();
    mutate(props);
    assert.throws(() => resolveErrorCategorizationFocus(props), /focus|focused/);
  }
});
