// @ts-nocheck
import { parse } from 'acorn';
import { traverse } from 'estree-toolkit';

export type NativeActiveQuery = Readonly<{ predicateSource: string }>;
const contracts = new WeakMap<Function, NativeActiveQuery | null>();
const isFunction = node => node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression';
const memberName = node => node?.type === 'MemberExpression'
  ? node.computed ? node.property.type === 'Literal' ? node.property.value : null : node.property.name : null;
const methodCall = (node, name) => node?.type === 'CallExpression' && !node.optional &&
  node.callee?.type === 'MemberExpression' && !node.callee.optional && memberName(node.callee) === name;

function predicateBody(node) {
  if (!isFunction(node) || node.async || node.generator || node.params.length !== 1 ||
      node.params[0].type !== 'Identifier') return null;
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
function inspectQuery(callback): NativeActiveQuery | null {
  const text = `(${Function.prototype.toString.call(callback)})`;
  let ast;
  try { ast = parse(text, { ecmaVersion: 'latest', sourceType: 'script' }); }
  catch (error) { if (error instanceof SyntaxError) return null; throw error; }
  const root = ast.body[0]?.expression;
  if (!isFunction(root) || root.async || root.generator || root.params.length !== 1 ||
      root.params[0].type !== 'Identifier' || root.body.type !== 'BlockStatement') return null;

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
  const startsBeforeTime = (node, region) =>
    compare(node, '>=', value => isBound(value, time), value => isField(value, region, 'start')) ||
    compare(node, '<=', value => isField(value, region, 'start'), value => isBound(value, time));
  const endsAfterTime = (node, region) =>
    compare(node, '<', value => isBound(value, time), value => isField(value, region, 'end')) ||
    compare(node, '>', value => isField(value, region, 'end'), value => isBound(value, time));
  const endsAtTime = (node, region) =>
    compare(node, '===', value => isBound(value, time), value => isField(value, region, 'end')) ||
    compare(node, '===', value => isField(value, region, 'end'), value => isBound(value, time));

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
      if (!lastClauses.some(node => compare(node, '===', value => isBound(value, lastRegion), isTail) ||
          compare(node, '===', isTail, value => isBound(value, lastRegion)))) continue;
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

/** Function identity is the cache lifetime; no AST or scope graph survives
 * inspection, and playback ticks never parse or traverse source. */
export function readNativeActiveQuery(callback): NativeActiveQuery | null {
  if (typeof callback !== 'function') return null;
  if (contracts.has(callback)) return contracts.get(callback);
  const contract = inspectQuery(callback);
  contracts.set(callback, contract);
  return contract;
}
