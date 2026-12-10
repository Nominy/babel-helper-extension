import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { build } from 'esbuild';
import { nativeCapture } from './fixtures/native-render-capture.mjs';
import { compiledCallback } from './fixtures/native-compiled-scopes.mjs';
import { isNativeText, nativeText } from '@nominy/babel-babel-runtime';
import { nativeFactoryOptions } from './fixtures/native-factory-source.mjs';
import { classicTestOptions } from './fixtures/classic-capture.mjs';

const captureOptions = { skip: classicTestOptions.skip || nativeFactoryOptions.skip };
const built = captureOptions.skip ? null : await build({ entryPoints: ['src/classic/classic-editor.generated.ts'], bundle: true,
  format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { classicFactories } = built ? await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`) : {};
const adapterSource = ts.createSourceFile('classic-editor.ts', readFileSync('src/content/classic-editor.ts', 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const capturedSource = classicFactories && ts.createSourceFile('classic-row.js', `(${classicFactories[73681]})`, ts.ScriptTarget.Latest, true);
const currentNative = captureOptions.skip ? undefined : nativeCapture();
const nativeSource = currentNative?.ast;
// The props Babel's workbench passes to its transcript panel in the captured editor.
const nativePanelProps = currentNative && new Set(currentNative.one(node => ts.isObjectLiteralExpression(node) &&
  currentNative.hasProperties(node, 'renderTranscript', 'saveState', 'trackColorsMap', 'onSave')).properties
  .map(property => property.name.getText(nativeSource)));
function declaration(file, name) {
  let found;
  const visit = node => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
    ts.forEachChild(node, visit);
  };
  visit(file);
  assert.ok(found, `Missing executable production declaration ${name}`);
  return found.getText(file);
}
function evaluate(source, bindings) {
  return new Function(...Object.keys(bindings), `return (${source});`)(...Object.values(bindings));
}

// Execute the actual captured native text command: the compiled `updateAnnotationLabel` callback.
// Its dependencies are bound by role: the authoritative annotations it searches and the
// before/after history command it calls.
const nativeTextCommand = currentNative && (() => {
  const exposed = currentNative.one(node => ts.isPropertyAssignment(node) &&
    node.name.getText(nativeSource) === 'updateAnnotationLabel' && ts.isIdentifier(node.initializer));
  const { callback, dependencies } = compiledCallback(currentNative, exposed.initializer);
  assert.equal(dependencies.length, 2, 'Native text command depends on the annotations and the update command');
  const roleOf = isRole => {
    const matches = dependencies.filter(dependency => currentNative.nodes(node => ts.isIdentifier(node) && isRole(node) &&
      currentNative.declaration(node) === currentNative.declaration(dependency), callback).length);
    assert.equal(matches.length, 1, 'Native text command has exactly one dependency in each role');
    return matches[0];
  };
  const annotationsDependency = roleOf(node => ts.isPropertyAccessExpression(node.parent) &&
    node.parent.expression === node && node.parent.name.text === 'find');
  const updateDependency = roleOf(node => ts.isCallExpression(node.parent) && node.parent.expression === node);
  return (annotations, update) => currentNative.evaluate(callback, currentNative.bindings([
    [annotationsDependency, annotations], [updateDependency, update]
  ]));
})();

function hooks() {
  const states = new Map();
  let active, cursor, effects;
  const memo = (factory, deps) => {
    const index = cursor++, previous = active[index];
    if (!previous || !deps || deps.some((value, at) => value !== previous.deps[at])) active[index] = { value: factory(), deps };
    return active[index].value;
  };
  const React = {
    useContext: context => context.current,
    useMemo: memo,
    useCallback: (callback, deps) => memo(() => callback, deps),
    useRef: value => memo(() => ({ current: value }), []),
    useState(initial) {
      const state = memo(() => ({ value: typeof initial === 'function' ? initial() : initial }), []);
      return [state.value, value => { state.value = typeof value === 'function' ? value(state.value) : value; }];
    },
    useEffect(callback, deps) {
      const index = cursor++, previous = active[index], slots = active;
      if (!previous || !deps || deps.some((value, at) => value !== previous.deps?.[at])) effects.push(() => {
        previous?.cleanup?.(); slots[index] = { deps, cleanup: callback() };
      });
    }
  };
  React.useLayoutEffect = React.useEffect;
  return { React, render(component, props) {
    active = states.get(component) || []; states.set(component, active); cursor = 0; effects = [];
    const result = component(props);
    for (const effect of effects) effect();
    return result;
  }, release() { for (const slots of states.values()) for (const slot of slots) slot?.cleanup?.(); } };
}
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'fragment' };
function nodes(element, predicate, result = []) {
  if (!element || typeof element !== 'object') return result;
  if (predicate(element)) result.push(element);
  const children = element.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) nodes(child, predicate, result);
  return result;
}

function fixture(t) {
  const render = hooks(), { React } = render, Context = { Provider: 'provider' }, calls = [], frames = [];
  let binding;
  const previousFrame = globalThis.requestAnimationFrame, previousWindow = globalThis.window;
  globalThis.window = {};
  globalThis.requestAnimationFrame = callback => { frames.push(callback); };
  t.after(() => {
    binding?.cancel(); render.release();
    if (previousFrame) globalThis.requestAnimationFrame = previousFrame; else delete globalThis.requestAnimationFrame;
    if (previousWindow) globalThis.window = previousWindow; else delete globalThis.window;
  });
  let annotations = [{ id: 'turn', type: 'transcription', processedRecordingId: 'left', content: 'uncertain word',
    startTimeInSeconds: 3, endTimeInSeconds: 8, metadata: { preserved: 'native' } }];
  const original = annotations[0], history = { undoStack: [], redoStack: [],
    executeAndPush(command) { command.do(); this.undoStack.push(command); this.redoStack = []; },
    undo() { const command = this.undoStack.pop(); command.undo(); this.redoStack.push(command); },
    redo() { const command = this.redoStack.pop(); command.do(); this.undoStack.push(command); } };
  const handlerKeys = ['onActivate', 'onDeactivate', 'onSelect', 'onSeek', 'onPlay', 'onPlayFrom', 'onJumpTo',
    'onChangeText', 'onChangeSpeaker', 'onChangeTime', 'onSplit', 'onMergeUp', 'onSegmentsLocked', 'onDelete',
    'onConfirmWarnings', 'onAnswerPrompt'];
  const context = { reviewActionId: 'task', taskOwner: { current: { reviewActionId: 'task' } },
    workbenchProps: {}, trackById: new Map([['left', { colors: {} }]]), autocomplete: {
      bracketTypes: [{ open: '[', close: ']' }], bracketTags: ['noise'], bracketTagGroups: [], styleTags: [], curlyTags: [], foreignOptions: [] },
    panelProps: new Proxy({ playingState: {}, tracks: [], trackColorsMap: { left: {} },
      assertedWarningKeys: new Set(), answeredPromptKeys: new Set() }, { get(target, key) {
      assert.ok(nativePanelProps.has(key), `Classic requested a panel prop Babel no longer passes: ${String(key)}`);
      return target[key];
    } }), transcriptProps: {
      activeIds: new Set(), renderActions: () => ({ props: {} }) } };
  let currentHandlers;
  function commit() {
    context.annotationById = new Map(annotations.map(row => [row.id, row]));
    context.panelProps.annotations = annotations;
    const handlers = Object.fromEntries(handlerKeys.map(key => [key, (...args) => {
      assert.equal(handlers, currentHandlers, `Classic used an uncommitted ${key} collection`);
      calls.push([key, ...args]);
    }]));
    currentHandlers = handlers;
    handlers.onChangeText = nativeTextCommand(annotations, (before, after) => history.executeAndPush({
      do() { annotations = annotations.map(row => row.id === after.id ? after : row); commit(); },
      undo() { annotations = annotations.map(row => row.id === before.id ? before : row); commit(); }
    }));
    context.transcriptProps.handlers = new Proxy(handlers, { get(target, key) {
      assert.ok(handlerKeys.includes(key), `Classic requested a removed native handler: ${String(key)}`);
      return target[key];
    } });
  }
  commit(); Context.current = context;
  const fail = reason => { throw new Error(reason); };
  const notices = [];
  const refuse = text => { notices.push(text); return null; };
  const lintExports = {};
  classicFactories[92113]({}, lintExports, { d(target, values) {
    for (const [key, value] of Object.entries(values)) Object.defineProperty(target, key, { get: value });
  } });
  const runtime = { view: { Row: 'captured-row' }, applyLintFix: lintExports.C1 };
  const host = evaluate(declaration(adapterSource, 'ClassicRowHost'), { React, Context, fail, refuse, released: false,
    emptyIssues: [], ignoreRowElement() {}, runtime, jsx, revealJumpTarget: () => true, isNativeText, nativeText,
    blocksEdits: evaluate(declaration(adapterSource, 'blocksEdits'), {}) });
  const debounceExports = {}, require = id => { assert.equal(id, 24289); return React; };
  require.d = (target, values) => { for (const [key, value] of Object.entries(values)) Object.defineProperty(target, key, { get: value }); };
  classicFactories[52906]({}, debounceExports, require);
  const capturedBindings = { a: React, r: jsx, z: debounceExports, nA: { flushSync: callback => callback() },
    n: { classic: { useRow(value) { binding = value; return { canCommitDraft: () => !value.readOnly, requestFocus() {} }; } } },
    tp: { SC: 'row', pj: 'cell' }, e7: { cn: (...values) => values.filter(Boolean).join(' ') },
    t5: { g: 'textarea' }, nS: 'speaker', nN: 'time', nD: 'lint', nz: 'confidence', nL: 'autocomplete', nE: 'highlights', nj: 'actions', nZ: 'tts', tg: 'diff' };
  const helpers = ['nV', 'nH', 'nG', 'nK', 'nY', 'nQ', 'nq'].map(name => declaration(capturedSource, name)).join('\n');
  const row = new Function(...Object.keys(capturedBindings), `${helpers}\nreturn (${declaration(capturedSource, 'nX')});`)(...Object.values(capturedBindings));
  const hostRender = () => render.render(host, { turn: annotations[0], handlers: context.transcriptProps.handlers,
    readOnly: Boolean(context.panelProps.readOnly), index: 0, issueIndex: new Map() }).props.children.props;
  let props = hostRender();
  const rowRender = overrides => render.render(row, new Proxy({ ...props, ...overrides }, { get(target, key) {
    assert.notEqual(key, 'onClearLowConfidence', 'Captured inputs must not consume the removed panel clear contract');
    return target[key];
  } }));
  const input = { value: '', selectionStart: 0, focus() {}, setSelectionRange(start, end, direction) {
    this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction;
  } };
  const type = text => {
    const tree = rowRender(), node = nodes(tree, node => node.type === 'textarea')[0];
    input.value = text; input.selectionStart = text.length;
    node.props.onChange({ target: input, currentTarget: input });
  };
  return { context, calls, original, history, frames, input, type, rowRender, hostRender, notices,
    get binding() { return binding; }, get annotation() { return annotations[0]; },
    get props() { return props; }, rerenderHost() { props = hostRender(); } };
}

test('Classic typing and autocomplete use current text history without the removed panel clear callback', captureOptions, t => {
  const f = fixture(t);
  f.type('typed word');
  assert.equal(f.annotation, f.original, 'typing retains the native debounce boundary');
  f.binding.flush();
  assert.equal(f.annotation.content, 'typed word');
  assert.equal(f.history.undoStack.length, 1);
  assert.deepEqual(f.annotation.metadata, f.original.metadata, 'a text edit preserves native metadata');
  f.history.undo(); assert.equal(f.annotation, f.original);
  f.history.redo(); assert.equal(f.annotation.content, 'typed word');
  f.rerenderHost();
  f.type('[no');
  let tree = f.rowRender();
  const panel = nodes(tree, node => node.type === 'autocomplete')[0];
  assert.equal(panel.props.state.suggestions[0].insertText, '[noise]');
  f.binding.inputRef.current = f.input;
  panel.props.onSelect(0);
  f.rowRender();
  f.binding.flush();
  assert.equal(f.annotation.content, '[noise]');
  assert.equal(f.history.undoStack.length, 2, 'autocomplete remains one native text command');
  for (const frame of f.frames.splice(0)) frame();
  assert.deepEqual([f.input.selectionStart, f.input.selectionEnd], [7, 7]);
  f.history.undo(); assert.equal(f.annotation.content, 'typed word');
});

test('Classic current row handlers keep committed owner and readonly contracts', captureOptions, t => {
  const f = fixture(t), originalProps = f.props;
  originalProps.onApplyLintFix('turn', [{ start: 0, end: 9, expected: 'uncertain', text: 'certain' }]);
  assert.equal(f.annotation.content, 'certain word');
  assert.deepEqual(f.annotation.metadata, f.original.metadata);
  f.history.undo(); assert.equal(f.annotation, f.original);
  f.rerenderHost();
  originalProps.onTrackChange('turn', 'right');
  originalProps.onTimeChange('turn', { start: 4, end: 9 });
  originalProps.onToggleAssertion('turn', 'reason');
  originalProps.onAnswerSignalPrompt('turn', { signal: {} }, 'approved');
  originalProps.onJumpToAnnotation('turn');
  originalProps.onSeek(f.annotation);
  assert.deepEqual(f.calls.map(call => call[0]), ['onChangeSpeaker', 'onChangeTime', 'onConfirmWarnings', 'onAnswerPrompt', 'onJumpTo', 'onSeek']);
  f.context.panelProps.readOnly = true;
  assert.equal(originalProps.onToggleAssertion('turn', 'reason'), undefined);
  assert.deepEqual(f.notices, ['This task is read-only.'], 'a write racing read-only is refused calmly, not as a failure');
  f.context.panelProps.readOnly = false;
  f.context.taskOwner.current = { reviewActionId: 'different' };
  const callCount = f.calls.length;
  assert.equal(originalProps.onLabelChange('turn', 'stale'), undefined);
  assert.deepEqual(f.notices.at(-1), 'The task changed. Try again.');
  assert.equal(f.calls.length, callCount, 'no native handler runs for a stale task');
  assert.equal(f.annotation, f.original);
});

test('contract C-REVIEW-1: Classic rows refuse edits on a blocked read-only task and take them on Babel’s review page (localEdits)', captureOptions, t => {
  const f = fixture(t);
  Object.assign(f.context.panelProps, { readOnly: true });
  Object.assign(f.context.transcriptProps, { readOnly: true });
  assert.equal(f.props.onToggleAssertion('turn', 'reason'), undefined);
  assert.deepEqual(f.notices, ['This task is read-only.']);
  assert.deepEqual(f.calls, []);
  f.context.transcriptProps.localEdits = true;
  f.props.onToggleAssertion('turn', 'reason');
  assert.deepEqual(f.calls.map(call => call[0]), ['onConfirmWarnings']);
  assert.equal(f.notices.length, 1);
});
