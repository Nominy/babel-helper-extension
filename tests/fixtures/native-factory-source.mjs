import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const sources = JSON.parse(readFileSync(new URL('./native-factories.json', import.meta.url), 'utf8'));
const manifest = JSON.parse(readFileSync(new URL('./native-factories.manifest.json', import.meta.url), 'utf8'));
export const nativeEditorModuleId = Number(manifest.editorModuleId);
for (const [id, expected] of Object.entries(manifest.sourceSHA256)) {
  if (typeof sources[id] !== 'string' || createHash('sha256').update(sources[id]).digest('hex') !== expected) {
    throw new Error(`Captured native factory ${id} does not match its provenance.`);
  }
}

export function nativeFactorySource(id) {
  const source = sources[id];
  if (typeof source !== 'string') throw new Error(`Missing captured native factory: ${id}`);
  return source;
}
