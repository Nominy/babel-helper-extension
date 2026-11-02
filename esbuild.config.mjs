import { watch as watchFileChanges } from 'node:fs';
import { copyFile, cp, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, context } from 'esbuild';
import { buildClassicEditor } from './scripts/build-classic-editor.mjs';

const watch = process.argv.includes('--watch');
// Development builds (`--dev`, watch) emit source maps; release builds (the default) omit them.
const dev = watch || process.argv.includes('--dev');
const rootDir = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(path.join(rootDir, 'manifest.json'), 'utf8'));
const userscriptDeclarationSource = path.join(rootDir, 'src/userscript/babel-mods.d.ts');
const userscriptDeclarationOutput = path.join(rootDir, 'dist/userscript/babel-mods.d.ts');
const websiteAppearanceSource = path.join(rootDir, 'src/content/website-appearance.css');
const websiteAppearanceOutput = path.join(rootDir, 'dist/content/website-appearance.css');
const classicAssetsSource = path.join(rootDir, 'assets/classic');
const classicAssetsOutput = path.join(rootDir, 'dist/classic');
const splitAssetsSource = path.join(rootDir, 'assets/split');
const splitAssetsOutput = path.join(rootDir, 'dist/split');

await buildClassicEditor();

async function copyEditorAssets() {
  await Promise.all([
    cp(classicAssetsSource, classicAssetsOutput, { recursive: true }),
    cp(splitAssetsSource, splitAssetsOutput, { recursive: true })
  ]);
}

function watchEditorAssets() {
  let pendingCopy = Promise.resolve();
  const enqueueCopy = () => {
    const copy = pendingCopy.then(copyEditorAssets);
    pendingCopy = copy.then(
      () => console.log('Copied Classic and Split editor assets.'),
      (error) => console.error('Failed to copy editor assets:', error)
    );
    return copy;
  };
  watchFileChanges(classicAssetsSource, { recursive: true }, enqueueCopy);
  watchFileChanges(splitAssetsSource, { recursive: true }, enqueueCopy);
  return enqueueCopy;
}

async function copyUserscriptDeclaration() {
  await mkdir(path.dirname(userscriptDeclarationOutput), { recursive: true });
  await copyFile(userscriptDeclarationSource, userscriptDeclarationOutput);
}

async function copyWebsiteAppearanceStylesheet() {
  await mkdir(path.dirname(websiteAppearanceOutput), { recursive: true });
  await copyFile(websiteAppearanceSource, websiteAppearanceOutput);
}

function watchWebsiteAppearanceStylesheet() {
  let pendingCopy = Promise.resolve();

  function enqueueCopy() {
    const copy = pendingCopy.then(copyWebsiteAppearanceStylesheet);
    pendingCopy = copy.then(
      () => console.log('Copied website appearance stylesheet.'),
      (error) => console.error('Failed to copy website appearance stylesheet:', error)
    );
    return copy;
  }

  watchFileChanges(path.dirname(websiteAppearanceSource), (_eventType, filename) => {
    if (filename !== null && filename !== path.basename(websiteAppearanceSource)) {
      return;
    }

    enqueueCopy();
  });

  return enqueueCopy;
}

const shared = {
  bundle: true,
  minify: false,
  sourcemap: dev,
  target: 'chrome114',
  format: 'iife',
  logLevel: 'info'
};

const sharedModule = {
  ...shared,
  format: 'esm'
};

const tasks = [
  {
    ...shared,
    entryPoints: ['src/content/native-performance-entry.ts'],
    outfile: 'dist/content/native-performance-entry.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/classic-performance-entry.ts'],
    outfile: 'dist/content/classic-performance-entry.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/split-horizontal-performance-entry.ts'],
    outfile: 'dist/content/split-horizontal-performance-entry.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/split-vertical-performance-entry.ts'],
    outfile: 'dist/content/split-vertical-performance-entry.js'
  },
  {
    ...shared,
    entryPoints: ['src/background/editor-mode.ts'],
    outfile: 'dist/background/editor-mode.js'
  },
  {
    ...shared,
    define: {
      __BABEL_MOD_INTERNALS_VERSION__: JSON.stringify(manifest.version)
    },
    entryPoints: ['src/mod-platform/page-host.ts'],
    outfile: 'dist/content/mod-host.js'
  },
  {
    ...shared,
    entryPoints: ['src/userscript/babel-mods.ts'],
    outfile: 'dist/userscript/babel-mods.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/entry.ts'],
    outfile: 'dist/content/entry.js'
  },
  {
    ...sharedModule,
    entryPoints: ['src/content/lazy-session.ts'],
    outfile: 'dist/content/lazy-session.js'
  },
  {
    ...sharedModule,
    entryPoints: ['src/content/community-center.ts'],
    outfile: 'dist/content/community-center.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/magnifier-bridge.ts'],
    outfile: 'dist/content/magnifier-bridge.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/playback-bridge.ts'],
    outfile: 'dist/content/playback-bridge.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/audio-enhancement-bridge.ts'],
    outfile: 'dist/content/audio-enhancement-bridge.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/audio-enhancement-worker.ts'],
    outfile: 'dist/content/audio-enhancement-worker.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/recovered-editor-bridge.ts'],
    outfile: 'dist/content/recovered-editor-bridge.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/timestamp-bridge.ts'],
    outfile: 'dist/content/timestamp-bridge.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/linter-bridge.ts'],
    outfile: 'dist/content/linter-bridge.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/quick-region-autocomplete-bridge.ts'],
    outfile: 'dist/content/quick-region-autocomplete-bridge.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/waveform-theme-bridge.ts'],
    outfile: 'dist/content/waveform-theme-bridge.js'
  },
  {
    ...shared,
    entryPoints: ['src/content/self-test-bridge.ts'],
    outfile: 'dist/content/self-test-bridge.js'
  },
  {
    ...shared,
    entryPoints: ['src/popup/popup.ts'],
    outfile: 'dist/popup/popup.js'
  },
  {
    ...shared,
    entryPoints: ['src/options/options.ts'],
    outfile: 'dist/options/options.js'
  }
];

if (watch) {
  const contexts = await Promise.all(tasks.map((options) => context(options)));
  await Promise.all(contexts.map((ctx) => ctx.watch()));
  const enqueueWebsiteAppearanceCopy = watchWebsiteAppearanceStylesheet();
  const enqueueEditorAssetsCopy = watchEditorAssets();
  await Promise.all([copyUserscriptDeclaration(), enqueueWebsiteAppearanceCopy(), enqueueEditorAssetsCopy()]);
  console.log('Watching extension bundles, website appearance stylesheet and editor assets...');
} else {
  // Imported CSS can emit a second map alongside a JavaScript entrypoint.
  if (!dev) await Promise.all(tasks.map(async (options) => {
    const output = path.join(rootDir, options.outfile);
    const extension = path.extname(output);
    const maps = [`${output}.map`];
    if (['.js', '.mjs', '.cjs'].includes(extension)) maps.push(`${output.slice(0, -extension.length)}.css.map`);
    await Promise.all(maps.map((file) => rm(file, { force: true })));
  }));
  await Promise.all(tasks.map((options) => build(options)));
  await Promise.all([copyUserscriptDeclaration(), copyWebsiteAppearanceStylesheet(), copyEditorAssets()]);
}
