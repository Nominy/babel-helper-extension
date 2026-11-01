import type { FeatureContext, FeatureModule } from '../core/types';
import { createBridgeScriptLoader } from '../services/bridge-script-loader';

/** Switches the MAIN-world bridge (quick-region-autocomplete/page.ts) on or off: `detail: { enabled }`. */
export const QUICK_REGION_AUTOCOMPLETE_TOGGLE_EVENT = 'babel-helper-quick-region-autocomplete-toggle';

function setBridgeEnabled(enabled: boolean): void {
  window.dispatchEvent(new CustomEvent(QUICK_REGION_AUTOCOMPLETE_TOGGLE_EVENT, { detail: { enabled } }));
}

export function createQuickRegionAutocompleteFeature(): FeatureModule {
  // The marker lets a replacing kernel remove a still-pending bridge script.
  const bridgeLoader = createBridgeScriptLoader(
    'dist/content/quick-region-autocomplete-bridge.js',
    () => false,
    'data-babel-helper-quick-region-autocomplete-bridge'
  );
  let activation = 0;

  /** `perfReason` is counted only for settings/session activations, not the initial load. */
  async function enable(ctx: FeatureContext, perfReason: string | null) {
    const generation = ++activation;
    if (!(await bridgeLoader.load())) {
      ctx.logger.warn('Quick region autocomplete bridge did not load');
      return;
    }
    if (generation !== activation) return;
    if (perfReason !== null) {
      ctx.helper.perf?.count?.('bridge.inject.enabled', { id: 'quick-region-autocomplete', reason: perfReason });
    }
    setBridgeEnabled(true);
  }

  function disable() {
    ++activation;
    setBridgeEnabled(false);
  }

  return {
    id: 'quick-region-autocomplete',
    onLoaded: (ctx) => enable(ctx, null),
    activate: enable,
    deactivate: disable,
    stop: disable
  };
}
