import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/features/speaker-workflow.ts'], bundle: true,
  format: 'esm', platform: 'browser', write: false, logLevel: 'silent', plugins: [{
    name: 'committed-speaker-bindings', setup(build) {
      build.onResolve({ filter: /^@nominy\/babel-babel-runtime$/ }, () => ({ path: 'runtime', namespace: 'speaker' }));
      build.onLoad({ filter: /.*/, namespace: 'speaker' }, () => ({ contents: `
        export const readBabelTrackBindings = () => globalThis.speakerFixture.read();
        export const flushBabelClassicInputs = () => true;
        export const readAudioEnhancementState = () => null;
        export const subscribeBabelEditorCommits = callback => globalThis.speakerFixture.subscribe(callback);
      ` }));
    }
  }] });
const { setSpeakerWorkflow } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

function harness(t, laneCount = 2) {
  const commits = new Set(), timers = new Map(), changes = [], events = new EventTarget();
  const f = { reads: 0, current: true, unsupported: false, commits, timers, changes,
    read() { this.reads++; return this.binding; },
    subscribe(callback) {
      if (this.unsupported) throw new Error('unsupported native commit root');
      commits.add(callback);
      return () => commits.delete(callback);
    },
    commit() { for (const callback of [...commits]) callback(); },
    publish() { for (const change of changes.splice(0)) change(); this.commit(); }
  };
  f.binding = { reviewActionId: 'task-one', filterValue: 'all', tracks: [], isCurrent: () => f.current,
    setFilter(value) { changes.push(() => { f.binding.filterValue = value; }); } };
  for (let index = 1; index <= laneCount; index++) {
    const lane = { id: `recording-${index}`, label: `Speaker ${index}`, collapsed: false, muted: false };
    lane.toggleCollapsed = () => changes.push(() => { lane.collapsed = !lane.collapsed; });
    lane.toggleMuted = () => changes.push(() => { lane.muted = !lane.muted; });
    f.binding.tracks.push(lane);
  }
  const values = { speakerFixture: f, document: { querySelector: () => null }, window: {
    addEventListener: (...args) => events.addEventListener(...args),
    removeEventListener: (...args) => events.removeEventListener(...args),
    setTimeout(callback, delay) { assert.equal(delay, 350); timers.set(1, callback); return 1; },
    clearTimeout(id) { timers.delete(id); }
  } };
  for (const [name, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  f.teardown = () => events.dispatchEvent(new Event('babel-helper-bridge-teardown'));
  return f;
}

test('speaker workflow waits for committed native states without polling or repeating toggles', async t => {
  const f = harness(t);
  const pending = setSpeakerWorkflow('Speaker 1');
  assert.equal(f.commits.size, 1);
  assert.equal(f.timers.size, 1, 'only the completion deadline is scheduled');
  assert.equal(f.changes.length, 3);
  const reads = f.reads;
  await Promise.resolve(); await Promise.resolve();
  assert.equal(f.reads, reads, 'idle waiting performs no discovery');
  f.publish();
  assert.deepEqual(await pending, { ok: true });
  assert.equal(f.binding.tracks[0].collapsed, false);
  assert.equal(f.binding.tracks[0].muted, false);
  assert.equal(f.binding.tracks[1].collapsed, true);
  assert.equal(f.binding.tracks[1].muted, true);
  assert.equal(f.commits.size, 0);
  assert.equal(f.timers.size, 0);
});

test('speaker workflow refuses all mutations when committed observation cannot be acquired', async t => {
  const f = harness(t); f.unsupported = true;
  const result = await setSpeakerWorkflow('Speaker 2');
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'native-commit-subscription-failed');
  assert.equal(f.changes.length, 0);
  assert.equal(f.timers.size, 0);
});

test('speaker workflow task replacement cancels without another native toggle', async t => {
  const f = harness(t), pending = setSpeakerWorkflow('Speaker 2');
  const count = f.changes.length;
  f.binding = { ...f.binding, reviewActionId: 'task-two' };
  f.commit();
  assert.deepEqual(await pending, { ok: false, reason: 'stale-task' });
  assert.equal(f.changes.length, count);
  assert.equal(f.commits.size, 0);
  assert.equal(f.timers.size, 0);
});

test('speaker deadline and teardown release native observation without retrying work', async t => {
  const f = harness(t);
  const pending = setSpeakerWorkflow('Speaker 1');
  const reads = f.reads, count = f.changes.length;
  f.timers.get(1)();
  assert.deepEqual(await pending, { ok: false, reason: 'track-state-unsettled' });
  assert.equal(f.reads, reads);
  assert.equal(f.changes.length, count);
  assert.equal(f.commits.size, 0);
  const second = setSpeakerWorkflow('Speaker 1');
  f.teardown();
  assert.deepEqual(await second, { ok: false, reason: 'stale-task' });
  assert.equal(f.commits.size, 0);
  assert.equal(f.timers.size, 0);
});

test('speaker workflow retires same-task source ownership before accepting a completion', async t => {
  const f = harness(t), pending = setSpeakerWorkflow('Speaker 1');
  f.current = false;
  f.commit();
  assert.deepEqual(await pending, { ok: false, reason: 'stale-source' });
  assert.equal(f.commits.size, 0);
  assert.equal(f.timers.size, 0);
});

test('speaker workflow solos one of three lanes by track id and reset restores every lane', async t => {
  const f = harness(t, 3);
  const solo = setSpeakerWorkflow('Speaker 3');
  f.publish();
  assert.deepEqual(await solo, { ok: true });
  assert.equal(f.binding.filterValue, 'recording-3');
  assert.deepEqual(f.binding.tracks.map(lane => [lane.collapsed, lane.muted]), [[true, true], [true, true], [false, false]]);
  const reset = setSpeakerWorkflow(null);
  f.publish();
  assert.deepEqual(await reset, { ok: true });
  assert.equal(f.binding.filterValue, 'all');
  assert.deepEqual(f.binding.tracks.map(lane => [lane.collapsed, lane.muted]), [[false, false], [false, false], [false, false]]);
  assert.deepEqual(await setSpeakerWorkflow('Speaker 4'), { ok: false, reason: 'speaker-unavailable' });
  assert.equal(f.changes.length, 0, 'a speaker absent from the task changes nothing');
});
