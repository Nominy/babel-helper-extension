import { errorMessage } from '../core/error-message';
import { NATIVE_ROUTE_EVENT } from '../core/native-session';
import { createHelperSettingsPort } from '../community/helper-settings';
import { isProjectsPage } from '../community/projects-card';
import type * as CommunityCenterModule from './community-center';

type LoadedModule = typeof CommunityCenterModule;
type RuntimeLike = { id: string; getURL(path: string): string; getManifest(): { version?: string } };
type NavigationTarget = { navigation?: EventTarget };

const MODULE_PATH = 'dist/content/community-center.js';
const ICON_PATH = 'icons/icon128.png';
const ROUTE_EVENTS = [NATIVE_ROUTE_EVENT, 'popstate', 'pageshow'];

export interface CommunityCenterLauncher {
  /** Re-reads the route and the card setting. */
  refresh(): void;
  dispose(): void;
}

/**
 * Loads the Community Center (dist/content/community-center.js) on Babel's Projects page only, and
 * unloads it when the page changes. The card follows `communityCenter`; turning it off while the
 * pop-up is open leaves the pop-up until the user closes it.
 */
export function createCommunityCenterLauncher(options: { isCardEnabled(): boolean }): CommunityCenterLauncher {
  const runtime = (globalThis as { chrome?: { runtime?: RuntimeLike } }).chrome?.runtime;
  let mount: CommunityCenterModule.CommunityCenterMount | null = null;
  let loading: Promise<LoadedModule> | null = null;
  let disposed = false;
  const navigation = (window as NavigationTarget).navigation;

  function load(extension: RuntimeLike): Promise<LoadedModule> {
    // Extension module URLs cannot be resolved statically; community-center.ts owns this module shape.
    loading ??= import(extension.getURL(MODULE_PATH)) as Promise<LoadedModule>;
    return loading;
  }

  function refresh(): void {
    if (disposed) return;
    if (!isProjectsPage(window.location)) {
      mount?.dispose();
      mount = null;
      return;
    }
    if (mount) {
      mount.setCardVisible(options.isCardEnabled());
      return;
    }
    if (!options.isCardEnabled() || !runtime) return;
    void load(runtime).then(module => {
      if (disposed || mount || !isProjectsPage(window.location)) return;
      const version = runtime.getManifest().version ?? '';
      mount = module.mountCommunityCenter({
        helperVersion: version,
        helperExtensionId: runtime.id,
        iconUrl: runtime.getURL(ICON_PATH),
        helperSettings: createHelperSettingsPort(version)
      });
      mount.setCardVisible(options.isCardEnabled());
    }, (error: unknown) => {
      loading = null;
      console.error('[Babel Helper] Community Center failed to load:', errorMessage(error));
    });
  }

  for (const type of ROUTE_EVENTS) window.addEventListener(type, refresh, true);
  navigation?.addEventListener('currententrychange', refresh);

  return {
    refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const type of ROUTE_EVENTS) window.removeEventListener(type, refresh, true);
      navigation?.removeEventListener('currententrychange', refresh);
      mount?.dispose();
      mount = null;
    }
  };
}
