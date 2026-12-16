import { test, expect } from '@nominy/babel-extension-e2e/test';
import { openAppearance, transcriptSelector as TEXT, readRows as rows, row as nativeRow, transcriptScroll, fillText, readText, selectText, textSelection } from './helper-editing-utils.mjs';
import { selectedAudioReady, fitNativeTimeline } from './native-audio-utils.mjs';
import { classicTestOptions } from '../fixtures/classic-capture.mjs';

const HOST = '[data-babel-helper-minimap-host]';
const ZOOM = '[role="slider"][data-orientation="horizontal"][aria-valuemin="10"][aria-valuemax="2000"]';
const PREVIEW = '[data-babel-helper-cut-preview]';
const EDGE_TOLERANCE = 0.08; // 16kHz WAV, 10ms attack/release, 5ms Helper padding and displayed milliseconds.

test.use({ extensions: ['helper', 'gold'] });

async function audio(page) {
  // Read-only inspection of the native WebAudio WaveSurfer instances. Never call play/seek/setOptions here.
  return page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.tracks);
}

async function ready(page, rowCount = 4) {
  await expect(page.locator(TEXT)).toHaveCount(rowCount);
  await expect.poll(async () => (await audio(page)).filter((track) => track.duration === 12).length).toBe(2);
  await selectedAudioReady(page);
  await expect(page.locator(HOST)).toHaveCount(2);
  await expect(page.locator(HOST).first().locator('canvas').first()).toBeVisible();
  await page.locator(ZOOM).focus();
  await page.keyboard.press('Home');
  await expect(page.locator(ZOOM)).toHaveAttribute('aria-valuenow', '10');
}


async function pointAt(page, seconds, lane = 0) {
  const box = await page.locator(HOST).nth(lane).locator('[part="wrapper"]').boundingBox();
  expect(box).not.toBeNull();
  return { x: box.x + box.width * seconds / 12, y: box.y + box.height * 0.55 };
}

async function seek(page, seconds, lane = 0) {
  const point = await pointAt(page, seconds, lane);
  await page.mouse.click(point.x, point.y);
  await expect.poll(async () => Math.abs((await audio(page))[lane].currentTime - seconds)).toBeLessThan(0.15);
}

async function assertEdges(page, index, start, end) {
  await expect.poll(async () => {
    const row = (await rows(page))[index];
    return Math.max(Math.abs(row.start - start), Math.abs(row.end - end));
  }).toBeLessThan(EDGE_TOLERANCE);
}

export const featureScenarios = {
  playbackSpeedHotkeys: ['speed keys change real playback, preserve position and clamp to the native limits'],
  rowActions: ['Alt+X rewinds exactly one second, clamps at zero and keeps active audio playing'],
  focusToggle: ['Escape executes focused/unfocused pause/restore states with proportional forward-only caret'],
  proportionalCursorRestore: ['Escape executes focused/unfocused pause/restore states with proportional forward-only caret', 'disabled proportional restore restores the exact caret instead of advancing it'],
  disableNativeTimelineDoubleClick: ['double-click suppression retains the clicked time rather than jumping to a region start'],
  audioTrimOutwardPass: ['outward trim recovers clipped speech and respects the disabled outward setting'],
  timelineSelection: [
    'L loops an Alt-drag audio selection and cancelling releases the loop without editing',
    'Alt+R trims only the current segment to known WAV silence boundaries',
    'Alt+Shift+R trims both real lanes without changing their transcripts',
    'Alt+C creates an empty native region only over uncovered speech, then D deletes it',
    'auto segmentation splits known long silence and aligns text using genuine Gold L0 timing'
  ]
};

test('speed keys change real playback, preserve position and clamp to the native limits', async ({ page }) => {
  await ready(page);
  await seek(page, 4);
  const initial = (await audio(page))[0].currentTime;
  await page.keyboard.press('Shift+Digit1');
  await expect.poll(async () => (await audio(page)).map((track) => track.playbackRate)).toEqual([1.5, 1.5]);
  expect(Math.abs((await audio(page))[0].currentTime - initial)).toBeLessThan(0.1);
  await page.keyboard.press('Shift+Digit1');
  await page.keyboard.press('Shift+Digit1');
  await expect.poll(async () => (await audio(page)).map((track) => track.playbackRate)).toEqual([2, 2]);
  for (let index = 0; index < 7; index++) await page.keyboard.press('Shift+Digit2');
  await expect.poll(async () => (await audio(page)).map((track) => track.playbackRate)).toEqual([0.25, 0.25]);
  expect(Math.abs((await audio(page))[0].currentTime - initial)).toBeLessThan(0.1);
  const editor = page.locator(TEXT).first();
  await editor.click();
  await editor.press('End');
  const before = await readText(editor);
  await page.keyboard.press('Shift+Digit1');
  await expect.poll(() => readText(editor)).toBe(`${before}!`);
  expect((await audio(page)).map((track) => track.playbackRate)).toEqual([0.25, 0.25]);
});

test('native speed dropdown preserves both lane positions while paused and playing', async ({ page }) => {
  await ready(page);
  await seek(page, 4);
  const paused = await audio(page);
  await page.getByRole('combobox').filter({ hasText: /^1x$/ }).click();
  await page.getByRole('option', { name: '0.75x', exact: true }).click();
  await expect.poll(async () => (await audio(page)).map(track => track.playbackRate)).toEqual([0.75, 0.75]);
  (await audio(page)).forEach((track, index) => {
    expect(track.playing).toBe(false);
    expect(track.currentTime).toBeCloseTo(paused[index].currentTime, 3);
  });
  await page.getByRole('button', { name: 'Play all tracks', exact: true }).click();
  await expect.poll(async () => (await audio(page)).every(track => track.playing)).toBe(true);
  await page.getByRole('combobox').filter({ hasText: /^0.75x$/ }).click();
  const before = await audio(page);
  await page.getByRole('option', { name: '0.5x', exact: true }).click();
  await expect.poll(async () => (await audio(page)).map(track => track.playbackRate)).toEqual([0.5, 0.5]);
  const after = await audio(page);
  after.forEach((track, index) => {
    expect(track.playing).toBe(true);
    expect(track.currentTime).toBeGreaterThanOrEqual(before[index].currentTime - 0.05);
    expect(track.currentTime - before[index].currentTime).toBeLessThan(0.6);
  });
  expect(Math.abs(after[0].currentTime - after[1].currentTime)).toBeLessThan(0.1);
});

test('Alt+X rewinds exactly one second, clamps at zero and keeps active audio playing', async ({ page }) => {
  await ready(page);
  await seek(page, 4);
  await page.keyboard.press('Alt+KeyX');
  await expect.poll(async () => Math.abs((await audio(page))[0].currentTime - 3)).toBeLessThan(0.15);
  await seek(page, 0.4);
  await page.keyboard.press('Alt+KeyX');
  await expect.poll(async () => (await audio(page))[0].currentTime).toBeLessThan(0.05);
  await seek(page, 3);
  await page.getByRole('button', { name: 'Play all tracks', exact: true }).click();
  await expect.poll(async () => (await audio(page)).every((track) => track.playing)).toBe(true);
  const before = (await audio(page))[0].currentTime;
  await page.keyboard.press('Alt+KeyX');
  await expect.poll(async () => (await audio(page))[0].currentTime).toBeLessThan(before - 0.6);
  expect((await audio(page)).every((track) => track.playing)).toBe(true);
  await page.getByRole('button', { name: 'Pause all tracks', exact: true }).click();
  await expect.poll(async () => (await audio(page)).every((track) => !track.playing)).toBe(true);
});

test('Escape executes focused/unfocused pause/restore states with proportional forward-only caret', async ({ page }) => {
  await ready(page);
  await seek(page, 0.8);
  const editor = page.locator(TEXT).first();
  await editor.click();
  await selectText(editor, 1, 1);
  const savedOffset = (await textSelection(editor))[0];
  await page.keyboard.press('Escape');
  await expect(editor).not.toBeFocused();
  await expect.poll(async () => (await audio(page))[0].playing).toBe(true);
  await expect.poll(async () => (await audio(page))[0].currentTime).toBeGreaterThan(1.4);
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();
  await expect.poll(async () => (await audio(page))[0].playing).toBe(false);
  const restoredOffset = (await textSelection(editor))[0];
  expect(restoredOffset).toBeGreaterThan(savedOffset);
  expect(restoredOffset).toBeLessThanOrEqual((await readText(editor)).length);
  await editor.press('End');
  const endOffset = (await textSelection(editor))[0];
  await page.keyboard.press('Escape');
  await expect(editor).not.toBeFocused();
  await expect.poll(async () => (await audio(page))[0].playing).toBe(true);
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();
  expect((await textSelection(editor))[0]).toBe(endOffset);
  await expect.poll(async () => (await audio(page))[0].playing).toBe(false);
  // Playing + focused is a separate transition: pause without blurring or moving the caret.
  await page.getByRole('button', { name: 'Play all tracks', exact: true }).click();
  await editor.click();
  await selectText(editor, 0, 0);
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();
  await expect.poll(async () => (await audio(page))[0].playing).toBe(false);
  expect((await textSelection(editor))[0]).toBe(0);
});

test('native playback crosses an empty gap and restores into the next segment', async ({ page, babel }, testInfo) => {
  const { action } = await babel.state();
  await babel.reset('baseline', { action: { annotations: action.annotations.map((turn, index) => ({
    ...turn,
    startTimeInSeconds: [0.5, 2.6, 6, 8][index],
    endTimeInSeconds: [1.2, 4.5, 7, 9][index]
  })) } });
  await ready(page);
  const before = await rows(page);
  const first = page.locator(TEXT).nth(0);
  const next = page.locator(TEXT).nth(1);
  const ghost = page.locator('[data-babel-helper-ghost-cursor]');
  await seek(page, 0.8);
  await selectText(first, 0);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await audio(page))[0].currentTime).toBeGreaterThan(1.5);
  await expect(ghost).toBeVisible();
  const firstBox = await first.boundingBox();
  const gapBox = await ghost.boundingBox();
  expect(gapBox.y).toBeGreaterThanOrEqual(firstBox.y);
  expect(gapBox.y + gapBox.height).toBeLessThanOrEqual(firstBox.y + firstBox.height + 1);
  await expect.poll(async () => {
    const marker = await ghost.boundingBox();
    const target = await next.boundingBox();
    return marker && target && marker.y >= target.y && marker.y < target.y + target.height;
  }).toBe(true);
  await page.keyboard.press('Escape');
  await expect(next).toBeFocused();
  await expect.poll(async () => (await audio(page))[0].playing).toBe(false);
  expect(await rows(page)).toEqual(before);
  await expect(page.locator('[id^="babel-helper-native-failure-"]')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('native-gap-transition.png') });
});

test('stopping playback seeks to the ghost cursor inside an oversized wrapped row', async ({ page, babel }) => {
  const { action } = await babel.state();
  await babel.reset('baseline', {
    action: { annotations: action.annotations.map((row, index) =>
      index === 0 ? { ...row, endTimeInSeconds: 57.58 } : row) }
  });
  await ready(page);
  const editor = page.locator(TEXT).first();
  await fillText(editor, 'Когда мы вступили в отношения, стабильная работа помогала мне двигаться дальше, и каждый день я возвращался к этим словам. '.repeat(70));
  const panel = await openAppearance(page);
  await panel.getByLabel('Enable custom appearance', { exact: true }).check();
  await panel.getByLabel('Enable Text', { exact: true }).check();
  await panel.getByLabel('Editor text size').fill('30');
  await panel.getByRole('button', { name: 'Close' }).click();
  const row = nativeRow(page, 0);
  const before = await rows(page);
  const scroll = transcriptScroll(page);
  await expect.poll(() => row.evaluate((element) => element.getBoundingClientRect().height))
    .toBeGreaterThan(await scroll.evaluate((element) => element.clientHeight));
  await seek(page, 7);
  await editor.focus();
  await selectText(editor, 0, 0);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await audio(page))[0].playing).toBe(true);
  const ghost = page.locator('[data-babel-helper-ghost-cursor]');
  const pane = await scroll.boundingBox();
  const outerScroll = () => scroll.evaluate((element) => {
    const offsets = [];
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      offsets.push([parent.scrollLeft, parent.scrollTop]);
    }
    return { offsets, window: [window.scrollX, window.scrollY] };
  });
  const beforeOuter = await outerScroll();
  // Before any manual scroll, playback must bring the wrapped text into view.
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(200);
  await expect(ghost).toBeVisible();
  await test.info().attach('oversized-row-follow', { body: await page.screenshot(), contentType: 'image/png' });
  await scroll.evaluate((element) => { element.scrollTop = 2400; });
  await expect(ghost).toBeHidden();
  // Hidden already before the manual scroll is not a fresh geometry sample.
  // Wait for the playback marker to reflect the new viewport, without moving it.
  await expect.poll(() => ghost.evaluate((element) =>
    new DOMMatrixReadOnly(element.style.transform).m42)).toBeLessThan(pane.y);
  expect(await scroll.evaluate((element) => element.scrollTop)).toBe(2400);
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();
  await expect.poll(async () => (await audio(page))[0].playing).toBe(false);
  // Native blur swaps static text for Slate on restore. Inspect the actual
  // restored caret, not a cached overlay transform from the previous layout.
  await expect.poll(() => editor.evaluate((element) => {
    const selection = window.getSelection();
    if (!selection?.isCollapsed || !selection.rangeCount ||
        !element.contains(selection.focusNode)) return Infinity;
    const caret = selection.getRangeAt(0).getBoundingClientRect();
    const viewport = element.closest('[data-transcript-scroll]');
    const bounds = viewport.getBoundingClientRect();
    if (!caret.height || caret.top < bounds.top || caret.bottom > bounds.bottom) return Infinity;
    return Math.abs(caret.top + caret.height / 2 -
      (bounds.top + viewport.clientTop + viewport.clientHeight / 2));
  })).toBeLessThan(180);
  const selection = await textSelection(editor);
  expect(selection[0]).toBeGreaterThan(0);
  expect(selection[1]).toBe(selection[0]);
  expect(await outerScroll()).toEqual(beforeOuter);
  expect(await rows(page)).toEqual(before);
});

test('disabled proportional restore restores the exact caret instead of advancing it', async ({ page, babel }) => {
  await babel.setExtensionSettings('helper', { features: { proportionalCursorRestore: false } });
  await babel.reset();
  await ready(page);
  await seek(page, 0.8);
  const editor = page.locator(TEXT).first();
  await editor.click();
  await editor.press('Home');
  await editor.press('ArrowRight');
  const before = (await textSelection(editor))[0];
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await audio(page))[0].currentTime).toBeGreaterThan(1.4);
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();
  expect((await textSelection(editor))[0]).toBe(before);
});

test('double-click suppression retains the clicked time rather than jumping to a region start', async ({ page }) => {
  await ready(page);
  const point = await pointAt(page, 1.8);
  await page.mouse.dblclick(point.x, point.y);
  await expect.poll(async () => Math.abs((await audio(page))[0].currentTime - 1.8)).toBeLessThan(0.15);
  expect((await audio(page))[0].currentTime).toBeGreaterThan(1.5);
});

test('L loops an Alt-drag audio selection and cancelling releases the loop without editing', async ({ page }) => {
  await ready(page);
  await fitNativeTimeline(page);
  const before = await rows(page);
  const from = await pointAt(page, 0.8);
  const to = await pointAt(page, 2.2);
  await page.keyboard.down('Alt');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 16 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await expect(page.locator(PREVIEW)).toBeVisible();
  await page.keyboard.press('KeyL');
  await expect.poll(async () => (await audio(page))[0].playing).toBe(true);
  await expect.poll(async () => (await audio(page))[0].currentTime).toBeGreaterThan(1.8);
  await expect.poll(async () => (await audio(page))[0].currentTime, { intervals: [30] }).toBeLessThan(1.1);
  await page.keyboard.press('Shift+Digit1');
  await expect.poll(async () => (await audio(page)).map(track => track.playbackRate)).toEqual([1.5, 1.5]);
  await expect.poll(async () => (await audio(page))[0].currentTime).toBeGreaterThan(1.8);
  await expect.poll(async () => (await audio(page))[0].currentTime, { intervals: [30] }).toBeLessThan(1.1);
  expect(await rows(page)).toEqual(before);
  await page.keyboard.press('Escape');
  await expect(page.locator(PREVIEW)).toHaveCount(0);
  // A released loop either pauses natively or permits playback to leave its former bounds.
  await expect.poll(async () => {
    const track = (await audio(page))[0];
    return !track.playing || track.currentTime > 2.35;
  }).toBe(true);
  expect(await rows(page)).toEqual(before);
});

test('Alt+R trims only the current segment to known WAV silence boundaries', async ({ page, babel }) => {
  const state = await babel.state();
  const annotations = state.action.annotations.map((row, index) => index === 0 ? { ...row, startTimeInSeconds: 0, endTimeInSeconds: 2.9 } : row);
  await babel.reset('baseline', { action: { annotations } });
  await ready(page);
  const before = await rows(page);
  await page.locator(TEXT).first().click();
  await page.keyboard.press('Alt+KeyR');
  await assertEdges(page, 0, 0.6, 2.4);
  expect((await rows(page)).slice(1)).toEqual(before.slice(1));
  expect((await rows(page))[0].text).toBe(before[0].text);
});

test('outward trim recovers clipped speech and respects the disabled outward setting', async ({ page, babel }) => {
  const state = await babel.state();
  const annotations = state.action.annotations.map((row, index) => index === 0 ? { ...row, startTimeInSeconds: 1, endTimeInSeconds: 2 } : row);
  await babel.reset('baseline', { action: { annotations } });
  await ready(page);
  await page.locator(TEXT).first().click();
  await page.keyboard.press('Alt+KeyR');
  await assertEdges(page, 0, 0.6, 2.4);
  await babel.setExtensionSettings('helper', { features: { audioTrimOutwardPass: false } });
  await babel.reset('baseline', { action: { annotations } });
  await ready(page);
  await page.locator(TEXT).first().click();
  await page.keyboard.press('Alt+KeyR');
  await assertEdges(page, 0, 1, 2);
});

test('Alt+Shift+R trims both real lanes without changing their transcripts', async ({ page }) => {
  await ready(page);
  const before = await rows(page);
  await page.locator(TEXT).first().click();
  await page.keyboard.press('Alt+Shift+KeyR');
  for (const [index, start, end] of [[0, 0.6, 2.4], [1, 3.6, 4.9], [2, 5.6, 7.4], [3, 8.6, 9.9]]) await assertEdges(page, index, start, end);
  expect((await rows(page)).map((row) => [row.speaker, row.text])).toEqual(before.map((row) => [row.speaker, row.text]));
  await expect(page.locator('#babel-helper-long-task-progress')).toHaveCount(0);
});

test('Alt+C creates an empty native region only over uncovered speech, then D deletes it', async ({ page, babel }) => {
  const state = await babel.state();
  const annotations = state.action.annotations.filter((row) => row.id !== 'row-2');
  await babel.reset('baseline', { action: { annotations } });
  await ready(page, 3);
  await seek(page, 3.8);
  // Deliver the configured shortcut through the browser, never invoke the insert service.
  await page.keyboard.press('Alt+KeyC');
  await expect(page.locator(TEXT)).toHaveCount(4);
  await assertEdges(page, 1, 3.6, 4.9);
  await expect.poll(() => readText(page.locator(TEXT).nth(1))).toBe('');
  await seek(page, 3.8);
  await page.keyboard.press('Alt+KeyC');
  await expect(page.locator(TEXT)).toHaveCount(4);
  // Auto-insert focuses the matching segment; D deletes only outside text entry.
  await expect(page.locator(TEXT).nth(1)).toBeFocused();
  // Move focus without Escape's separate playback-resume behavior.
  await page.locator(ZOOM).focus();
  await expect(page.locator(TEXT).nth(1)).not.toBeFocused();
  await page.keyboard.press('KeyD');
  await expect(page.locator(TEXT)).toHaveCount(3);
  expect((await rows(page)).map((row) => row.text)).toEqual(annotations.map((row) => row.content));
  await seek(page, 11);
  await page.keyboard.press('Alt+KeyC');
  await expect(page.locator(TEXT)).toHaveCount(3);
});

for (const extend of [false, true]) {
  test(`Classic Alt+C ${extend ? 'extends' : 'creates'} an offscreen segment without refocusing the covered other lane`, async ({ page, babel }) => {
    test.skip(Boolean(classicTestOptions.skip), classicTestOptions.skip);
    const state = await babel.state();
    const annotations = state.action.annotations.filter(row => row.id !== 'row-2')
      .map(row => extend && row.id === 'row-1' ? { ...row, endTimeInSeconds: 2.8 }
        : row.id === 'row-3' ? { ...row, startTimeInSeconds: 0.6, endTimeInSeconds: 8 } : row);
    const trailing = Array.from({ length: 50 }, (_, index) => ({
      ...state.action.annotations[2], id: `trailing-${index}`,
      startTimeInSeconds: 10.5 + index * 0.008, endTimeInSeconds: 10.5 + (index + 1) * 0.008
    }));
    await babel.reset('baseline', { action: { annotations: [...annotations, ...trailing] } });
    const options = await babel.options('helper');
    await options.locator('[data-role="editor-mode"]').selectOption('classic');
    await expect(options.locator('[data-role="status"]')).toContainText('Layout applies after you reload the page');
    await options.close();
    await page.reload();
    const inputs = page.locator('textarea[data-babel-classic-input="true"]');
    await expect(inputs).toHaveCount(53);
    await expect.poll(() => page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.tracks
      .filter(track => track.decoded && track.duration === 12).length)).toBe(2);
    await expect(page.locator(HOST)).toHaveCount(2);
    await page.locator(ZOOM).focus();
    await page.keyboard.press('Home');
    await seek(page, 3.8);
    const previousText = await inputs.last().inputValue();
    await inputs.last().focus();
    await page.keyboard.insertText('новый текст');
    await page.locator('[data-transcript-scroll]').evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(inputs.first()).not.toBeInViewport();
    await page.keyboard.press('Alt+KeyC');
    const target = extend ? inputs.first() : inputs.nth(2);
    await expect(inputs).toHaveCount(extend ? 53 : 54);
    await expect(page.locator('#babel-helper-long-task-progress')).toHaveCount(0);
    await expect(target).toBeFocused();
    await expect(target).toBeInViewport();
    await page.keyboard.insertText('фокус');
    await expect(target).toHaveValue(extend ? annotations[0].content + 'фокус' : 'фокус');
    await expect(inputs.last()).toHaveValue('новый текст' + previousText);
    await expect(page.locator('tr[data-annotation-id="row-3"] textarea'))
      .toHaveValue(state.action.annotations.find(row => row.id === 'row-3').content);
    if (extend) {
      // Text entry and the structural merge retain their separate native Undo steps.
      await page.locator('button[aria-label="Undo"]').click();
      await expect(target).toHaveValue(annotations[0].content);
      await page.locator('button[aria-label="Undo"]').click();
      await expect(inputs).toHaveCount(54);
      await expect(page.locator('tr[data-annotation-id="row-1"] textarea')).toHaveValue(annotations[0].content);
      await page.locator('button[aria-label="Redo"]').click();
      await expect(inputs).toHaveCount(53);
      await expect(inputs.first()).toHaveValue(annotations[0].content);
    }
    await test.info().attach('classic-alt-c-focus', { body: await page.screenshot(), contentType: 'image/png' });
  });
}

test('Classic Tab centers the destination for focused and ghost lane switches without scrolling the page', async ({ page, babel }) => {
  test.skip(Boolean(classicTestOptions.skip), classicTestOptions.skip);
  const { action } = await babel.state();
  const source = { ...action.annotations[0], endTimeInSeconds: 12 };
  const destination = { ...action.annotations[2], startTimeInSeconds: 7.5, endTimeInSeconds: 11 };
  const filler = Array.from({ length: 70 }, (_, index) => ({
    ...action.annotations[1], id: `tab-filler-${index}`,
    startTimeInSeconds: index < 50 ? 1 + index * 0.1 : 11 + (index - 50) * 0.02,
    endTimeInSeconds: index < 50 ? 1.05 + index * 0.1 : 11.01 + (index - 50) * 0.02
  }));
  await babel.reset('baseline', { action: { annotations: [source, destination, ...filler] } });
  const options = await babel.options('helper');
  await options.locator('[data-role="editor-mode"]').selectOption('classic');
  await expect(options.locator('[data-role="status"]')).toContainText('Layout applies after you reload the page');
  await options.close();
  await page.reload();
  const first = page.locator('tr[data-annotation-id="row-1"] textarea');
  const target = page.locator('tr[data-annotation-id="row-3"] textarea');
  await expect(first).toHaveValue(source.content);
  await expect.poll(() => page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.tracks
    .filter(track => track.decoded && track.duration === 12).length)).toBe(2);
  await expect(page.locator(HOST)).toHaveCount(2);
  await page.locator(ZOOM).focus();
  await page.keyboard.press('Home');
  await seek(page, 8);
  await first.focus();
  // Focused Tab reuses the lane projections established by the Escape workflow.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-babel-helper-ghost-cursor]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(first).toBeFocused();
  const outerScroll = () => page.locator('[data-transcript-scroll]').evaluate(element => {
    const offsets = [];
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      offsets.push([parent.scrollLeft, parent.scrollTop]);
    }
    return { offsets, window: [window.scrollX, window.scrollY] };
  });
  const before = await outerScroll();
  const centerError = () => target.evaluate(input => {
    const viewport = input.closest('[data-transcript-scroll]');
    const bounds = viewport.getBoundingClientRect(), row = input.closest('tr').getBoundingClientRect();
    const header = viewport.querySelector('thead').getBoundingClientRect().height;
    return Math.abs(row.top + row.height / 2 - (bounds.top + viewport.clientTop +
      header / 2 + viewport.clientHeight / 2));
  });
  await expect(target).not.toBeInViewport();
  await page.keyboard.press('Tab');
  await expect(target).toBeFocused();
  await expect.poll(centerError).toBeLessThan(3);
  expect(await outerScroll()).toEqual(before);

  await page.keyboard.press('Tab');
  await expect(first).toBeFocused();
  await page.keyboard.press('Escape');
  const ghost = page.locator('[data-babel-helper-ghost-cursor]');
  await expect(ghost).toBeVisible();
  await page.keyboard.press('Tab');
  await expect.poll(centerError).toBeLessThan(3);
  await expect(ghost).toBeVisible();
  await expect(target).not.toBeFocused();
  expect(await outerScroll()).toEqual(before);
  await page.getByRole('button', { name: 'Pause all tracks', exact: true }).click();
  await test.info().attach('classic-tab-centered', { body: await page.screenshot(), contentType: 'image/png' });
});

test('Classic paused focus and playback use the same segment center', async ({ page, babel }) => {
  test.skip(Boolean(classicTestOptions.skip), classicTestOptions.skip);
  const { action } = await babel.state();
  const targetAnnotation = { ...action.annotations[0], startTimeInSeconds: 4, endTimeInSeconds: 10 };
  const filler = Array.from({ length: 70 }, (_, index) => ({
    ...action.annotations[2], id: `center-filler-${index}`,
    startTimeInSeconds: index < 50 ? index * 0.05 : 10.5 + (index - 50) * 0.05,
    endTimeInSeconds: index < 50 ? index * 0.05 + 0.04 : 10.54 + (index - 50) * 0.05
  }));
  // Keep Alt+C on the covered target: uncovered speech on the other lane
  // would create a second destination while we measure this row's center.
  await babel.reset('baseline', { action: { annotations: [targetAnnotation, ...filler] },
    audio: { voicedWindows: { 'speaker-2': [] } } });
  const options = await babel.options('helper');
  await options.locator('[data-role="editor-mode"]').selectOption('classic');
  await expect(options.locator('[data-role="status"]')).toContainText('Layout applies after you reload the page');
  await options.close();
  await page.reload();
  const target = page.locator('tr[data-annotation-id="row-1"] textarea');
  const viewport = page.locator('[data-transcript-scroll]');
  await expect(target).toHaveValue(targetAnnotation.content);
  await expect.poll(() => page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.tracks
    .filter(track => track.decoded && track.duration === 12).length)).toBe(2);
  await expect(page.locator(HOST)).toHaveCount(2);
  await page.locator(ZOOM).focus();
  await page.keyboard.press('Home');
  await seek(page, 6);
  await page.keyboard.press('Alt+KeyC');
  await expect(target).toBeFocused();
  const geometry = () => target.evaluate(input => {
    const row = input.closest('tr').getBoundingClientRect();
    const viewport = input.closest('[data-transcript-scroll]');
    const bounds = viewport.getBoundingClientRect();
    const header = viewport.querySelector('thead').getBoundingClientRect().height;
    return { scrollTop: viewport.scrollTop,
      error: row.top + row.height / 2 - (bounds.top + viewport.clientTop + (header + viewport.clientHeight) / 2) };
  });
  await expect.poll(async () => Math.abs((await geometry()).error)).toBeLessThan(1);
  const paused = await geometry();
  await page.getByRole('button', { name: 'Play all tracks', exact: true }).click();
  await expect.poll(async () => Math.abs((await geometry()).error)).toBeLessThan(1);
  await page.getByRole('button', { name: 'Pause all tracks', exact: true }).click();
  expect(Math.abs((await geometry()).scrollTop - paused.scrollTop)).toBeLessThan(1);
  await page.keyboard.press('Alt+KeyC');
  await expect(target).toBeFocused();
  await expect.poll(async () => Math.abs((await geometry()).scrollTop - paused.scrollTop)).toBeLessThan(1);
  await test.info().attach('classic-stable-center', { body: await viewport.screenshot(), contentType: 'image/png' });
});

test('auto segmentation splits known long silence and aligns text using genuine Gold L0 timing', async ({ page, babel }) => {
  // Gold 0.4 times a task with downloaded, tested local models or on its Remote GPU. This spec is
  // about Helper's use of Gold's timing, so it takes the Remote GPU: the scenario server's shared
  // E2E coordinator answers genuine CTC timing for the task's Original audio.
  await babel.setExtensionSettings('gold', { executionLocation: 'remote', backendBaseUrl: babel.apiURL, l0CustomBaseUrl: babel.apiURL,
    audioEnhancementBaseUrl: babel.apiURL });
  const state = await babel.state();
  const lane = state.action.annotations.filter((row) => row.processedRecordingId === 'speaker-1');
  const otherLane = state.action.annotations.filter((row) => row.processedRecordingId !== 'speaker-1');
  const fullText = lane.map((row) => row.content).join(' ');
  await babel.reset('baseline', {
    action: { annotations: [{ ...lane[0], startTimeInSeconds: 0, endTimeInSeconds: 5.2, content: fullText }, ...otherLane] },
    audio: { voicedWindows: { 'speaker-1': [[0.6, 2], [3.5, 4.9]] } }
  });
  await ready(page, 3);
  await page.locator('#babel-gold-drafting-magic-button').hover();
  await expect(page.locator('.bgd-timing-hover-panel')).toHaveAttribute('data-status', 'available', { timeout: 120000 });
  await page.locator(TEXT).first().click();
  await page.keyboard.press('Alt+Shift+KeyS');
  await expect(page.locator(TEXT)).toHaveCount(4, { timeout: 30000 });
  await assertEdges(page, 0, 0.6, 2);
  await assertEdges(page, 1, 3.5, 4.9);
  await expect.poll(async () => (await rows(page)).slice(0, 2).map((row) => row.text).join(' ').replace(/\s+/g, ' ').trim()).toBe(fullText);
  await expect.poll(() => page.evaluate(() => window.__BABEL_E2E__.snapshot().annotations
    .filter(annotation => annotation.processedRecordingId === 'speaker-1')
    .sort((left, right) => left.startTimeInSeconds - right.startTimeInSeconds)
    .map(annotation => annotation.content).join(' ').replace(/\s+/g, ' ').trim())).toBe(fullText);
  await expect(page.locator('#babel-helper-long-task-progress')).toHaveCount(0);
  expect((await rows(page)).slice(2).map((row) => row.text)).toEqual(otherLane.map((row) => row.content));
  await test.info().attach('silence-segmented-native-waveforms', { body: await page.screenshot(), contentType: 'image/png' });
});
