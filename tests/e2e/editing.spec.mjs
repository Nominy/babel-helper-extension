import { saved } from '@nominy/babel-extension-e2e/native-helpers';
import { test, expect } from '@nominy/babel-extension-e2e/test';
import { editors, row, rowMenu, ready, fillText, readText, selectText, textSelection, caret, lane, enableOnlyLinterRules, lintStatus } from './helper-editing-utils.mjs';
import { selectedAudioReady } from './native-audio-utils.mjs';

// Canonical src/features/registry.ts setting keys -> executable browser scenario titles.
export const featureScenarios = {
  selectedNumberToSkaz: ['selectedNumberToSkaz: digit replacement and numeric expansion preserve surrounding text'],
  textMove: ['textMove: adjacent transfers preserve the other speaker and controlled values'],
  rowActions: ['rowActions: merge both directions and delete only outside typing', 'rowActions: right Shift navigation starts the adjacent editor at zero'],
  disableNativeArrowSeek: ['disableNativeArrowSeek: arrows move the caret without changing the active segment'],
  focusToggle: ['focusToggle: escape blurs and restores the remembered editing selection'],
  proportionalCursorRestore: ['proportionalCursorRestore: Tab moves the ghost cursor between speaker lanes'],
  quickRegionAutocomplete: ['quickRegionAutocomplete: wrap selected text with a native style tag', 'quickRegionAutocomplete: Backspace removes one tag part but protects foreign speech'],
  speakerWorkflowHotkeys: ['speakerWorkflowHotkeys: switch isolates the editing lane and reset restores both'],
  customLinter: ['customLinter: current and all-row fixes have distinct scope', 'customLinter: highlighted words require acknowledgement and changed text revokes it', 'customLinter: disabled rule leaves its text unchanged'],
};

test.describe('Helper native editing', () => {
  test.beforeEach(async ({ page }) => ready(page));

  test(featureScenarios.selectedNumberToSkaz[0], async ({ page, babel }) => {
    const editor = editors(page).first();
    await fillText(editor, 'У меня пять книг.');
    await selectText(editor, 7, 11);
    await page.keyboard.press('5');
    await expect.poll(() => readText(editor)).toBe('У меня 5 {СКАЗ: пять} книг.');
    await fillText(editor, 'Число 42 сегодня.');
    await selectText(editor, 6, 8);
    await page.keyboard.press('Alt+KeyA');
    await expect.poll(() => readText(editor)).toBe('Число 42 {СКАЗ: сорок два} сегодня.');
    await editors(page).nth(1).click();
    await expect.poll(() => readText(editor)).toBe('Число 42 {СКАЗ: сорок два} сегодня.');
    await saved(page, babel);
    await expect.poll(async () => (await babel.state()).action.annotations.find((annotation) => annotation.id === 'row-1')?.content).toBe('Число 42 {СКАЗ: сорок два} сегодня.');
    await page.reload();
    await ready(page);
    await expect.poll(() => readText(editors(page).first())).toBe('Число 42 {СКАЗ: сорок два} сегодня.');
  });

  test(featureScenarios.textMove[0], async ({ page, babel }) => {
    const first = editors(page).nth(0), second = editors(page).nth(1);
    const otherSpeaker = await readText(editors(page).nth(2));
    await fillText(first, 'Начало.');
    await fillText(second, 'Перенос Остаток.');
    await selectText(second, 7);
    await page.keyboard.press('Alt+BracketLeft');
    await expect.poll(() => readText(first)).toBe('Начало. Перенос');
    await expect.poll(() => readText(second)).toBe('Остаток.');
    await caret(second, 0);
    await selectText(first, 7);
    await page.keyboard.press('Alt+BracketRight');
    await expect.poll(() => readText(first)).toBe('Начало.');
    await expect.poll(() => readText(second)).toBe('Перенос Остаток.');
    await caret(first, 7);
    await expect.poll(() => readText(editors(page).nth(2))).toBe(otherSpeaker);
    await second.click();
    await expect.poll(() => readText(first)).toBe('Начало.');
    await saved(page, babel);
    await expect.poll(async () => (await babel.state()).action.annotations.slice(0, 3).map((annotation) => annotation.content)).toEqual(['Начало.', 'Перенос Остаток.', otherSpeaker]);
  });

  test(featureScenarios.rowActions[0], async ({ page, babel }) => {
    for (const direction of ['ArrowDown', 'ArrowUp']) {
      await babel.reset();
      await ready(page);
      await fillText(editors(page).nth(0), 'Первая.');
      await fillText(editors(page).nth(1), 'Вторая.');
      await editors(page).nth(direction === 'ArrowDown' ? 0 : 1).focus();
      await page.keyboard.press(`Alt+Shift+${direction}`);
      await expect(editors(page)).toHaveCount(3);
      await expect.poll(() => readText(editors(page).first())).toBe('Первая. Вторая.');
      await expect.poll(() => readText(editors(page).nth(1))).toBe('Да, я слышу тебя хорошо.');
    }
    const editor = editors(page).first();
    await selectText(editor, (await readText(editor)).length);
    await page.keyboard.press('d');
    await expect.poll(() => readText(editor)).toBe('Первая. Вторая.d');
    await expect(editors(page)).toHaveCount(3);
    await page.keyboard.press('Escape');
    await expect(editor).not.toBeFocused();
    // Escape resumes playback; D then acts on the ghost cursor's row, which exists only once a
    // segment owns the playback clock (never a first-row guess, since 069ec90).
    await expect(page.locator('[data-babel-helper-ghost-cursor]')).toBeVisible();
    await page.keyboard.press('KeyD');
    await expect(editors(page)).toHaveCount(2);
    await expect.poll(() => readText(editors(page).first())).toBe('Да, я слышу тебя хорошо.');
  });

  test(featureScenarios.rowActions[1], async ({ page }) => {
    await editors(page).first().click();
    await page.keyboard.down('ShiftRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.up('ShiftRight');
    await expect(editors(page).nth(1)).toBeFocused();
    await caret(editors(page).nth(1), 0);
    await page.keyboard.down('ShiftRight');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.up('ShiftRight');
    await expect(editors(page).first()).toBeFocused();
    await caret(editors(page).first(), 0);
  });

  test(featureScenarios.disableNativeArrowSeek[0], async ({ page }) => {
    const editor = editors(page).first();
    await selectText(editor, 5);
    await page.keyboard.press('ArrowLeft');
    await expect(editor).toBeFocused();
    await caret(editor, 4);
    await page.keyboard.press('ArrowRight');
    await caret(editor, 5);
    await selectText(editor, 0);
    await page.keyboard.press('ArrowLeft');
    await caret(editor, 0);
    await expect(editor).toBeFocused();
    await expect(editors(page).nth(1)).not.toBeFocused();
  });

  test(featureScenarios.focusToggle[0], async ({ page, babel }) => {
    await babel.setExtensionSettings('helper', { features: { proportionalCursorRestore: false } });
    const editor = editors(page).first();
    await selectText(editor, 5);
    await page.keyboard.press('Escape');
    await expect(editor).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(editor).toBeFocused();
    await caret(editor, 5);
    await page.keyboard.insertText('ТОЧНО');
    await expect.poll(() => readText(editor)).toBe('ПривеТОЧНОт, это тестовая запись.');
  });

  test('focused paging and Escape keep the toolbar fixed while only the transcript scrolls', async ({ page, babel }) => {
    await babel.setExtensionSettings('helper', { features: { proportionalCursorRestore: false } });
    const editor = editors(page).first();
    const text = 'Длинная реплика сохраняет текст и доступ к панели инструментов. '.repeat(180);
    await fillText(editor, text);
    await page.keyboard.press('ControlOrMeta+Home');
    await expect.poll(() => textSelection(editor)).toEqual([0, 0]);
    const viewport = page.locator('[data-transcript-scroll]');
    const outerScroll = () => viewport.evaluate(element => {
      const offsets = [];
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        offsets.push([parent.scrollLeft, parent.scrollTop]);
      }
      return { offsets, window: [window.scrollX, window.scrollY] };
    });
    const toolbar = page.getByRole('button', { name: 'Jump back 5 seconds', exact: true });
    const beforeOuter = await outerScroll();
    const beforeToolbar = await toolbar.boundingBox();
    const beforePage = await viewport.evaluate(element => element.scrollTop);
    await page.keyboard.press('PageDown');
    await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(beforePage);
    await expect.poll(async () => (await textSelection(editor))[0]).toBeGreaterThan(0);
    await page.keyboard.press('PageDown');
    const down = await viewport.evaluate(element => element.scrollTop);
    expect(await outerScroll()).toEqual(beforeOuter);
    await expect(editor).toBeFocused();
    await page.keyboard.press('PageUp');
    await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeLessThan(down);
    expect(await outerScroll()).toEqual(beforeOuter);
    await page.keyboard.press('Shift+PageDown');
    await expect.poll(async () => {
      const [start, end] = await textSelection(editor);
      return end - start;
    }).toBeGreaterThan(0);
    expect(await outerScroll()).toEqual(beforeOuter);
    const selection = await textSelection(editor);

    await page.keyboard.press('Escape');
    await expect(editor).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(editor).toBeFocused();
    await expect.poll(() => textSelection(editor)).toEqual(selection);
    expect(await outerScroll()).toEqual(beforeOuter);
    expect(await toolbar.boundingBox()).toEqual(beforeToolbar);
    await expect(toolbar).toBeInViewport();
    expect(await readText(editor)).toBe(text.trim());
    await page.keyboard.insertText('ТОЧНО');
    await expect.poll(() => readText(editor)).toBe(
      text.trim().slice(0, selection[0]) + 'ТОЧНО' + text.trim().slice(selection[1]));
  });

  test('focused paging clamps tagged row boundaries and preserves backward Shift selection', async ({ page }) => {
    const editor = editors(page).first();
    const text = '<шепот> Тихая речь </шепот> после.';
    await fillText(editor, text);
    await selectText(editor, 0);
    const outerScroll = () => page.locator('[data-transcript-scroll]').evaluate(element => {
      const offsets = [];
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        offsets.push([parent.scrollLeft, parent.scrollTop]);
      }
      return { offsets, window: [window.scrollX, window.scrollY] };
    });
    const before = await outerScroll();
    await page.keyboard.press('PageUp');
    await caret(editor, 0);
    await page.keyboard.press('PageDown');
    await caret(editor, text.length);
    await page.keyboard.press('PageDown');
    await caret(editor, text.length);
    await page.keyboard.press('Shift+PageUp');
    await expect.poll(() => textSelection(editor)).toEqual([0, text.length]);
    // Extending back to the original anchor collapses rather than reversing
    // an incorrectly normalized (forward) selection.
    await page.keyboard.press('Shift+PageDown');
    await caret(editor, text.length);
    await page.keyboard.press('Shift+PageUp');
    await expect.poll(() => textSelection(editor)).toEqual([0, text.length]);
    expect(await outerScroll()).toEqual(before);
    await page.keyboard.insertText('ТОЧНО');
    await expect.poll(() => readText(editor)).toBe('ТОЧНО');
  });

  test(featureScenarios.proportionalCursorRestore[0], async ({ page, babel }) => {
    const { action } = await babel.state();
    // Lane switching needs a current segment on both speakers, not a future segment.
    await babel.reset('baseline', { action: { annotations: action.annotations.map((annotation) =>
      annotation.id === 'row-3' ? { ...annotation, startTimeInSeconds: 0.5, endTimeInSeconds: 2.5 } : annotation) } });
    await ready(page);
    await selectedAudioReady(page);
    const target = editors(page).nth(1);
    await expect.poll(() => readText(target)).toBe('Да, я слышу тебя хорошо.');
    const zoom = page.locator('[role="slider"][aria-valuemin="10"][aria-valuemax="2000"]');
    await zoom.focus();
    await page.keyboard.press('Home');
    await expect(zoom).toHaveAttribute('aria-valuenow', '10');
    await expect.poll(() => page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.tracks.filter((track) => track.duration === 12).length)).toBe(2);
    const waveform = await page.locator('[data-babel-helper-minimap-host]').first().locator('[part="wrapper"]').boundingBox();
    expect(waveform).not.toBeNull();
    await page.mouse.click(waveform.x + waveform.width * 0.8 / 12, waveform.y + waveform.height * 0.55);
    await expect.poll(() => page.evaluate(() => Math.abs(window.__BABEL_E2E__.snapshot().audio.tracks[0].currentTime - 0.8))).toBeLessThan(0.15);
    await selectText(editors(page).first(), 4);
    await page.keyboard.press('Escape');
    const ghost = page.locator('[data-babel-helper-ghost-cursor]');
    await expect(ghost).toBeVisible();
    const targetBox = await target.boundingBox();
    expect(targetBox).not.toBeNull();
    await page.keyboard.press('Tab');
    await expect.poll(async () => {
      const box = await ghost.boundingBox();
      return box && box.y >= targetBox.y && box.y < targetBox.y + targetBox.height;
    }).toBe(true);
    await page.keyboard.press('Escape');
    await expect(target).toBeFocused();
  });

  test(featureScenarios.quickRegionAutocomplete[0], async ({ page, babel }) => {
    const editor = editors(page).first();
    await fillText(editor, 'Тихая речь.');
    await selectText(editor, 0, 5);
    await page.keyboard.press('Shift+Comma');
    const suggestions = page.locator('[data-babel-helper-quick-region-listbox]');
    await expect(suggestions).toBeVisible();
    const suggestion = suggestions.getByRole('option').first();
    const tag = (await suggestion.innerText()).trim();
    await page.keyboard.press('Enter');
    await expect.poll(() => readText(editor)).toBe(`<${tag}> Тихая </${tag}> речь.`);
    await expect(suggestions).toBeHidden();
    await fillText(editor, '');
    await page.keyboard.press('Shift+Comma');
    const nativeOption = row(page, 0).getByRole('list').getByRole('button').first();
    await expect(nativeOption).toBeVisible();
    await page.keyboard.press('Escape');
    await expect.poll(() => readText(editor)).toBe('<');

    await rowMenu(page, 0, 'Add Segment Below');
    const dialog = page.getByRole('dialog', { name: 'Add New Region' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Start Time (mm:ss.xx)', { exact: true }).fill('00:02.60');
    await dialog.getByLabel('Start Time (mm:ss.xx)', { exact: true }).press('Tab');
    await dialog.getByLabel('End Time (mm:ss.xx)', { exact: true }).fill('00:02.90');
    await dialog.getByLabel('End Time (mm:ss.xx)', { exact: true }).press('Tab');
    const quickEditor = dialog.getByPlaceholder('Enter text for this region...', { exact: true });
    await quickEditor.fill('');
    await quickEditor.press('Shift+Comma');
    await expect(suggestions).toBeVisible();
    const quickSuggestion = suggestions.getByRole('option').first();
    const quickTag = (await quickSuggestion.innerText()).trim();
    await quickSuggestion.click();
    await expect(quickEditor).toHaveValue(`<${quickTag}> </${quickTag}>`);
    await expect(suggestions).toBeHidden();
    await page.keyboard.insertText('Новая речь. ');
    const createdText = `<${quickTag}> Новая речь. </${quickTag}>`;
    await expect(quickEditor).toHaveValue(createdText);
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(editors(page)).toHaveCount(5);
    await expect.poll(() => readText(editors(page).nth(1))).toBe(createdText);
    await saved(page, babel);
    await expect.poll(async () => (await babel.state()).action.annotations.some((annotation) =>
      annotation.content === createdText && annotation.startTimeInSeconds === 2.6 && annotation.endTimeInSeconds === 2.9)).toBe(true);
  });

  test(featureScenarios.quickRegionAutocomplete[1], async ({ page, babel }) => {
    const editor = editors(page).first();
    await fillText(editor, '<шепот> Тихо </шепот>');
    await selectText(editor, 7);
    await page.keyboard.press('Backspace');
    await expect.poll(() => readText(editor)).toBe(' Тихо </шепот>');
    // Foreign speech is left to Babel: its project tag set decides what Backspace removes
    // (<иностранная-речь> is one of the RU project's style tags), with or without Helper.
    const foreign = '<иностранная-речь> hello </иностранная-речь>';
    const backspaceAfterOpeningTag = async () => {
      await fillText(editor, foreign);
      await selectText(editor, '<иностранная-речь>'.length);
      await page.keyboard.press('Backspace');
      await expect.poll(() => readText(editor)).not.toBe(foreign);
      return readText(editor);
    };
    await babel.setExtensionSettings('helper', { features: { quickRegionAutocomplete: false } });
    const native = await backspaceAfterOpeningTag();
    await babel.setExtensionSettings('helper', { features: { quickRegionAutocomplete: true } });
    expect(await backspaceAfterOpeningTag()).toBe(native);
    // A project whose tag set has no foreign-speech style tag (English): Babel treats the opening
    // tag as plain text, so Backspace removes one character, while Helper still removes a whole
    // ordinary tag part. Here a lost foreign-speech exclusion would remove the whole opening tag.
    await babel.reset('baseline', { project: { language: 'en', transcriptionVariant: 'gold-non-bg' } });
    await ready(page);
    const english = editors(page).first();
    await fillText(english, '<шепот> Тихо </шепот>');
    await selectText(english, 7);
    await page.keyboard.press('Backspace');
    await expect.poll(() => readText(english)).toBe(' Тихо </шепот>');
    await fillText(english, foreign);
    await selectText(english, '<иностранная-речь>'.length);
    await page.keyboard.press('Backspace');
    await expect.poll(() => readText(english)).toBe('<иностранная-речь hello </иностранная-речь>');
  });

  test(featureScenarios.speakerWorkflowHotkeys[0], async ({ page }) => {
    await expect.poll(() => page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.tracks.length)).toBe(2);
    // Each turn's speaker control is a combobox too; the track filter is the one that is not.
    const trackFilter = page.locator('button[role="combobox"]:not([id^="speaker-"])');
    // Both lanes start muted and collapsed: callbacks must work without first
    // mounting the hidden mute buttons or temporarily expanding the other lane.
    for (const number of [1, 2]) {
      await lane(page, number).getByRole('button', { name: 'Mute', exact: true }).click();
      await lane(page, number).getByRole('button', { name: 'Hide track', exact: true }).click();
    }
    for (const number of [1, 1, 2, 2]) {
      await page.evaluate(() => delete document.documentElement.dataset.babelHelperSpeakerWorkflow);
      await page.keyboard.press(`Alt+Digit${number}`);
      await expect(lane(page, number).getByRole('button', { name: 'Hide track', exact: true })).toBeVisible();
      await expect(lane(page, 3 - number).getByRole('button', { name: 'Show track', exact: true })).toBeVisible();
      await expect(lane(page, number).getByRole('button', { name: 'Mute', exact: true })).toBeVisible();
      await expect(trackFilter.filter({ hasText: `Speaker ${number}` })).toBeVisible();
      // Native controls update before the asynchronous workflow releases its
      // busy guard; order independent commands on actual workflow completion.
      await expect.poll(() => page.evaluate(() =>
        JSON.parse(document.documentElement.dataset.babelHelperSpeakerWorkflow || 'null')
      )).toMatchObject({ stage: 'switch-ok', targetLabel: `Speaker ${number}` });
      await expect(editors(page)).toHaveCount(2);
      await expect.poll(() => page.evaluate(() =>
        window.__BABEL_E2E__.snapshot().audio.tracks.map(track => track.volume)
      )).toEqual(number === 1 ? [1, 0] : [0, 1]);
    }
    await page.keyboard.press('Alt+Backquote');
    for (const number of [1, 2]) {
      await expect(lane(page, number).getByRole('button', { name: 'Hide track', exact: true })).toBeVisible();
      await expect(lane(page, number).getByRole('button', { name: 'Mute', exact: true })).toBeVisible();
    }
    await expect(trackFilter.filter({ hasText: 'All Tracks' })).toBeVisible();
    await expect(editors(page)).toHaveCount(4);
    await expect.poll(() => page.evaluate(() =>
      window.__BABEL_E2E__.snapshot().audio.tracks.map(track => track.volume)
    )).toEqual([1, 1]);
    // A filter with no matching annotations still has native track controls.
    while (await editors(page).count()) {
      const count = await editors(page).count();
      await rowMenu(page, 0, 'Delete');
      await expect(editors(page)).toHaveCount(count - 1);
    }
    for (const number of [1, 2]) {
      await page.keyboard.press(`Alt+Digit${number}`);
      await expect.poll(() => page.evaluate(() =>
        JSON.parse(document.documentElement.dataset.babelHelperSpeakerWorkflow || 'null')
      )).toMatchObject({ stage: 'switch-ok', targetLabel: `Speaker ${number}` });
      await expect(trackFilter.filter({ hasText: `Speaker ${number}` })).toBeVisible();
      await expect(editors(page)).toHaveCount(0);
    }
    await page.keyboard.press('Alt+Backquote');
    await expect.poll(() => page.evaluate(() =>
      JSON.parse(document.documentElement.dataset.babelHelperSpeakerWorkflow || 'null')
    )).toMatchObject({ stage: 'reset-ok' });
  });

  test(featureScenarios.customLinter[0], async ({ page, babel }) => {
    // Native blur already normalizes whitespace; use a rule it does not fix
    // itself so this scenario continues to prove current-versus-all scope.
    await enableOnlyLinterRules(babel, ['unicode-dashes']);
    await fillText(editors(page).nth(0), 'Первый — ряд.');
    await fillText(editors(page).nth(1), 'Второй — ряд.');
    await editors(page).first().focus();
    await page.keyboard.press('Alt+KeyF');
    await expect.poll(() => readText(editors(page).first())).toBe('Первый - ряд.');
    await expect.poll(() => readText(editors(page).nth(1))).toBe('Второй — ряд.');
    await page.keyboard.press('Alt+Shift+KeyF');
    await expect.poll(() => readText(editors(page).nth(1))).toBe('Второй - ряд.');
  });

  test(featureScenarios.customLinter[1], async ({ page, babel }) => {
    await enableOnlyLinterRules(babel, ['highlighted-words']);
    await babel.setExtensionSettings('helper', { features: { hideInlineIssues: false }, highlightedWordsEnabled: true, highlightedWords: ['контроль'] });
    await fillText(editors(page).first(), 'Это контроль.');
    await editors(page).first().click();
    const status = row(page, 0).getByRole('button', { name: 'My transcription is correct', exact: true });
    await expect(status).toBeVisible();
    await status.hover();
    await expect(row(page, 0).locator('mark[data-babel-helper-linter-highlight]').first()).toBeVisible();
    await expect(row(page, 0).getByText('Highlighted word requires clearance before use.', { exact: false })).toContainText('"контроль"');
    await status.click();
    await expect(row(page, 0).getByRole('button', { name: 'Show 1 confirmed warning', exact: true })).toBeVisible();
    const annotationId = await row(page, 0).getAttribute('data-annotation-id');
    await expect.poll(() => page.evaluate(id => window.__BABEL_E2E__.snapshot().annotations
      .find(annotation => annotation.id === id)?.metadata?.assertedWarnings ?? [], annotationId))
      .toContain('Highlighted word requires clearance before use.');
    await fillText(editors(page).first(), 'Это новый контроль.');
    await editors(page).first().click();
    await expect(status).toBeVisible();
    await expect.poll(() => page.evaluate(id => window.__BABEL_E2E__.snapshot().annotations
      .find(annotation => annotation.id === id)?.metadata?.assertedWarnings ?? [], annotationId))
      .not.toContain('Highlighted word requires clearance before use.');
  });

  test(featureScenarios.customLinter[2], async ({ page, babel }) => {
    await enableOnlyLinterRules(babel, ['unicode-dashes']);
    const options = await babel.options('helper');
    await options.locator('[data-role="manage-custom-linter-rules"]').click();
    await options.locator('[data-rule-id="unicode-dashes"]').uncheck();
    await expect(options.locator('[data-role="status"]')).toContainText('Saved.');
    await options.close();
    await fillText(editors(page).first(), 'Да — нет.');
    await page.keyboard.press('Alt+KeyF');
    await editors(page).nth(1).focus();
    await expect.poll(() => readText(editors(page).first())).toBe('Да — нет.');
    // Disabling a Helper rule must not suppress Babel's independent native warning.
    await expect(lintStatus(page, 0))
      .not.toHaveAccessibleName(/^(No issues|Checking…)$/);
    await expect.poll(() => page.evaluate(() =>
      window.__babelHelperLinterBridge.debug.nativeLint.issueCount)).toBe(0);
  });
});

// Each row guards a distinct supported rule, not repeated plumbing. Non-fixable diagnostics
// explicitly preserve text; fixable rules must clear the native status after the real hotkey.
export const linterRuleScenarios = [
  ['leading-trailing-spaces', ' Привет. ', 'Привет.'],
  ['double-spaces', 'Привет,  мир.', 'Привет, мир.'],
  ['comma-spacing', 'Привет,мир.', 'Привет, мир.'],
  ['period-spacing', 'Привет.Мир.', 'Привет. Мир.'],
  ['angle-tag-spacing', 'Да<речь-нараспев>тихо.</речь-нараспев>', 'Да <речь-нараспев> тихо. </речь-нараспев>'],
  ['square-bracket-tag-spacing', 'Да[смех]точно.', 'Да [смех] точно.'],
  ['curly-tag-spacing', '9{СКАЗ: девять}', '9 {СКАЗ: девять}'],
  ['quote-balance', 'Он сказал "привет.', null],
  ['unicode-quotes', 'Он сказал «привет».', 'Он сказал "привет".'],
  ['unicode-dashes', 'Да — нет.', 'Да - нет.'],
  ['curly-tag-trailing-punctuation', '3 {СКАЗ: три}.', '3. {СКАЗ: три}'],
  ['angle-tag-trailing-punctuation', '<речь-нараспев> Да </речь-нараспев>.', '<речь-нараспев> Да. </речь-нараспев>'],
  ['square-bracket-tag-trailing-punctuation', 'Да [смех].', 'Да. [смех]'],
  ['free-mid-sentence-double-dash', 'Да -- нет.', 'Да - нет.'],
  ['double-dash-punctuation', 'Подожди--.', 'Подожди--'],
  ['single-dash-punctuation', 'Подожди-.', 'Подожди-'],
  ['terminal-punctuation', 'Привет', 'Привет.'],
  ['incorrect-interjection-forms', 'Аа, я понял.', 'А, я понял.'],
  ['normalized-stutters', 'Ф- привет.', null],
  ['sentence-boundary-capitalization', 'Привет. мир.', 'Привет. Мир.'],
  ['polite-pronoun-case', 'Спасибо, Ваш ответ принят.', 'Спасибо, ваш ответ принят.'],
  ['segment-start-capitalization', 'привет.', 'Привет.'],
];
featureScenarios.customLinter.push(...linterRuleScenarios.map(([rule]) =>
  `customLinter: each rule displays a native issue and applies only supported fixes [${rule}]`));

for (const [rule, text, fixed] of linterRuleScenarios) {
  test(`customLinter: each rule displays a native issue and applies only supported fixes [${rule}]`, async ({ page, babel }) => {
    await ready(page);
    await babel.setExtensionSettings('helper', { features: { hideInlineIssues: false } });
    await enableOnlyLinterRules(babel, [rule]);
    const editor = editors(page).first();
    await fillText(editor, text);
    // Keep the editor active: native blur trims and collapses spaces before
    // the whitespace-rule diagnostic can be exercised.
    const status = lintStatus(page, 0);
    await expect(status).not.toHaveAccessibleName(/^(No issues|Checking…)$/);
    const issueLabel = await status.getAttribute('aria-label');
    await expect(row(page, 0).locator('[data-turn-issues] p').first()).toBeVisible();
    await editor.focus();
    await page.keyboard.press('Alt+KeyF');
    await expect.poll(() => readText(editor)).toBe(fixed ?? text);
    await editors(page).nth(1).focus();
    if (fixed === null) await expect.poll(() => status.getAttribute('aria-label')).toContain(issueLabel);
    else await expect(status).toHaveAccessibleName('No issues');
  });
}
