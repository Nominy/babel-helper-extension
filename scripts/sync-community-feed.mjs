// Copies the Community Center feed from review-backend (the single source) into Helper's bundled fallback.
// Usage: node scripts/sync-community-feed.mjs [path/to/review-backend/src/apps/community/data/feed.json]
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(process.argv[2] ?? resolve(root, '../reviewer/review-backend/src/apps/community/data/feed.json'));
const target = resolve(root, 'src/community/feed.json');

if (!existsSync(source)) {
  console.error(`Community feed source not found: ${source}`);
  process.exit(1);
}
mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);
console.log(`Copied ${source} -> ${target}`);
