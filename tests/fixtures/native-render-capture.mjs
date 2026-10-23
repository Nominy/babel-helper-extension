import assert from 'node:assert/strict';
import ts from 'typescript';
import { nativeFactorySource, nativeEditorModuleId } from './native-factory-source.mjs';

// Resolve references in the captured factory itself. Minifier spellings are never
// part of the test interface, and the evaluated declarations remain unmodified.
export function nativeCapture(moduleId = nativeEditorModuleId) {
  const fileName = 'native-capture.js';
  const text = `(${nativeFactorySource(moduleId)})`;
  const ast = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const options = { allowJs: true, noLib: true, target: ts.ScriptTarget.Latest };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = name => name === fileName ? ast : undefined;
  host.fileExists = name => name === fileName;
  host.readFile = name => name === fileName ? text : undefined;
  const checker = ts.createProgram([fileName], options, host).getTypeChecker();
  const contains = (parent, child) => child.pos >= parent.pos && child.end <= parent.end;
  const nodes = (accepts, within = ast) => {
    const matches = [];
    const visit = node => { if (accepts(node)) matches.push(node); ts.forEachChild(node, visit); };
    visit(within);
    return matches;
  };
  const one = (accepts, within = ast) => {
    const matches = nodes(accepts, within).sort((left, right) => left.end - left.pos - (right.end - right.pos));
    assert.ok(matches.length, 'Captured native semantic boundary exists');
    return matches[0];
  };
  const symbolOf = reference => ts.isShorthandPropertyAssignment(reference.parent)
    ? checker.getShorthandAssignmentValueSymbol(reference.parent)
    : checker.getSymbolAtLocation(reference);
  const declaration = reference => {
    const symbol = symbolOf(reference);
    const result = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
    assert.ok(result, `Captured binding resolves: ${reference.getText(ast)}`);
    return result;
  };
  const member = (within, name) => one(node => ts.isPropertyAccessExpression(node) && node.name.text === name, within);
  const property = (within, name) => one(node => ts.isPropertyAssignment(node) && node.name.text === name, within).initializer;
  const hasMembers = (within, ...names) => names.every(name => nodes(node => ts.isPropertyAccessExpression(node) && node.name.text === name, within).length > 0);
  const hasProperties = (within, ...names) => names.every(name => nodes(node => ts.isPropertyAssignment(node) && node.name.text === name, within).length > 0);
  const bindings = pairs => new Map(pairs.map(([reference, value]) => [declaration(reference), value]));
  const evaluate = (target, overrides = new Map(), globals = {}) => {
    const included = new Set(), output = [], names = new Map(), values = [];
    const nameOf = node => {
      assert.ok(node.name && ts.isIdentifier(node.name), 'Extracted dependency has an unambiguous identifier binding');
      return node.name.text;
    };
    const add = dependency => {
      if (included.has(dependency)) return;
      included.add(dependency);
      const name = nameOf(dependency);
      assert.ok(!names.has(name) || names.get(name) === dependency, `Captured dependency scope is unambiguous: ${name}`);
      names.set(name, dependency);
      if (overrides.has(dependency)) {
        values.push([name, overrides.get(dependency)]);
        return;
      }
      assert.ok(ts.isFunctionDeclaration(dependency) || ts.isClassDeclaration(dependency) || ts.isVariableDeclaration(dependency),
        `Native runtime dependency must be supplied explicitly: ${name}`);
      visitReferences(dependency);
      output.push(ts.isVariableDeclaration(dependency) ? `let ${dependency.getText(ast)};` : dependency.getText(ast));
    };
    const visitReferences = node => {
      for (const reference of nodes(ts.isIdentifier, node)) {
        // Member names, object keys and aliased destructuring keys are not lexical reads.
        const parent = reference.parent;
        if (ts.isPropertyAccessExpression(parent) && parent.name === reference ||
            ts.isBindingElement(parent) && parent.propertyName === reference ||
            (ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent)) && parent.name === reference) continue;
        const symbol = symbolOf(reference);
        const dependency = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
        if (dependency && !contains(node, dependency) && !contains(target, dependency)) add(dependency);
      }
    };
    visitReferences(target);
    const scope = { ...globals, ...Object.fromEntries(values) };
    return new Function(...Object.keys(scope), `${output.join('\n')}\nreturn (${target.getText(ast)});`)(...Object.values(scope));
  };
  const jsxType = (within, ...props) => {
    const object = one(node => ts.isObjectLiteralExpression(node) && props.every(name => node.properties.some(property => ts.isPropertyAssignment(property) && property.name.text === name)), within);
    const call = object.parent;
    assert.ok(ts.isCallExpression(call) && call.arguments[1] === object, 'Captured props belong to a native JSX call');
    return call.arguments[0];
  };
  return { ast, nodes, one, declaration, member, property, hasMembers, hasProperties, bindings, evaluate, jsxType };
}
