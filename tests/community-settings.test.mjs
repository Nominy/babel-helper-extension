import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';
import { FakeDocument } from './fixtures/community-dom.mjs';

const bundle = (entryPoint, classic = true) => importBundle({
  entryPoints: [entryPoint], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'silent',
  define: { __BABEL_HELPER_CLASSIC_AVAILABLE__: JSON.stringify(classic) }
});
const { buildHelperSettingsSchema, applyHelperSettingsUpdate, createHelperSettingsPort } = await bundle('src/community/helper-settings.ts');
const { DEFAULT_EXTENSION_SETTINGS, FEATURE_KEYS, normalizeExtensionSettings } = await bundle('src/core/settings.ts');
const { parseSettingsSchema } = await bundle('src/community/settings-schema.ts');
const { createGoldChannel, createReviewHelperChannel, parseGoldCommunityStatus, readLineupPresence } = await bundle('src/community/channels.ts');
const { createSettingsPanel, SETTING_KEY_ATTRIBUTE } = await bundle('src/community/settings-view.ts');

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const fieldOf = (schema, key) => schema.groups.flatMap(group => group.fields).find(field => field.key === key);

function helperStore(initial = DEFAULT_EXTENSION_SETTINGS) {
  const store = { stored: normalizeExtensionSettings(initial), saves: [], confirmed: [], loadError: null };
  return {
    store,
    port: createHelperSettingsPort('1.0.316', {
      load: async () => store.loadError ? { loaded: false, settings: normalizeExtensionSettings({}), error: store.loadError }
        : { loaded: true, settings: structuredClone(store.stored) },
      save: async settings => { store.saves.push(settings); store.stored = normalizeExtensionSettings(settings); return store.stored; },
      confirmEditorMode: async mode => { store.confirmed.push(mode); }
    })
  };
}

test('Helper\'s schema lists every registered feature and its user-facing settings, no secrets', () => {
  const settings = normalizeExtensionSettings({ features: { minimap: false }, startupCheck: { enabled: false } });
  const schema = buildHelperSettingsSchema(settings, '1.0.316');
  assert.equal(schema.extension, 'helper');
  const features = schema.groups.find(group => group.id === 'features').fields;
  const toggles = features.filter(field => field.type === 'boolean').map(field => field.key);
  assert.deepEqual(toggles, FEATURE_KEYS.map(key => `features.${key}`));
  const rowActions = features.findIndex(field => field.key === 'features.rowActions');
  assert.equal(features[rowActions + 1].key, 'playbackRewindMs', 'the rewind step sits under Segment shortcuts');
  assert.ok(FEATURE_KEYS.includes('communityCenter'));
  assert.equal(fieldOf(schema, 'features.minimap').value, false);
  assert.equal(fieldOf(schema, 'features.communityCenter').value, true, 'the card is on by default');
  assert.equal(fieldOf(schema, 'startupCheck.waitForTimestamps').disabled, true);
  assert.equal(fieldOf(schema, 'editorMode').type, 'select');
  assert.ok(parseSettingsSchema(schema, 'helper'), 'Helper renders its own settings in the shared shape');
  assert.equal(parseSettingsSchema(schema, 'helper').groups.flatMap(group => group.fields).length,
    schema.groups.flatMap(group => group.fields).length);
});

test('Helper updates go through the normalizer; unknown keys, wrong types and locked fields are refused', () => {
  const settings = normalizeExtensionSettings({});
  const updated = applyHelperSettingsUpdate(settings, 'features.communityCenter', false);
  assert.equal(updated.ok, true);
  assert.equal(updated.settings.features.communityCenter, false);
  assert.deepEqual({ ...updated.settings, features: settings.features }, settings, 'nothing else changes');
  assert.equal(applyHelperSettingsUpdate(settings, 'features.communityCenter', 'no').ok, false);
  assert.equal(applyHelperSettingsUpdate(settings, 'features.notAFeature', true).ok, false);
  assert.equal(applyHelperSettingsUpdate(settings, 'websiteAppearance.customCss', 'body{}').ok, false);
  assert.equal(applyHelperSettingsUpdate(settings, 'editorMode', 'split').ok, false);
  const off = normalizeExtensionSettings({ startupCheck: { enabled: false } });
  assert.equal(applyHelperSettingsUpdate(off, 'startupCheck.waitForTimestamps', false).ok, false);
  const rewind = applyHelperSettingsUpdate(settings, 'playbackRewindMs', 1250);
  assert.equal(rewind.ok, true);
  assert.equal(rewind.settings.playbackRewindMs, 1250);
  assert.equal(applyHelperSettingsUpdate(settings, 'playbackRewindMs', 99).ok, false, 'below the minimum');
  assert.equal(applyHelperSettingsUpdate(settings, 'playbackRewindMs', 1250.5).ok, false, 'whole milliseconds only');
  assert.equal(applyHelperSettingsUpdate(settings, 'playbackRewindMs', '1250').ok, false);
});

test('public settings explain why the saved layout is unavailable without offering it or faulty-task settings', async () => {
  const { buildHelperSettingsSchema, applyHelperSettingsUpdate } = await bundle('src/community/helper-settings.ts', false);
  const settings = normalizeExtensionSettings({ editorMode: 'classic' });
  const schema = buildHelperSettingsSchema(settings, '1.0.316');
  const layout = fieldOf(parseSettingsSchema(schema, 'helper'), 'editorMode');
  assert.equal(layout.type, 'status');
  assert.match(layout.value, /^Babel/);
  assert.match(layout.help, /недоступны/);
  assert.equal(fieldOf(schema, 'features.faultReport'), undefined);
  assert.equal(applyHelperSettingsUpdate(settings, 'editorMode', 'tiling').ok, false);
  const other = applyHelperSettingsUpdate(settings, 'features.minimap', false);
  assert.equal(other.settings.editorMode, 'classic', 'an unrelated change must preserve the saved Store layout');
});

test('Helper\'s port rereads the stored record before each save and returns the fresh schema', async () => {
  const { store, port } = helperStore();
  const loaded = await port.load();
  assert.equal(fieldOf(loaded.schema, 'features.minimap').value, true);
  // Options page changes something meanwhile; the hub must not write its stale copy back.
  store.stored = normalizeExtensionSettings({ ...store.stored, highlightedWords: ['from-options'] });
  const result = await port.update('features.minimap', false);
  assert.equal(result.ok, true);
  assert.equal(fieldOf(result.schema, 'features.minimap').value, false);
  assert.deepEqual(store.saves.at(-1).highlightedWords, ['from-options']);
  assert.deepEqual(store.confirmed, []);
  const layout = await port.update('editorMode', 'classic');
  assert.equal(fieldOf(layout.schema, 'editorMode').value, 'classic');
  assert.deepEqual(store.confirmed, ['classic'], 'the editor layout is confirmed with the background like Options does');
  assert.deepEqual(await port.update('features.minimap', 1), { ok: false, error: 'Это значение недопустимо для этой настройки.' });
  store.loadError = 'Could not load settings.';
  assert.deepEqual(await port.update('features.minimap', true), { ok: false, error: 'Could not load settings.' });
  assert.equal(store.saves.length, 2);
});

test('schemas from other extensions are checked field by field; secrets stay status lines', () => {
  const schema = parseSettingsSchema({ extension: 'gold', version: '0.4.1', extra: true, groups: [
    { id: 'draft', title: 'Drafting', fields: [
      { key: 'prepareDraftText', label: 'Prepare draft text', type: 'boolean', value: true },
      { key: 'apiKey', label: 'API key', type: 'status', value: 'Saved' },
      { key: 'speed', label: 'Speed', type: 'number', value: 1, min: 0.5, max: 2, step: 0.1, unit: 'x' },
      { key: 'model', label: 'Model', type: 'select', value: 'missing', options: [{ value: 'a', label: 'A' }] },
      { key: 'note', label: 'Note', type: 'text', value: 'x', maxLength: 0 },
      { key: 'html', label: 'HTML', type: 'html', value: '<b>' }
    ] },
    { id: 'empty', title: 'Nothing valid', fields: [{ key: 'x', type: 'boolean', value: 'yes', label: 'X' }] }
  ] }, 'gold');
  assert.deepEqual(schema.groups.map(group => group.id), ['draft']);
  assert.deepEqual(schema.groups[0].fields.map(field => field.key), ['prepareDraftText', 'apiKey', 'speed']);
  assert.equal(parseSettingsSchema({ extension: 'review-helper', version: '1', groups: [] }, 'gold'), null);
});

test('Gold\'s channel sends one-shot community operations and reads the answers', async () => {
  const sent = [];
  const answers = {
    settingsSchema: { ok: true, schema: { extension: 'gold', version: '0.4.1', groups: [
      { id: 'g', title: 'General', fields: [{ key: 'prepareDraftText', label: 'Prepare draft text', type: 'boolean', value: true }] }] } },
    settingsUpdate: { ok: false, reason: 'gold-drafting-broker-empty-error-response', error: 'Turn on local mode first.',
      message: 'Gold Drafting couldn\'t finish this request.' },
    openOptions: { ok: true },
    communityStatus: { ok: true,
      gold: { version: '0.4.1', provider: 'local', volunteer: { enabled: true, status: 'connected' },
        models: { status: 'outdated', tested: false, release: 'r2', downloadBytes: 2800000000, installedRelease: 'r1' } },
      servers: [
        { id: 'swarm', label: 'Volunteer network', ok: true, checkedAt: '2026-11-02T10:00:00Z', detail: 'Online.',
          stats: { workers: 4, jobs: 1, queued: 0 } },
        { id: 'remote-gpu', label: 'Remote GPU', ok: false, checkedAt: '2026-11-02T10:00:00Z', detail: 'Down.', stats: { workers: -1 } }
      ] }
  };
  const gold = createGoldChannel(async payload => { sent.push(payload); return answers[payload.operation]; });
  const loaded = await gold.settings.load();
  assert.equal(fieldOf(loaded.schema, 'prepareDraftText').value, true);
  assert.deepEqual(await gold.settings.update('prepareDraftText', false), { ok: false, error: 'Turn on local mode first.' });
  assert.deepEqual(await gold.settings.openOptions(), { ok: true });
  const status = await gold.status();
  assert.equal(status.ok, true);
  assert.deepEqual(status.status.servers.map(server => server.id), ['swarm'], 'a server with broken counts is dropped');
  assert.deepEqual(sent, [{ operation: 'settingsSchema' }, { operation: 'settingsUpdate', key: 'prepareDraftText', value: false },
    { operation: 'openOptions' }, { operation: 'communityStatus' }]);
  assert.deepEqual(status.status.gold.models, { status: 'outdated', tested: false, release: 'r2', downloadBytes: 2800000000, installedRelease: 'r1' });
  assert.deepEqual(parseGoldCommunityStatus({ ok: false, message: 'Gold isn\'t ready.' }), { ok: false, error: 'Gold isn\'t ready.' });
  const withModels = models => parseGoldCommunityStatus({ ...answers.communityStatus, gold: { ...answers.communityStatus.gold, models } });
  assert.equal(withModels({ status: 'ready', tested: true, release: 'r2', downloadBytes: 1 }).ok, true);
  for (const broken of [{ status: 'ready', tested: true, downloadBytes: 1 }, { status: 'ready', tested: true, release: 'r2', downloadBytes: -1 },
    { status: 'stale', tested: true, release: 'r2', downloadBytes: 1 }, { status: 'outdated', tested: false, release: 'r2', downloadBytes: 1, installedRelease: 7 }]) {
    assert.equal(withModels(broken).ok, false, JSON.stringify(broken));
  }
});

test('Review Helper\'s channel uses the hub envelope and reports an extension that does not answer', async () => {
  const messages = [];
  let reply = { ok: true, schema: { extension: 'review-helper', version: '2.0.0', groups: [
    { id: 'g', title: 'Review', fields: [{ key: 'autoOpen', label: 'Open Magic Review', type: 'boolean', value: false }] }] } };
  const runtime = {
    lastError: undefined,
    sendMessage(id, message, callback) { messages.push([id, message]); queueMicrotask(() => callback(reply)); }
  };
  const channel = createReviewHelperChannel('abcdefghijklmnopabcdefghijklmnop', runtime);
  const updated = await channel.settings.update('autoOpen', true);
  assert.equal(updated.ok, true);
  assert.deepEqual(messages[0], ['abcdefghijklmnopabcdefghijklmnop',
    { type: 'babel-review-helper:hub', version: 1, operation: 'settingsUpdate', key: 'autoOpen', value: true }]);
  reply = { ok: true, version: '2.0.0' };
  assert.equal(await channel.ping(), '2.0.0');
  runtime.sendMessage = (_id, _message, callback) => {
    runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
    callback(undefined);
  };
  assert.equal(await channel.ping(), null);
  assert.deepEqual(await channel.settings.load(), { ok: false, error: 'Не удалось связаться с Review Helper. Обновите страницу.' });
});

test('the lineup comes from the attributes each extension publishes on <html>', () => {
  const doc = new FakeDocument();
  const root = doc.documentElement;
  root.setAttribute('data-babel-gold-drafting-version', '0.4.1');
  root.setAttribute('data-babel-gold-drafting-extension-id', 'difidgnhacblcogknnfbeedghjpccohh');
  root.setAttribute('data-babel-review-grader-version', '1.2.0');
  root.setAttribute('data-babel-review-grader-extension-id', 'not-an-id');
  const helper = { version: '1.0.316', extensionId: 'dldjgploldmldipplklepcpjdjhehald' };
  assert.deepEqual(readLineupPresence(doc, helper), {
    helper, gold: { version: '0.4.1', extensionId: 'difidgnhacblcogknnfbeedghjpccohh' }, 'review-helper': null, 'review-grader': null
  });
});

test('the settings panel renders a schema and round-trips each change through its owner', async () => {
  const doc = new FakeDocument();
  let schema = { extension: 'gold', version: '0.4.1', groups: [{ id: 'g', title: 'General', fields: [
    { key: 'prepareDraftText', label: 'Prepare draft text', type: 'boolean', value: true },
    { key: 'provider', label: 'Provider', type: 'select', value: 'local', options: [{ value: 'local', label: 'This PC' }, { value: 'remote', label: 'Server' }] },
    { key: 'apiKey', label: 'API key', type: 'status', value: 'Saved' }
  ] }] };
  const updates = [];
  let refuse = null;
  let opened = 0;
  const channel = {
    load: async () => ({ ok: true, schema }),
    async update(key, value) {
      updates.push([key, value]);
      if (refuse) return { ok: false, error: refuse };
      schema = structuredClone(schema);
      schema.groups[0].fields.find(field => field.key === key).value = value;
      return { ok: true, schema };
    },
    openOptions: async () => { opened += 1; return { ok: true }; }
  };
  const panel = createSettingsPanel(doc, { title: 'Gold Drafting', channel, unavailable: 'Gold Drafting isn’t installed.' });
  doc.body.append(panel.element);
  await panel.load();
  const control = key => panel.element.querySelectorAll(`[${SETTING_KEY_ATTRIBUTE}]`).find(node => node.getAttribute(SETTING_KEY_ATTRIBUTE) === key);
  const status = () => panel.element.querySelector('[role="status"]');

  assert.equal(control('prepareDraftText').checked, true);
  assert.equal(control('provider').value, 'local');
  assert.equal(control('apiKey').tagName, 'DIV', 'a status line is not an input');
  assert.match(control('apiKey').textContent, /API key.*Saved/);

  control('prepareDraftText').checked = false;
  control('prepareDraftText').dispatchEvent(new Event('change'));
  assert.equal(status().textContent, 'Сохранение…');
  await flush();
  assert.deepEqual(updates, [['prepareDraftText', false]]);
  assert.equal(control('prepareDraftText').checked, false, 'the owner\'s answer is what is shown');
  assert.equal(status().textContent, 'Сохранено.');
  assert.equal(doc.activeElement, control('prepareDraftText'), 'focus stays on the changed control');

  refuse = 'Download the models first.';
  control('provider').value = 'remote';
  control('provider').dispatchEvent(new Event('change'));
  await flush();
  assert.deepEqual(updates.at(-1), ['provider', 'remote']);
  assert.equal(control('provider').value, 'local', 'a refused change shows the saved value again');
  assert.equal(status().textContent, 'Download the models first.');
  assert.equal(status().getAttribute('data-tone'), 'danger');

  panel.element.querySelectorAll('button').find(node => node.textContent === 'Открыть полные настройки').click();
  await flush();
  assert.equal(opened, 1);

  const missing = createSettingsPanel(doc, { title: 'Review Helper', channel: null, unavailable: 'Review Helper: не установлено.' });
  await missing.load();
  assert.match(missing.element.textContent, /Review Helper: не установлено\./);
  assert.equal(missing.element.querySelectorAll('button').length, 0);
});
