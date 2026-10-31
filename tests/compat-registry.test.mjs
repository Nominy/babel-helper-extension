import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';

const bundle = entryPoint => importBundle({
  entryPoints: [entryPoint], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'silent'
});
const { COMPAT_CHECKS, CORE_COMPAT_CHECKS, CORE_COMPAT_GROUP, SUBSYSTEM_COMPAT, selectCompatChecks } = await bundle('src/core/compat/index.ts');
const { FEATURE_REGISTRATIONS } = await bundle('src/features/registry.ts');

const ids = new Set(Object.keys(COMPAT_CHECKS));

test('every feature declares the checks it needs, or says why it needs none', () => {
  for (const feature of [...FEATURE_REGISTRATIONS, ...SUBSYSTEM_COMPAT]) {
    const compat = feature.compat;
    if (Array.isArray(compat)) {
      assert.ok(compat.length > 0, `${feature.setting.key}: an empty check list hides untested Babel dependencies; use { none: reason }`);
      for (const id of compat) assert.ok(ids.has(id), `${feature.setting.key}: unknown check ${id}`);
    } else {
      assert.equal(typeof compat?.none, 'string', `${feature.setting.key}: compat must list checks or give { none: reason }`);
      assert.ok(compat.none.trim().length > 0, `${feature.setting.key}: { none } needs a reason`);
    }
  }
});

test('every check is owned by Helper core, a feature or a subsystem', () => {
  const owned = new Set(CORE_COMPAT_CHECKS);
  for (const feature of [...FEATURE_REGISTRATIONS, ...SUBSYSTEM_COMPAT]) {
    if (Array.isArray(feature.compat)) for (const id of feature.compat) owned.add(id);
  }
  assert.deepEqual([...ids].filter(id => !owned.has(id)), [], 'a check nobody selects never runs');
});

test('selection: core checks always, enabled features only, filtered by mode, route and read-only, each check once', () => {
  const features = [
    { setting: { key: 'a', label: 'Feature A' }, compat: ['transcript', 'classic-editor'] },
    { setting: { key: 'b', label: 'Feature B' }, compat: ['linter-bridge'] },
    { setting: { key: 'off', label: 'Off' }, compat: ['minimap'] },
    { setting: { key: 'none', label: 'None' }, compat: { none: 'CSS only' } }
  ];
  const select = context => selectCompatChecks(features, { features: { a: true, b: true, none: true }, mode: 'native', readOnly: false, route: 'task', ...context });
  const task = select({});
  const groups = new Map(task.map(({ id, group }) => [id, group]));
  for (const id of CORE_COMPAT_CHECKS.filter(id => !COMPAT_CHECKS[id].modes && !COMPAT_CHECKS[id].routes)) {
    assert.equal(groups.get(id), CORE_COMPAT_GROUP, `${id} runs as a core check`);
  }
  assert.equal(groups.get('transcript'), CORE_COMPAT_GROUP, 'a check shared with core is listed once, under core');
  assert.equal(groups.get('linter-bridge'), 'Feature B');
  assert.equal(groups.has('minimap'), false, 'disabled features add nothing');
  assert.equal(groups.has('classic-editor'), false, 'mode-limited checks are skipped in other modes');
  assert.equal(task.length, groups.size, 'no duplicates');
  assert.equal(select({ mode: 'classic' }).some(({ id }) => id === 'classic-editor'), true);
  assert.equal(select({ readOnly: true }).some(({ id }) => id === 'transcript'), false, 'writable checks skip read-only tasks');
  const review = select({ route: 'review', readOnly: true }).map(({ id }) => id);
  assert.ok(review.includes('linter-bridge'), 'checks declared for review pages run there');
  assert.ok(review.every(id => (COMPAT_CHECKS[id].routes ?? ['task']).includes('review')), 'task-only checks never run on review pages');
});
