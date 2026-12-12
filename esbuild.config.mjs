import { existsSync, watch as watchFileChanges } from 'node:fs';
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, context } from 'esbuild';
import { buildClassicEditor } from './scripts/build-classic-editor.mjs';
import { CLASSIC_RESOURCE, missingClassicInputs } from './scripts/classic-inputs.mjs';
import { PRIVATE_DIST, PRIVATE_MARKER, privateManifest, readPrivateSeed } from './scripts/private-build.mjs';

const watch = process.argv.includes('--watch');
// Development builds (`--dev`, watch) emit source maps; release builds (the default) omit them.
const dev = watch || process.argv.includes('--dev');
const rootDir = path.dirname(fileURLToPath(import.meta.url));
// Features withheld from the Store package: asked for with `--private`, or for every local
// development build once the marker file exists. A release build is always public.
const privateBuild = process.argv.includes('--private') || (dev && existsSync(path.join(rootDir, PRIVATE_MARKER)));
const privateOutput = path.join(rootDir, PRIVATE_DIST);
const manifest = JSON.parse(await readFile(path.join(rootDir, 'manifest.json'), 'utf8'));
const manifestOutput = path.join(rootDir, 'dist/manifest.json');
const userscriptDeclarationSource = path.join(rootDir, 'src/userscript/babel-mods.d.ts');
const userscriptDeclarationOutput = path.join(rootDir, 'dist/userscript/babel-mods.d.ts');
const websiteAppearanceSource = path.join(rootDir, 'src/content/website-appearance.css');
const websiteAppearanceOutput = path.join(rootDir, 'dist/content/website-appearance.css');
const classicAssetsSource = path.join(rootDir, 'assets/classic');
const classicAssetsOutput = path.join(rootDir, 'dist/classic');
const tilingAssetsSource = path.join(rootDir, 'assets/tiling');
const tilingAssetsOutput = path.join(rootDir, 'dist/tiling');

const missingClassic = missingClassicInputs();
const classic = missingClassic.length === 0;
// Invalidate packaging metadata before touching outputs. A failed build must not be packable.
await rm(manifestOutput, { force: true });
if (!classic && process.argv.includes('--require-classic')) {
  throw new Error(`The Store build requires the Classic capture; missing: ${missingClassic.join(', ')}`);
}
console.log(classic
  ? 'Building with Classic and Tiling (local capture present).'
  : `Building without Classic and Tiling (public build; missing: ${missingClassic.join(', ')}).`);

const editorEntries = ['classic', 'tiling'].map(mode => `content/${mode}-performance-entry`);
if (classic) {
  await buildClassicEditor();
} else {
  manifest.web_accessible_resources = manifest.web_accessible_resources
    .map(group => ({ ...group, resources: group.resources.filter(resource => resource !== CLASSIC_RESOURCE) }))
    .filter(group => group.resources.length > 0);
  await Promise.all([classicAssetsOutput, tilingAssetsOutput,
    ...editorEntries.flatMap(entry => ['js', 'js.map', 'css', 'css.map'].map(ext => path.join(rootDir, `dist/${entry}.${ext}`)))
  ].map(file => rm(file, { recursive: true, force: true })));
}

async function copyEditorAssets() {
  await Promise.all([
    cp(classicAssetsSource, classicAssetsOutput, { recursive: true }),
    cp(tilingAssetsSource, tilingAssetsOutput, { recursive: true })
  ]);
}

async function writeManifest() {
  await mkdir(path.dirname(manifestOutput), { recursive: true });
  await writeFile(manifestOutput, `${JSON.stringify(manifest, null, 2)}\n`);
}

function watchEditorAssets() {
  let pendingCopy = Promise.resolve();
  const enqueueCopy = () => {
    const copy = pendingCopy.then(copyEditorAssets);
    pendingCopy = copy.then(
      () => console.log('Copied Classic and Tiling editor assets.'),
      (error) => console.error('Failed to copy editor assets:', error)
    );
    return copy;
  };
  watchFileChanges(classicAssetsSource, { recursive: true }, enqueueCopy);
  watchFileChanges(tilingAssetsSource, { recursive: true }, enqueueCopy);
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
  absWorkingDir: rootDir,
  define: { __BABEL_HELPER_CLASSIC_AVAILABLE__: JSON.stringify(classic) },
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
  ...(classic ? editorEntries.map(entry => ({
    ...shared,
    logLevel: 'silent',
    entryPoints: [`src/${entry}.ts`],
    outfile: `dist/${entry}.js`
  })) : []),
  {
    ...shared,
    entryPoints: ['src/background/editor-mode.ts'],
    outfile: 'dist/background/editor-mode.js'
  },
  {
    ...shared,
    define: {
      ...shared.define,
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
    ...shared,
    entryPoints: ['src/content/review-analytics.css'],
    outfile: 'dist/content/review-analytics.css'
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

const privatePages = ['task-watch.html', 'task-watch-offscreen.html'];
if (privateBuild) {
  tasks.push(
    {
      ...shared,
      define: {
        ...shared.define,
        __TASK_WATCH_TELEGRAM_SEED__: JSON.stringify(await readPrivateSeed(path.join(rootDir, PRIVATE_MARKER)))
      },
      entryPoints: ['src/private/background.ts'], outfile: `${PRIVATE_DIST}/background.js`
    },
    { ...shared, entryPoints: ['src/private/task-watch/page.ts'], outfile: `${PRIVATE_DIST}/task-watch.js` },
    { ...shared, entryPoints: ['src/private/task-watch/offscreen.ts'], outfile: `${PRIVATE_DIST}/task-watch-offscreen.js` }
  );
  console.log(`Private build: includes src/private (${process.argv.includes('--private') ? '--private' : PRIVATE_MARKER}).`);
} else {
  await rm(privateOutput, { recursive: true, force: true });
}

async function writePrivateFiles() {
  await mkdir(privateOutput, { recursive: true });
  await Promise.all([
    writeFile(path.join(privateOutput, 'manifest.json'), `${JSON.stringify(privateManifest(manifest), null, 2)}\n`),
    ...privatePages.map((page) => copyFile(path.join(rootDir, 'src/private/task-watch', page), path.join(privateOutput, page)))
  ]);
}

if (watch) {
  const contexts = await Promise.all(tasks.map((options) => context(options)));
  await Promise.all(contexts.map((ctx) => ctx.watch()));
  const enqueueWebsiteAppearanceCopy = watchWebsiteAppearanceStylesheet();
  await Promise.all([copyUserscriptDeclaration(), enqueueWebsiteAppearanceCopy(),
    ...(classic ? [watchEditorAssets()()] : []), ...(privateBuild ? [writePrivateFiles()] : [])]);
  await writeManifest();
  console.log('Watching extension bundles and stylesheets. Restart the watcher after adding or removing the Classic capture.');
} else {
  // Imported CSS can emit a second map alongside a JavaScript entrypoint.
  if (!dev) await Promise.all(tasks.map(async (options) => {
    const output = path.join(rootDir, options.outfile);
    const extension = path.extname(output);
    const maps = [`${output}.map`];
    if (['.js', '.mjs', '.cjs'].includes(extension)) maps.push(`${output.slice(0, -extension.length)}.css.map`);
    await Promise.all(maps.map((file) => rm(file, { force: true })));
  }));
  await Promise.all(tasks.map(async options => {
    if (options.logLevel !== 'silent') return build(options);
    try {
      return await build(options);
    } catch {
      // esbuild errors embed source excerpts; the Store job must not print private factories.
      throw new Error(`Could not bundle ${options.outfile}. Check the private Classic build locally.`);
    }
  }));
  await Promise.all([copyUserscriptDeclaration(), copyWebsiteAppearanceStylesheet(), ...(classic ? [copyEditorAssets()] : []),
    ...(privateBuild ? [writePrivateFiles()] : [])]);
  await writeManifest();
}
