import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importBundle } from './fixtures/bundle.mjs';
import { FakeDocument } from './fixtures/community-dom.mjs';

const bundle = entryPoint => importBundle({
  entryPoints: [entryPoint], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'silent'
});
const { openCommunityHub, COMMUNITY_HUB_ATTRIBUTE } = await bundle('src/ui/community-hub-dialog.ts');
const { parseCommunityFeed } = await bundle('src/community/feed.ts');
const { createQuestProgressStore } = await bundle('src/community/skills.ts');

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const feed = parseCommunityFeed(JSON.parse(readFileSync(new URL('../src/community/feed.json', import.meta.url), 'utf8')));

function memoryChrome() {
  const data = {};
  return {
    storage: { local: {
      get: (key, callback) => callback({ [key]: data[key] }),
      set: (items, callback) => { Object.assign(data, items); callback(); }
    } },
    runtime: {}
  };
}

const helperSchema = { ok: true, schema: { extension: 'helper', version: '1', groups: [{ id: 'features', title: 'Функции',
  fields: [{ key: 'features.textMove', type: 'boolean', label: 'Перенос текста', value: true }] }] } };
const goldSchema = { ok: true, schema: { extension: 'gold', version: '0.4.2', groups: [{ id: 'drafting', title: 'Черновики',
  fields: [{ key: 'executionLocation', type: 'select', label: 'Где', value: 'local', options: [{ value: 'local', label: 'Этот компьютер' }] }] }] } };

/** Opens the real pop-up over a fake Projects page with Gold reporting `models`. */
async function openHub(models) {
  const doc = new FakeDocument();
  doc.defaultView = { addEventListener() {}, removeEventListener() {} };
  const opened = [];
  const hub = openCommunityHub(doc, {
    helperVersion: '1.0.316',
    loadFeed: async () => ({ feed, source: 'online' }),
    readLineup: () => ({ helper: { version: '1.0.316', extensionId: 'a'.repeat(32) }, gold: { version: '0.4.2', extensionId: 'b'.repeat(32) },
      'review-helper': null, 'review-grader': null }),
    goldChannel: () => ({
      ping: async () => true,
      status: async () => ({ ok: true, status: { gold: { version: '0.4.2', provider: 'local', volunteer: { enabled: false, status: 'disabled' },
        models: { tested: false, release: 'local-lfm3-llm-text-2026-10-31-r1', downloadBytes: 2_800_000_000, ...models } }, servers: [] } }),
      settings: { load: async () => goldSchema, update: async () => goldSchema, openOptions: async () => { opened.push('gold'); return { ok: true }; } }
    }),
    reviewHelperChannel: () => { throw new Error('not installed'); },
    helperSettings: { load: async () => helperSchema, update: async () => helperSchema, openOptions: async () => ({ ok: true }) },
    helperShortcuts: async () => ({}),
    loadHealth: async () => null,
    skills: { store: createQuestProgressStore(memoryChrome()), isTaskTabOpen: async () => false }
  }, null);
  await flush();
  const shadow = doc.querySelector(`[${COMMUNITY_HUB_ATTRIBUTE}]`).shadowRoot;
  const tab = label => shadow.querySelectorAll('[role="tab"]').find(node => node.textContent === label);
  const panel = id => shadow.querySelector(`[id="community-panel-${id}"]`);
  const buttonIn = (node, text) => node.querySelectorAll('button').find(item => item.textContent === text);
  return { doc, hub, shadow, tab, panel, buttonIn, opened };
}

test('the pop-up lists «Руководства» and Health links models that are not set up to the Gold guide', async () => {
  const h = await openHub({ status: 'outdated', installedRelease: 'local-e2e-tag-v4g-2026-10-27-r1' });
  assert.deepEqual(h.shadow.querySelectorAll('[role="tab"]').filter(node => !node.hidden).map(node => node.textContent),
    ['Главная', 'Расширения', 'Состояние', 'Настройки', 'Руководства', 'Навыки', 'Блог', 'Вики и правила']);

  h.tab('Состояние').click();
  const health = h.panel('health');
  assert.match(health.textContent, /Модели распознавания речи: устарели/);
  h.buttonIn(health, 'Как настроить модели').click();
  assert.equal(h.tab('Руководства').getAttribute('aria-selected'), 'true');
  assert.equal(h.panel('guides').hidden, false);
  const goldGuide = h.panel('guides').querySelector('[data-guide-id="gold-models"]');
  assert.equal(goldGuide.open, true);
  assert.equal(h.doc.activeElement, goldGuide.querySelector('summary'));
  assert.equal(goldGuide.querySelector('[data-gold-now]').getAttribute('data-model-status'), 'outdated');

  h.buttonIn(goldGuide, 'Открыть настройки Gold').click();
  await flush();
  assert.deepEqual(h.opened, ['gold']);

  const practice = h.panel('guides').querySelector('[data-quest="esc-pause"]');
  practice.click();
  await flush();
  assert.equal(h.tab('Навыки').getAttribute('aria-selected'), 'true');
  assert.equal(h.doc.activeElement.closest('[data-skill-id]').getAttribute('data-skill-id'), 'esc-pause');

  h.buttonIn(h.panel('skills'), 'Руководство: как работать с Helper').click();
  const helperGuide = h.panel('guides').querySelector('[data-guide-id="helper-basics"]');
  assert.equal(helperGuide.open, true);
  assert.equal(h.doc.activeElement, helperGuide.querySelector('summary'));
  h.hub.close();
  await h.hub.closed;
});

test('Settings points to the Gold guide; set-up models get a quieter link in Health', async () => {
  const h = await openHub({ status: 'ready', tested: true });
  h.tab('Настройки').click();
  await flush();
  h.buttonIn(h.panel('settings'), 'Руководство по моделям Gold').click();
  assert.equal(h.tab('Руководства').getAttribute('aria-selected'), 'true');

  h.tab('Состояние').click();
  const link = h.buttonIn(h.panel('health'), 'Руководство по моделям');
  assert.ok(link);
  assert.equal(link.getAttribute('data-variant'), null);
  assert.equal(h.buttonIn(h.panel('health'), 'Как настроить модели'), undefined);
  h.hub.close();
  await h.hub.closed;
});
