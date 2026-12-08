// @ts-nocheck
import { parse } from 'acorn';
import { traverse } from 'estree-toolkit';

type NativeActiveQuery = Readonly<{ predicateSource: string }>;
const trackInits = new Map<string, NativeActiveQuery | null | undefined>();
const isFunction = node => node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression';
const memberName = node => node?.type === 'MemberExpression'
  ? node.computed ? node.property.type === 'Literal' ? node.property.value : null : node.property.name : null;
const methodCall = (node, name) => node?.type === 'CallExpression' && !node.optional &&
  node.callee?.type === 'MemberExpression' && !node.callee.optional && memberName(node.callee) === name;

const singleIdentifierParameter = node => isFunction(node) && !node.async && !node.generator &&
  node.params.length === 1 && node.params[0].type === 'Identifier';

function predicateBody(node) {
  if (!singleIdentifierParameter(node)) return null;
  if (node.body.type !== 'BlockStatement') return node.body;
  return node.body.body.length === 1 && node.body.body[0].type === 'ReturnStatement'
    ? node.body.body[0].argument : null;
}

function conjunction(node) {
  return node?.type === 'LogicalExpression' && node.operator === '&&'
    ? [...conjunction(node.left), ...conjunction(node.right)] : [node];
}

function countRegionsAccess(node) {
  if (!node || typeof node !== 'object') return 0;
  let count = memberName(node) === 'getRegions' ? 1 : 0;
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const child of value) count += countRegionsAccess(child);
    else if (value && typeof value === 'object') count += countRegionsAccess(value);
  }
  return count;
}

/** Read only the owned filter/find dataflow. Unrelated native lookups are not
 * part of this boundary. Scope tracking distinguishes bindings, not spellings. */
function inspectQuery(source: string): NativeActiveQuery | null {
  const text = `(${source})`;
  let ast;
  try { ast = parse(text, { ecmaVersion: 'latest', sourceType: 'script' }); }
  catch (error) { if (error instanceof SyntaxError) return null; throw error; }
  const root = ast.body[0]?.expression;
  if (!singleIdentifierParameter(root) || root.body.type !== 'BlockStatement') return null;

  const bindings = new WeakMap(), declarations = [];
  traverse(ast, {
    $: { scope: true },
    Identifier(path) { bindings.set(path.node, path.scope?.getBinding(path.node.name)); },
    VariableDeclarator(path) {
      if (path.node.id.type === 'Identifier' && path.parentPath?.parentPath?.node === root.body) {
        declarations.push(path.node);
      }
    }
  });
  const binding = node => node?.type === 'Identifier' ? bindings.get(node) : null;
  const time = binding(root.params[0]);
  if (!time?.constant) return null;
  const isBound = (node, owner) => Boolean(owner && binding(node) === owner);
  const isField = (node, owner, name) => memberName(node) === name &&
    !node.optional && isBound(node.object, owner);
  const compare = (node, operator, left, right) => node?.type === 'BinaryExpression' &&
    node.operator === operator && left(node.left) && right(node.right);
  // `left operator right`, or the same relation written as `right mirrored left`.
  const either = (node, operator, mirrored, left, right) =>
    compare(node, operator, left, right) || compare(node, mirrored, right, left);
  const isTime = value => isBound(value, time);
  const startsBeforeTime = (node, region) => either(node, '>=', '<=', isTime, value => isField(value, region, 'start'));
  const endsAfterTime = (node, region) => either(node, '<', '>', isTime, value => isField(value, region, 'end'));
  const endsAtTime = (node, region) => either(node, '===', '===', isTime, value => isField(value, region, 'end'));

  let found = null;
  for (const declaration of declarations) {
    const filter = declaration.init;
    if (!methodCall(filter, 'filter') || filter.arguments.length !== 1 ||
        countRegionsAccess(filter.callee.object) !== 1) continue;
    const eligible = binding(declaration.id), predicate = filter.arguments[0];
    const body = predicateBody(predicate), region = binding(predicate.params?.[0]);
    const clauses = conjunction(body);
    if (!eligible?.constant || !region?.constant || clauses.length !== 2) continue;
    const exclusion = clauses.find(node => compare(node, '!==', value => isField(value, region, 'id'),
      value => value?.type === 'Identifier' && !isBound(value, region)));
    const overlay = clauses.find(node => node?.type === 'UnaryExpression' && node.operator === '!' &&
      node.argument.type === 'CallExpression' && !node.argument.optional &&
      node.argument.callee.type === 'Identifier' && !isBound(node.argument.callee, region) &&
      node.argument.arguments.length === 1 && isField(node.argument.arguments[0], region, 'id'));
    if (!exclusion || !overlay) continue;

    for (const queryDeclaration of declarations) {
      const query = queryDeclaration.init;
      if (query?.type !== 'LogicalExpression' || query.operator !== '||') continue;
      const first = query.left, last = query.right;
      if (![first, last].every(call => methodCall(call, 'find') && call.arguments.length === 1 &&
          isBound(call.callee.object, eligible))) continue;
      const firstPredicate = first.arguments[0], lastPredicate = last.arguments[0];
      const firstBody = predicateBody(firstPredicate), lastBody = predicateBody(lastPredicate);
      const firstRegion = binding(firstPredicate.params?.[0]), lastRegion = binding(lastPredicate.params?.[0]);
      if (!firstBody || !lastBody || !firstRegion?.constant || !lastRegion?.constant) continue;
      const firstClauses = conjunction(firstBody), lastClauses = conjunction(lastBody);
      if (firstClauses.length !== 2 || lastClauses.length !== 3 ||
          !firstClauses.some(node => startsBeforeTime(node, firstRegion)) ||
          !firstClauses.some(node => endsAfterTime(node, firstRegion)) ||
          !lastClauses.some(node => startsBeforeTime(node, lastRegion)) ||
          !lastClauses.some(node => endsAtTime(node, lastRegion))) continue;
      const tailReferences = [];
      const isTail = node => {
        if (node?.type !== 'MemberExpression' || !node.computed || node.optional ||
            !isBound(node.object, eligible)) return false;
        const index = node.property;
        if (index.type !== 'BinaryExpression' || index.operator !== '-' ||
            !isField(index.left, eligible, 'length') ||
            index.right.type !== 'Literal' || index.right.value !== 1) return false;
        tailReferences.push(node.object, index.left.object);
        return true;
      };
      if (!lastClauses.some(node => either(node, '===', '===', value => isBound(value, lastRegion), isTail))) continue;
      const references = new Set([first.callee.object, last.callee.object, ...tailReferences]);
      // Replacing the full eligible array is safe only when these searches own
      // every use: no escaping, mutation, extra consumers or shadowed lookups.
      if (eligible.references.length !== references.size ||
          eligible.references.some(reference => !references.has(reference.node))) continue;
      if (found) return null;
      found = { predicateSource: text.slice(predicate.start, predicate.end) };
    }
  }
  return found;
}

/** The per-track handlers object Babel passes to its wave creation call. A
 * callback without one is not a track initializer (undefined). */
function inspectTrackInit(source: string): NativeActiveQuery | null | undefined {
  const text = `(${source})`;
  let ast;
  try { ast = parse(text, { ecmaVersion: 'latest', sourceType: 'script' }); }
  catch (error) { if (error instanceof SyntaxError) return undefined; throw error; }
  const handlers = [];
  traverse(ast, {
    CallExpression(path) {
      for (const argument of path.node.arguments) {
        if (argument.type !== 'ObjectExpression') continue;
        for (const property of argument.properties) {
          if (property.type === 'Property' && !property.computed && property.key.type === 'Identifier' &&
              property.key.name === 'onTimeUpdate') handlers.push(property.value);
        }
      }
    }
  });
  if (!handlers.length) return undefined;
  if (handlers.length !== 1 || !isFunction(handlers[0])) return null;
  return inspectQuery(text.slice(handlers[0].start, handlers[0].end));
}

/** Babel's track initializer passes `{ ..., onTimeUpdate }` to its wave creation
 * call. Returns the handler's active-region query, null when that handler changed,
 * or undefined for any other callback. Source text is the cache key: re-created
 * callbacks never re-parse, and playback ticks never parse or traverse source. */
export function readNativeTrackInit(callback): NativeActiveQuery | null | undefined {
  if (typeof callback !== 'function') return undefined;
  const source = Function.prototype.toString.call(callback);
  if (!source.includes('onTimeUpdate')) return undefined;
  if (trackInits.has(source)) return trackInits.get(source);
  const contract = inspectTrackInit(source);
  trackInits.set(source, contract);
  return contract;
}
