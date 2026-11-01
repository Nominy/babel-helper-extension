import type { BuiltinServiceMap } from './service-contracts';
import type { FeatureContext } from './types';
import type { Scope } from '../mod-platform/scope';

/**
 * Runs an existing helper-mutating registration in an owned scope whose disposal calls
 * the named helper cleanup methods.
 */
export function installLegacyRegistration(
  ctx: FeatureContext,
  name: string,
  register: () => void,
  cleanupMethods: readonly string[] = []
): Scope {
  const scope = ctx.scope.child(`builtin:${name}`);
  try {
    register();
    const helper = ctx.helper as Record<string, unknown>;
    for (const method of cleanupMethods) {
      scope.defer(() => {
        const cleanup = helper[method];
        if (typeof cleanup === 'function') {
          Reflect.apply(cleanup, ctx.helper, []);
        }
      });
    }
    return scope;
  } catch (error: unknown) {
    void scope.dispose('service-registration-failed');
    throw error;
  }
}

/**
 * A legacy registration that also provides its typed facade in the registration's scope.
 * The helper stays an implementation detail; consumers only receive the facade.
 */
export function installLegacyServiceProvider<K extends keyof BuiltinServiceMap>(
  ctx: FeatureContext,
  key: K,
  register: () => void,
  createFacade: () => BuiltinServiceMap[K],
  cleanupMethods: readonly string[] = []
): Scope {
  const scope = installLegacyRegistration(ctx, key, register, cleanupMethods);
  try {
    ctx.services.provide(key, createFacade(), { scope });
    return scope;
  } catch (error: unknown) {
    void scope.dispose('service-registration-failed');
    throw error;
  }
}
