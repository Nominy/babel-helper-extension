import { expect } from '@nominy/babel-extension-e2e/test';

import {
  TEXT as transcriptSelector, row, rowMenu, rowValues, transcriptScroll, readText, selectText, textSelection, focusTranscript, fillText, lintStatus,
} from '@nominy/babel-extension-e2e/native-helpers';

export { transcriptSelector, row, rowMenu, transcriptScroll, readText, selectText, textSelection, fillText, lintStatus };
export const editors = (page) => page.locator(transcriptSelector);

/**
 * Overrides for a task Babel blocks editing on: its error review renders the editor with every
 * feature off (23859: a non-synthetic `transcriptionError` selects `features: cu`, so the transcript
 * is read-only without `localEdits`). Babel's `?readOnly=true` pages instead keep a local copy
 * ("Read-only: edits are not saved") that Helper edits too (C-REVIEW-1).
 */
export function blockedErrorTask(segmentId = 'row-1') {
  return { project: { category: 'error-categorization', language: 'ru' },
    action: { transcriptionError: { source: 'real', segmentId, language: 'ru', diffType: 'substitution',
      humanNormalizedText: 'Привет это тестовая запись', machineNormalizedText: 'Привет это пробная запись',
      humanNormalizedSpanStart: 11, humanNormalizedSpanEnd: 19, machineNormalizedSpanStart: 11, machineNormalizedSpanEnd: 18,
      priorLabels: [], submittedLabel: null } } };
}


export async function readRows(page) {
  const seconds = (value) => value.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
  return (await rowValues(page)).map((entry) => ({
    ...entry, start: seconds(entry.start), end: seconds(entry.end),
  }));
}

export async function ready(page, count = 4) {
  await expect(editors(page)).toHaveCount(count);
  await expect(page.getByRole('button', { name: 'Website Appearance', exact: true })).toBeVisible();
  await editors(page).first().click();
  await expect(editors(page).first()).toBeEditable();
  await focusTranscript(page);
}


export async function caret(editor, position) {
  await expect.poll(() => textSelection(editor)).toEqual([position, position]);
}

export async function enableOnlyLinterRules(babel, enabled) {
  const options = await babel.options('helper');
  await options.locator('[data-role="manage-custom-linter-rules"]').click();
  const inputs = options.locator('input[data-rule-id]');
  for (const rule of enabled) {
    const input = options.locator(`input[data-rule-id="${rule}"]`);
    if (!await input.isChecked()) {
      // Opt-in rules must be saved through the current options schema, not
      // interpreted as pre-migration settings that intentionally disable them.
      await input.check();
      await expect(options.locator('[data-role="status"]')).toHaveText('Saved.');
    }
  }
  const disabled = await inputs.evaluateAll((elements, names) => elements.map((element) => element.dataset.ruleId).filter((id) => !names.includes(id)), enabled);
  await options.close();
  await babel.setExtensionSettings('helper', { disabledCustomLinterRuleIds: disabled, highlightedWordsEnabled: false });
}

export function lane(page, number) {
  return page.getByRole('button', { name: /^(Show|Hide) track$/ }).nth(number - 1)
    .locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " flex-row ")][1]');
}

export async function openAppearance(page) {
  await page.getByRole('button', { name: 'Website Appearance', exact: true }).click();
  const panel = page.locator('[data-babel-helper-appearance-panel]').getByRole('dialog');
  await expect(panel).toBeVisible();
  return panel;
}
