import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/content/tiling-layout.ts'], bundle: true,
  format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const {
  partitionTilingRows, defaultTilingTree, dockTilingPane, rotateTilingTree, resizeTilingSplit,
  equalizeTilingSplit, tilingLeaves, layoutTilingTree, parseTilingLayout, serializeTilingLayout, minTilingFraction
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

// Live Babel: tracks are recording IDs, while the comparison and its ghost rows name speakers `speaker-N`.
const tracks = [{ id: 'one', label: 'Same label' }, { id: 'two', label: 'Same label' }];
const recordings = [{ speaker: 1, processedRecordingId: 'one' }, { speaker: 2, processedRecordingId: 'two' }];
const ghost = (processedRecordingId, annotationId) =>
  ({ ghost: { processedRecordingId, segmentInfo: { annotationId, startTimeInSeconds: 2 } } });
const ids = count => Array.from({ length: count }, (_, index) => `t${index + 1}`);
const leaf = trackId => ({ trackId });
const equal = count => Array.from({ length: count }, () => 1 / count);
const shape = node => 'trackId' in node ? node.trackId : { [node.direction]: node.children.map(shape) };

test('contract C-TILE-1: Tiling puts comparison ghosts in their speaker’s pane through Babel’s speaker number, never by time, order or display labels', () => {
  const live = { turn: { id: 'live', processedRecordingId: 'one' }, index: 7 };
  const deleted = ghost('speaker-2', 'deleted'), added = ghost('speaker-1', 'added');
  const result = partitionTilingRows(tracks, [live, deleted, added], [...recordings].reverse());
  assert.deepEqual(result.get('one'), [live, added]);
  assert.deepEqual(result.get('two'), [deleted]);
  assert.equal(result.get('one')[0], live);
  assert.equal(result.get('one')[0].index, 7);
  assert.equal(result.get('two')[0], deleted);
  const direct = ghost('two', 'direct');
  assert.deepEqual(partitionTilingRows(tracks, [direct], recordings).get('two'), [direct],
    'a comparison that names the recording itself needs no translation');
});

test('contract C-TILE-1: unknown or ambiguous comparison speakers and foreign turns are never guessed or silently discarded', () => {
  const unresolved = (row, list = recordings) =>
    assert.throws(() => partitionTilingRows(tracks, [row], list), /no current speaker track/);
  unresolved(ghost('speaker-3', 'same-id'));
  unresolved(ghost('speaker-1', 'same-id'), [{ speaker: null, processedRecordingId: 'one' }]);
  unresolved(ghost('speaker-1', 'same-id'),
    [{ speaker: 1, processedRecordingId: 'one' }, { speaker: 1, processedRecordingId: 'two' }]);
  unresolved(ghost('speaker-1', 'same-id'), [{ speaker: 1, processedRecordingId: 'removed-track' }]);
  unresolved({ turn: { id: 'foreign', processedRecordingId: 'removed-track' }, index: 0 });
});

test('default layouts: one row up to three speakers, 2×2 for four, then rows of ⌈√N⌉ columns', () => {
  assert.deepEqual(defaultTilingTree(['a']), leaf('a'));
  assert.deepEqual(defaultTilingTree(ids(3)), { direction: 'row', children: ids(3).map(leaf), sizes: equal(3) });
  assert.deepEqual(shape(defaultTilingTree(ids(4))), { column: [{ row: ['t1', 't2'] }, { row: ['t3', 't4'] }] });
  assert.deepEqual(shape(defaultTilingTree(ids(5))), { column: [{ row: ['t1', 't2', 't3'] }, { row: ['t4', 't5'] }] });
  assert.deepEqual(shape(defaultTilingTree(ids(7))), { column: [{ row: ['t1', 't2', 't3'] }, { row: ['t4', 't5', 't6'] }, 't7'] });
  assert.throws(() => defaultTilingTree([]), /at least one speaker/);
});

test('docking on an edge creates or merges splits; the center swaps speakers; leaves stay unique', () => {
  const row = defaultTilingTree(ids(3));
  const below = dockTilingPane(row, 't3', 't1', 'bottom');
  assert.deepEqual(shape(below), { row: [{ column: ['t1', 't3'] }, 't2'] });
  assert.deepEqual(below.sizes, [0.5, 0.5], 'the removed pane gives its share back to its former siblings');
  assert.deepEqual(below.children[0].sizes, [0.5, 0.5]);
  const merged = dockTilingPane(below, 't2', 't3', 'top');
  assert.deepEqual(shape(merged), { column: ['t1', 't2', 't3'] }, 'same-direction nesting merges into one split');
  assert.ok(Math.abs(merged.sizes.reduce((sum, size) => sum + size, 0) - 1) < 1e-9);
  assert.deepEqual(shape(dockTilingPane(row, 't1', 't3', 'right')), { row: ['t2', 't3', 't1'] });
  const swapped = dockTilingPane(below, 't2', 't3', 'center');
  assert.deepEqual(shape(swapped), { row: [{ column: ['t1', 't2'] }, 't3'] });
  assert.deepEqual(swapped.sizes, below.sizes, 'a swap keeps every size');
  assert.equal(dockTilingPane(row, 't1', 't1', 'left'), row);
});

test('rotation moves every speaker one pane forward in tree order and keeps the shape and sizes', () => {
  const tree = resizeTilingSplit(defaultTilingTree(ids(4)), [], 0, 0.3);
  const rotated = rotateTilingTree(tree);
  assert.deepEqual(tilingLeaves(rotated), ['t4', 't1', 't2', 't3']);
  assert.deepEqual(rotated.sizes, tree.sizes);
  assert.deepEqual(shape(rotateTilingTree(defaultTilingTree(['a', 'b']))), { row: ['b', 'a'] }, 'two speakers swap');
});

test('separators clamp to the minimum pane fraction, keep the pair total, and equalize siblings', () => {
  const tree = defaultTilingTree(ids(3));
  const min = minTilingFraction(3);
  assert.equal(minTilingFraction(2), 0.2, 'two panes keep the former 20–80% range');
  const narrow = resizeTilingSplit(tree, [], 0, 0);
  assert.ok(Math.abs(narrow.sizes[0] - min) < 1e-9);
  assert.ok(Math.abs(narrow.sizes[0] + narrow.sizes[1] - 2 / 3) < 1e-9);
  assert.equal(narrow.sizes[2], 1 / 3);
  const wide = resizeTilingSplit(tree, [], 1, 1);
  assert.ok(Math.abs(wide.sizes[2] - min) < 1e-9);
  assert.deepEqual(equalizeTilingSplit(wide, []).sizes, equal(3));
  const grid = defaultTilingTree(ids(4));
  assert.deepEqual(resizeTilingSplit(grid, [1], 0, 0.7).children[1].sizes.map(size => +size.toFixed(6)), [0.7, 0.3]);
  assert.throws(() => resizeTilingSplit(grid, [0, 0], 0, 0.5), /no longer matches/);
});

test('geometry gives every pane a rectangle and every split boundary a separator', () => {
  const geometry = layoutTilingTree(defaultTilingTree(ids(5)));
  assert.deepEqual([...geometry.panes.keys()], ids(5));
  assert.equal(geometry.separators.length, 4);
  const second = geometry.panes.get('t2');
  assert.deepEqual(second.left, { f: 1 / 3, px: -16 / 3 + 8 });
  assert.equal(geometry.alignEnd, null, 'only two side-by-side panes right-align toward the divider');
  assert.equal(layoutTilingTree(defaultTilingTree(['a', 'b'])).alignEnd, 'a');
  assert.equal(layoutTilingTree(dockTilingPane(defaultTilingTree(['a', 'b']), 'b', 'a', 'bottom')).alignEnd, null);
});

test('stored layouts name speakers by track order and anything malformed falls back to the default', () => {
  const tree = dockTilingPane(defaultTilingTree(ids(3)), 't3', 't1', 'bottom');
  const stored = JSON.parse(JSON.stringify(serializeTilingLayout(tree, ids(3))));
  assert.deepEqual(stored.children[0].children, [{ slot: 0 }, { slot: 2 }]);
  const other = ['x', 'y', 'z'];
  assert.deepEqual(shape(parseTilingLayout(stored, other)), { row: [{ column: ['x', 'z'] }, 'y'] });
  const invalid = [
    null, 'row', { slot: 0 },
    { direction: 'row', children: [{ slot: 0 }, { slot: 0 }, { slot: 1 }], sizes: equal(3) },
    { direction: 'row', children: [{ slot: 0 }, { slot: 1 }], sizes: [0.5, 0.5] },
    { direction: 'row', children: [{ slot: 0 }, { slot: 1 }, { slot: 3 }], sizes: equal(3) },
    { direction: 'row', children: [{ slot: 0 }, { slot: 1 }, { slot: 2 }], sizes: [0.5, 0.5, 0.5] },
    { direction: 'row', children: [{ slot: 0 }, { slot: 1 }, { slot: 2 }], sizes: [1, 0, 0] },
    { direction: 'diagonal', children: [{ slot: 0 }, { slot: 1 }, { slot: 2 }], sizes: equal(3) },
    { direction: 'row', children: [{ slot: 0 }, { direction: 'row', children: [{ slot: 1 }], sizes: [1] }, { slot: 2 }], sizes: equal(3) }
  ];
  for (const value of invalid) assert.equal(parseTilingLayout(value, other), null, JSON.stringify(value));
  assert.throws(() => serializeTilingLayout(tree, ['t1', 't2']), /no current speaker track/);
});
