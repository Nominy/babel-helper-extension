import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { nativeCommandScope } from './fixtures/native-compiled-scopes.mjs';

const bundle = await build({ entryPoints: ['src/content/native-annotation-transaction.ts'], bundle: true,
  format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { resolveNativeAnnotationTransaction } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
const hooks = entries => entries.reduceRight((next, memoizedState) => ({ memoizedState, next }), null);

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
  const dependencies = [controller.editTurn, controller.updateText, merge, controller.split, controller.remove];
  const entries = [[merge, [initial, execute, writer]], [controller, dependencies]];
  const alternate = { memoizedState: hooks([[() => {}, []]]) };
  const current = { alternate, memoizedState: hooks(entries), updateQueue: { memoCache } };
  alternate.alternate = current;
  const binding = { annotations: initial, panel: { onMergeAnnotations: retainedWrapper }, controller, history };
  return { current, binding, commands, entries, dependencies, makeMerge, merge, execute, writer,
    refresh() { current.memoizedState = hooks(entries); }, annotations: () => annotations };
}

test('direct native merge dependencies authorize a current transaction and Undo despite an obsolete panel callback', () => {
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
  test(`current controller rejects ${drift} without mutation`, () => {
    const f = fixture();
    if (drift === 'annotations') f.binding.annotations = [{ id: 'replacement', content: 'different task data' }];
    if (drift === 'history') f.binding.history = { executeAndPush() { throw new Error('foreign history'); } };
    if (drift === 'foreign-controller') f.binding.controller = { ...f.binding.controller };
    if (drift === 'alternate-only-controller') {
      f.current.alternate.memoizedState = f.current.memoizedState;
      f.current.memoizedState = null;
    }
    if (drift === 'raw-setter') f.entries[0][1][2] = () => { throw new Error('raw setter'); };
    if (drift === 'ambiguous-command') {
      const merge = f.makeMerge();
      f.dependencies.push(merge);
      f.entries.push([merge, [f.binding.annotations, f.execute, f.writer]]);
      f.refresh();
    }
    assert.throws(() => resolveNativeAnnotationTransaction(f.current, f.binding));
    assert.deepEqual(f.annotations(), [{ id: 'one', content: 'before' }]);
    assert.equal(f.commands.length, 0);
  });
}

test('a legacy wrapper cannot authorize an otherwise valid merge command', () => {
  const f = fixture();
  const confidence = { clearSegment() { assert.fail('retired confidence callback must not run'); } };
  const wrapper = (id, direction) => { confidence.clearSegment(id); f.merge(id, direction); };
  f.dependencies.splice(0, f.dependencies.length, wrapper);
  f.entries.push([wrapper, [confidence, f.merge]]);
  f.refresh();
  assert.throws(() => resolveNativeAnnotationTransaction(f.current, f.binding));
  assert.equal(f.commands.length, 0);
  assert.deepEqual(f.annotations(), [{ id: 'one', content: 'before' }]);
});
