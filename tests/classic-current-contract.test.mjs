import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { build } from 'esbuild';
import { nativeFactorySource, nativeEditorModuleId } from './fixtures/native-factory-source.mjs';
import { isNativeText, nativeText } from '@nominy/babel-babel-runtime';

const built = await build({ entryPoints: ['src/classic/classic-editor.generated.ts'], bundle: true,
  format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const { classicFactories } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);
const adapterSource = ts.createSourceFile('classic-editor.ts', readFileSync('src/content/classic-editor.ts', 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const capturedSource = ts.createSourceFile('classic-row.js', `(${classicFactories[73681]})`, ts.ScriptTarget.Latest, true);
const nativeSource = ts.createSourceFile('native.js', `(${nativeFactorySource(nativeEditorModuleId)})`, ts.ScriptTarget.Latest, true);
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

// Execute the actual captured native text command. Its two dependencies are
// the authoritative annotations and before/after history command, not an old
// assumption that every text edit permanently clears the segment's confidence.
const nativeTextCommand = (() => {
  const file = nativeSource;
  const options = { allowJs: true, noLib: true, noResolve: true }, host = ts.createCompilerHost(options);
  host.getSourceFile = name => name === 'native.js' ? file : undefined;
  const checker = ts.createProgram(['native.js'], options, host).getTypeChecker();
  let command;
  const visit = node => {
    if (ts.isPropertyAssignment(node) && node.name.getText(file) === 'updateAnnotationLabel' && ts.isIdentifier(node.initializer)) {
      const owner = checker.getSymbolAtLocation(node.initializer)?.valueDeclaration;
      if (owner && ts.isVariableDeclaration(owner) && ts.isCallExpression(owner.initializer)) command = owner.initializer;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  assert.ok(command, 'Current controller must directly expose its native text command');
  const [callback, dependencies] = command.arguments;
  assert.ok(ts.isArrayLiteralExpression(dependencies));
  assert.equal(dependencies.elements.length, 2);
  return new Function(...dependencies.elements.map(item => item.getText(file)), `return (${callback.getText(file)});`);
})();

const nativeConfidence = (() => {
  let hook;
  const visit = node => {
    if (ts.isPropertyAssignment(node) && node.name.getText(nativeSource) === 'getUnresolvedAnnotationIds') {
      let owner = node.parent;
      while (owner && !ts.isFunctionExpression(owner)) owner = owner.parent;
      hook = owner;
    }
    ts.forEachChild(node, visit);
  };
  visit(nativeSource);
  assert.ok(hook && ts.isCallExpression(hook.parent));
  const resolve = hook.parent.arguments[2];
  assert.ok(ts.isCallExpression(resolve));
  const [callback, dependencies] = resolve.arguments;
  assert.ok(ts.isArrayLiteralExpression(dependencies));
  assert.equal(dependencies.elements.length, 3);
  const factory = nativeSource.statements[0].expression.expression;
  const ranges = factory.body.statements.flatMap(statement => ts.isVariableStatement(statement)
    ? [...statement.declarationList.declarations] : []).find(node => node.name.getText(nativeSource) === 'z');
  assert.ok(ranges, 'Current native confidence matcher must own its script ranges');
  const helpers = ['O', 'F', 'W', 'U', 'B'].map(name => declaration(nativeSource, name)).join('\n');
  return {
    makeHook: new Function('a', `const ${ranges.getText(nativeSource)};\n${helpers}\nreturn (${hook.getText(nativeSource)});`),
    resolve: new Function(...dependencies.elements.map(item => item.getText(nativeSource)), `return (${callback.getText(nativeSource)});`)
  };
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
    startTimeInSeconds: 3, endTimeInSeconds: 8, metadata: { lowConfidenceResolved: false, preserved: 'native' } }];
  const original = annotations[0], history = { undoStack: [], redoStack: [],
    executeAndPush(command) { command.do(); this.undoStack.push(command); this.redoStack = []; },
    undo() { const command = this.undoStack.pop(); command.undo(); this.redoStack.push(command); },
    redo() { const command = this.redoStack.pop(); command.do(); this.undoStack.push(command); } };
  const handlerKeys = ['onActivate', 'onDeactivate', 'onSelect', 'onSeek', 'onPlay', 'onPlayFrom', 'onJumpTo',
    'onChangeText', 'onChangeSpeaker', 'onChangeTime', 'onSplit', 'onMergeUp', 'onSegmentsLocked', 'onDelete',
    'onConfirmWarnings', 'onAnswerPrompt', 'onKeepWord'];
  const context = { reviewActionId: 'task', taskOwner: { current: { reviewActionId: 'task' } },
    workbenchProps: {}, trackById: new Map([['left', { colors: {} }]]), autocomplete: {
      bracketTypes: [{ open: '[', close: ']' }], bracketTags: ['noise'], bracketTagGroups: [], styleTags: [], curlyTags: [], foreignOptions: [] },
    panelProps: { playingState: {}, tracks: [], trackColorsMap: { left: {} }, regionRowRefs: () => () => {},
      assertedWarningKeys: new Set(), answeredPromptKeys: new Set() }, transcriptProps: {
      activeIds: new Set(), lowConfidence: { getLowConfidenceIndices: () => [1], getAcknowledgedIndices: () => [] },
      renderActions: () => ({ props: {} }) } };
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
  const sameCollection = evaluate(declaration(adapterSource, 'sameCollection'), {});
  const useStableCollection = evaluate(declaration(adapterSource, 'useStableCollection'), { React, sameCollection });
  const lintExports = {};
  classicFactories[92113]({}, lintExports, { d(target, values) {
    for (const [key, value] of Object.entries(values)) Object.defineProperty(target, key, { get: value });
  } });
  const runtime = { view: { Row: 'captured-row' }, applyLintFix: lintExports.C1 };
  const host = evaluate(declaration(adapterSource, 'ClassicRowHost'), { React, Context, fail, refuse, released: false,
    emptyIssues: [], useStableCollection, runtime, jsx, revealJumpTarget: () => true, isNativeText, nativeText });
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
    const tree = rowRender({ lowConfidenceIndices: [] }), node = nodes(tree, node => node.type === 'textarea')[0];
    input.value = text; input.selectionStart = text.length;
    node.props.onChange({ target: input, currentTarget: input });
  };
  return { context, calls, original, history, frames, input, type, rowRender, hostRender, notices,
    get binding() { return binding; }, get annotation() { return annotations[0]; },
    get props() { return props; }, rerenderHost() { props = hostRender(); } };
}

test('Classic typing and autocomplete use current text history without the removed panel clear callback', t => {
  const f = fixture(t);
  f.type('typed word');
  assert.equal(f.annotation, f.original, 'typing retains the native debounce boundary');
  f.binding.flush();
  assert.equal(f.annotation.content, 'typed word');
  assert.equal(f.history.undoStack.length, 1);
  assert.deepEqual(f.annotation.metadata, f.original.metadata, 'native confidence metadata is preserved, not prematurely cleared');
  f.history.undo(); assert.equal(f.annotation, f.original);
  f.history.redo(); assert.equal(f.annotation.content, 'typed word');
  f.rerenderHost();
  f.type('[no');
  let tree = f.rowRender({ lowConfidenceIndices: [] });
  const panel = nodes(tree, node => node.type === 'autocomplete')[0];
  assert.equal(panel.props.state.suggestions[0].insertText, '[noise]');
  f.binding.inputRef.current = f.input;
  panel.props.onSelect(0);
  f.rowRender({ lowConfidenceIndices: [] });
  f.binding.flush();
  assert.equal(f.annotation.content, '[noise]');
  assert.equal(f.history.undoStack.length, 2, 'autocomplete remains one native text command');
  for (const frame of f.frames.splice(0)) frame();
  assert.deepEqual([f.input.selectionStart, f.input.selectionEnd], [7, 7]);
  f.history.undo(); assert.equal(f.annotation.content, 'typed word');
});

test('Classic current row handlers keep committed owner, acknowledgement, TTS and readonly contracts', t => {
  const f = fixture(t), originalProps = f.props;
  const tree = f.rowRender();
  nodes(tree, node => node.type === 'confidence')[0].props.onAcknowledgeWord(1);
  assert.deepEqual(f.calls.pop(), ['onKeepWord', 'turn', 1]);
  const tts = f.rowRender({ isTtsProject: true, ttsTranscriptWords: [{}] });
  nodes(tts, node => node.type === 'tts')[0].props.onTextChange('TTS edit');
  f.binding.flush();
  assert.equal(f.annotation.content, 'TTS edit');
  f.history.undo(); assert.equal(f.annotation, f.original);
  f.rerenderHost();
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
  originalProps.onSeekToTime(4);
  assert.deepEqual(f.calls.map(call => call[0]), ['onChangeSpeaker', 'onChangeTime', 'onConfirmWarnings', 'onAnswerPrompt', 'onJumpTo', 'onSeek', 'onPlayFrom']);
  f.context.panelProps.readOnly = true;
  assert.equal(originalProps.onAcknowledgeWord('turn', 1), undefined);
  assert.deepEqual(f.notices, ['This task is read-only.'], 'a write racing read-only is refused calmly, not as a failure');
  f.context.panelProps.readOnly = false;
  f.context.taskOwner.current = { reviewActionId: 'different' };
  const callCount = f.calls.length;
  assert.equal(originalProps.onLabelChange('turn', 'stale'), undefined);
  assert.deepEqual(f.notices.at(-1), 'The task changed. Try again.');
  assert.equal(f.calls.length, callCount, 'no native handler runs for a stale task');
  assert.equal(f.annotation, f.original);
});

test('current native confidence remaps edits and persists only all-word acknowledgement with reversible metadata', () => {
  const render = hooks(), confidence = nativeConfidence.makeHook(render.React), notifications = [];
  const original = { id: 'turn', type: 'transcription', processedRecordingId: 'left', content: 'uncertain word',
    startTimeInSeconds: 3, endTimeInSeconds: 5, metadata: { preserved: 'native', lowConfidenceResolved: false } };
  let annotations = [original];
  const consensus = { words: [
    { index: 0, finalWord: 'uncertain', start: 3, end: 4, isYellow: true },
    { index: 1, finalWord: 'word', start: 4, end: 5, isYellow: true }
  ] };
  const history = [];
  const update = (before, after) => {
    const command = { do() { annotations = annotations.map(row => row.id === after.id ? after : row); },
      undo() { annotations = annotations.map(row => row.id === before.id ? before : row); } };
    command.do(); history.push(command);
  };
  const Component = () => confidence(annotations, consensus,
    nativeConfidence.resolve(annotations, update, () => notifications.push('resolved')), () => notifications.push('acknowledged'));
  const current = () => render.render(Component);
  let value = current();
  assert.deepEqual(value.getLowConfidenceIndices('turn'), [0, 1]);
  nativeTextCommand(annotations, update)('turn', 'certain word');
  value = current();
  assert.deepEqual(value.getLowConfidenceIndices('turn'), [1], 'editing one word must not clear another unresolved word');
  assert.deepEqual(annotations[0].metadata, original.metadata);
  history.pop().undo();
  value = current();
  assert.deepEqual(value.getLowConfidenceIndices('turn'), [0, 1]);
  value.acknowledgeWord('turn', 0);
  value = current();
  assert.deepEqual(value.getAcknowledgedIndices('turn'), [0]);
  assert.deepEqual(value.getUnresolvedAnnotationIds(), ['turn']);
  assert.equal(history.length, 0, 'partial acknowledgement does not set segment metadata');
  value.acknowledgeWord('turn', 1);
  current();
  value = current();
  assert.equal(annotations[0].metadata.lowConfidenceResolved, true);
  assert.equal(annotations[0].metadata.preserved, 'native');
  assert.equal(history.length, 1, 'all acknowledgements use the actual native reversible annotation writer');
  assert.deepEqual(value.getUnresolvedAnnotationIds(), []);
  assert.deepEqual(notifications, ['acknowledged', 'acknowledged', 'resolved']);
  history.pop().undo();
  current();
  value = current();
  assert.equal(annotations[0], original);
  assert.deepEqual(value.getAcknowledgedIndices('turn'), [], 'native Undo removes acknowledgements for restored unresolved metadata');
  assert.deepEqual(value.getUnresolvedAnnotationIds(), ['turn']);
  render.release();
});
