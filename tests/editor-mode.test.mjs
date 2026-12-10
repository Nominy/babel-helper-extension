import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { build } from 'esbuild';

const modules = new Map();
function importTs(entryPoint) {
  if (!modules.has(entryPoint)) {
    modules.set(entryPoint, build({ entryPoints: [entryPoint], bundle: true, write: false,
      platform: 'node', format: 'esm', target: 'node20', logLevel: 'silent' })
      .then(result => import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`)));
  }
  return modules.get(entryPoint);
}
const workerBundles = [false, true].map(classic => build({ entryPoints: ['src/background/editor-mode.ts'], bundle: true,
  define: { __BABEL_HELPER_CLASSIC_AVAILABLE__: JSON.stringify(classic) },
  write: false, format: 'iife', target: 'chrome114', logLevel: 'silent' }));
const manifestPromise = readFile(new URL('../manifest.json', import.meta.url), 'utf8').then(JSON.parse);
const nativeEntryBundle = build({ entryPoints: ['src/content/native-performance-entry.ts'], bundle: true,
  write: false, format: 'iife', target: 'chrome114', logLevel: 'silent' });

async function workerFixture({ settings, manifest, initialScripts = [], beforeWrite, classic = true } = {}) {
  const listeners = {};
  const calls = [];
  const failures = [];
  let stored = settings;
  let scripts = structuredClone(initialScripts);
  const api = {
    runtime: {
      id: 'test-extension',
      getManifest: () => manifest,
      onInstalled: { addListener: fn => { listeners.installed = fn; } },
      onStartup: { addListener: fn => { listeners.startup = fn; } },
      onMessage: { addListener: fn => { listeners.message = fn; } }
    },
    storage: {
      local: { get: async () => ({ settings: stored }) },
      onChanged: { addListener: fn => { listeners.changed = fn; } }
    },
    scripting: {
      async getRegisteredContentScripts({ ids }) {
        calls.push({ kind: 'read' });
        return scripts.filter(script => ids.includes(script.id));
      },
      async registerContentScripts(next) {
        calls.push({ kind: 'register', scripts: structuredClone(next) });
        await beforeWrite?.();
        assert.equal(scripts.length, 0, 'a second mode must never coexist with the first');
        scripts = structuredClone(next);
      },
      async updateContentScripts(next) {
        calls.push({ kind: 'update', scripts: structuredClone(next) });
        await beforeWrite?.();
        assert.equal(scripts.length, 1);
        scripts = structuredClone(next);
      },
      async unregisterContentScripts({ ids }) {
        calls.push({ kind: 'unregister' });
        await beforeWrite?.();
        scripts = scripts.filter(script => !ids.includes(script.id));
      }
    }
  };
  manifest ??= await manifestPromise;
  const bundle = await workerBundles[Number(classic)];
  vm.runInNewContext(bundle.outputFiles[0].text, { chrome: api, URL, console: { error: (...args) => failures.push(args) } });
  return {
    listeners, calls, failures, api,
    get scripts() { return scripts; },
    setSettings(next, area = 'local') {
      const oldValue = stored;
      stored = next;
      listeners.changed({ settings: { oldValue, newValue: next } }, area);
    },
    send(mode) {
      return new Promise(resolve => {
        let responded = false;
        const pending = listeners.message({ type: 'babel-helper:sync-editor-mode', mode },
          { id: api.runtime.id }, response => { responded = true; resolve(structuredClone(response)); });
        assert.ok(pending === true || responded, 'the worker must acknowledge or keep the response channel open');
      });
    }
  };
}

test('first-install native bootstrap owns the page before any background event or storage read', async () => {
  const manifest = await manifestPromise;
  const nativeScript = manifest.content_scripts.find(script => script.world === 'MAIN' &&
    script.run_at === 'document_start' && script.js.includes('dist/content/native-performance-entry.js'));
  assert.ok(nativeScript, 'the initial page must not depend on async registration');
  const context = vm.createContext({ console });
  vm.runInContext('globalThis.window = globalThis', context);
  vm.runInContext((await nativeEntryBundle).outputFiles[0].text, context);
  assert.equal(vm.runInContext('typeof window[Symbol.for(\"babel-helper/native-render-performance\")]', context), 'function');
  vm.runInContext(`
    const payload = [[], { 1: function(module, exports, require) {
      exports.markers = ['data-turn-issues', 'data-annotation-id', 'onDraftTag'];
      exports.value = require('native-value');
    } }];
    webpackChunk_N_E.push(payload);
    const exported = {};
    payload[1][1]({}, exported, () => 'native value');
    globalThis.importResult = exported.value;
  `, context);
  assert.equal(context.importResult, 'native value');
  assert.equal(context.__babelHelperEditorMode, 'native');
});

test('Classic and Tiling preparation work before or after static injection without a second bootstrap lease', async () => {
  const { registerEditorAdapter } = await importTs('src/content/editor-mode-adapter.ts');
  for (const { mode, prepareFirst } of ['classic', 'tiling'].flatMap(mode => [false, true].map(prepareFirst => ({ mode, prepareFirst })))) {
    const context = vm.createContext({ console });
    vm.runInContext('globalThis.window = globalThis', context);
    const target = vm.runInContext('globalThis', context);
    let adapterCreations = 0;
    const prepare = () => registerEditorAdapter(mode, () => {
      adapterCreations++;
      return { adaptImport: namespace => `${mode}:${namespace}`, release() {} };
    }, target);
    if (prepareFirst) prepare();
    vm.runInContext((await nativeEntryBundle).outputFiles[0].text, context);
    const lease = vm.runInContext('window[Symbol.for(\"babel-helper/native-render-performance\")]', context);
    if (!prepareFirst) prepare();
    assert.equal(adapterCreations, 0);
    assert.equal(vm.runInContext('window[Symbol.for(\"babel-helper/native-render-performance\")]', context), lease);
    vm.runInContext(`
      const payload = [[], { 1: function(module, exports, require) {
        exports.markers = ['data-turn-issues', 'data-annotation-id', 'onDraftTag'];
        exports.value = require('native-value');
      } }];
      webpackChunk_N_E.push(payload);
      const exported = {};
      payload[1][1]({}, exported, () => 'native value');
      globalThis.importResult = exported.value;
    `, context);
    assert.equal(context.importResult, `${mode}:native value`);
    assert.equal(context.__babelHelperEditorMode, mode);
    assert.equal(adapterCreations, 1);
  }
});

test('native install, update and startup need no dynamic script registration', async () => {
  const worker = await workerFixture();
  worker.listeners.installed();
  assert.deepEqual(await worker.send('native'), { ok: true, mode: 'native' });
  assert.equal(worker.scripts.length, 0);
  worker.listeners.installed();
  worker.listeners.startup();
  await worker.send('native');
  assert.equal(worker.calls.filter(call => call.kind !== 'read').length, 0);
});

test('the public build discards stale layout registrations and refuses to activate unavailable layouts', async () => {
  const worker = await workerFixture({ classic: false, settings: { editorMode: 'tiling' },
    initialScripts: [{ id: 'babel-helper-editor-mode', js: ['dist/content/tiling-performance-entry.js'] }] });
  worker.listeners.installed();
  for (const mode of ['classic', 'tiling']) {
    assert.deepEqual(await worker.send(mode), { ok: false, error: 'Classic and Tiling are unavailable in this build.' });
  }
  assert.deepEqual(await worker.send('native'), { ok: true, mode: 'native' });
  assert.deepEqual(worker.scripts, []);
  assert.deepEqual(worker.calls.filter(call => call.kind !== 'read').map(call => call.kind), ['unregister']);
  assert.deepEqual(worker.failures, []);
});

test('Classic registers preparation and CSS only; native removes both without injecting into the page', async () => {
  const worker = await workerFixture();
  await worker.send('native');
  worker.setSettings({ editorMode: 'classic' });
  assert.deepEqual(await worker.send('classic'), { ok: true, mode: 'classic' });
  assert.deepEqual(worker.scripts[0].js, ['dist/content/classic-performance-entry.js']);
  assert.deepEqual(worker.scripts[0].css, ['dist/classic/editor.css']);
  assert.equal(worker.scripts[0].world, 'MAIN');
  assert.equal(worker.scripts[0].runAt, 'document_start');
  assert.equal(worker.scripts[0].persistAcrossSessions, true);
  assert.deepEqual(worker.scripts[0].matches, ['https://dashboard.babel.audio/*']);
  worker.setSettings({ editorMode: 'native' });
  await worker.send('native');
  assert.deepEqual(worker.scripts, []);
  assert.deepEqual(worker.calls.filter(call => call.kind !== 'read').map(call => call.kind), ['register', 'unregister']);
});

test('Classic and Tiling transition through one registration with shared stylesheets', async () => {
  const worker = await workerFixture({ settings: { editorMode: 'classic' } });
  await worker.send('classic');
  const registrationId = worker.scripts[0].id;
  for (const mode of ['tiling', 'classic', 'tiling']) {
    worker.setSettings({ editorMode: mode });
    assert.deepEqual(await worker.send(mode), { ok: true, mode });
    assert.equal(worker.scripts.length, 1);
    assert.equal(worker.scripts[0].id, registrationId);
    assert.deepEqual(worker.scripts[0].js, [`dist/content/${mode}-performance-entry.js`]);
    assert.deepEqual(worker.scripts[0].css, mode === 'classic'
      ? ['dist/classic/editor.css'] : ['dist/classic/editor.css', 'dist/tiling/editor.css']);
    assert.equal(worker.scripts[0].world, 'MAIN');
    assert.equal(worker.scripts[0].runAt, 'document_start');
  }
  worker.setSettings({ editorMode: 'native' });
  assert.deepEqual(await worker.send('native'), { ok: true, mode: 'native' });
  assert.deepEqual(worker.scripts, []);
  assert.deepEqual(worker.calls.filter(call => call.kind !== 'read').map(call => call.kind),
    ['register', 'update', 'update', 'update', 'unregister']);
});

test('contract C-MODE-1: the Tiling registration persists across restart without duplicate scripts or unnecessary updates', async () => {
  const mode = 'tiling';
  const first = await workerFixture({ settings: { editorMode: mode } });
  await first.send(mode);
  const restarted = await workerFixture({ settings: { editorMode: mode }, initialScripts: first.scripts });
  restarted.listeners.startup();
  assert.deepEqual(await restarted.send(mode), { ok: true, mode });
  assert.equal(restarted.calls.filter(call => call.kind !== 'read').length, 0);
  restarted.setSettings({ editorMode: mode, highlightedWordsEnabled: false });
  assert.deepEqual(restarted.scripts, first.scripts);
});

test('legacy saved Split modes upgrade their persisted registration to Tiling without changing ownership', async () => {
  const { EDITOR_MODE_REGISTRATION_ID } = await importTs('src/core/editor-mode.ts');
  for (const legacyMode of ['split', 'split-horizontal', 'split-vertical']) {
    const legacyScript = {
      id: EDITOR_MODE_REGISTRATION_ID,
      matches: ['https://dashboard.babel.audio/*'],
      js: [`dist/content/${legacyMode}-performance-entry.js`],
      css: ['dist/classic/editor.css', 'dist/split/editor.css'],
      runAt: 'document_start',
      world: 'MAIN',
      persistAcrossSessions: true,
      allFrames: false
    };
    const worker = await workerFixture({ settings: { editorMode: legacyMode }, initialScripts: [legacyScript] });
    worker.listeners.startup();
    assert.deepEqual(await worker.send('tiling'), { ok: true, mode: 'tiling' });
    assert.equal(worker.scripts.length, 1);
    assert.equal(worker.scripts[0].id, legacyScript.id);
    assert.deepEqual(worker.scripts[0].js, ['dist/content/tiling-performance-entry.js']);
    assert.deepEqual(worker.scripts[0].css, ['dist/classic/editor.css', 'dist/tiling/editor.css']);
    assert.deepEqual(worker.calls.filter(call => call.kind !== 'read').map(call => call.kind), ['update']);
  }
});

test('obsolete and unknown live requests cannot alter a registration, while unknown stored modes fall back to native', async () => {
  const worker = await workerFixture({ settings: { editorMode: 'tiling' } });
  await worker.send('tiling');
  const registered = structuredClone(worker.scripts);
  const calls = worker.calls.length;
  for (const mode of ['split', 'split-horizontal', 'split-vertical', 'unknown', null, undefined, 1, {}]) {
    assert.equal((await worker.send(mode)).ok, false);
    assert.deepEqual(worker.scripts, registered);
    assert.equal(worker.calls.length, calls);
  }
  const restarted = await workerFixture({ settings: { editorMode: 'unknown' }, initialScripts: registered });
  restarted.listeners.startup();
  assert.deepEqual(await restarted.send('native'), { ok: true, mode: 'native' });
  assert.deepEqual(restarted.scripts, []);
  assert.deepEqual(restarted.calls.filter(call => call.kind !== 'read').map(call => call.kind), ['unregister']);
});

test('Classic to Tiling acknowledgement waits for the update and reports failure without native fallback', async () => {
  const classic = await workerFixture({ settings: { editorMode: 'classic' } });
  await classic.send('classic');
  for (const mode of ['tiling']) {
    let release;
    let started;
    const gate = new Promise(resolve => { release = resolve; });
    const entered = new Promise(resolve => { started = resolve; });
    const split = await workerFixture({ settings: { editorMode: mode }, initialScripts: classic.scripts,
      beforeWrite: async () => { started(); await gate; } });
    let acknowledged = false;
    const request = split.send(mode).then(response => { acknowledged = true; return response; });
    await entered;
    assert.equal(acknowledged, false);
    assert.deepEqual(split.scripts, classic.scripts);
    release();
    assert.deepEqual(await request, { ok: true, mode });
    assert.deepEqual(split.calls.filter(call => call.kind !== 'read').map(call => call.kind), ['update']);
    const failed = await workerFixture({ settings: { editorMode: mode }, initialScripts: classic.scripts,
      beforeWrite: () => { throw new Error('Registration update denied'); } });
    const response = await failed.send(mode);
    assert.equal(response.ok, false);
    assert.match(response.error, /Registration update denied/);
    assert.deepEqual(failed.scripts, classic.scripts);
  }
});

test('contract C-MODE-1: persistent Classic registration survives a worker restart and unrelated settings writes', async () => {
  const first = await workerFixture({ settings: { editorMode: 'classic' } });
  await first.send('classic');
  const restarted = await workerFixture({ settings: { editorMode: 'classic' }, initialScripts: first.scripts });
  restarted.listeners.startup();
  await restarted.send('classic');
  assert.equal(restarted.calls.filter(call => call.kind !== 'read').length, 0);
  const reads = restarted.calls.length;
  restarted.setSettings({ editorMode: 'classic', features: { ghostCursor: false } });
  assert.equal(restarted.calls.length, reads);
  assert.deepEqual(restarted.scripts, first.scripts);
});

test('isolated staging uses rewritten manifest matches without production-host injection', async () => {
  const manifest = structuredClone(await manifestPromise);
  for (const script of manifest.content_scripts) script.matches = ['http://127.0.0.1/*'];
  const worker = await workerFixture({ manifest, settings: { editorMode: 'classic' } });
  await worker.send('classic');
  assert.deepEqual(worker.scripts[0].matches, ['http://127.0.0.1/*']);
});

test('mode acknowledgement waits for scripting registration, not just storage', async () => {
  let release;
  let started;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  const worker = await workerFixture({ settings: { editorMode: 'classic' }, beforeWrite: async () => { started(); await gate; } });
  let acknowledged = false;
  const request = worker.send('classic').then(response => { acknowledged = true; return response; });
  await entered;
  assert.equal(acknowledged, false);
  assert.equal(worker.scripts.length, 0);
  release();
  assert.deepEqual(await request, { ok: true, mode: 'classic' });
});

test('contract C-MODE-1: registration failure is explicit and never substitutes native or retries', async () => {
  const worker = await workerFixture({ settings: { editorMode: 'classic' }, beforeWrite: () => { throw new Error('Host permission denied'); } });
  const response = await worker.send('classic');
  assert.equal(response.ok, false);
  assert.match(response.error, /Host permission denied/);
  assert.equal(worker.scripts.length, 0);
  assert.equal(worker.calls.filter(call => call.kind !== 'read').length, 1);
});

test('stale mode requests fail without overwriting a newer preference', async () => {
  const worker = await workerFixture({ settings: { editorMode: 'classic' } });
  const response = await worker.send('native');
  assert.equal(response.ok, false);
  assert.match(response.error, /changed in another window/);
  assert.equal(worker.calls.length, 0);
  assert.deepEqual(await worker.send('classic'), { ok: true, mode: 'classic' });
});

test('a preference changed during registration cannot receive a stale success acknowledgement', async () => {
  let release;
  let started;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  const worker = await workerFixture({ settings: { editorMode: 'classic' }, beforeWrite: async () => { started(); await gate; } });
  const request = worker.send('classic');
  await entered;
  worker.setSettings({ editorMode: 'native' });
  release();
  const response = await request;
  assert.equal(response.ok, false);
  assert.match(response.error, /changed while registration/);
  assert.deepEqual(await worker.send('native'), { ok: true, mode: 'native' });
  assert.deepEqual(worker.scripts, []);
});

test('native selection awaits removal of Classic preparation and surfaces removal failures', async () => {
  const classic = await workerFixture({ settings: { editorMode: 'classic' } });
  await classic.send('classic');
  let release;
  let started;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  const native = await workerFixture({ settings: { editorMode: 'native' }, initialScripts: classic.scripts,
    beforeWrite: async () => { started(); await gate; } });
  let acknowledged = false;
  const request = native.send('native').then(response => { acknowledged = true; return response; });
  await entered;
  assert.equal(acknowledged, false);
  assert.equal(native.scripts.length, 1);
  release();
  assert.deepEqual(await request, { ok: true, mode: 'native' });
  assert.deepEqual(native.scripts, []);
  const failed = await workerFixture({ settings: { editorMode: 'native' }, initialScripts: classic.scripts,
    beforeWrite: () => { throw new Error('Registration removal denied'); } });
  const response = await failed.send('native');
  assert.equal(response.ok, false);
  assert.match(response.error, /Registration removal denied/);
  assert.deepEqual(failed.scripts, classic.scripts);
});

test('each registered mode selects once at module execution and cannot hot-switch the document', async () => {
  const { registerEditorAdapter, selectEditorAdapterFactory } = await importTs('src/content/editor-mode-adapter.ts');
  const { getActiveEditorMode, publishActiveEditorMode } = await importTs('src/core/editor-mode.ts');
  for (const mode of ['native', 'classic', 'tiling']) {
    const nativeFactory = () => {};
    const factory = () => {};
    const currentDocument = {};
    registerEditorAdapter(mode, factory, currentDocument);
    registerEditorAdapter(mode, factory, currentDocument);
    assert.equal(getActiveEditorMode(currentDocument), null, 'preparation does not prematurely start an editor');
    const registration = Object.getOwnPropertyDescriptor(currentDocument, Symbol.for('babel-helper/editor-adapter'));
    assert.equal(registration.writable, false);
    assert.equal(registration.configurable, false);
    assert.equal(Object.isFrozen(registration.value), true);
    const selected = selectEditorAdapterFactory(nativeFactory, currentDocument);
    assert.equal(selected, factory);
    assert.equal(getActiveEditorMode(currentDocument), mode);
    assert.equal(selectEditorAdapterFactory(nativeFactory, currentDocument), factory);
    const activeMode = Object.getOwnPropertyDescriptor(currentDocument, '__babelHelperEditorMode');
    assert.equal(activeMode.writable, false);
    assert.equal(activeMode.configurable, false);
    for (const otherMode of ['native', 'classic', 'tiling'].filter(value => value !== mode)) {
      assert.throws(() => registerEditorAdapter(otherMode, factory, currentDocument), /already owns/);
      assert.throws(() => publishActiveEditorMode(otherMode, currentDocument), /already selected/);
    }
    assert.throws(() => registerEditorAdapter(mode, nativeFactory, currentDocument), /already owns/);
    const nextDocument = {};
    assert.equal(selectEditorAdapterFactory(nativeFactory, nextDocument), nativeFactory);
    assert.equal(getActiveEditorMode(nextDocument), 'native');
    assert.throws(() => registerEditorAdapter(mode, factory, nextDocument), /already started/);
  }
});

test('legacy Split modes are normalized to Tiling only at the boundary, never accepted as live document modes', async () => {
  const { registerEditorAdapter } = await importTs('src/content/editor-mode-adapter.ts');
  const { getActiveEditorMode, publishActiveEditorMode, normalizeEditorMode, isEditorMode } =
    await importTs('src/core/editor-mode.ts');
  for (const legacy of ['split', 'split-horizontal', 'split-vertical']) assert.equal(normalizeEditorMode(legacy), 'tiling');
  for (const mode of ['native', 'classic', 'tiling']) {
    assert.equal(isEditorMode(mode), true);
    assert.equal(normalizeEditorMode(mode), mode);
  }
  for (const mode of ['split', 'split-horizontal', 'split-vertical', 'unknown', null, undefined, 1, {}]) {
    assert.equal(isEditorMode(mode), false);
    const target = {};
    assert.throws(() => registerEditorAdapter(mode, () => {}, target));
    assert.throws(() => publishActiveEditorMode(mode, target));
    assert.equal(getActiveEditorMode(target), null);
    assert.equal(Object.hasOwn(target, Symbol.for('babel-helper/editor-adapter')), false);
    assert.equal(Object.hasOwn(target, '__babelHelperEditorMode'), false);
  }
});

test('settings normalization, JSON roundtrip and unrelated saves retain every editor mode preference', async (t) => {
  const { normalizeExtensionSettings, saveExtensionSettings, loadExtensionSettings } = await importTs('src/core/settings.ts');
  let record;
  const previousChrome = globalThis.chrome;
  t.after(() => { if (previousChrome === undefined) delete globalThis.chrome; else globalThis.chrome = previousChrome; });
  globalThis.chrome = { storage: { local: {
    set(items, callback) { record = structuredClone(items); callback(); },
    get(_key, callback) { callback(record); }
  } } };
  assert.equal(normalizeExtensionSettings({}).editorMode, 'native');
  assert.equal(normalizeExtensionSettings({ editorMode: 'unknown' }).editorMode, 'native');
  for (const mode of ['native', 'classic', 'tiling']) {
    const imported = normalizeExtensionSettings(JSON.parse(JSON.stringify({ editorMode: mode, features: {} })));
    await saveExtensionSettings(imported);
    const loaded = await loadExtensionSettings();
    assert.equal(loaded.loaded, true);
    assert.equal(loaded.settings.editorMode, mode);
    await saveExtensionSettings({ ...loaded.settings, highlightedWordsEnabled: false });
    assert.equal(record.settings.editorMode, mode);
    assert.equal(record.settings.highlightedWordsEnabled, false);
  }
  for (const legacy of ['split', 'split-horizontal', 'split-vertical']) {
    record = { settings: { editorMode: legacy, highlightedWordsEnabled: false } };
    const legacySaved = await loadExtensionSettings();
    assert.equal(legacySaved.loaded, true);
    assert.equal(legacySaved.settings.editorMode, 'tiling');
    assert.equal(legacySaved.settings.highlightedWordsEnabled, false);
    const legacyImported = normalizeExtensionSettings(JSON.parse(JSON.stringify(record.settings)));
    assert.equal(legacyImported.editorMode, 'tiling');
    await saveExtensionSettings(legacyImported);
    assert.equal(record.settings.editorMode, 'tiling');
    assert.equal((await loadExtensionSettings()).settings.editorMode, 'tiling');
  }
});

test('options acknowledgement rejects messaging, background and stale-mode failures', async (t) => {
  const { confirmEditorModeRegistration } = await importTs('src/core/editor-mode.ts');
  const previousChrome = globalThis.chrome;
  t.after(() => { if (previousChrome === undefined) delete globalThis.chrome; else globalThis.chrome = previousChrome; });
  delete globalThis.chrome;
  await assert.rejects(confirmEditorModeRegistration('classic'), /messaging is unavailable/);
  const runtime = { sendMessage(_message, respond) { respond({ ok: false, error: 'Registration rejected' }); } };
  globalThis.chrome = { runtime };
  await assert.rejects(confirmEditorModeRegistration('classic'), /Registration rejected/);
  runtime.sendMessage = (_message, respond) => respond({ ok: true, mode: 'native' });
  await assert.rejects(confirmEditorModeRegistration('classic'), /changed in another window/);
  runtime.sendMessage = (_message, respond) => { runtime.lastError = { message: 'Worker disconnected' }; respond(); delete runtime.lastError; };
  await assert.rejects(confirmEditorModeRegistration('classic'), /Worker disconnected/);
  runtime.sendMessage = (_message, respond) => respond({ ok: true, mode: 'classic' });
  await confirmEditorModeRegistration('classic');
});

test('startup-check update messages report Chrome\'s store check and apply a pending update by reloading', async () => {
  const worker = await workerFixture({ settings: { editorMode: 'native' } });
  const { version } = await manifestPromise;
  let check = { status: 'update_available', version: '9.9.9' };
  let reloads = 0;
  worker.api.runtime.requestUpdateCheck = async () => {
    if (check instanceof Error) throw check;
    return check;
  };
  worker.api.runtime.reload = () => { reloads++; };
  const send = (type, sender = { id: worker.api.runtime.id }) => new Promise(resolve => {
    let responded = false;
    const pending = worker.listeners.message({ type }, sender, response => { responded = true; resolve(structuredClone(response)); });
    if (pending !== true && !responded) resolve('no-response');
  });
  assert.deepEqual(await send('babel-helper:update-check'),
    { ok: true, status: 'update_available', installedVersion: version, availableVersion: '9.9.9' });
  for (const status of ['no_update', 'throttled']) {
    check = { status };
    assert.deepEqual(await send('babel-helper:update-check'), { ok: true, status, installedVersion: version });
  }
  check = new Error('Update checks are unavailable for unpacked extensions');
  const failed = await send('babel-helper:update-check');
  assert.equal(failed.ok, false);
  assert.match(failed.error, /Update checks are unavailable for unpacked extensions/);
  assert.equal(await send('babel-helper:apply-update', { id: 'another-extension' }), 'no-response');
  assert.equal(reloads, 0, 'Other senders cannot reload Helper');
  assert.deepEqual(await send('babel-helper:apply-update'), { ok: true });
  assert.equal(reloads, 1);
  assert.deepEqual(await worker.send('native'), { ok: true, mode: 'native' }, 'Editor-mode messages still reach their handler');
});

test('the Community Center opens Helper\'s options page through the background, for Helper only', async () => {
  const worker = await workerFixture({ settings: { editorMode: 'native' } });
  let opened = 0;
  worker.api.runtime.openOptionsPage = async () => { opened += 1; };
  const send = (sender = { id: worker.api.runtime.id }) => new Promise(resolve => {
    let responded = false;
    const pending = worker.listeners.message({ type: 'babel-helper:open-options' }, sender,
      response => { responded = true; resolve(structuredClone(response)); });
    if (pending !== true && !responded) resolve('no-response');
  });
  assert.equal(await send({ id: 'another-extension' }), 'no-response');
  assert.equal(opened, 0);
  assert.deepEqual(await send(), { ok: true });
  assert.equal(opened, 1);
  worker.api.runtime.openOptionsPage = async () => { throw new Error('Could not create an options page.'); };
  const failed = await send();
  assert.equal(failed.ok, false);
  assert.match(failed.error, /Could not create an options page\./);
});

test('the Community Center learns from the background whether a Babel task is open in any tab', async () => {
  const worker = await workerFixture({ settings: { editorMode: 'native' } });
  const queries = [];
  let tabs = [{ url: 'https://dashboard.babel.audio/projects' }, {}];
  worker.api.tabs = { query: async filter => { queries.push(structuredClone(filter)); return tabs; } };
  const send = () => new Promise(resolve => {
    assert.equal(worker.listeners.message({ type: 'babel-helper:task-tab-open' }, { id: worker.api.runtime.id },
      response => resolve(structuredClone(response))), true);
  });
  assert.deepEqual(await send(), { ok: true, open: false });
  assert.deepEqual(queries, [{ url: 'https://dashboard.babel.audio/*' }]);
  tabs = [{ url: 'https://dashboard.babel.audio/transcription/abc?reviewActionId=r1' }];
  assert.deepEqual(await send(), { ok: true, open: true });
  worker.api.tabs = { query: async () => { throw new Error('No tabs access.'); } };
  const failed = await send();
  assert.equal(failed.ok, false);
  assert.match(failed.error, /No tabs access\./);
});
