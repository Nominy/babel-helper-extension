import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const sources = JSON.parse(readFileSync(new URL('./native-factories.json', import.meta.url), 'utf8'));
const manifest = JSON.parse(readFileSync(new URL('./native-factories.manifest.json', import.meta.url), 'utf8'));
export const nativeEditorModuleId = Number(manifest.editorModuleId);
export const nativeMediaModuleId = Number(manifest.mediaModuleId);
export const nativeEmitterModuleId = Number(manifest.emitterModuleId);
export const nativeTimelineModuleId = Number(manifest.timelineModuleId);
export const nativeRegionsModuleId = Number(manifest.regionsModuleId);
export const nativeWaveModuleId = Number(manifest.waveModuleId);
export const nativePcmModuleId = Number(manifest.pcmModuleId);
export const nativeKeydownHookModuleId = Number(manifest.keydownHookModuleId);
export const nativeStreamingModuleId = Number(manifest.streamingModuleId);
export const nativeSyncGuardModuleId = Number(manifest.syncGuardModuleId);
export const nativeCjkModuleId = Number(manifest.cjkModuleId);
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

/** Fresh native dependency graph per oracle; never shares mutable module state between tests. */
export function nativeFactoryExports(id) {
  const cache = new Map();
  const require = moduleId => {
    if (cache.has(moduleId)) return cache.get(moduleId);
    const exports = {};
    cache.set(moduleId, exports);
    new Function(`return (${nativeFactorySource(moduleId)})`)()({}, exports, require);
    return exports;
  };
  require.d = (target, definitions) => {
    for (const [name, get] of Object.entries(definitions)) Object.defineProperty(target, name, { get });
  };
  return require(id);
}
