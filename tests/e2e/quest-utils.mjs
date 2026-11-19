// Shared helpers for skill-quest journeys: quest progress storage, the guide's shadow DOM
// model and the real user gestures quests ask for. Everything acts as a user would, through
// the page; reads use the recreation's `__BABEL_E2E__` snapshot or extension storage.
import { expect } from '@nominy/babel-extension-e2e/test';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

import { readText, selectText, textSelection, transcriptSelector } from './helper-editing-utils.mjs';
import { fitNativeTimeline } from './native-audio-utils.mjs';

export { fitNativeTimeline };

export const QUESTS_STORAGE_KEY = 'babel-helper:quests';
export const GUIDE_HOST = '[data-babel-helper-quest-guide]';
export const GUIDE = `${GUIDE_HOST} section.guide`;
/** Native Slate turn editors and Helper's Classic/Split textareas (src/core/babel-editor-contract.ts). */
export const ROW_EDITOR = `${transcriptSelector}, textarea[data-babel-classic-input="true"]`;
export const ZOOM = '[role="slider"][data-orientation="horizontal"][aria-valuemin="10"][aria-valuemax="2000"]';
export const MINIMAP = '[data-babel-helper-minimap]';
export const MAGNIFIER = '[data-babel-helper-magnifier]';
export const CUT_PREVIEW = '[data-babel-helper-cut-preview]';
const PLAY_ALL = '[aria-label="Play all tracks"], [aria-label="Pause all tracks"]';

// ---------------------------------------------------------------------------
// Run observability and graceful stop (see .runs/quests-e2e-tools/qe2e.mjs)
// ---------------------------------------------------------------------------

/** One progress line the psmux wrapper turns into a `test-step` event. */
export function progress(label) {
  console.log(`[quests-e2e] step ${label}`);
}

/**
 * Announces each test to the run wrapper and, once its STOP file exists, skips every test
 * that has not started yet so the runner can tear down its services normally.
 */
export function installGracefulStop(test) {
  test.beforeEach(async ({}, testInfo) => {
    const stop = process.env.QUESTS_E2E_STOP_FILE;
    test.skip(Boolean(stop && existsSync(stop)), 'Graceful stop requested');
    console.log(`[quests-e2e] test ${testInfo.title}`);
  });
}

// ---------------------------------------------------------------------------
// Extension storage
// ---------------------------------------------------------------------------

/**
 * Runs `fn(arg)` in Helper's extension origin without opening a tab (which would move window
 * focus away from the task page): the background service worker, else the options page.
 */
export async function inHelperExtension(babel, context, fn, arg) {
  const id = babel.extensionIds.helper;
  const worker = context.serviceWorkers().find((item) => item.url().startsWith(`chrome-extension://${id}/`));
  if (worker) {
    try { return await worker.evaluate(fn, arg); } catch (error) {
      if (!/Target (page, context or browser )?(has been )?closed|Execution context was destroyed/i.test(error.message)) throw error;
    }
  }
  const options = await babel.options('helper');
  try { return await options.evaluate(fn, arg); } finally { await options.close(); }
}

export async function readStorage(babel, context, key) {
  return inHelperExtension(babel, context, async (name) => (await chrome.storage.local.get(name))[name], key);
}

export async function writeStorage(babel, context, key, value) {
  await inHelperExtension(babel, context, ({ name, item }) => chrome.storage.local.set({ [name]: item }), { name: key, item: value });
}

/** Seeds `babel-helper:quests`; the page's guide follows storage changes live. */
export async function seedQuestProgress(babel, context, progress) {
  const value = { activeQuestId: null, stepIndex: 0, completed: {}, xp: 0, memo: {}, ...progress };
  await writeStorage(babel, context, QUESTS_STORAGE_KEY, value);
  return value;
}

/** Starts `questId` at `stepIndex` keeping other stored progress. */
export async function startQuest(babel, context, questId, stepIndex = 0) {
  const current = await readQuestProgress(babel, context) ?? {};
  return seedQuestProgress(babel, context, { ...current, activeQuestId: questId, stepIndex });
}

export async function readQuestProgress(babel, context) {
  return readStorage(babel, context, QUESTS_STORAGE_KEY);
}

export async function readHelperSettings(babel, context) {
  return readStorage(babel, context, 'settings');
}

// ---------------------------------------------------------------------------
// Guide model (shadow DOM per the quests v2 contract)
// ---------------------------------------------------------------------------

export const guide = (page) => page.locator(GUIDE);
export const guideAction = (page, action) => page.locator(`${GUIDE} button[data-action="${action}"]`);

/** The guide as a plain object, or null while it is not mounted. */
export async function readGuide(page) {
  return page.evaluate((hostSelector) => {
    const host = document.querySelector(hostSelector);
    const section = host?.shadowRoot?.querySelector('section.guide');
    if (!section) return null;
    const text = (selector) => {
      const node = section.querySelector(selector);
      return node && !node.hidden ? node.textContent.trim() || null : null;
    };
    return {
      kind: section.dataset.kind ?? null,
      quest: section.dataset.quest ?? null,
      step: section.dataset.step ?? null,
      status: section.dataset.status ?? null,
      instruction: text('.instruction'),
      hint: text('.hint'),
      blocker: text('.blocker'),
      note: text('.note'),
      remaining: text('.remaining'),
      actions: [...section.querySelectorAll('button[data-action]')]
        .filter((button) => !button.hidden && button.getClientRects().length > 0)
        .map((button) => button.dataset.action)
    };
  }, GUIDE_HOST);
}

/**
 * Polls the guide until it matches `expected` (subset; strings equal, RegExps test).
 * E.g. `await waitForGuide(page, { quest: 'merge', step: 'undo', status: 'ready' })`.
 */
export async function waitForGuide(page, expected, { timeout = 15_000, message } = {}) {
  const matches = (model) => model && Object.entries(expected).every(([key, value]) =>
    value instanceof RegExp ? value.test(model[key] ?? '') : Array.isArray(value)
      ? value.every((item) => model[key]?.includes(item)) : model[key] === value);
  let last = null;
  await expect.poll(async () => matches(last = await readGuide(page)), {
    timeout, message: message ?? `Guide should match ${JSON.stringify(expected, (_, v) => v instanceof RegExp ? String(v) : v)}`
  }).toBe(true).catch((error) => {
    error.message += `\nLast guide model: ${JSON.stringify(last)}`;
    throw error;
  });
  return last;
}

export function waitForStep(page, step, options = {}) {
  const { quest, status, ...rest } = options;
  return waitForGuide(page, { kind: 'step', step, ...(quest ? { quest } : {}), ...(status ? { status } : {}) }, rest);
}

export async function expectGuideHidden(page, timeout = 15_000) {
  await expect.poll(() => readGuide(page), { timeout }).toBeNull();
}

export async function clickGuideAction(page, action) {
  const button = guideAction(page, action);
  await expect(button).toBeVisible();
  await button.click();
}

// ---------------------------------------------------------------------------
// Editors, caret and selection (native Slate and Classic/Split textareas)
// ---------------------------------------------------------------------------

export const rowEditors = (page) => page.locator(ROW_EDITOR);
export const rowEditor = (page, index) => rowEditors(page).nth(index);
const isTextarea = (editor) => editor.evaluate((element) => element instanceof HTMLTextAreaElement);

export async function editorText(editor) {
  return await isTextarea(editor) ? editor.inputValue() : readText(editor);
}

export async function editorSelection(editor) {
  if (!await isTextarea(editor)) return textSelection(editor);
  return editor.evaluate((element) => document.activeElement === element ? [element.selectionStart, element.selectionEnd] : null);
}

/** Focuses row `index`'s text editor the way a user does (click) and waits until it is editable. */
export async function focusRow(page, index) {
  const editor = rowEditor(page, index);
  await editor.scrollIntoViewIfNeeded();
  await editor.click();
  if (!await isTextarea(editor)) await expect(editor).toHaveAttribute('contenteditable', 'true');
  await expect(editor).toBeFocused();
  return editor;
}

/** Selects [start, end) in row `index` (caret when end is omitted); Slate reads the DOM selection. */
export async function selectRange(page, index, start, end = start) {
  const editor = rowEditor(page, index);
  if (await isTextarea(editor)) {
    await focusRow(page, index);
    await editor.evaluate((element, [from, to]) => element.setSelectionRange(from, to), [start, end]);
  } else {
    await selectText(editor, start, end);
  }
  await expect.poll(() => editorSelection(editor)).toEqual([start, end]);
  return editor;
}

export const placeCaret = (page, index, offset) => selectRange(page, index, offset);

/** Selects the `occurrence`-th `word` in row `index`; returns its [start, end]. */
export async function selectWord(page, index, word, occurrence = 0) {
  const text = await editorText(rowEditor(page, index));
  let start = -1;
  for (let seen = 0; seen <= occurrence; seen++) {
    start = text.indexOf(word, start + 1);
    if (start < 0) throw new Error(`"${word}" #${occurrence} not found in row ${index}: ${JSON.stringify(text)}`);
  }
  await selectRange(page, index, start, start + word.length);
  return [start, start + word.length];
}

/** Viewport center of the `occurrence`-th `word` rendered in row `index`'s editor. */
export async function wordPoint(page, index, word, occurrence = 0) {
  const editor = rowEditor(page, index);
  await editor.scrollIntoViewIfNeeded();
  const point = await editor.evaluate((element, [target, nth]) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let at = node.textContent.indexOf(target); at >= 0; at = node.textContent.indexOf(target, at + 1)) {
        if (seen++ < nth) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + target.length);
        const box = range.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      }
    }
    return null;
  }, [word, occurrence]);
  if (!point) throw new Error(`"${word}" #${occurrence} is not rendered in row ${index}`);
  return point;
}

/** Alt+click on a word in a row's text (Helper's word seek). */
export async function altClickWord(page, index, word, occurrence = 0) {
  const point = await wordPoint(page, index, word, occurrence);
  await page.keyboard.down('Alt');
  try { await page.mouse.click(point.x, point.y); } finally { await page.keyboard.up('Alt'); }
}

/** Puts focus on a non-text control (the native zoom slider) so keys are not text input. */
export async function leaveText(page) {
  await page.locator(ZOOM).focus();
  await expect(page.locator(ZOOM)).toBeFocused();
}

/** Lane 1's genuine WaveSurfer transport: { time, playing, rate, duration }. */
export async function playbackState(page) {
  return page.evaluate(() => {
    const track = window.__BABEL_E2E__.snapshot().audio.tracks[0];
    return { time: track.currentTime, playing: track.playing, rate: track.playbackRate, duration: track.duration };
  });
}

// ---------------------------------------------------------------------------
// Keyboard: physical codes and Helper shortcut bindings
// ---------------------------------------------------------------------------

/**
 * Presses a chord by physical codes, e.g. `pressChord(page, 'Alt+Shift+ArrowDown')`,
 * `pressChord(page, 'Control+KeyZ')` or `pressChord(page, 'ShiftRight+ArrowRight')`.
 * Modifiers go down in order and up in reverse; `ShiftRight` sets Helper's right-shift state.
 */
export async function pressChord(page, chord) {
  const keys = chord.split('+');
  const key = keys.pop();
  for (const modifier of keys) await page.keyboard.down(modifier);
  try { await page.keyboard.press(key); } finally {
    for (const modifier of keys.reverse()) await page.keyboard.up(modifier);
  }
}

/** The Playwright chord for a stored/default ShortcutBinding (src/core/shortcuts.ts). */
export function bindingChord(binding) {
  return [
    binding.ctrlKey && 'Control', binding.altKey && 'Alt',
    binding.shiftKey && (binding.rightShift ? 'ShiftRight' : 'Shift'), binding.metaKey && 'Meta',
    binding.key ?? binding.code
  ].filter(Boolean).join('+');
}

let shortcutCatalog;
/** Helper's real SHORTCUT_ACTIONS, compiled from src so specs never copy key bindings. */
export async function shortcutActions() {
  shortcutCatalog ??= build({
    entryPoints: [fileURLToPath(new URL('../../src/core/shortcuts.ts', import.meta.url))],
    bundle: true, write: false, format: 'esm', platform: 'neutral'
  }).then(async (result) => (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).SHORTCUT_ACTIONS);
  return shortcutCatalog;
}

/** Presses Helper action `id` with the user's binding from settings, else its default. */
export async function pressShortcut(page, id, shortcuts = {}) {
  const action = (await shortcutActions()).find((item) => item.id === id);
  if (!action) throw new Error(`Unknown Helper shortcut ${id}`);
  const bindings = Object.prototype.hasOwnProperty.call(shortcuts, id) ? shortcuts[id] : action.defaults;
  if (!bindings?.length) throw new Error(`Helper shortcut ${id} is disabled`);
  await pressChord(page, bindingChord(bindings[0]));
}

// ---------------------------------------------------------------------------
// Waveform and timeline gestures
// ---------------------------------------------------------------------------

export const regionHost = (page, lane = 0) => page.locator('[data-babel-helper-minimap-host]').nth(lane);
export const region = (page, lane = 0, index = 0) => regionHost(page, lane).locator('[part~="region"]').nth(index);

/** Waits for both decoded lanes, minimaps and the native zoom slider. */
export async function timelineReady(page) {
  await expect(page.locator('[data-babel-helper-minimap-host]')).toHaveCount(2);
  await expect(page.locator(`${MINIMAP} canvas`)).toHaveCount(2);
  await expect(page.locator(ZOOM)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.ready)).toBe(true);
}

/** Viewport point for `seconds` on lane `lane` (requires the time to be scrolled into view). */
export async function waveformPoint(page, seconds, lane = 0) {
  const duration = await page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.tracks[0].duration);
  const scroll = page.locator('[part="scroll"]').nth(lane);
  const box = await scroll.locator(':scope > [part="wrapper"]').boundingBox();
  expect(box, 'Decoded WaveSurfer wrapper must have browser geometry').not.toBeNull();
  const point = { x: box.x + box.width * seconds / duration, y: box.y + box.height * 0.55 };
  const viewport = await scroll.boundingBox();
  expect(point.x, `${seconds}s must be scrolled into view`).toBeGreaterThanOrEqual(viewport.x);
  expect(point.x, `${seconds}s must be scrolled into view`).toBeLessThanOrEqual(viewport.x + viewport.width);
  return point;
}

/** Alt+drag from `start` to `end` seconds: Helper's cut selection preview. */
export async function altDragWaveform(page, start, end, lane = 0) {
  const from = await waveformPoint(page, start, lane);
  const to = await waveformPoint(page, end, lane);
  await page.keyboard.down('Alt');
  try {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 16 });
    await page.mouse.up();
  } finally { await page.keyboard.up('Alt'); }
}

async function pressEdge(page, { lane = 0, index = 0, side = 'right' }) {
  const edge = region(page, lane, index).locator(`[part~="region-handle-${side}"]`);
  const box = await edge.boundingBox();
  expect(box, `Region ${lane}/${index} ${side} handle must be visible`).not.toBeNull();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
}

/** Drags a region edge handle to `to` seconds (magnifier shows while held); one native commit. */
export async function dragRegionEdge(page, { lane = 0, index = 0, side = 'right', to }) {
  await pressEdge(page, { lane, index, side });
  const target = await waveformPoint(page, to, lane);
  await page.mouse.move(target.x, target.y, { steps: 12 });
  await expect(page.locator(MAGNIFIER)).toHaveAttribute('data-babel-helper-magnifier-state', 'shown');
  await page.mouse.up();
  await expect(page.locator(MAGNIFIER)).toHaveCount(0);
}

/** Presses and holds a region edge without moving until the magnifier shows, then releases. */
export async function holdRegionEdge(page, { lane = 0, index = 0, side = 'right' } = {}) {
  await pressEdge(page, { lane, index, side });
  // The lens element appears first; it is "shown" once the bridge rendered it.
  try { await expect(page.locator(MAGNIFIER)).toHaveAttribute('data-babel-helper-magnifier-state', 'shown'); } finally { await page.mouse.up(); }
  await expect(page.locator(MAGNIFIER)).toHaveCount(0);
}

/** Clicks Helper's minimap at `fraction` (0..1) of its width. */
export async function clickMinimap(page, fraction) {
  const map = page.locator(MINIMAP).first();
  const box = await map.boundingBox();
  expect(box).not.toBeNull();
  await map.click({ position: { x: box.width * fraction, y: box.height / 2 } });
}

/** Zooms the native timeline to its maximum so the minimap has somewhere to navigate. */
export async function zoomMax(page) {
  await page.locator(ZOOM).focus();
  await page.keyboard.press('End');
  await expect(page.locator(ZOOM)).toHaveAttribute('aria-valuenow', '2000');
}

/** Publishes evenly spread synthetic L0 word timings for every current turn (Gold's message). */
export async function publishWordTimings(page) {
  await page.evaluate(() => new Promise((resolve) => {
    const snapshot = window.__BABEL_E2E__.snapshot();
    const tracks = new Map();
    for (const turn of snapshot.annotations) {
      if (turn.type !== 'transcription') continue;
      if (!tracks.has(turn.processedRecordingId)) tracks.set(turn.processedRecordingId, []);
      const words = turn.content.trim().split(/\s+/).filter(Boolean);
      const duration = turn.endTimeInSeconds - turn.startTimeInSeconds;
      tracks.get(turn.processedRecordingId).push(...words.map((text, index) => ({
        id: `${turn.id}:${index}`, text,
        startSeconds: turn.startTimeInSeconds + duration * index / words.length,
        endSeconds: turn.startTimeInSeconds + duration * (index + 0.8) / words.length
      })));
    }
    const taskId = JSON.stringify({ version: 1, baseTaskId: snapshot.reviewActionId, stableLaneIds: [] });
    const received = (event) => {
      if (event.source !== window || event.data?.type !== 'babel-gold-drafting:l0-timing-update' || event.data.taskId !== taskId) return;
      window.removeEventListener('message', received);
      resolve();
    };
    window.addEventListener('message', received);
    window.postMessage({ type: 'babel-gold-drafting:l0-timing-update', version: 1, taskId,
      tracks: [...tracks].map(([lane, tokens]) => ({ lane, tokens })) }, window.location.origin);
  }));
}

// ---------------------------------------------------------------------------
// Babel toolbar
// ---------------------------------------------------------------------------

/** Babel's playback-toolbar Undo (icon button whose tooltip reads "Undo"). */
export const toolbarUndo = (page) => page.locator('button:has(svg.lucide-undo2)').filter({ visible: true }).first();

export async function clickToolbarUndo(page) {
  const button = toolbarUndo(page);
  await expect(button).toBeEnabled();
  // Radix keeps a clicked trigger's tooltip closed until the pointer leaves and re-enters.
  await page.mouse.move(0, 0);
  await button.hover();
  await expect(page.getByRole('tooltip').filter({ hasText: /^Undo$/ })).toBeVisible();
  await button.click();
}

export async function openHotkeys(page) {
  await page.getByRole('button', { name: 'Hotkeys', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Keyboard Shortcuts', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function togglePlayback(page) {
  await page.locator(PLAY_ALL).first().click();
}

export async function playing(page) {
  return page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.tracks.some((track) => track.playing));
}

// ---------------------------------------------------------------------------
// Task state
// ---------------------------------------------------------------------------

/** The live native annotations ({id, content, startTimeInSeconds, endTimeInSeconds, ...}) sorted by id. */
export async function annotations(page) {
  return page.evaluate(() => window.__BABEL_E2E__.snapshot().annotations.slice().sort((a, b) => a.id.localeCompare(b.id)));
}

/** The row facts quests restore: id, text, times and lane. */
export const taskFacts = (rows) => rows.map(({ id, content, startTimeInSeconds, endTimeInSeconds, processedRecordingId }) =>
  ({ id, content, startTimeInSeconds, endTimeInSeconds, processedRecordingId }));

/** Polls until the task's rows (id, text, times, lane) equal `before` again. */
export async function expectTaskRestored(page, before, timeout = 15_000) {
  await expect.poll(async () => taskFacts(await annotations(page)), { timeout }).toEqual(taskFacts(before));
}

// ---------------------------------------------------------------------------
// Quest flow
// ---------------------------------------------------------------------------

/** Logs the current guide model (run log + progress event) and returns it. */
export async function traceGuide(page, label) {
  const model = await readGuide(page);
  progress(`${label}: ${JSON.stringify(model)}`);
  return model;
}

/** On failure, attaches the last guide model and a screenshot — the product feedback. */
export function installGuideDiagnostics(test) {
  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status === testInfo.expectedStatus) return;
    const model = await readGuide(page).catch((error) => ({ unreadable: error.message }));
    console.log(`[quests-e2e] step FAILED guide: ${JSON.stringify(model)}`);
    await testInfo.attach('guide.json', { body: JSON.stringify(model, null, 2), contentType: 'application/json' });
    await testInfo.attach('page.png', { body: await page.screenshot().catch(() => Buffer.alloc(0)), contentType: 'image/png' });
  });
}

/** The guide shows "complete" for `questId`, and storage marks it learned with no active quest. */
export async function expectQuestComplete(page, babel, context, questId) {
  const model = await waitForGuide(page, { kind: 'complete', quest: questId });
  await expect.poll(async () => {
    const stored = await readQuestProgress(babel, context);
    return Boolean(stored?.completed?.[questId]) && stored.activeQuestId === null;
  }, { message: `${questId} must be stored as learned` }).toBe(true);
  return model;
}

/**
 * What the user sees of the task: the stored row facts plus every row editor's live text
 * (a native text edit can reach the editor before Babel commits it to the annotations).
 */
export async function taskSignature(page) {
  const editors = rowEditors(page);
  const texts = [];
  for (let index = 0, count = await editors.count(); index < count; index++) texts.push(await editorText(editors.nth(index)));
  return JSON.stringify({ rows: taskFacts(await annotations(page)), texts: texts.sort() });
}

const restoredSignature = (before) =>
  JSON.stringify({ rows: taskFacts(before), texts: before.map((row) => row.content).sort() });

/**
 * Presses `undo` once and waits until the task (rows or editor text) changes or the guide
 * completes. Returns false (instead of failing) when nothing happened within `timeout`.
 */
export async function tryUndo(page, undo, timeout = 5_000) {
  const before = await taskSignature(page);
  await undo();
  try {
    await expect.poll(async () => (await readGuide(page))?.kind === 'complete'
      || await taskSignature(page) !== before, { timeout }).toBe(true);
    return true;
  } catch { return false; }
}

/**
 * Repeats `undo` until the guide completes `questId`; each press must change the task. Once the
 * rows and editor texts equal `before` (the pre-practice annotations) it stops pressing — another
 * Undo would undo earlier work — and waits for the guide to notice, logging how long that took.
 * Returns the `.remaining` texts seen before each press.
 */
export async function undoUntilComplete(page, questId, undo, { before, max = 8 } = {}) {
  const remaining = [];
  const original = before && restoredSignature(before);
  for (let press = 0; press < max; press++) {
    const model = await readGuide(page);
    if (model?.kind === 'complete') return remaining;
    if (original && await taskSignature(page) === original) {
      const restoredAt = Date.now();
      await waitForGuide(page, { kind: 'complete', quest: questId }, {
        message: `Task is restored after ${press} undo(s) but the guide does not complete`
      });
      progress(`task restored after ${press} undo(s); guide completed ${Date.now() - restoredAt}ms later`);
      return remaining;
    }
    remaining.push(model?.remaining ?? null);
    progress(`undo #${press + 1}, guide: ${JSON.stringify(model)}`);
    if (!await tryUndo(page, undo)) {
      throw new Error(`Undo #${press + 1} changed nothing and the quest is not complete. Guide: ${JSON.stringify(await readGuide(page))}`);
    }
    progress(`after undo #${press + 1} task: ${await taskSignature(page)}`);
    if (original && await taskSignature(page) !== original) {
      // Partly undone: give the guide (which re-reads the task) a moment to say so before the next press.
      const changedAt = Date.now();
      const noted = await waitForGuide(page, { kind: 'step', remaining: /./ }, { timeout: 3_000 }).then(() => true, () => false);
      progress(`partial undo ${noted ? `shown after ${Date.now() - changedAt}ms` : 'not shown within 3s'}`);
    }
  }
  await waitForGuide(page, { kind: 'complete', quest: questId });
  return remaining;
}

/**
 * Opens Helper's packaged popup.html as a background tab (Chromium action popups are not
 * Playwright pages) while the Babel task stays the active tab, as replacement-popup.spec does.
 */
export async function openHelperPopup(babel, context, page) {
  await page.bringToFront();
  const opened = context.waitForEvent('page');
  await inHelperExtension(babel, context, (url) => chrome.tabs.create({ url, active: false }),
    `chrome-extension://${babel.extensionIds.helper}/popup.html`);
  const popup = await opened;
  await popup.waitForURL(`chrome-extension://${babel.extensionIds.helper}/popup.html`);
  await popup.setViewportSize({ width: 550, height: 600 });
  await expect(popup.locator('#task-status')).toContainText('segments');
  return popup;
}

/** Waits for the native editor and audio, as every Helper journey does before acting. */
export async function taskReady(page, count) {
  await expect.poll(() => page.evaluate(() => {
    const snapshot = window.__BABEL_E2E__?.snapshot();
    return Boolean(snapshot?.ready && snapshot.audio.ready);
  }), { message: 'Native turns and decoded tracks must be ready', timeout: 30_000 }).toBe(true);
  const expected = count ?? await page.evaluate(() => window.__BABEL_E2E__.snapshot().annotations.length);
  await expect(rowEditors(page)).toHaveCount(expected);
  await expect(page.locator(PLAY_ALL).first()).toBeVisible();
}

/** Selects Helper's editor layout in Options and reloads the task (it applies on reload). */
export async function setEditorMode(babel, page, mode) {
  const options = await babel.options('helper');
  try {
    await options.locator('[data-role="editor-mode"]').selectOption(mode);
    await expect(options.locator('[data-role="status"]')).toContainText(/Layout applies after you reload the page|Saved/);
  } finally { await options.close(); }
  await page.bringToFront();
  await page.reload();
  if (mode !== 'native') await expect(page.locator('textarea[data-babel-classic-input="true"]').first()).toBeVisible();
}
