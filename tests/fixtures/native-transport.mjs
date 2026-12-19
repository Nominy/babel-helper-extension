import ts from 'typescript';
import { nativeEmitterModuleId, nativeFactoryExports, nativePcmModuleId, nativeStreamingModuleId, nativeSyncGuardModuleId } from './native-factory-source.mjs';
import { nativeCapture } from './native-render-capture.mjs';

/** The binding name of `owner`'s `X=n(id)` import of webpack module `id`. */
export function nativeModuleImport(owner, id) {
  return owner.one(node => ts.isVariableDeclaration(node) && node.initializer &&
    ts.isCallExpression(node.initializer) && node.initializer.arguments.length === 1 &&
    ts.isNumericLiteral(node.initializer.arguments[0]) && Number(node.initializer.arguments[0].text) === id).name;
}

// Babel's transport hook imports the streaming playback module for playback bounds (`QY`, which
// recognizes only streaming media) and rate (`bP`, which falls back to the wave's own rate for
// browser media). Those two functions are evaluated from the captured module with their real class.
const streaming = nativeCapture(nativeStreamingModuleId);
const streamingMedia = streaming.one(node => ts.isClassDeclaration(node) &&
  node.members.some(member => member.name?.getText(streaming.ast) === 'setPlaybackBounds'));
const streamingBindings = streaming.bindings([
  [streamingMedia.heritageClauses[0].types[0].expression.expression, nativeFactoryExports(nativeEmitterModuleId)],
  [nativeModuleImport(streaming, nativePcmModuleId), nativeFactoryExports(nativePcmModuleId)]
]);
const streamingExports = streaming.one(node => ts.isObjectLiteralExpression(node) && streaming.hasProperties(node, 'hj', 'QY', 'bP'));

/**
 * Babel's transport hook, compiled by the React Compiler and inlined into the editor as
 * `function(e){…=(0,X.c)(size),{getTracksRef,…}=e…}({…})`. It returns the transport commands.
 */
export function nativeTransportHook(capture) {
  return capture.one(node => ts.isFunctionExpression(node) &&
    capture.hasProperties(node, 'seekAllTracksToTime', 'playRegionOnce', 'togglePlayPause'));
}

/** Runs the captured transport hook once with the harness's React hooks and a fresh memo cache. */
export function nativeTransport(capture, react, props, globals) {
  const hook = nativeTransportHook(capture);
  const memoCache = capture.one(node => ts.isCallExpression(node) && node.arguments.length === 1 &&
    ts.isNumericLiteral(node.arguments[0]) && ts.isParenthesizedExpression(node.expression) &&
    ts.isBinaryExpression(node.expression.expression) &&
    ts.isPropertyAccessExpression(node.expression.expression.right) && node.expression.expression.right.name.text === 'c', hook);
  const compiler = { c: size => Array(size).fill(Symbol.for('react.memo_cache_sentinel')) };
  return capture.evaluate(hook, capture.bindings([
    [memoCache.expression.expression.right.expression, compiler],
    [capture.member(hook, 'useRef').expression, react],
    ...nativeTransportImports(capture)
  ]), globals)(props);
}

/** Bindings for the editor transport hook's streaming and synchronization-guard imports. */
export function nativeTransportImports(capture) {
  const transport = Object.fromEntries(['QY', 'bP'].map(name =>
    [name, streaming.evaluate(streaming.declaration(streaming.property(streamingExports, name).body), streamingBindings)]));
  return [
    [nativeModuleImport(capture, nativeStreamingModuleId), transport],
    [nativeModuleImport(capture, nativeSyncGuardModuleId), nativeFactoryExports(nativeSyncGuardModuleId)]
  ];
}
