import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Per-process memos of esbuild outputs keyed by working directory and every build option.
// Never persisted: a disk or cross-process cache could not prove its sources unchanged.
const codes = new Map();
const hrefs = new Map();
let instances = 0;
let files = 0;
let outRoot;

// JSON drops plugin callbacks, so a plugin build must name its behavior in an explicit key.
function memo(outputs, options, key, compile) {
  if (key === undefined && options.plugins) throw new Error('Bundles with plugins need an explicit memo key');
  const id = JSON.stringify([process.cwd(), key ?? null, options]);
  let output = outputs.get(id);
  if (!output) outputs.set(id, output = compile());
  return output;
}

function bundleCode(options, key) {
  return memo(codes, options, key, async () => {
    const result = await build({ ...options, write: false });
    return Buffer.from(result.outputFiles[0].contents).toString('base64');
  });
}

/**
 * Builds and memoizes an in-memory bundle without evaluating it, so a test file can pay the cold
 * esbuild work up front and import the bundle later under the globals its module code reads.
 */
export async function prebuildBundle(options, { key } = {}) {
  await bundleCode(options, key);
}

/**
 * Imports an in-memory bundle from a data: URL. Identical bundles share one module
 * instance, as Node caches by URL; `fresh` imports a new instance via a distinct fragment.
 */
export async function importBundle(options, { key, fresh = false } = {}) {
  const code = await bundleCode(options, key);
  return import(`data:text/javascript;base64,${code}${fresh ? `#${++instances}` : ''}`);
}

/**
 * Bundles to a temporary file once, for bundles that observe their file location;
 * `fresh` imports a new module instance via a distinct query.
 */
export async function importBundleFile(options, { key, fresh = false } = {}) {
  const href = await memo(hrefs, options, key, async () => {
    if (!outRoot) {
      const dir = outRoot = mkdtempSync(path.join(os.tmpdir(), 'babel-helper-bundle-'));
      process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
    }
    const name = path.basename(options.entryPoints[0]).replace(/\.ts$/, '.mjs');
    const outfile = path.join(outRoot, `${++files}-${name}`);
    await build({ ...options, outfile });
    return pathToFileURL(outfile).href;
  });
  return import(fresh ? `${href}?${++instances}` : href);
}
