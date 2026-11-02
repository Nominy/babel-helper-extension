import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importBundle } from './fixtures/bundle.mjs';
import { FakeDocument, FakeMutationObserver, buildTree } from './fixtures/community-dom.mjs';

const { createCommunityCardController, isProjectsPage, COMMUNITY_CARD_ATTRIBUTE, COMMUNITY_CARD_TITLE, PROJECTS_GRID_SELECTOR } =
  await importBundle({ entryPoints: ['src/community/projects-card.ts'], bundle: true, write: false, format: 'esm',
    platform: 'node', target: 'node20', logLevel: 'silent' });

// Babel's Projects page content (dashboard.babel.audio/projects, 2026-11-02): greeting, referral
// banner, Active/Past filter and the projects grid with "Getting started" first.
const PAGE = JSON.parse(readFileSync(new URL('./fixtures/projects-grid.json', import.meta.url), 'utf8'));
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function setup(page = PAGE) {
  FakeMutationObserver.instances.length = 0;
  const doc = new FakeDocument();
  doc.body.append(buildTree(doc, page));
  const opened = [];
  const controller = createCommunityCardController({ document: doc, MutationObserver: FakeMutationObserver,
    iconUrl: 'chrome-extension://helper/icons/icon128.png', onOpen: card => opened.push(card) });
  const observer = FakeMutationObserver.instances[0];
  return {
    doc, controller, opened, observer,
    grid: () => doc.querySelector(PROJECTS_GRID_SELECTOR),
    cards: () => doc.querySelectorAll(`[${COMMUNITY_CARD_ATTRIBUTE}]`),
    /** Babel's re-render: the observer reports a batch, the controller reacts once per batch. */
    async mutate(change) {
      change();
      observer.callback([]);
      await flush();
    }
  };
}

const title = card => card.querySelector('h3').textContent;

test('the card goes into Babel\'s projects grid right after Babel\'s own "Getting started" card', () => {
  const h = setup();
  const [card] = h.cards();
  const children = h.grid().children;
  assert.equal(h.cards().length, 1);
  assert.equal(children[1], card);
  assert.equal(title(children[0]), 'Getting started');
  assert.equal(children[2].getAttribute('data-training-target'), 'first-project-card', 'Babel\'s tour anchor stays a grid child');
  assert.equal(title(card), COMMUNITY_CARD_TITLE);
  assert.equal(card.tagName, 'BUTTON');
  assert.equal(card.type, 'button');
  assert.equal(card.className, children[0].className, 'the card wears the classes of Babel\'s own card');
  assert.equal(h.observer.target, h.doc.body);
  card.click();
  assert.deepEqual(h.opened, [card]);
});

test('ensuring again changes nothing; Babel re-renders and moves are repaired with the same card', async () => {
  const h = setup();
  const [card] = h.cards();
  const mutations = h.doc.mutations;
  assert.equal(h.controller.ensure(), card);
  assert.equal(h.doc.mutations, mutations, 'an already placed card is not touched');

  await h.mutate(() => h.grid().append(card));
  assert.equal(h.grid().children[1], card, 'moved back after Babel\'s info card');

  const container = h.grid().parentElement;
  await h.mutate(() => h.grid().replaceWith(buildTree(h.doc, PAGE.children.find(child => child.attrs['data-training-target']))));
  assert.notEqual(h.grid(), null);
  assert.equal(h.grid().parentElement, container);
  assert.deepEqual(h.cards(), [card]);
  assert.equal(h.grid().children[1], card);

  const before = h.doc.mutations;
  await h.mutate(() => {});
  assert.equal(h.doc.mutations, before, 'its own insertion settles; no loop');
});

test('without Babel\'s grid nothing is shown anywhere, and the card returns with the grid', async () => {
  const h = setup();
  const grid = h.grid();
  await h.mutate(() => grid.remove());
  assert.equal(h.cards().length, 0);
  assert.equal(h.controller.ensure(), null);
  await h.mutate(() => h.doc.body.append(grid));
  assert.equal(h.cards().length, 1);
  assert.equal(grid.children[1], h.cards()[0]);
});

test('a grid without Babel\'s info cards gets the card first; other copies are removed', () => {
  const page = structuredClone(PAGE);
  const grid = page.children.find(child => child.attrs['data-training-target']);
  grid.children = grid.children.filter(child => child.tag !== 'button');
  const doc = new FakeDocument();
  doc.body.append(buildTree(doc, page));
  const stray = doc.createElement('button');
  stray.setAttribute(COMMUNITY_CARD_ATTRIBUTE, '');
  doc.body.append(stray);
  const controller = createCommunityCardController({ document: doc, MutationObserver: FakeMutationObserver,
    iconUrl: 'icon.png', onOpen() {} });
  const cards = doc.querySelectorAll(`[${COMMUNITY_CARD_ATTRIBUTE}]`);
  assert.equal(cards.length, 1);
  assert.notEqual(cards[0], stray);
  assert.equal(doc.querySelector(PROJECTS_GRID_SELECTOR).firstElementChild, cards[0]);
  controller.dispose();
});

test('dispose removes the card and stops observing', async () => {
  const h = setup();
  h.controller.dispose();
  assert.equal(h.cards().length, 0);
  assert.equal(h.observer.target, null);
  assert.equal(h.controller.ensure(), null);
});

test('only Babel\'s Projects page qualifies', () => {
  const origin = 'https://dashboard.babel.audio';
  assert.equal(isProjectsPage({ origin, pathname: '/projects' }), true);
  assert.equal(isProjectsPage({ origin, pathname: '/projects/' }), true);
  assert.equal(isProjectsPage({ origin, pathname: '/projects/9ac0e629' }), false);
  assert.equal(isProjectsPage({ origin, pathname: '/transcription/RU-tx' }), false);
  assert.equal(isProjectsPage({ origin: 'https://example.com', pathname: '/projects' }), false);
});
