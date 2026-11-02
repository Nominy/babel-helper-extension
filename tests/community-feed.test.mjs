import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importBundle } from './fixtures/bundle.mjs';

const { parseCommunityFeed, loadCommunityFeed, COMMUNITY_FEED_URL } = await importBundle({
  entryPoints: ['src/community/feed.ts'], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'silent'
});
const BUNDLED = JSON.parse(readFileSync(new URL('../src/community/feed.json', import.meta.url), 'utf8'));

const minimal = (patch = {}) => ({
  schema: 'babel-community-feed-v1',
  updatedAt: '2026-11-01T12:00:00Z',
  extensions: [{ id: 'helper', name: 'Workflow Helper', summary: 'Shortcuts.', forRoles: ['L1', 'L2'] }],
  updates: [], posts: [], videos: [], demos: [], links: [],
  ...patch
});

test('the bundled feed is valid as shipped: no item is dropped', () => {
  const feed = parseCommunityFeed(BUNDLED);
  assert.ok(feed);
  for (const key of ['extensions', 'updates', 'posts', 'videos', 'demos', 'links']) {
    assert.equal(feed[key].length, BUNDLED[key].length, `${key}: every bundled item passes validation`);
  }
});

test('invalid items are dropped one by one and unknown fields are ignored', () => {
  const feed = parseCommunityFeed(minimal({
    future: { anything: true },
    extensions: [
      { id: 'helper', name: 'Workflow Helper', summary: 'Shortcuts.', forRoles: ['L1'], extra: 1 },
      { id: 'helper', name: 'Duplicate', summary: 'Second copy.', forRoles: ['L1'] },
      { id: 'other', name: 'Unknown', summary: 'Not in the lineup.', forRoles: ['L1'] },
      { id: 'review-helper', name: 'Review Helper', summary: 'Reviews.', forRoles: ['L3'] },
      { id: 'gold', name: 'Gold Drafting', summary: 'Drafts.', forRoles: ['L1'], storeUrl: 'http://insecure.example' },
      { id: 'review-grader', name: 'Review Grader', summary: 'Grades.', forRoles: ['L2'],
        storeUrl: 'https://chromewebstore.google.com/detail/nkeipbljoogklaflfmkiffhflfdpjefc' }
    ],
    updates: [
      { id: 'u1', extension: 'all', date: '2026-11-01', title: 'Update', summary: 'Summary.', items: ['One'] },
      { id: 'u2', extension: 'gold', date: 'soon', title: 'Bad date', summary: 'Summary.', items: [] },
      { id: 'u3', extension: 'gold', date: '2026-11-01', title: 'Bad item', summary: 'Summary.', items: ['ok', 3] }
    ],
    videos: [
      { id: 'v1', title: 'Video', description: 'About.', youtubeId: 'khPk7mHKq14', language: 'ru' },
      { id: 'v2', title: 'Video', description: 'About.', youtubeId: 'javascript:alert(1)', language: 'ru' }
    ],
    demos: [
      { id: 'd1', extension: 'helper', feature: 'timeline-selection', title: 'Demo', steps: ['Step'] },
      { id: 'd2', extension: 'helper', title: 'No steps', steps: [] }
    ],
    links: [
      { id: 'l1', title: 'Wiki', description: 'Guides.', url: 'https://wiki.reviewgen.ovh' },
      { id: 'l2', title: 'Script', description: 'Bad.', url: 'javascript:alert(1)' }
    ],
    posts: 'not a list'
  }));
  assert.deepEqual(feed.extensions.map(entry => entry.id), ['helper', 'review-grader']);
  assert.equal(feed.extensions[0].name, 'Workflow Helper');
  assert.equal('extra' in feed.extensions[0], false);
  assert.equal('future' in feed, false);
  assert.deepEqual(feed.updates.map(entry => entry.id), ['u1']);
  assert.deepEqual(feed.videos.map(entry => entry.id), ['v1']);
  assert.deepEqual(feed.demos.map(entry => entry.id), ['d1']);
  assert.deepEqual(feed.links.map(entry => entry.id), ['l1']);
  assert.deepEqual(feed.posts, []);
});

test('a document that is not a babel-community-feed-v1 feed is rejected as a whole', () => {
  assert.equal(parseCommunityFeed(null), null);
  assert.equal(parseCommunityFeed([]), null);
  assert.equal(parseCommunityFeed(minimal({ schema: 'babel-community-feed-v2' })), null);
  assert.equal(parseCommunityFeed(minimal({ updatedAt: 'yesterday' })), null);
});

function fetchReturning(respond) {
  const calls = [];
  const fetch = (url, init) => { calls.push({ url, init }); return respond(init); };
  return { fetch, calls };
}

test('contract C-COMM-1: the online feed wins when it arrives valid; the request carries no credentials', async () => {
  const online = minimal({ updatedAt: '2026-11-03T00:00:00Z' });
  const { fetch, calls } = fetchReturning(async () => ({ ok: true, json: async () => online }));
  const loaded = await loadCommunityFeed({ fetch, bundled: BUNDLED });
  assert.equal(loaded.source, 'online');
  assert.equal(loaded.feed.updatedAt, '2026-11-03T00:00:00Z');
  assert.equal(calls[0].url, COMMUNITY_FEED_URL);
  assert.equal(calls[0].init.credentials, 'omit');
});

test('contract C-COMM-1: offline, HTTP errors, invalid feeds and timeouts show the bundled feed', async () => {
  const cases = {
    offline: async () => { throw new TypeError('Failed to fetch'); },
    'not found': async () => ({ ok: false, json: async () => ({}) }),
    'not json': async () => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token'); } }),
    'wrong schema': async () => ({ ok: true, json: async () => ({ schema: 'something-else' }) }),
    'too slow': init => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
  };
  for (const [name, respond] of Object.entries(cases)) {
    const { fetch } = fetchReturning(respond);
    const loaded = await loadCommunityFeed({ fetch, bundled: BUNDLED, timeoutMs: 20 });
    assert.equal(loaded.source, 'bundled', name);
    assert.equal(loaded.feed.updatedAt, BUNDLED.updatedAt, name);
  }
});

test('contract C-COMM-1: a damaged bundled feed is reported, never shown as empty news', async () => {
  const { fetch } = fetchReturning(async () => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(loadCommunityFeed({ fetch, bundled: { schema: 'babel-community-feed-v1' } }), /повреждены/);
});
