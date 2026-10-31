/**
 * Website appearance's page contract, shared with its startup compatibility check.
 * Dependency-free so the MAIN-world check can import it.
 */

/** Stamped on <html> per enabled group; the stylesheet gates every rule on them. */
export const APPEARANCE_ATTRIBUTE = 'data-babel-helper-appearance';
export const THEME_ATTRIBUTE = 'data-babel-helper-appearance-theme';
export const ENABLED_VALUE = 'enabled';

// The native scroll container remains mounted when all turns are filtered or
// deleted. Scope the panel without depending on editable text or row count.
export const TRANSCRIPT_MAIN_SELECTOR = 'main, [role="main"]';
export const TRANSCRIPT_TURNS_SELECTOR = '[data-transcript-scroll]';

/** The MAIN-world waveform theme bridge's facade on `window`. */
export const WAVEFORM_THEME_BRIDGE_KEY = '__babelHelperWaveformThemeBridge';
