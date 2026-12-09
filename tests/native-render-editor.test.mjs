import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const built = await build({ entryPoints: ['src/content/native-render-editor.ts'], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { createNativeEditorAdapter } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);
const jsx = (type, props, key) => ({ type, props, key });
const SENTINEL = Symbol.for('react.memo_cache_sentinel');
/** React Compiler output for Babel's row words: dependency slots [end, vocabulary, start, content], then the words. */
function compiledWords(cache, props, calculate) {
  const content = typeof props.turn.content === 'string' ? props.turn.content : '';
  const start = props.turn.startTimeInSeconds ?? 0, end = props.turn.endTimeInSeconds ?? 0;
  if (cache[0] !== end || cache[1] !== props.vocabulary || cache[2] !== start || cache[3] !== content) {
    cache[4] = calculate();
    cache[0] = end; cache[1] = props.vocabulary; cache[2] = start; cache[3] = content;
  }
  return cache[4];
}

function harness() {
  let active;
  const equalDeps = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const React = {
    useRef(value) { const index = active.cursor++; return active.hooks[index] ||= { current: value }; },
    useState(initial) {
      const owner = active, index = owner.cursor++;
      owner.hooks[index] ||= { value: typeof initial === 'function' ? initial() : initial };
      return [owner.hooks[index].value, next => { const state = owner.hooks[index]; state.value = typeof next === 'function' ? next(state.value) : next; owner.dirty = true; }];
    },
    useMemo(calculate, deps) {
      const index = active.cursor++, prior = active.hooks[index];
      if (!prior || !equalDeps(prior.deps, deps)) active.hooks[index] = { value: calculate(), deps };
      return active.hooks[index].value;
    },
    useCallback(callback, deps) { return React.useMemo(() => callback, deps); },
    useLayoutEffect(effect, deps) {
      const owner = active, index = owner.cursor++, prior = owner.hooks[index];
      if (!prior || !equalDeps(prior.deps, deps)) owner.effects.push(() => { prior?.release?.(); owner.hooks[index] = { deps, release: effect() }; });
    },
    useSyncExternalStore(subscribe, snapshot) {
      const owner = active, index = owner.cursor++;
      const prior = owner.hooks[index];
      if (!prior || prior.subscribe !== subscribe) owner.effects.push(() => {
        prior?.release?.();
        const record = { subscribe, snapshot, value: snapshot(), notifications: 0 };
        record.release = subscribe(() => { record.notifications++; owner.dirty = true; record.value = record.snapshot(); });
        owner.hooks[index] = record;
      });
      else prior.snapshot = snapshot;
      return snapshot();
    },
    memo(render, compare) { return { render, compare }; },
    forwardRef(render) { return { render: props => render(props, props.ref) }; },
    createContext(value) { return { value }; }
  };
  React.useEffect = React.useLayoutEffect;
  // React's own `react/compiler-runtime`: its only export `c` reads the dispatcher's memo cache.
  const dispatcher = {
    useMemoCache(size) { const index = active.cursor++; return active.hooks[index] ||= Array.from({ length: size }, () => SENTINEL); }
  };
  const compiler = { c(size) { return dispatcher.useMemoCache(size); } };
  return { React, compiler, instance(type) {
    const owner = { hooks: [], cursor: 0, effects: [], dirty: true };
    return {
      owner,
      render(props, commit = true) {
        if (!owner.dirty && type.compare?.(owner.props, props)) return owner.output;
        owner.cursor = 0; owner.effects = []; owner.dirty = false; active = owner;
        try { owner.output = (type.render || type)(props); owner.props = props; }
        finally { active = null; }
        if (commit) this.commit();
        return owner.output;
      },
      commit() { for (const effect of owner.effects.splice(0)) effect(); },
      release() { for (const hook of owner.hooks) hook?.release?.(); }
    };
  } };
}
function clock() {
  let time = 0;
  const listeners = new Set();
  return { subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }, getTime: () => time,
    update(value) { time = value; for (const listener of listeners) listener(); }, listeners };
}
function setup() {
  const runtime = harness(), reports = [];
  const adapter = createNativeEditorAdapter(value => reports.push(value));
  const React = adapter.adaptImport(runtime.React), c = adapter.adaptImport(runtime.compiler).c;
  const runtimeJsx = { jsx, jsxs: jsx };
  return { ...runtime, nativeReact: runtime.React, React, c, reports, adapter, jsx: adapter.adaptImport(runtimeJsx).jsx, runtimeJsx };
}
function rowProps(playhead, id, start = 0) {
  return { turn: { id, content: 'native tokens', startTimeInSeconds: start, endTimeInSeconds: start + 2 },
    issues: [], vocabulary: {}, handlers: {}, playhead,
    readOnly: false, localEdits: false, isEditing: false, diffMap: null };
}

test('real native word cache stays authoritative; rows share one clock subscription with indexed notifications', () => {
  const run = setup(), playhead = clock();
  let bodies = 0, tokenizations = 0;
  function RenamedNativeTurn(props) {
    bodies++;
    const words = compiledWords(run.c(5), props, () => { tokenizations++; return [
      { nativeToken: 'custom-private-tokenizer', startTime: props.turn.startTimeInSeconds, endTime: props.turn.endTimeInSeconds }
    ]; });
    const snapshot = () => words.findIndex(word => playhead.getTime() >= word.startTime && playhead.getTime() < word.endTime);
    const active = run.React.useSyncExternalStore(props.playhead.subscribe, snapshot, snapshot);
    const [local, setLocal] = run.React.useState('native-local');
    return { words, active, local, setLocal, props };
  }
  const propsA = rowProps(playhead, 'a'), propsB = rowProps(playhead, 'b', 10);
  const elementA = run.jsx(RenamedNativeTurn, propsA, 'a'), elementB = run.jsx(RenamedNativeTurn, propsB, 'b');
  assert.equal(elementA.props.className, 'babel-helper-native-turn');
  assert.equal(elementA.key, 'a');
  const a = run.instance(elementA.props.children.type), b = run.instance(elementB.props.children.type);
  const first = a.render(propsA); b.render(propsB);
  assert.equal(first.words[0].nativeToken, 'custom-private-tokenizer');
  assert.equal(playhead.listeners.size, 1);
  const aStore = a.owner.hooks.find(hook => hook?.subscribe), bStore = b.owner.hooks.find(hook => hook?.subscribe);
  playhead.update(0.5); playhead.update(1.5);
  assert.equal(aStore.notifications, 0); assert.equal(bStore.notifications, 0);
  playhead.update(2); playhead.update(10); playhead.update(0);
  assert.equal(aStore.notifications, 2); assert.equal(bStore.notifications, 2);
  first.setLocal('edited');
  assert.equal(a.render(propsA).local, 'edited');
  const unchanged = { ...propsA, issues: [] };
  a.render(unchanged);
  assert.equal(bodies, 3); assert.equal(tokenizations, 2);
  const changed = { ...unchanged, readOnly: true, isEditing: true, diffMap: new Map(), handlers: { onChange() {} } };
  const changedRow = a.render(changed);
  assert.equal(changedRow.props.handlers, changed.handlers);
  assert.equal(changedRow.props.readOnly, true);
  assert.equal(changedRow.props.diffMap, changed.diffMap);
  assert.equal(changedRow.props.issues, first.props.issues);
  assert.equal(tokenizations, 2);
  assert.equal(a.render(changed).local, 'edited');
  a.release(); assert.equal(playhead.listeners.size, 1);
  b.release(); assert.equal(playhead.listeners.size, 0);
  run.adapter.release();
});

test('native vocabulary dependencies refresh indexed word boundaries without disabling playback', () => {
  const run = setup(), playhead = clock();
  playhead.update(1.25);
  function NativeVocabularyTurn(props) {
    const words = compiledWords(run.c(5), props, () => props.vocabulary.length
      ? [{ text: props.vocabulary[0], startTime: 0, endTime: 2 }]
      : [{ text: 'first', startTime: 0, endTime: 1 }, { text: 'second', startTime: 1, endTime: 2 }]);
    const snapshot = () => words.findIndex(word => playhead.getTime() >= word.startTime && playhead.getTime() < word.endTime);
    return { words, active: run.React.useSyncExternalStore(props.playhead.subscribe, snapshot, snapshot) };
  }
  const props = { ...rowProps(playhead, 'vocabulary'), vocabulary: [] };
  const element = run.jsx(NativeVocabularyTurn, props, 'vocabulary');
  const row = run.instance(element.props.children.type);
  assert.equal(row.render(props).active, 1);
  const changed = { ...props, vocabulary: ['first second'] };
  const merged = row.render(changed);
  assert.equal(merged.active, 0);
  assert.equal(merged.words[0].text, 'first second');
  assert.equal(playhead.listeners.size, 1);
  playhead.update(2);
  assert.equal(row.render(changed).active, -1);
  assert.ok(run.reports.some(report => report.boundary === 'turn-playhead' && report.state === 'installed'));
  assert.equal(run.reports.some(report => report.state === 'unsupported'), false);
  row.release();
  assert.equal(playhead.listeners.size, 0);
  run.adapter.release();
});

test('a native row error cannot leak its render scope into later components', () => {
  const run = setup(), playhead = clock(), props = rowProps(playhead, 'bad');
  function ThrowingTurn() { throw new Error('native failure'); }
  const wrapped = run.jsx(ThrowingTurn, props).props.children.type;
  assert.throws(() => run.instance(wrapped).render(props), /native failure/);
  // Same cached words and store as the failed row, outside any row.
  const snapshot = () => 'native store';
  const outside = run.instance(() => {
    compiledWords(run.c(5), props, () => [{ startTime: 0, endTime: 2 }]);
    return run.React.useSyncExternalStore(playhead.subscribe, snapshot, snapshot);
  });
  assert.equal(outside.render({}), 'native store');
  assert.equal(run.reports.some(report => report.boundary === 'turn-playhead'), false);
  assert.equal(run.reports.some(report => report.state === 'unsupported'), false);
  run.adapter.release();
});

test('task data that disagrees with the indexed playhead keeps Babel’s own store as a fallback, never a failure', () => {
  const run = setup(), playhead = clock();
  playhead.update(0.5);
  function OtherSnapshotTurn(props) {
    const words = compiledWords(run.c(5), props, () => [{ startTime: 0, endTime: 1 }, { startTime: 1, endTime: 2 }]);
    // A word index, but not the first half-open interval Helper would pick.
    const snapshot = () => words.length;
    return run.React.useSyncExternalStore(props.playhead.subscribe, snapshot, snapshot);
  }
  const turnProps = rowProps(playhead, 'other');
  const row = run.instance(run.jsx(OtherSnapshotTurn, turnProps, 'other').props.children.type);
  assert.equal(row.render(turnProps), 2, 'Babel’s own playhead store stays in use');
  assert.ok(run.reports.some(report => report.boundary === 'turn-playhead' && report.state === 'fallback'));
  assert.equal(run.reports.some(report => report.state === 'unsupported'), false);
  row.release();
  run.adapter.release();
});

test('Editable forwards refs/native props and uses only the latest committed beforeinput callback', () => {
  const run = setup(), calls = [], ref = {};
  function Editable() {}
  const firstProps = { ref, renderElement() {}, renderLeaf() {}, readOnly: false, onDOMBeforeInput: () => calls.push('first') };
  const firstElement = run.jsx(Editable, firstProps);
  const editable = run.instance(firstElement.type);
  const first = editable.render(firstProps), handler = first.props.onDOMBeforeInput;
  assert.equal(first.type, Editable); assert.equal(first.props.ref, ref);
  const nextProps = { ...firstProps, readOnly: true, onDOMBeforeInput: () => calls.push('second') };
  assert.equal(run.jsx(Editable, nextProps).type, firstElement.type);
  const next = editable.render(nextProps, false);
  assert.equal(next.props.onDOMBeforeInput, handler); assert.equal(next.props.readOnly, true);
  handler(); assert.deepEqual(calls, ['first']);
  editable.commit(); handler(); assert.deepEqual(calls, ['first', 'second']);
  assert.notEqual(run.React.useSyncExternalStore, run.nativeReact.useSyncExternalStore);
  assert.equal(run.runtimeJsx.jsx, jsx);
  run.adapter.release();
  assert.equal(run.jsx(Editable, nextProps).type, firstElement.type);
  assert.equal(editable.render(nextProps).props.onDOMBeforeInput, handler);
});

test('renamed Slate-history exports bind the actual returned editor and native API without global edits', () => {
  const run = setup(), editor = { children: [], history: { undos: ['native'], redos: [] } };
  const api = { isHistoryEditor: value => value === editor, withNewBatch(value, callback) { assert.equal(value, editor); callback(); } };
  let calls = 0;
  const original = { renamedApi: api, renamedWithHistory(value) { calls++; assert.equal(value, editor); return value; } };
  const adapted = run.adapter.adaptImport(original);
  assert.notEqual(adapted, original); assert.equal(adapted.renamedApi, api);
  assert.equal(adapted.renamedWithHistory(editor), editor);
  assert.equal(editor[Symbol.for('babel-helper/native-slate-history/oct15')], api);
  assert.equal(calls, 1); assert.deepEqual(editor.history.undos, ['native']);
  const unrelated = { something: () => 'unchanged' };
  assert.equal(run.adapter.adaptImport(unrelated), unrelated);
  assert.equal(run.adapter.adaptImport(original), adapted);
  run.adapter.release();
  assert.equal(run.adapter.adaptImport(original), adapted);
});

test('teardown preserves mounted row identity, native local state and ongoing clock notifications', () => {
  const run = setup(), playhead = clock(), props = rowProps(playhead, 'mounted');
  function NativeTurn(props) {
    const words = compiledWords(run.c(5), props, () => [{ startTime: 0, endTime: 2 }]);
    const snapshot = () => words.findIndex(word => playhead.getTime() >= word.startTime && playhead.getTime() < word.endTime);
    const active = run.React.useSyncExternalStore(playhead.subscribe, snapshot, snapshot);
    const [pendingEdit, edit] = run.React.useState('initial');
    return { pendingEdit, edit, active };
  }
  const element = run.jsx(NativeTurn, props, 'mounted');
  const row = run.instance(element.props.children.type);
  row.render(props).edit('uncommitted native edit');
  assert.equal(row.render(props).pendingEdit, 'uncommitted native edit');
  const hookCount = row.owner.cursor;
  run.adapter.release();
  assert.equal(run.jsx(NativeTurn, props, 'mounted').props.children.type, element.props.children.type);
  assert.equal(playhead.listeners.size, 1);
  playhead.update(3);
  const next = row.render(props);
  assert.equal(next.active, -1);
  assert.equal(next.pendingEdit, 'uncommitted native edit');
  assert.equal(row.owner.cursor, hookCount);
  assert.equal(playhead.listeners.size, 1);
  row.release();
  assert.equal(playhead.listeners.size, 0);
});

test('abandoned renders never subscribe and fully unmounted clocks can remount before teardown', () => {
  const run = setup(), playhead = clock(), props = rowProps(playhead, 'remount');
  function NativeTurn(props) {
    const words = compiledWords(run.c(5), props, () => [{ startTime: 0, endTime: 2 }]);
    const snapshot = () => words.findIndex(word => playhead.getTime() >= word.startTime && playhead.getTime() < word.endTime);
    return run.React.useSyncExternalStore(playhead.subscribe, snapshot, snapshot);
  }
  const type = run.jsx(NativeTurn, props).props.children.type;
  run.instance(type).render(props, false);
  assert.equal(playhead.listeners.size, 0);
  const first = run.instance(type);
  assert.equal(first.render(props), 0);
  assert.equal(playhead.listeners.size, 1);
  playhead.update(3);
  first.release();
  assert.equal(playhead.listeners.size, 0);
  const second = run.instance(type);
  assert.equal(second.render(props), -1);
  assert.equal(playhead.listeners.size, 1);
  playhead.update(1);
  assert.equal(second.render(props), 0);
  run.adapter.release();
  assert.equal(playhead.listeners.size, 1);
  second.release();
  assert.equal(playhead.listeners.size, 0);
});

test('namespace discovery does not probe dynamic RPC members or invoke unrelated APIs', () => {
  const reads = [], requests = [];
  const client = new Proxy(function() {}, {
    get(_target, key) {
      reads.push(key);
      if (key === 'query') return value => { requests.push(value); return value.id; };
      throw new Error(`Unsupported RPC member: ${String(key)}`);
    }
  });
  const adapter = createNativeEditorAdapter();
  const imported = adapter.adaptImport({ rpc: client });
  const direct = adapter.adaptImport(client);
  assert.deepEqual(reads, []);
  assert.deepEqual(requests, []);
  assert.equal(imported.rpc.query({ id: 'native-task' }), 'native-task');
  assert.equal(direct.query({ id: 'next-task' }), 'next-task');
  assert.deepEqual(reads, ['query', 'query']);
  assert.deepEqual(requests, [{ id: 'native-task' }, { id: 'next-task' }]);
  adapter.release();
});

/** Babel's loader as its editor module imports it: one export, no props, a full-screen centred box. */
function loadingPage(t) {
  const saved = { window: globalThis.window, document: globalThis.document, now: Date.now };
  t.after(() => { globalThis.window = saved.window; globalThis.document = saved.document; Date.now = saved.now; });
  const page = { published: null, now: 1_000, continues: 0 };
  Date.now = () => page.now;
  globalThis.window = new EventTarget();
  globalThis.document = { documentElement: { getAttribute: () => page.published } };
  window.addEventListener('babel-helper:loading-continue', () => { page.continues++; });
  page.publish = state => {
    page.published = state && JSON.stringify(state);
    window.dispatchEvent(new Event('babel-helper:loading-change'));
  };
  function a() { return jsx('div', { className: 'flex h-screen w-full items-center justify-center', children: jsx('img', {}) }); }
  page.run = setup();
  page.nativeLoader = a;
  page.loader = page.run.adapter.adaptImport({ Z: a });
  return page;
}
const TIPS = [{ category: 'tip', text: 'Press Escape.' }, { category: 'fact', text: 'Fifty checks.' }];
function strings(node, found = []) {
  if (typeof node === 'string') found.push(node);
  else if (Array.isArray(node)) for (const child of node) strings(child, found);
  else if (node?.props) strings(node.props.children, found);
  return found;
}
function find(node, match) {
  if (Array.isArray(node)) { for (const child of node) { const hit = find(child, match); if (hit) return hit; } return null; }
  if (!node?.props) return null;
  return match(node) ? node : find(node.props.children, match);
}

test('Babel’s loading screen keeps Babel’s animation and shows only the current stage and one tip with its category', t => {
  const page = loadingPage(t), { run } = page;
  assert.deepEqual(run.reports.filter(item => item.boundary === 'loading-screen'), [{ boundary: 'loading-screen', state: 'installed' }]);
  const other = { Z() { return 'flex h-screen'; } };
  assert.equal(run.adapter.adaptImport(other), other, 'only Babel’s loader module is replaced');
  const screen = run.instance(page.loader.Z).render({});
  const [animation, captionElement] = run.instance(screen.type).render(screen.props).props.children;
  assert.equal(animation.type, page.nativeLoader, 'the animation is Babel’s own component');
  const caption = run.instance(captionElement.type);
  assert.equal(caption.render({}), null, 'nothing is added before Helper publishes');

  page.publish({ holding: false, stage: '', percent: null, tips: TIPS });
  let shown = caption.render({});
  assert.deepEqual(strings(shown), ['Loading the task…', 'Совет', 'Press Escape.'], 'Babel alone is loading: no Continue');
  assert.equal(find(shown, node => node.props.role === 'progressbar').props.style.visibility, 'hidden');

  page.now += 8_000;
  assert.deepEqual(strings(caption.render({})), ['Loading the task…', 'Факт', 'Fifty checks.'], 'the tip changes after 8 seconds');
  page.now += 8_000;
  assert.deepEqual(strings(caption.render({})).slice(1), ['Совет', 'Press Escape.'], 'and comes round again');

  page.publish({ holding: true, stage: 'Creating timestamps… 40%', percent: 55, tips: TIPS });
  shown = caption.render({});
  assert.deepEqual(strings(shown), ['Creating timestamps… 40%', 'Совет', 'Press Escape.', 'Continue now', 'Babel’s timer may already be running.']);
  const bar = find(shown, node => node.props.role === 'progressbar');
  assert.equal(bar.props['aria-valuenow'], 55);
  assert.equal(bar.props.children.props.style.width, '55%');
  find(shown, node => node.type === 'button').props.onClick();
  assert.equal(page.continues, 1, 'Continue now asks the gate to continue');
  caption.release();
  run.adapter.release();
});

test('while Helper holds the task, Babel’s loader covers the mounted workbench and the workbench takes no input', t => {
  const page = loadingPage(t), { run } = page;
  function Workbench() { return null; }
  const props = { reviewActionId: 'task', annotations: [], transcriptionChunkProcessedRecordings: [], projectId: 'project' };
  const element = run.jsx(Workbench, props, 'workbench');
  assert.equal(element.key, 'workbench');
  const [workbench, holdElement] = run.instance(element.type).render(element.props).props.children;
  assert.equal(workbench.props.nativeType, Workbench, 'Babel’s workbench renders as before');
  assert.equal(workbench.props.nativeProps, props);
  const hold = run.instance(holdElement.type);
  assert.equal(hold.render({}), null, 'not held: nothing over the editor');

  const editor = { inert: false };
  page.publish({ holding: true, stage: 'Checking Helper…', percent: 10, tips: TIPS });
  const layer = hold.render({}, false);
  assert.equal(layer.props.style.position, 'fixed');
  assert.equal(layer.props.children.props.loader, page.nativeLoader, 'the layer shows Babel’s own loader');
  layer.props.ref.current = { previousElementSibling: editor };
  hold.commit();
  assert.equal(editor.inert, true);

  page.publish({ holding: false, stage: '', percent: null, tips: TIPS });
  assert.equal(hold.render({}), null, 'released: the editor shows');
  assert.equal(editor.inert, false, 'and takes input again');

  page.publish({ holding: true, stage: 'Checking Helper…', percent: 10, tips: TIPS });
  hold.render({}, false).props.ref.current = { previousElementSibling: editor };
  hold.commit();
  assert.equal(editor.inert, true);
  run.adapter.release();
  assert.equal(hold.render({}), null, 'Helper going away never leaves the task covered');
  assert.equal(editor.inert, false);
  hold.release();
});

test('without Babel’s loader among the imports the workbench is left exactly as it was', () => {
  const run = setup();
  function Workbench() { return null; }
  const props = { reviewActionId: 'task', annotations: [], transcriptionChunkProcessedRecordings: [], projectId: 'project' };
  const element = run.jsx(Workbench, props);
  assert.equal(element.props.nativeType, Workbench, 'only the error-focus wrapper, which renders the workbench itself');
  assert.equal(run.reports.some(item => item.boundary === 'loading-screen'), false);
  run.adapter.release();
});
