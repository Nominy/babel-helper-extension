import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { nativeCommandScope } from './fixtures/native-compiled-scopes.mjs';
import { nativeFactoryOptions } from './fixtures/native-factory-source.mjs';

const bundle = await build({ entryPoints: ['src/content/native-annotation-transaction.ts'], bundle: true,
  format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { resolveNativeAnnotationTransaction } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

function fixture() {
  let annotations = [{ id: 'one', content: 'before' }];
  const initial = annotations;
  const commands = [];
  const history = { executeAndPush(command) { command.do(); commands.push(command); } };
  const writer = update => {
    const native = { isSyncingAnnotationsToWaveSurferRef: { current: false } };
    if (!native.isSyncingAnnotationsToWaveSurferRef.current) {
      annotations = "function" == typeof update ? update(annotations) : update;
    }
  };
  // Babel's compiled command scope; its memo cache keeps the history right before `execute`.
  const { commands: { executeCustomCommand: execute }, memoCache } = nativeCommandScope(history, writer);
  const makeMerge = () => (id, direction) => ({
    content: direction === "above" ? 'previous current' : 'current next',
    start: Math.min(1, 2), end: Math.max(3, 4), do: () => {}, undo: () => {}
  });
  const merge = makeMerge();
  const retainedWrapper = () => { throw new Error('The old panel callback must never choose or execute the transaction'); };
  const controller = { editTurn() {}, updateText() {}, split() {}, remove() {}, mergeUp(id) { merge(id, 'above'); } };
  // The compiled workbench (2026-12-09): the annotation hook's cache keeps the merge after
  // [execute, annotations, writer]; the workbench cache keeps `mergeUp` after [annotationsRef, merge]
  // and the controller after its dependencies.
  const annotationCache = [execute, initial, writer, merge];
  const workbenchCache = [{ current: initial }, merge, controller.mergeUp, controller.editTurn, controller.split, controller];
  memoCache.data.push(annotationCache, workbenchCache);
  const alternate = { memoizedState: null, updateQueue: null };
  const current = { alternate, memoizedState: null, updateQueue: { memoCache } };
  alternate.alternate = current;
  const binding = { annotations: initial, panel: { onMergeAnnotations: retainedWrapper }, controller, history };
  return { current, binding, commands, memoCache, annotationCache, workbenchCache, makeMerge, merge, execute, writer,
    annotations: () => annotations };
}

test('direct native merge dependencies authorize a current transaction and Undo despite an obsolete panel callback', nativeFactoryOptions, () => {
  const f = fixture();
  const capability = resolveNativeAnnotationTransaction(f.current, f.binding);
  const before = f.annotations();
  capability.execute({
    do() { capability.writeAnnotations(rows => rows.map(row => ({ ...row, content: 'after' }))); },
    undo() { capability.writeAnnotations(before); }
  });
  assert.deepEqual(f.annotations(), [{ id: 'one', content: 'after' }]);
  f.commands[0].undo();
  assert.deepEqual(f.annotations(), [{ id: 'one', content: 'before' }]);
});

for (const drift of ['annotations', 'history', 'foreign-controller', 'alternate-only-controller', 'raw-setter', 'ambiguous-command']) {
  test(`current controller rejects ${drift} without mutation`, nativeFactoryOptions, () => {
    const f = fixture();
    if (drift === 'annotations') f.binding.annotations = [{ id: 'replacement', content: 'different task data' }];
    if (drift === 'history') f.binding.history = { executeAndPush() { throw new Error('foreign history'); } };
    if (drift === 'foreign-controller') f.binding.controller = { ...f.binding.controller };
    if (drift === 'alternate-only-controller') {
      f.current.alternate.updateQueue = f.current.updateQueue;
      f.current.updateQueue = null;
    }
    if (drift === 'raw-setter') f.annotationCache[2] = () => { throw new Error('raw setter'); };
    if (drift === 'ambiguous-command') {
      const merge = f.makeMerge();
      f.memoCache.data.push([f.execute, f.binding.annotations, f.writer, merge],
        [{ current: f.binding.annotations }, merge, f.binding.controller.mergeUp]);
    }
    assert.throws(() => resolveNativeAnnotationTransaction(f.current, f.binding));
    assert.deepEqual(f.annotations(), [{ id: 'one', content: 'before' }]);
    assert.equal(f.commands.length, 0);
  });
}

test('a legacy wrapper cannot authorize an otherwise valid merge command', nativeFactoryOptions, () => {
  const f = fixture();
  const confidence = { clearSegment() { assert.fail('retired confidence callback must not run'); } };
  const wrapper = (id, direction) => { confidence.clearSegment(id); f.merge(id, direction); };
  // `mergeUp` now closes over the wrapper, itself a scope over [confidence, merge].
  f.workbenchCache[1] = wrapper;
  f.memoCache.data.push([confidence, f.merge, wrapper]);
  assert.throws(() => resolveNativeAnnotationTransaction(f.current, f.binding));
  assert.equal(f.commands.length, 0);
  assert.deepEqual(f.annotations(), [{ id: 'one', content: 'before' }]);
});
