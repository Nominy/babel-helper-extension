/**
 * Private builds carry features that are withheld from the Store package (`src/private`).
 * Their bundles and their manifest live under `dist/private`; a public build deletes that
 * directory, and packaging refuses to run while it exists.
 */
import { readFile } from 'node:fs/promises';

export const PRIVATE_DIST = 'dist/private';
/**
 * A file of this name in the repository root makes every local `npm run build` a private build.
 * It may be empty, or hold `{ "telegramToken": "…", "telegramChatId": "…" }` to connect the task
 * watcher's Telegram alerts on the next reload. It is ignored by Git and never packaged.
 */
export const PRIVATE_MARKER = '.private-build';

/** The marker's JSON object, or null when the file is missing, empty or not an object. */
export async function readPrivateSeed(markerPath) {
  let text;
  try { text = await readFile(markerPath, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!text.trim()) return null;
  const seed = JSON.parse(text);
  return seed && typeof seed === 'object' && !Array.isArray(seed) ? seed : null;
}
const PRIVATE_PERMISSIONS = ['alarms', 'notifications', 'offscreen', 'contextMenus'];

/** The public manifest with the private worker and the permissions only it needs. */
export function privateManifest(manifest) {
  return {
    ...manifest,
    name: `${manifest.name} (private)`,
    permissions: [...new Set([...manifest.permissions, ...PRIVATE_PERMISSIONS])],
    // The task watcher's Telegram alerts.
    host_permissions: [...manifest.host_permissions, 'https://api.telegram.org/*'],
    background: { ...manifest.background, service_worker: `${PRIVATE_DIST}/background.js` }
  };
}

/** Throws when a package would ship private bundles. `entries` are `{ rel }` paths inside the package. */
export function assertPublicEntries(entries) {
  const leaked = entries.map((entry) => entry.rel.replaceAll('\\', '/')).filter((rel) => rel.startsWith(`${PRIVATE_DIST}/`));
  if (leaked.length > 0) {
    throw new Error(`Refusing to package private bundles (${leaked[0]}${leaked.length > 1 ? ` and ${leaked.length - 1} more` : ''}). Run "npm run build:core" first: a public build removes ${PRIVATE_DIST}.`);
  }
}
