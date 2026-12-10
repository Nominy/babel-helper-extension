import ts from 'typescript';
import { nativeCapture } from './native-render-capture.mjs';

// Babel's editor inlines compiled hooks; each `(0,i.c)(size)` call appends one array to the
// editor fiber's `updateQueue.memoCache.data`. These run the captured scopes unmodified.
let editorCapture, commandBindings, regionBindings;
const compilerCapture = () => editorCapture ??= nativeCapture();
const memoCache = () => {
  const data = [];
  const compiler = { c: size => { const cache = Array(size).fill(Symbol.for('react.memo_cache_sentinel')); data.push(cache); return cache; } };
  return { compiler, memoCache: { data, index: 0 } };
};

function readCommandBindings(capture) {
  // `{create,update,delete,executeCustomCommand}=(b=(0,i.c)(16),x=ar(),…,y)`.
  const commandScope = capture.one(node => ts.isVariableDeclaration(node) &&
    ts.isObjectBindingPattern(node.name) && node.name.elements.some(element =>
      element.propertyName?.getText(capture.ast) === 'executeCustomCommand')).initializer;
  const commandHistory = capture.member(commandScope, 'executeAndPush').expression;
  const commandHistoryHook = capture.one(node => ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left) &&
    node.left.text === commandHistory.text, commandScope).right.expression;
  const commandWriter = capture.property(capture.one(node =>
    ts.isObjectLiteralExpression(node) && capture.hasProperties(node, 'do', 'undo'), commandScope), 'do').body.expression;
  const commandCompiler = capture.member(commandScope, 'c').expression;
  return { commandScope, commandHistoryHook, commandWriter, commandCompiler };
}

/** The compiled command scope over a history and annotation writer, with the memo cache it wrote. */
export function nativeCommandScope(history, writeAnnotations) {
  const capture = compilerCapture();
  const { commandScope, commandHistoryHook, commandWriter, commandCompiler } = commandBindings ??= readCommandBindings(capture);
  const { compiler, memoCache: cache } = memoCache();
  const commands = capture.evaluate(commandScope, capture.bindings([
    [commandHistoryHook, () => history], [commandWriter, writeAnnotations], [commandCompiler, compiler]
  ]));
  return { commands, memoCache: cache };
}

function readRegionBindings(capture) {
  // The inlined region hook `function(e){…g=(0,i.c)(33)…}({trackIds,…,getTracksRef,…})`.
  const regionHook = capture.one(node => ts.isFunctionExpression(node) && ts.isCallExpression(node.parent) &&
    node.parent.expression === node && capture.hasProperties(node, 'deleteRegionFromWaveSurfer', 'createRegionInWaveSurfer'));
  const regionCompiler = capture.member(regionHook, 'c').expression;
  const regionReact = capture.member(regionHook, 'useRef').expression;
  return { regionHook, regionCompiler, regionReact };
}

/** The compiled region hook over a waveform registry reader, with the memo cache it wrote. */
export function nativeRegionScope(getTracksRef) {
  const capture = compilerCapture();
  const { regionHook, regionCompiler, regionReact } = regionBindings ??= readRegionBindings(capture);
  const { compiler, memoCache: cache } = memoCache();
  const hook = capture.evaluate(regionHook, capture.bindings([
    [regionCompiler, compiler], [regionReact, { useRef: current => ({ current }) }]
  ]));
  const helpers = hook({ trackIds: [], tracks: {}, getTracksRef,
    setActiveRegion() {}, applyRegionBorderStyles() {}, updateRegionTooltip() {} });
  return { helpers, memoCache: cache };
}

/**
 * The compiled callback a binding refers to. The React Compiler assigns each callback inside
 * `cache[i] !== dep || … ? (name = fn, cache[i] = dep, …, cache[j] = name) : name = cache[j]`
 * (a sentinel check when it has no dependencies), and later aliases it with `let alias = name`.
 * Returns the function node and its dependency references, in the order the scope lists them.
 */
export function compiledCallback(native, reference) {
  const { ast, nodes, declaration } = native;
  let target = declaration(reference);
  while (ts.isVariableDeclaration(target) && target.initializer && ts.isIdentifier(target.initializer)) {
    target = declaration(target.initializer);
  }
  const isFunction = node => ts.isArrowFunction(node) || ts.isFunctionExpression(node);
  const assignments = nodes(node => ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left) &&
    isFunction(node.right) && declaration(node.left) === target);
  if (assignments.length !== 1) throw new Error(`Compiled callback ${reference.getText(ast)} has ${assignments.length} function assignments`);
  const [assignment] = assignments;
  let scope = assignment.parent;
  while (scope && !(ts.isConditionalExpression(scope) && scope.whenTrue.pos <= assignment.pos && assignment.end <= scope.whenTrue.end)) scope = scope.parent;
  if (!scope) throw new Error(`Compiled callback ${reference.getText(ast)} is not assigned inside a memo-cache scope`);
  const dependencies = nodes(node => ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken &&
    ts.isElementAccessExpression(node.left), scope.condition).map(check => check.right);
  return { callback: assignment.right, dependencies };
}
