import { test, expect } from '@nominy/babel-extension-e2e/test';
import { enableOnlyLinterRules } from './helper-editing-utils.mjs';
import { classicTestOptions } from '../fixtures/classic-capture.mjs';
import {
  CUT_PREVIEW, MAGNIFIER, ROW_EDITOR, altDragWaveform, annotations, clickGuideAction, clickMinimap, clickToolbarUndo,
  dragRegionEdge, editorText, expectGuideHidden, expectQuestComplete, expectTaskRestored, fitNativeTimeline, focusRow,
  holdRegionEdge, installGracefulStop, installGuideDiagnostics, leaveText, openHelperPopup, openHotkeys, placeCaret,
  playbackState, pressChord, pressShortcut, progress, readGuide, readQuestProgress, readStorage, rowEditor, shortcutActions,
  seedQuestProgress, selectWord, setEditorMode, taskFacts, taskReady, timelineReady, togglePlayback, traceGuide, tryUndo,
  undoUntilComplete, waitForGuide, waitForStep, waveformPoint, zoomMax
} from './quest-utils.mjs';

test.use({ extensions: ['helper'] });
installGracefulStop(test);
installGuideDiagnostics(test);

const CTRL_Z = (page) => () => pressChord(page, 'Control+KeyZ');
const TOOLBAR_UNDO = (page) => () => clickToolbarUndo(page);
const rowFocused = (page) => page.evaluate((selector) => Boolean(document.activeElement?.matches(selector)), ROW_EDITOR);
/** Waits until playback has advanced `seconds` from now (the condition, not a sleep). */
async function playFor(page, seconds) {
  const start = (await playbackState(page)).time;
  await expect.poll(async () => (await playbackState(page)).time - start, { message: `Playback must advance ${seconds}s` }).toBeGreaterThanOrEqual(seconds);
}

/** Fresh task (optionally overridden / in another editor mode) with `questId` active at step 0. */
async function begin({ page, babel, context }, questId, { scenario = 'baseline', overrides = {}, mode = 'native', settings = {}, startupDialog = false } = {}) {
  await babel.setExtensionSettings('helper', { features: { audioEnhancement: false }, ...settings });
  await babel.reset(scenario, overrides);
  if (mode !== 'native') await setEditorMode(babel, page, mode);
  await taskReady(page);
  // Helper's startup check still opens on a failed feature check; the guide waits until it closes.
  if (startupDialog) await page.getByRole('button', { name: 'Continue anyway', exact: true }).click();
  await seedQuestProgress(babel, context, { activeQuestId: questId });
  const model = await waitForGuide(page, { kind: 'step', quest: questId });
  progress(`${questId} started: ${JSON.stringify(model)}`);
  return model;
}

/** Baseline annotations with per-id field overrides. */
async function rowsWith(babel, changes) {
  const { action } = await babel.state();
  return { action: { annotations: action.annotations.map((row) => ({ ...row, ...changes[row.id] })) } };
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

test('harness smoke: Helper loads the task and the row editor is interactive', async ({ page }) => {
  progress('task ready');
  await taskReady(page, 4);
  const before = await annotations(page);
  progress('type into row 1');
  const editor = await focusRow(page, 0);
  const text = await editorText(editor);
  await placeCaret(page, 0, text.length);
  await page.keyboard.insertText(' Ок');
  await expect.poll(async () => (await annotations(page)).find((row) => row.id === 'row-1').content).toBe(`${text} Ок`);
  progress('toolbar undo');
  await leaveText(page);
  await clickToolbarUndo(page);
  await expectTaskRestored(page, before);
});

test('harness gestures: storage, chords, selection, waveform, minimap, toolbar', async ({ page, context, babel }) => {
  await taskReady(page, 4);
  progress('quest storage round trip');
  const seeded = await seedQuestProgress(babel, context, { xp: 0 });
  expect(await readQuestProgress(babel, context)).toEqual(seeded);
  await expectGuideHidden(page);

  progress('right shift chord and shortcut catalog');
  await focusRow(page, 0);
  await pressChord(page, 'ShiftRight+ArrowRight');
  await expect(rowEditor(page, 1)).toBeFocused();
  await pressShortcut(page, 'row.previous');
  await expect(rowEditor(page, 0)).toBeFocused();
  expect(await selectWord(page, 0, 'тестовая')).toEqual([12, 20]);

  progress('alt drag preview');
  await leaveText(page);
  await timelineReady(page);
  await fitNativeTimeline(page);
  const before = await annotations(page);
  await altDragWaveform(page, 1, 1.6);
  await expect(page.locator(CUT_PREVIEW)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator(CUT_PREVIEW)).toHaveCount(0);

  progress('hold and drag region edge');
  await holdRegionEdge(page, { side: 'right' });
  await expectTaskRestored(page, before);
  await dragRegionEdge(page, { side: 'right', to: 2.2 });
  await expect.poll(async () => Math.abs((await annotations(page)).find((row) => row.id === 'row-1').endTimeInSeconds - 2.2)).toBeLessThan(0.12);
  await clickToolbarUndo(page);
  await expectTaskRestored(page, before);
  await expect(page.locator(MAGNIFIER)).toHaveCount(0);

  progress('minimap and hotkeys');
  await zoomMax(page);
  const scroll = page.locator('[part="scroll"]').first();
  await clickMinimap(page, 0.8);
  await expect.poll(() => scroll.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  const dialog = await openHotkeys(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

// ---------------------------------------------------------------------------
// Safe quests
// ---------------------------------------------------------------------------

test('quest esc-pause: paused with caret in text, Esc plays then Esc pauses back into text', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'esc-pause');
  await waitForStep(page, 'esc-first');
  await placeCaret(page, 0, 6);
  await traceGuide(page, 'caret in row 1, paused');
  await pressShortcut(page, 'focus.toggle');
  await waitForStep(page, 'esc-second');
  await expect.poll(async () => (await playbackState(page)).playing).toBe(true);
  await traceGuide(page, 'after first Esc');
  // A user hears a moment of audio before pausing; the ghost caret needs playback to run.
  await playFor(page, 1);
  await traceGuide(page, 'after 1s of playback');
  await pressShortcut(page, 'focus.toggle');
  await expectQuestComplete(page, babel, context, 'esc-pause');
  await expect.poll(async () => (await playbackState(page)).playing).toBe(false);
  await expect.poll(() => rowFocused(page), { message: 'The caret must be back in a row editor' }).toBe(true);
});

test('quest esc-pause: started while playing, the first Esc pauses and counts', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'esc-pause');
  await leaveText(page);
  await togglePlayback(page);
  await expect.poll(async () => (await playbackState(page)).playing).toBe(true);
  await waitForStep(page, 'esc-first');
  await playFor(page, 1);
  await traceGuide(page, 'playing 1s, no caret');
  await pressShortcut(page, 'focus.toggle');
  await waitForStep(page, 'esc-second');
  await expect.poll(async () => (await playbackState(page)).playing).toBe(false);
  await traceGuide(page, 'after first Esc');
  await pressShortcut(page, 'focus.toggle');
  await expectQuestComplete(page, babel, context, 'esc-pause');
  await expect.poll(async () => (await playbackState(page)).playing).toBe(true);
  await togglePlayback(page);
});

test('quest esc-pause: a second Esc right after the first pauses at once and finishes the quest', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'esc-pause');
  await placeCaret(page, 0, 6);
  await pressShortcut(page, 'focus.toggle');
  await waitForStep(page, 'esc-second');
  // Immediately, before the ghost caret exists (what a user double-tapping does).
  await pressShortcut(page, 'focus.toggle');
  await expectQuestComplete(page, babel, context, 'esc-pause');
  expect((await playbackState(page)).playing).toBe(false);
  expect(await rowFocused(page)).toBe(true);
});

// The speed keys a user kept on characters only (Shift+2 / Shift+1): the caret in text blocks them.
const TYPING_SPEED_KEYS = {
  'playback.slower': [{ code: 'Digit2', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false }],
  'playback.faster': [{ code: 'Digit1', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false }],
};

test('quest playback-speed: blocked in text, leave-text fix, slower, faster, speed restored', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'playback-speed', { settings: { shortcuts: TYPING_SPEED_KEYS } });
  await placeCaret(page, 0, 3);
  const blocked = await waitForStep(page, 'speed-change', { status: 'blocked' });
  expect(blocked.blocker).toBeTruthy();
  expect(blocked.actions).toContain('leave-text');
  await clickGuideAction(page, 'leave-text');
  await waitForStep(page, 'speed-change', { status: 'ready' });
  expect(await rowFocused(page)).toBe(false);
  const rate0 = (await playbackState(page)).rate;
  await pressShortcut(page, 'playback.slower', TYPING_SPEED_KEYS);
  await waitForStep(page, 'speed-back');
  expect((await playbackState(page)).rate).toBeLessThan(rate0);
  await pressShortcut(page, 'playback.faster', TYPING_SPEED_KEYS);
  await expectQuestComplete(page, babel, context, 'playback-speed');
  expect((await playbackState(page)).rate).toBe(rate0);
});

test('quest playback-speed: the default Alt speed keys work in text, slower, faster, speed restored', async ({ page, babel, context }) => {
  const keys = Object.fromEntries((await shortcutActions())
    .filter(action => action.id === 'playback.slower' || action.id === 'playback.faster')
    .map(action => [action.id, action.defaults.filter(binding => binding.altKey)]));
  expect(keys['playback.slower']).toHaveLength(1);
  expect(keys['playback.faster']).toHaveLength(1);
  await begin({ page, babel, context }, 'playback-speed');
  await placeCaret(page, 0, 3);
  // The caret reaches the guide's live state after the step first renders.
  const inText = await waitForGuide(page, { kind: 'step', step: 'speed-change', status: 'ready', hint: /не печатает символ/ });
  expect(inText.blocker).toBeNull();
  const rate0 = (await playbackState(page)).rate;
  await pressShortcut(page, 'playback.slower', keys);
  await waitForStep(page, 'speed-back');
  expect((await playbackState(page)).rate).toBeLessThan(rate0);
  expect(await rowFocused(page)).toBe(true);
  await pressShortcut(page, 'playback.faster', keys);
  await expectQuestComplete(page, babel, context, 'playback-speed');
  expect((await playbackState(page)).rate).toBe(rate0);
  expect(await rowFocused(page)).toBe(true);
});

test('quest rewind: after seeking past 2s, Alt+X rewinds and completes', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'rewind');
  await timelineReady(page);
  await fitNativeTimeline(page);
  const point = await waveformPoint(page, 3);
  await page.mouse.click(point.x, point.y);
  await expect.poll(async () => (await playbackState(page)).time).toBeGreaterThan(2);
  await waitForStep(page, 'rewind', { status: 'ready' });
  const from = (await playbackState(page)).time;
  await pressShortcut(page, 'playback.rewind');
  await expectQuestComplete(page, babel, context, 'rewind');
  expect((await playbackState(page)).time).toBeLessThan(from - 0.05);
});

test('quest segment-nav: Right Shift+Right then Right Shift+Left', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'segment-nav');
  await focusRow(page, 0);
  await waitForStep(page, 'nav-first');
  await pressShortcut(page, 'row.next');
  await expect(rowEditor(page, 1)).toBeFocused();
  await waitForStep(page, 'nav-back');
  await pressShortcut(page, 'row.previous');
  await expect(rowEditor(page, 0)).toBeFocused();
  await expectQuestComplete(page, babel, context, 'segment-nav');
});

test('quest speakers: two-speaker task, Alt+1 then Alt+` completes', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'speakers');
  await leaveText(page);
  await waitForStep(page, 'speaker-one', { status: 'ready' });
  await pressShortcut(page, 'speaker.1');
  await waitForStep(page, 'speaker-reset');
  await pressShortcut(page, 'speaker.reset');
  await expectQuestComplete(page, babel, context, 'speakers');
});

test('quest speakers: one-speaker task shows the two-or-more-speakers blocker', async ({ page, babel, context }) => {
  const { action } = await babel.state();
  const track = action.transcriptionChunkProcessedRecordings[0];
  const overrides = {
    audio: { laneCount: 1 },
    action: {
      transcriptionChunkProcessedRecordings: [track],
      // Object overrides merge; null the absent lane's URL so Babel does not request it.
      processedRecordingUriMap: { [action.transcriptionChunkProcessedRecordings[1].chunkedProcessedRecordingId]: null },
      annotations: action.annotations.filter((row) => row.processedRecordingId === track.processedRecordingId)
    }
  };
  // One lane fails Helper's "Reset to L1/L0" check, so the startup dialog opens over the task.
  await begin({ page, babel, context }, 'speakers', { overrides, startupDialog: true });
  const model = await waitForStep(page, 'speaker-one', { status: 'blocked' });
  expect(model.blocker).toMatch(/двух спикеров/);
});

test('quest hotkeys-help: open Babel Hotkeys, close it', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'hotkeys-help');
  await waitForStep(page, 'hotkeys-open');
  const dialog = await openHotkeys(page);
  await waitForStep(page, 'hotkeys-close');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expectQuestComplete(page, babel, context, 'hotkeys-help');
});

test('quest minimap: a click far from the current time completes', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'minimap');
  await timelineReady(page);
  await waitForStep(page, 'minimap', { status: 'ready' });
  await clickMinimap(page, 0.8);
  await expectQuestComplete(page, babel, context, 'minimap');
});

test('quest cut-preview: Alt+drag with caret in text, loop, cancel', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'cut-preview');
  await timelineReady(page);
  await fitNativeTimeline(page);
  await focusRow(page, 0);
  await waitForStep(page, 'preview');
  await altDragWaveform(page, 1, 1.6);
  await expect(page.locator(CUT_PREVIEW)).toBeVisible();
  const loop = await waitForStep(page, 'preview-loop');
  progress(`preview-loop after Alt+drag from text (inText=${await rowFocused(page)}): ${JSON.stringify(loop)}`);
  if (loop.status === 'blocked') {
    expect(loop.actions).toContain('leave-text');
    await clickGuideAction(page, 'leave-text');
    await waitForStep(page, 'preview-loop', { status: 'ready' });
  }
  await pressShortcut(page, 'preview.loop');
  await waitForStep(page, 'preview-clear');
  await pressShortcut(page, 'preview.cancel');
  await expect(page.locator(CUT_PREVIEW)).toHaveCount(0);
  await expectQuestComplete(page, babel, context, 'cut-preview');
  if ((await playbackState(page)).playing) await togglePlayback(page);
});

test('quest magnifier: holding an edge without moving completes with no task change', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'magnifier');
  await timelineReady(page);
  await fitNativeTimeline(page);
  const before = await annotations(page);
  await waitForStep(page, 'lens');
  await holdRegionEdge(page, { side: 'right' });
  await expectQuestComplete(page, babel, context, 'magnifier');
  await expectTaskRestored(page, before);
});

test('quest magnifier: dragging an edge needs an undo; toolbar Undo restores and completes', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'magnifier');
  await timelineReady(page);
  await fitNativeTimeline(page);
  const before = await annotations(page);
  await waitForStep(page, 'lens');
  await dragRegionEdge(page, { side: 'right', to: 2.2 });
  const undo = await waitForStep(page, 'undo');
  expect(undo.remaining, '.remaining stays empty until a touched row changes').toBeNull();
  await undoUntilComplete(page, 'magnifier', TOOLBAR_UNDO(page), { before });
  await expectQuestComplete(page, babel, context, 'magnifier');
  await expectTaskRestored(page, before);
});

// ---------------------------------------------------------------------------
// Undoable quests
// ---------------------------------------------------------------------------

for (const mode of ['native', 'classic']) {
  for (const route of ['ctrl-z', 'toolbar']) {
    test(`quest text-move (${mode}): Alt+] then undo by ${route}`, async ({ page, babel, context }) => {
      test.skip(mode === 'classic' && Boolean(classicTestOptions.skip), classicTestOptions.skip);
      await begin({ page, babel, context }, 'text-move', { mode });
      const before = await annotations(page);
      const text = await editorText(rowEditor(page, 0));
      const caret = text.lastIndexOf(' ') + 1;
      await placeCaret(page, 0, caret);
      await waitForStep(page, 'move', { status: 'ready' });
      await pressShortcut(page, 'text.next');
      const undo = await waitForStep(page, 'undo');
      progress(`after move: ${JSON.stringify(undo)}`);
      expect(taskFacts(await annotations(page))).not.toEqual(taskFacts(before));
      if (route === 'ctrl-z') {
        // The user keeps the caret in the source row and presses Ctrl+Z.
        if (!await rowFocused(page)) await placeCaret(page, 0, Math.min(caret, (await editorText(rowEditor(page, 0))).length));
        const remaining = await undoUntilComplete(page, 'text-move', CTRL_Z(page), { before });
        progress(`ctrl-z remaining trail: ${JSON.stringify(remaining)}`);
      } else {
        await leaveText(page);
        const remaining = await undoUntilComplete(page, 'text-move', TOOLBAR_UNDO(page), { before });
        progress(`toolbar remaining trail: ${JSON.stringify(remaining)}`);
        if (mode === 'native') {
          // Between presses the guide says part is back; before the first press it says nothing.
          expect(remaining[0]).toBeNull();
          expect(remaining.length, 'native text-move should need more than one toolbar Undo').toBeGreaterThan(1);
          for (const text of remaining.slice(1)) expect(text).toMatch(/Часть уже вернулась/);
        }
      }
      await expectQuestComplete(page, babel, context, 'text-move');
      await expectTaskRestored(page, before);
    });
  }
}

test('quest skaz: select a word, type 2 and 5, Ctrl+Z in the row restores', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'skaz');
  const before = await annotations(page);
  await waitForStep(page, 'convert', { status: 'blocked' });
  await selectWord(page, 0, 'тестовая');
  await waitForGuide(page, { kind: 'step', step: 'convert', instruction: /цифрами/ });
  await page.keyboard.type('2');
  await page.keyboard.type('5');
  const undo = await waitForStep(page, 'undo');
  progress(`after typing 25: ${JSON.stringify(undo)} text=${JSON.stringify(await editorText(rowEditor(page, 0)))}`);
  const remaining = await undoUntilComplete(page, 'skaz', CTRL_Z(page), { before });
  progress(`ctrl-z remaining trail: ${JSON.stringify(remaining)}`);
  await expectQuestComplete(page, babel, context, 'skaz');
  await expectTaskRestored(page, before);
});

test('quest merge: Alt+Shift+Down, Ctrl+Z with caret in text is recorded, toolbar Undo completes', async ({ page, babel, context }, testInfo) => {
  await begin({ page, babel, context }, 'merge');
  const before = await annotations(page);
  await placeCaret(page, 0, 3);
  await waitForStep(page, 'merge', { status: 'ready' });
  await pressShortcut(page, 'row.mergeNext');
  const undo = await waitForStep(page, 'undo');
  progress(`after merge: ${JSON.stringify(undo)}`);
  await expect(page.locator(ROW_EDITOR)).toHaveCount(3);
  if (!await rowFocused(page)) await placeCaret(page, 0, 3);
  const changed = await tryUndo(page, CTRL_Z(page));
  const afterCtrlZ = await traceGuide(page, `Ctrl+Z in text changed task: ${changed}`);
  testInfo.annotations.push({ type: 'ctrl-z-in-text', description: JSON.stringify({ changed, guide: afterCtrlZ, rows: taskFacts(await annotations(page)) }) });
  if (afterCtrlZ?.kind !== 'complete') {
    await leaveText(page);
    await undoUntilComplete(page, 'merge', TOOLBAR_UNDO(page), { before });
  }
  await expectQuestComplete(page, babel, context, 'merge');
  await expectTaskRestored(page, before);
});

test('quest cut-commit: a selection shorter than 1s shows a blocker and Shift+S explains itself', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'cut-commit');
  await timelineReady(page);
  await fitNativeTimeline(page);
  const before = await annotations(page);
  const preview = await waitForStep(page, 'preview');
  progress(`preview step: ${JSON.stringify(preview)}`);
  expect(`${preview.instruction} ${preview.hint}`).toMatch(/длиннее секунды/);
  await altDragWaveform(page, 1, 1.6);
  const blocked = await waitForStep(page, 'commit', { status: 'blocked' });
  progress(`short selection: ${JSON.stringify(blocked)}`);
  expect(blocked.blocker).toBeTruthy();
  await pressShortcut(page, 'preview.commit');
  let model;
  await expect.poll(async () => {
    model = await readGuide(page);
    return model?.step === 'commit' && Boolean(model.note || model.blocker);
  }, { message: 'After a refused Shift+S the guide must still explain why (note or blocker)' }).toBe(true)
    .catch((error) => { error.message += `\nGuide: ${JSON.stringify(model)}`; throw error; });
  progress(`short cut refused: ${JSON.stringify(model)}`);
  expect(taskFacts(await annotations(page))).toEqual(taskFacts(before));
});

test('quest cut-commit: Alt+drag inside a row, Shift+S, toolbar Undo until restored', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'cut-commit');
  await timelineReady(page);
  await fitNativeTimeline(page);
  const before = await annotations(page);
  await waitForStep(page, 'preview');
  // Helper commits only selections of at least 1s (CUT_PREVIEW_MIN_SECONDS); row 1 spans 0.5-2.5s.
  await altDragWaveform(page, 0.8, 2.2);
  const commit = await waitForStep(page, 'commit');
  if (commit.status === 'blocked' && commit.actions.includes('leave-text')) await clickGuideAction(page, 'leave-text');
  await waitForStep(page, 'commit', { status: 'ready' });
  await pressShortcut(page, 'preview.commit');
  await expect.poll(async () => JSON.stringify(taskFacts(await annotations(page))), {
    message: 'Shift+S must cut the row (task rows unchanged)'
  }).not.toBe(JSON.stringify(taskFacts(before))).catch(async (error) => {
    error.message += `\nPreview still shown: ${await page.locator(CUT_PREVIEW).count()}; focus: ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 160))}`;
    throw error;
  });
  await traceGuide(page, `rows after cut: ${JSON.stringify(taskFacts(await annotations(page)))}`);
  const undo = await waitForStep(page, 'undo');
  progress(`after cut: ${JSON.stringify(undo)}`);
  expect(taskFacts(await annotations(page))).not.toEqual(taskFacts(before));
  const remaining = await undoUntilComplete(page, 'cut-commit', TOOLBAR_UNDO(page), { before });
  progress(`toolbar remaining trail: ${JSON.stringify(remaining)}`);
  await expectQuestComplete(page, babel, context, 'cut-commit');
  await expectTaskRestored(page, before);
});

test('quest trim: Alt+R on a row with silence at both edges, toolbar Undo restores', async ({ page, babel, context }) => {
  // Speaker 1 is voiced over 0.6-2.4s; widen row 1 so trimming has visible silence to remove.
  await begin({ page, babel, context }, 'trim', { overrides: await rowsWith(babel, { 'row-1': { startTimeInSeconds: 0.2, endTimeInSeconds: 3 } }) });
  await timelineReady(page);
  const before = await annotations(page);
  await placeCaret(page, 0, 3);
  await waitForStep(page, 'trim', { status: 'ready' });
  await pressShortcut(page, 'timeline.trimCurrent');
  const undo = await waitForStep(page, 'undo');
  progress(`after trim: ${JSON.stringify(undo)}`);
  const trimmed = (await annotations(page)).find((row) => row.id === 'row-1');
  expect(trimmed.startTimeInSeconds).toBeGreaterThan(0.2);
  expect(trimmed.endTimeInSeconds).toBeLessThan(3);
  await leaveText(page);
  await undoUntilComplete(page, 'trim', TOOLBAR_UNDO(page), { before });
  await expectQuestComplete(page, babel, context, 'trim');
  await expectTaskRestored(page, before);
});

test('quest lint-fix: Alt+F fixes a dash, Ctrl+Z in the row restores', async ({ page, babel, context }) => {
  await enableOnlyLinterRules(babel, ['unicode-dashes']);
  await begin({ page, babel, context }, 'lint-fix', { overrides: await rowsWith(babel, { 'row-1': { content: 'Первый — ряд.' } }) });
  const before = await annotations(page);
  await placeCaret(page, 0, 3);
  await waitForStep(page, 'fix', { status: 'ready' });
  await pressShortcut(page, 'lint.current');
  const undo = await waitForStep(page, 'undo');
  progress(`after fix: ${JSON.stringify(undo)}`);
  await expect.poll(async () => (await annotations(page)).find((row) => row.id === 'row-1').content).toBe('Первый - ряд.');
  const remaining = await undoUntilComplete(page, 'lint-fix', CTRL_Z(page), { before });
  progress(`ctrl-z remaining trail: ${JSON.stringify(remaining)}`);
  await expectQuestComplete(page, babel, context, 'lint-fix');
  await expectTaskRestored(page, before);
});

test('quest find-replace: practice rule fix, popup Run all, Undo last run, rule removed', async ({ page, babel, context }) => {
  await begin({ page, babel, context }, 'find-replace');
  const before = await annotations(page);
  const blocked = await waitForStep(page, 'run', { status: 'blocked' });
  expect(blocked.actions).toContain('practice-rule');
  await clickGuideAction(page, 'practice-rule');
  const ready = await waitForStep(page, 'run', { status: 'ready' });
  progress(`practice rule added: ${JSON.stringify(ready)}`);
  const practiceRules = async () => JSON.stringify(await readStorage(babel, context, 'babelHelperReplacementRules') ?? null)
    .match(/babel-helper-quest-practice-[\w-]+/g) ?? [];
  await expect.poll(practiceRules).toHaveLength(1);

  const popup = await openHelperPopup(babel, context, page);
  await popup.getByRole('button', { name: 'Run all', exact: true }).click();
  await expect(popup.locator('#result')).toContainText(/segments? changed/);
  const undo = await waitForStep(page, 'undo');
  progress(`after Run all: ${JSON.stringify(undo)}`);
  expect(taskFacts(await annotations(page))).not.toEqual(taskFacts(before));
  await expect(popup.getByRole('button', { name: 'Undo last run', exact: true })).toBeEnabled();
  await popup.getByRole('button', { name: 'Undo last run', exact: true }).click();
  await expect(popup.locator('#result')).toContainText(/restored/);
  await popup.close();
  await page.bringToFront();
  await expectQuestComplete(page, babel, context, 'find-replace');
  await expectTaskRestored(page, before);
  await expect.poll(practiceRules, { message: 'The practice rule must be removed after the quest' }).toHaveLength(0);
});
