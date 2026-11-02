import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './fixtures/bundle.mjs';
import { FakeDocument } from './fixtures/community-dom.mjs';

const bundle = entryPoint => importBundle({
  entryPoints: [entryPoint], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'silent'
});
const { createGuidesPanel, GUIDE_ID_ATTRIBUTE } = await bundle('src/community/guides-view.ts');
const { QUESTS } = await bundle('src/community/skills.ts');

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const RELEASE = 'local-lfm3-llm-text-2026-10-31-r1';

function goldStatus(models, provider = 'local') {
  return { ok: true, status: {
    gold: { version: '0.4.2', provider, volunteer: { enabled: false, status: 'disabled' },
      models: { tested: false, release: RELEASE, downloadBytes: 2_800_000_000, ...models } },
    servers: []
  } };
}

function harness({ shortcuts = {} } = {}) {
  const doc = new FakeDocument();
  const calls = { skills: [], extensions: 0, helperOptions: 0, goldOptions: 0 };
  const panel = createGuidesPanel(doc, {
    loadShortcuts: async () => shortcuts,
    showSkill: id => calls.skills.push(id),
    showExtensions: () => { calls.extensions += 1; },
    openHelperOptions: async () => { calls.helperOptions += 1; return { ok: true }; }
  });
  doc.body.append(panel.element);
  const guide = id => panel.element.querySelectorAll(`[${GUIDE_ID_ATTRIBUTE}]`).find(node => node.getAttribute(GUIDE_ID_ATTRIBUTE) === id);
  const now = () => panel.element.querySelector('[data-gold-now]');
  const buttonIn = (node, text) => node.querySelectorAll('button').find(item => item.textContent === text);
  const goldActions = (result = { ok: true }) => ({ openOptions: async () => { calls.goldOptions += 1; return result; } });
  return { doc, panel, calls, guide, now, buttonIn, goldActions };
}

test('the Gold guide says what to do next from Gold\'s model state, with the release and its size', async () => {
  const h = harness();
  h.panel.setGold(goldStatus({ status: 'outdated', installedRelease: 'local-e2e-tag-v4g-2026-10-27-r1' }), h.goldActions());
  const now = h.now();
  assert.equal(now.getAttribute('data-model-status'), 'outdated');
  assert.match(now.textContent, /устарели/);
  assert.match(now.textContent, new RegExp(RELEASE));
  assert.match(now.textContent, /local-e2e-tag-v4g-2026-10-27-r1/);
  assert.match(now.textContent, /≈2,8 ГБ/);
  assert.match(now.textContent, /«2\.6 GB»/, 'the size Gold\'s options page shows');
  const places = h.guide('gold-models').querySelectorAll('details')
    .find(node => node.querySelector('summary').textContent === 'Этот компьютер или удалённый GPU');
  const thisPc = places.querySelectorAll('li').find(item => item.textContent.startsWith('«This PC»'));
  assert.match(thisPc.textContent, /черновики и таймкоды/, 'the stays-on-this-PC promise is about drafting only');
  assert.ok(places.querySelectorAll('li').some(item => item.textContent.includes('«Denoise (ZipEnhancer)»') &&
    item.textContent.includes('«Remote GPU (uploads audio)»')), 'denoising is explained as a separate setting with Gold\'s labels');
  assert.match(now.textContent, /«Download models» \(шаг 3\)/);
  assert.match(h.guide('gold-models').textContent, /Скачивается ≈2,8 ГБ/);

  h.panel.setGold(goldStatus({ status: 'ready' }), h.goldActions());
  assert.match(h.now().textContent, /ещё не проверены/);
  assert.match(h.now().textContent, /«Test with sample» \(шаг 4\)/);
  h.panel.setGold(goldStatus({ status: 'ready', tested: true }), h.goldActions());
  assert.match(h.now().textContent, /Всё готово/);
  h.panel.setGold(goldStatus({ status: 'missing' }, 'remote'), h.goldActions());
  assert.match(h.now().textContent, /на удалённом GPU/);
  assert.match(h.now().textContent, /Модели не нужны/);

  h.buttonIn(h.now(), 'Открыть настройки Gold').click();
  await flush();
  assert.equal(h.calls.goldOptions, 1);
  h.panel.setGold(goldStatus({ status: 'missing' }), h.goldActions({ ok: false, error: 'Gold не отвечает.' }));
  h.buttonIn(h.now(), 'Открыть настройки Gold').click();
  await flush();
  assert.match(h.now().textContent, /Gold не отвечает\./);
});

test('without Gold the guide points to Extensions; while checking it says so; Gold\'s error is shown', () => {
  const h = harness();
  h.panel.setGold(null, null);
  assert.match(h.now().textContent, /Gold Drafting не установлен/);
  assert.equal(h.buttonIn(h.now(), 'Открыть настройки Gold'), undefined);
  h.buttonIn(h.now(), 'Установить: раздел «Расширения»').click();
  assert.equal(h.calls.extensions, 1);
  assert.match(h.guide('gold-models').textContent, /Скачивается несколько гигабайт/);

  h.panel.setGold('loading', h.goldActions());
  assert.match(h.now().textContent, /Проверяю Gold/);
  h.panel.setGold({ ok: false, error: 'Gold Drafting прислал ответ, который эта версия Helper не может прочитать.' }, h.goldActions());
  assert.match(h.now().textContent, /не может прочитать/);
  assert.ok(h.buttonIn(h.now(), 'Открыть настройки Gold'));
});

test('the Helper guide shows the user\'s own keys and links practice to real skills', async () => {
  const h = harness({ shortcuts: {
    'focus.toggle': [{ code: 'KeyQ', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false }],
    'playback.rewind': null
  } });
  const helper = h.guide('helper-basics');
  const keys = () => helper.querySelectorAll('kbd').map(node => node.textContent);
  assert.ok(keys().includes('Esc'), 'defaults before the bindings load');
  await h.panel.load();
  assert.ok(keys().includes('Alt + Q'));
  assert.ok(!keys().includes('Alt + X'), 'the cleared rewind binding is not shown as its default');
  assert.ok(keys().includes('(не назначено)'), 'a cleared shortcut says so');
  assert.ok(keys().includes('Alt + щелчок'), 'literal keys');
  assert.match(helper.textContent, /«цифры \{СКАЗ: слова\}»/, 'braces that are not shortcuts stay text');

  const practice = helper.querySelectorAll('[data-quest]');
  const linked = new Set(practice.map(node => node.getAttribute('data-quest')));
  const catalog = new Set(QUESTS.map(quest => quest.id));
  for (const id of linked) assert.ok(catalog.has(id), `${id} is a real skill`);
  assert.deepEqual([...catalog].filter(id => !linked.has(id)), [], 'every skill is reachable from the guide');
  practice.find(node => node.getAttribute('data-quest') === 'text-move').click();
  assert.deepEqual(h.calls.skills, ['text-move']);

  h.buttonIn(helper, 'Открыть настройки Helper').click();
  await flush();
  assert.equal(h.calls.helperOptions, 1);
});

test('reveal opens a guide and focuses its heading; open sections survive a status update', async () => {
  const h = harness();
  const gold = h.guide('gold-models');
  assert.ok(!gold.open);
  h.panel.reveal('gold-models');
  assert.equal(gold.open, true);
  assert.equal(h.doc.activeElement, gold.querySelector('summary'));

  const sections = () => gold.querySelectorAll('details').map(node => [node.querySelector('summary').textContent, Boolean(node.open)]);
  assert.deepEqual(sections().filter(([, open]) => open).map(([title]) => title), ['Шаг за шагом: черновики на этом компьютере']);
  const trouble = gold.querySelectorAll('details').find(node => node.querySelector('summary').textContent === 'Если что-то не работает');
  trouble.open = true;
  h.panel.setGold(goldStatus({ status: 'missing' }), h.goldActions());
  assert.deepEqual(sections().filter(([, open]) => open).map(([title]) => title),
    ['Шаг за шагом: черновики на этом компьютере', 'Если что-то не работает']);
  assert.match(gold.textContent, /Invalid e2e decode record/);
  assert.match(gold.textContent, /shader-f16/);
});
