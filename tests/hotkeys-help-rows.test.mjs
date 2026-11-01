import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const built = await build({
  stdin: {
    contents: `
      export { registerTimelineSelection } from './src/features/timeline-selection-feature';
      export { registerMagnifierService } from './src/features/magnifier-feature';
      export { createConfig } from './src/core/config';
      export { DEFAULT_FEATURE_SETTINGS } from './src/core/settings';
    `,
    resolveDir: process.cwd(), loader: 'ts'
  },
  bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent'
});
const { registerTimelineSelection, registerMagnifierService, createConfig, DEFAULT_FEATURE_SETTINGS } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`
);

test('hotkeys help lists each row once with timeline selection on, and keeps every row across a settings rebuild', (t) => {
  const previousHTMLElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class HTMLElement {} });
  t.after(() => previousHTMLElement
    ? Object.defineProperty(globalThis, 'HTMLElement', previousHTMLElement)
    : delete globalThis.HTMLElement);

  const features = { ...DEFAULT_FEATURE_SETTINGS, timelineSelection: true, magnifier: true };
  const helper = { state: {}, config: createConfig(features), runtime: { isSessionInteractive: () => true } };
  registerTimelineSelection(helper, {
    site: { isFeatureEnabled: () => true, getLaneZoomSignature: () => 'zoom' },
    loop: { SELECTION_LOOP_HOST_ATTR: 'selection-host' }, split: {}
  });
  registerMagnifierService(helper);

  const assertRows = (label) => {
    const rows = helper.config.hotkeysHelpRows;
    // Registration adds no second copy of any row: the registry is the only source.
    assert.deepEqual(rows, createConfig(features).hotkeysHelpRows, `${label}: registry rows only`);
    for (const gesture of ['Alt + Drag', 'Shift + Ctrl/Cmd + Click', 'Drag segment edge']) {
      assert.equal(rows.filter(([shortcut]) => shortcut === gesture).length, 1, `${label}: ${gesture} listed once`);
    }
  };
  assertRows('after registration');
  // Every settings update rebuilds the config in place (kernel applySettings).
  Object.assign(helper.config, createConfig(features));
  assertRows('after a settings rebuild');
});
