import type { FeatureSettings } from './settings';
import { DEFAULT_FEATURE_SETTINGS } from './settings';
import { getRegisteredHotkeysHelpRows } from '../features/registry';
import { normalizeShortcutSettings, type ShortcutSettings } from './shortcuts';
import { DEFAULT_PLAYBACK_REWIND_MS } from './rewind-amount';
import { BABEL_HOTKEYS_DIALOG_PATTERNS, BABEL_ROW_EDITOR_SELECTOR } from './babel-editor-contract';

export function createConfig(
  featureSettings: FeatureSettings = DEFAULT_FEATURE_SETTINGS,
  shortcuts?: ShortcutSettings,
  playbackRewindMs = DEFAULT_PLAYBACK_REWIND_MS
) {
  return {
    shortcuts: normalizeShortcutSettings(shortcuts),
    playbackRewindMs,
    features: {
      ...featureSettings
    },
    rowEditorSelector: BABEL_ROW_EDITOR_SELECTOR,
    actionTriggerSelector: 'button[aria-haspopup="menu"]',
    hotkeysHelpMarker: 'data-babel-helper-hotkeys',
    hotkeysDialogPatterns: [...BABEL_HOTKEYS_DIALOG_PATTERNS],
    hotkeysHelpRows: getRegisteredHotkeysHelpRows(featureSettings, shortcuts, playbackRewindMs)
  };
}
