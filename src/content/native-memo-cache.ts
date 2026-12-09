// @ts-nocheck

/**
 * React Compiler scopes keep a value's dependencies in the fiber's memo cache, written
 * immediately before the value: `b[9]=history, b[10]=execute`. The value may recur as a later
 * scope's dependency (`b[13]=execute` for the commands object), so this returns the slot before
 * every occurrence; callers select the dependency they prove.
 */
export function compiledLastDependencies(fiber, value) {
  const dependencies = [];
  for (const data of fiber?.updateQueue?.memoCache?.data ?? []) {
    if (!Array.isArray(data)) continue;
    for (let index = data.indexOf(value, 1); index > 0; index = data.indexOf(value, index + 1)) {
      dependencies.push(data[index - 1]);
    }
  }
  return dependencies;
}

/**
 * The `count` slots written before every occurrence of `value`. A compiled scope stores its
 * dependencies contiguously before its first output, so callers pass the native scope's
 * dependency count and prove each dependency's role; an occurrence as a later scope's
 * dependency yields a set that fails those role checks.
 */
export function compiledDependencies(fiber, value, count) {
  const dependencies = [];
  for (const data of fiber?.updateQueue?.memoCache?.data ?? []) {
    if (!Array.isArray(data)) continue;
    for (let index = data.indexOf(value, count); index >= count; index = data.indexOf(value, index + 1)) {
      dependencies.push(data.slice(index - count, index));
    }
  }
  return dependencies;
}
