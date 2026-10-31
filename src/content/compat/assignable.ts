/** Whether `target[key] = value` succeeds in strict mode, as Helper's player patches assign Babel's methods. */
export function assignable(target: object, key: PropertyKey): boolean {
  for (let owner: object | null = target; owner; owner = Object.getPrototypeOf(owner)) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    if (!descriptor) continue;
    if (!('value' in descriptor)) return typeof descriptor.set === 'function';
    return descriptor.writable === true && (owner === target || Object.isExtensible(target));
  }
  return Object.isExtensible(target);
}
