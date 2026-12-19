import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

function readCapture() {
  const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
  try {
    const sources = read('./native-factories.json');
    const manifest = read('./native-factories.manifest.json');
    for (const [id, expected] of Object.entries(manifest.sourceSHA256)) {
      if (typeof sources[id] !== 'string' || createHash('sha256').update(sources[id]).digest('hex') !== expected) {
        throw new Error(`Captured native factory ${id} does not match its provenance.`);
      }
    }
    return { sources, manifest };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

const capture = readCapture();
export const nativeFactoryOptions = {
  skip: !capture && 'Local-only native-factories.json and native-factories.manifest.json are required in tests/fixtures/.'
};
const id = key => capture ? Number(capture.manifest[key]) : undefined;
export const nativeEditorModuleId = id('editorModuleId');
export const nativeMediaModuleId = id('mediaModuleId');
export const nativeEmitterModuleId = id('emitterModuleId');
export const nativeTimelineModuleId = id('timelineModuleId');
export const nativeRegionsModuleId = id('regionsModuleId');
export const nativeWaveModuleId = id('waveModuleId');
export const nativePcmModuleId = id('pcmModuleId');
export const nativeKeydownHookModuleId = id('keydownHookModuleId');
export const nativeStreamingModuleId = id('streamingModuleId');
export const nativeSyncGuardModuleId = id('syncGuardModuleId');
export const nativeCjkModuleId = id('cjkModuleId');

/** The captured Pcm constructor's trailing `(request, controller)`: openOnce links the body request to the stream controller. */
export function nativePcmStream() {
  const controller = new AbortController(), request = new AbortController();
  controller.signal.addEventListener('abort', () => request.abort(), { once: true });
  return [request, controller];
}

export function nativeFactorySource(id) {
  if (!capture) throw new Error(nativeFactoryOptions.skip);
  const source = capture.sources[id];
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
