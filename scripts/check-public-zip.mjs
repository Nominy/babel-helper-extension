import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Check the names and the extracted bytes: removing or renaming an entry must not hide a capture.
const privatePath = /(?:^|\/)(?:classic|tiling)(?:\/|$)|(?:^|\/)(?:(?:classic|tiling)-performance-entry\.[^/]+|classic-editor\.generated\.[^/]+|capture-integrity\.json|[0-9a-f]{16}-s(?:\.p)?\.woff2|tiktok-sans-[^/]+\.woff2?)$/i;
const captureMarker = /\(\s*e\s*,\s*t\s*,\s*r\s*\)\s*=>\s*\{\s*r\.d\(\s*t\s*,\s*\{|captured-webpack|\bclassicFactories\b|BabelClassic_|dist\/(?:classic|tiling)\/\*/i;

function checkNames(names) {
  const leaked = names.find(name => privatePath.test(name.replaceAll('\\', '/')));
  if (leaked) throw new Error(`Public build contains an editor entry: ${leaked}`);
}

function checkManifest(bytes) {
  const { content_scripts = [], web_accessible_resources = [] } = JSON.parse(bytes);
  checkNames(content_scripts.flatMap(({ js = [], css = [] }) => [...js, ...css]));
  checkNames(web_accessible_resources.flatMap(({ resources }) => resources));
}

function checkBytes(bytes, label) {
  if (captureMarker.test(bytes.toString('latin1'))) {
    throw new Error(`Public build contains a captured-editor marker: ${label}`);
  }
}

function checkDirectory(dir) {
  const entries = readdirSync(dir, { withFileTypes: true });
  checkNames(entries.map(entry => entry.name));
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) checkDirectory(path);
    else checkBytes(readFileSync(path), path);
  }
}

const input = process.argv[2];
if (!input || process.argv.length !== 3) throw new Error('Usage: node scripts/check-public-zip.mjs FILE.zip|DIST_DIR');
if (statSync(input).isDirectory()) {
  checkManifest(readFileSync(join(input, 'manifest.json')));
  checkDirectory(input);
} else {
  const maxBuffer = 64 * 1024 * 1024;
  const unzip = args => execFileSync('unzip', args, { maxBuffer, stdio: ['ignore', 'pipe', 'pipe'] });
  // Resolve the archive path so unzip cannot interpret it as an option or wildcard member.
  const archive = resolve(input);
  checkNames(unzip(['-Z1', archive]).toString('utf8').trimEnd().split(/\r?\n/));
  checkManifest(unzip(['-p', archive, 'manifest.json']));
  checkBytes(unzip(['-p', archive]), input);
}
console.log(`Public build check passed: ${input}`);
