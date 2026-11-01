import type { FeatureModule } from '../core/types';
import { createBridgeScriptLoader } from '../services/bridge-script-loader';
import { createBridgeSwitchFeature } from './page-switch-features';

/** Switches the MAIN-world bridge (quick-region-autocomplete/page.ts) on or off: `detail: { enabled }`. */
export const QUICK_REGION_AUTOCOMPLETE_TOGGLE_EVENT = 'babel-helper-quick-region-autocomplete-toggle';

export function createQuickRegionAutocompleteFeature(): FeatureModule {
  // The marker lets a replacing kernel remove a still-pending bridge script.
  const bridgeLoader = createBridgeScriptLoader(
    'dist/content/quick-region-autocomplete-bridge.js',
    () => false,
    'data-babel-helper-quick-region-autocomplete-bridge'
  );
  return createBridgeSwitchFeature('quick-region-autocomplete', 'Quick region autocomplete', bridgeLoader.load,
    (_ctx, enabled) => window.dispatchEvent(new CustomEvent(QUICK_REGION_AUTOCOMPLETE_TOGGLE_EVENT, { detail: { enabled } })));
}
