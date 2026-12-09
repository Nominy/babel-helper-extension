import assert from 'node:assert/strict';
import ts from 'typescript';

// Keep captured code intact; only discover its declaration and callback boundaries.
export function createNativeSource(text) {
  assert.ok(text, 'The current captured native source must be available');
  const source = ts.createSourceFile('native-oracle.js', `(${text})`, ts.ScriptTarget.Latest, true);
  assert.equal(source.parseDiagnostics.length, 0, 'The captured native source must parse');

  function find(root, predicate, label) {
    const matches = [];
    function visit(node) {
      if (predicate(node)) matches.push(node);
      ts.forEachChild(node, visit);
    }
    visit(root);
    assert.equal(matches.length, 1, `Expected one captured native ${label}`);
    return matches[0];
  }

  const isFunction = node => ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node);
  const unwrap = node => { while (ts.isParenthesizedExpression(node)) node = node.expression; return node; };
  const isOperator = (node, kind) => ts.isBinaryExpression(node) && node.operatorToken.kind === kind;
  const enclosingFunction = node => { let at = node.parent; while (at && !isFunction(at)) at = at.parent; return at; };

  // The compiled hook returns its object through the memo cache:
  // `return cache[n] !== dep || … ? (G = {…}, cache[n] = …, G) : G = cache[m], G`.
  function isReturned(literal) {
    let at = literal;
    while (ts.isParenthesizedExpression(at.parent) || ts.isConditionalExpression(at.parent) ||
      isOperator(at.parent, ts.SyntaxKind.CommaToken) || isOperator(at.parent, ts.SyntaxKind.EqualsToken)) at = at.parent;
    return ts.isReturnStatement(at.parent);
  }

  // Dependency bindings of a compiled scope, in listed order: `cache[i] !== dep || …`.
  // A scope without dependencies checks the memo-cache sentinel instead.
  function compiledDependencies(condition) {
    const dependencies = [];
    (function visit(node) {
      node = unwrap(node);
      if (isOperator(node, ts.SyntaxKind.BarBarToken)) {
        visit(node.left);
        visit(node.right);
      } else if (isOperator(node, ts.SyntaxKind.ExclamationEqualsEqualsToken)) {
        assert.ok(ts.isElementAccessExpression(node.left), 'Compiled dependency compares a memo-cache slot');
        assert.ok(ts.isIdentifier(node.right), 'Compiled dependency is a binding');
        dependencies.push(node.right.text);
      } else {
        assert.ok(isOperator(node, ts.SyntaxKind.EqualsEqualsEqualsToken) && ts.isElementAccessExpression(node.left),
          'Compiled scope condition is a memo-cache check');
      }
    })(condition);
    return dependencies;
  }

  return {
    declaration(name) {
      const node = find(source, node => (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) ||
        ts.isVariableDeclaration(node)) && node.name && ts.isIdentifier(node.name) && node.name.text === name, `declaration ${name}`);
      return ts.isVariableDeclaration(node) ? `const ${node.getText(source)};` : node.getText(source);
    },
    /**
     * The callback the compiled annotation hook returns as `returnProperty`, evaluated unmodified.
     * `dependencyValues` bind the compiled scope's dependencies in the order it lists them.
     * `hookValues` bind hook bindings the callback closes over without listing them, keyed by
     * the hook's returned property (for example `annotationsRef`).
     */
    callbackFor(returnProperty, dependencyValues, globals = {}, hookValues = {}) {
      const literal = find(source, node => ts.isObjectLiteralExpression(node) && isReturned(node) &&
        node.properties.some(property => ts.isPropertyAssignment(property) && property.name.getText(source) === returnProperty),
      `hook returning ${returnProperty}`);
      const hook = enclosingFunction(literal);
      const returnedBinding = property => {
        const assignment = literal.properties.find(candidate => ts.isPropertyAssignment(candidate) &&
          candidate.name.getText(source) === property);
        assert.ok(assignment && ts.isIdentifier(assignment.initializer), `Native ${property} is a returned binding`);
        return assignment.initializer.text;
      };
      // `let eU = F`: the returned binding aliases the variable its compiled scope assigns.
      const binding = returnedBinding(returnProperty);
      const alias = find(hook, node => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) &&
        node.name.text === binding && node.initializer && ts.isIdentifier(node.initializer), `binding for ${returnProperty}`);
      const output = alias.initializer.text;
      const assignment = find(hook, node => isOperator(node, ts.SyntaxKind.EqualsToken) && ts.isIdentifier(node.left) &&
        node.left.text === output && isFunction(unwrap(node.right)), `callback for ${returnProperty}`);
      let scope = assignment.parent;
      while (!ts.isConditionalExpression(scope)) scope = scope.parent;
      assert.ok(scope.whenTrue.pos <= assignment.pos && assignment.end <= scope.whenTrue.end,
        `${returnProperty} is computed inside its compiled scope`);
      const dependencies = compiledDependencies(scope.condition);
      assert.equal(dependencies.length, dependencyValues.length, `${returnProperty} dependency contract`);
      const bindings = Object.fromEntries(dependencies.map((name, index) => [name, dependencyValues[index]]));
      for (const [property, value] of Object.entries(hookValues)) {
        const name = returnedBinding(property);
        assert.ok(!(name in bindings), `Native ${property} is not a listed dependency of ${returnProperty}`);
        bindings[name] = value;
      }
      const scopeValues = { ...globals, ...bindings };
      return new Function(...Object.keys(scopeValues), `return (${unwrap(assignment.right).getText(source)});`)(
        ...Object.values(scopeValues));
    }
  };
}
