// Copies the Community Center feed and the loading tips from review-backend (the single source) into Helper's bundled copies.
// Usage: node scripts/sync-community-feed.mjs [path/to/review-backend/src/apps/community/data]
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = resolve(process.argv[2] ?? resolve(root, '../reviewer/review-backend/src/apps/community/data'));

for (const name of ['feed.json', 'loading-tips.json']) {
  const source = resolve(sourceDir, name);
  const target = resolve(root, 'src/community', name);
  if (!existsSync(source)) {
    console.error(`Community data not found: ${source}`);
    process.exit(1);
  }
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  console.log(`Copied ${source} -> ${target}`);
}
