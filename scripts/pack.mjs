#!/usr/bin/env node
/**
 * Build a Chrome Web Store–ready ZIP, or package existing bundles with --no-build.
 * Includes manifest.json, options.html, popup.html, icons, and dist JS/CSS/fonts (not source maps).
 */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { collectFiles, packExtension } from '@nominy/babel-extension-build';
import { CLASSIC_RESOURCE, missingClassicInputs } from './classic-inputs.mjs';
import { assertPublicEntries } from './private-build.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const skipBuild = process.argv.includes('--no-build');

if (!skipBuild) {
  console.log('Building...');
}

await packExtension({
  rootDir: ROOT,
  skipBuild,
  buildCommand: {
    command: 'npm',
    args: ['run', 'build:core']
  },
  collectPackResult() {
    const manifestFile = join(ROOT, 'dist/manifest.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    const classic = manifest.web_accessible_resources.some(group => group.resources.includes(CLASSIC_RESOURCE));
    if (classic !== (missingClassicInputs().length === 0)) {
      throw new Error('The previous build used different Classic inputs. Run npm run build:core before packaging.');
    }
    const { version } = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
    if (manifest.version !== version) throw new Error('The built manifest is out of date. Run npm run build:core before packaging.');
    const files = [
      { full: manifestFile, rel: 'manifest.json' },
      { full: join(ROOT, 'options.html'), rel: 'options.html' },
      { full: join(ROOT, 'popup.html'), rel: 'popup.html' }
    ];

    try {
      files.push(...collectFiles(join(ROOT, 'icons'), 'icons'));
    } catch (_error) {
      console.warn('  Warning: icons/ directory not found. Store submission requires icons.');
    }

    for (const entry of collectFiles(join(ROOT, 'dist'), 'dist')) {
      if (/\.(?:js|css|woff2?|ttf|otf)$/.test(entry.full)) {
        files.push(entry);
      }
    }
    assertPublicEntries(files);

    return {
      entries: files,
      zipName: `babel-helper-extension-${manifest.version}.zip`,
      zipOutputDir: process.env.BABEL_EXTENSION_ZIP_DIR || '.artifacts',
      zipPath: process.env.BABEL_EXTENSION_ZIP_PATH
    };
  }
});
