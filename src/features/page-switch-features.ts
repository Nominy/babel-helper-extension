import type { FeatureContext, FeatureModule } from '../core/types';
import { BABEL_PLAY_CONTROLS_SELECTORS } from '../core/babel-editor-contract';
import { NATIVE_MERGE_GAPS_ATTRIBUTE, setNativeCompatibilityAttribute, upsertStyleElement } from '../core/native-compatibility';

/** Switches on `document.documentElement` that Helper's page-world bridges read at event time. */
export const TAG_DROPDOWN_KEYBOARD_ATTRIBUTE = 'data-babel-helper-native-tag-dropdown-keyboard';
export const SEGMENT_CLICK_SEEK_ATTRIBUTE = 'data-babel-helper-disable-segment-click-seek';
/** Babel's turn handlers that may seek; wrapped so a click selects without seeking. */
export const SEGMENT_CLICK_SEEK_HANDLER_KEYS = ['onSelect'];
/** Babel's native turn row, and the issue list Babel renders inside it; hidden by Hide inline issues. */
export const NATIVE_TURN_SELECTOR = 'section[data-annotation-id]';
export const NATIVE_INLINE_ISSUES_SELECTOR = 'section[data-annotation-id] [data-turn-issues]';

const WAVESURFER_TOOLTIP_ELLIPSIS_CSS = `.wavesurfer-region-label-tooltip > span {
    width: 200px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }`;

/**
 * A feature whose whole effect is one idempotent switch, on while the feature is active in a
 * session; `fromStart` also turns it on at runtime start, before any session is active.
 */
export function createSwitchFeature(
  id: string,
  set: (enabled: boolean, ctx: FeatureContext) => void,
  fromStart = false
): FeatureModule {
  const enable = (ctx: FeatureContext) => set(true, ctx);
  const disable = (ctx: FeatureContext) => set(false, ctx);
  return { id, ...(fromStart && { start: enable }), activate: enable, onLoaded: enable, deactivate: disable, stop: disable };
}

/**
 * A switch held by a MAIN-world bridge: the bridge script loads before switching on, and a later
 * activation or deactivation supersedes one still waiting for that load. Only settings/session
 * activations count `bridge.inject.enabled`, not the initial load.
 */
export function createBridgeSwitchFeature(
  id: string,
  name: string,
  loadBridge: () => Promise<boolean>,
  set: (ctx: FeatureContext, enabled: boolean) => void
) {
  let activation = 0;
  async function enable(ctx: FeatureContext, perfReason: string | null) {
    const generation = ++activation;
    if (!(await loadBridge())) {
      ctx.logger.warn(`${name} bridge did not load`);
      return;
    }
    if (generation !== activation) return;
    if (perfReason !== null) ctx.helper.perf?.count?.('bridge.inject.enabled', { id, reason: perfReason });
    set(ctx, true);
  }
  const disable = (ctx: FeatureContext) => {
    ++activation;
    set(ctx, false);
  };
  return {
    id,
    onLoaded: (ctx: FeatureContext) => enable(ctx, null),
    activate: enable,
    deactivate: disable,
    stop: disable
  } satisfies FeatureModule;
}

function setDocumentFlag(attribute: string, enabled: boolean): void {
  if (enabled) document.documentElement.setAttribute(attribute, 'true');
  else document.documentElement.removeAttribute(attribute);
}

/** Helper's page CSS, installed from runtime start. */
function createStyleFeature(id: string, styleId: string, css: string): FeatureModule {
  return createSwitchFeature(id, enabled => {
    if (enabled) upsertStyleElement(styleId, css);
    else document.getElementById(styleId)?.remove();
  }, true);
}

export const createNativeMergeGapsFeature = () => createSwitchFeature('native-merge-across-gaps',
  enabled => setNativeCompatibilityAttribute(NATIVE_MERGE_GAPS_ATTRIBUTE, enabled));
export const createNativeTagDropdownKeyboardFeature = () => createSwitchFeature('native-tag-dropdown-keyboard',
  enabled => setDocumentFlag(TAG_DROPDOWN_KEYBOARD_ATTRIBUTE, enabled));
export const createNativeSegmentClickSeekFeature = () => createSwitchFeature('disable-native-segment-click-seek',
  enabled => setDocumentFlag(SEGMENT_CLICK_SEEK_ATTRIBUTE, enabled));
export const createHideInlineIssuesFeature = () => createStyleFeature('hide-inline-issues',
  'babel-helper-hide-inline-issues', `${NATIVE_INLINE_ISSUES_SELECTOR} { display: none !important; }`);
/** The buttons stay in the page: Helper's own toolbar buttons are placed beside Babel's play button. */
export const createHidePlayControlsFeature = () => createStyleFeature('hide-play-controls',
  'babel-helper-hide-play-controls', `${BABEL_PLAY_CONTROLS_SELECTORS.join(',\n')} { display: none !important; }`);
export const createWavesurferTooltipEllipsisFeature = () => createStyleFeature('wavesurfer-tooltip-ellipsis',
  'babel-helper-wavesurfer-tooltip-ellipsis', WAVESURFER_TOOLTIP_ELLIPSIS_CSS);
