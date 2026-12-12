#!/usr/bin/env node

import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const target = join(root, 'babel-helper-extension');
const entries = { 'manifest.json': 'dist/manifest.json', 'options.html': 'options.html', 'popup.html': 'popup.html', icons: 'icons', dist: 'dist' };

function lstatOrNull(path) {
  try { return lstatSync(path); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

// The unpacked directory is wholly owned by this script: copy only new or changed files and
// delete whatever the build no longer produces. A node is a source path or a directory listing.
function mirror(node, destination) {
  const from = typeof node === 'string' ? statSync(node) : null;
  const directory = !from || from.isDirectory();
  let to = lstatOrNull(destination);
  if (to && (to.isSymbolicLink() || to.isDirectory() !== directory)) {
    rmSync(destination, { recursive: true, force: true });
    to = null;
  }
  if (directory) {
    if (!to) mkdirSync(destination);
    const children = from ? Object.fromEntries(readdirSync(node).map((name) => [name, join(node, name)])) : node;
    for (const name of readdirSync(destination)) {
      if (!Object.hasOwn(children, name)) rmSync(join(destination, name), { recursive: true, force: true });
    }
    for (const [name, child] of Object.entries(children)) mirror(child, join(destination, name));
    return;
  }
  // Copies carry the source mtime, so an unchanged size and mtime means an unchanged output.
  if (to && to.size === from.size && Math.abs(to.mtimeMs - from.mtimeMs) < 1) return;
  copyFileSync(node, destination);
  utimesSync(destination, from.atime, from.mtime);
}

const input = Object.fromEntries(Object.entries(entries).map(([name, entry]) => {
  const from = join(root, entry);
  if (!existsSync(from)) throw new Error(`Required build input is missing: ${entry}`);
  return [name, from];
}));
// A private build leaves its own manifest in dist/private; a public build deletes that directory.
const privateManifest = join(root, 'dist', 'private', 'manifest.json');
const isPrivate = existsSync(privateManifest);
if (isPrivate) input['manifest.json'] = privateManifest;
input.dist = Object.fromEntries(readdirSync(input.dist).filter(name => name !== 'manifest.json')
  .map(name => [name, join(input.dist, name)]));
mirror(input, target);
console.log(`Load unpacked: ${target}${isPrivate ? ' (private build, not for the Store)' : ''}`);
