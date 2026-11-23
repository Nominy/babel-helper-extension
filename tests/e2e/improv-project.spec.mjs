import { test, expect } from '@nominy/babel-extension-e2e/test';
import { readText, selectText, transcriptSelector as TEXT } from './helper-editing-utils.mjs';

test.use({ extensions: ['helper'] });

// Babel's emotion improv project as its own code recognizes it (category i18n-emotion, nickname
// emotion-tx-improv-<language>): one locked segment, no timestamps, no speaker names or filter.
const improvTask = (state, content) => ({
  speakerCount: 1,
  project: { category: 'i18n-emotion', productKind: 'transcription', nickname: 'emotion-tx-improv-ru', language: 'ru',
    transcriptionVariant: null, projectName: 'emotion-tx-improv-ru', name: 'emotion-tx-improv-ru' },
  page: { path: '/transcription/emotion-tx-improv-ru' },
  action: { annotations: [{ ...state.action.annotations[0], content, startTimeInSeconds: 0, endTimeInSeconds: 12 }] },
  ttsScriptContext: { emotion: 'радость', submissionId: 'e2e-submission', emotionTagging: false, isNeutral: false,
    context: { preamble: 'Синтетическая сцена.' } },
  ttsOriginalScript: { kind: 'improv', soundOptions: ['смех', 'вздох'], styleOptions: ['шёпотом'],
    targetSentence: { text: 'Я приеду к вам через тридцать минут.', style: 'шёпотом' } },
});

/** Reasons of the lint issues Helper added to Babel's own, as the transcript shows them. */
const helperIssues = page => page.evaluate(() => {
  const root = document.getElementById('root');
  const stack = [root[Object.keys(root).find(name => name.startsWith('__reactContainer$'))]];
  while (stack.length) {
    const fiber = stack.pop();
    if (!fiber) continue;
    const props = fiber.memoizedProps;
    if (props && typeof props === 'object' && 'tagOptions' in props && Array.isArray(props.lintIssues)) {
      return props.lintIssues.filter(issue => issue.babelHelper).map(issue => issue.reason);
    }
    stack.push(fiber.sibling, fiber.child);
  }
  return null;
});

test('contract C-IMPROV-1: an improv task passes the startup check, and text its guide accepts gets no Helper error', async ({ page, babel }) => {
  test.setTimeout(180_000);
  await babel.setExtensionSettings('helper', {
    startupCheck: { enabled: true, waitForTimestamps: false, waitForDenoising: false, selfTest: true },
  });
  // While it checks, Helper holds the task behind Babel's loader; a passing check lets go of it on its
  // own, a failed one puts up the dialog until the user continues. The hold can be brief: watch every frame.
  await page.addInitScript(() => {
    window.__startupHold = false;
    const sample = () => {
      if (document.querySelector('[data-babel-helper-loading-hold]')) window.__startupHold = true;
      requestAnimationFrame(sample);
    };
    sample();
  });
  await babel.reset('baseline', improvTask(await babel.state(),
    'Я приеду к вам через {30} {СКАЗ: тридцать} минут, <заикаясь> когда же- когда же </заикаясь> вы приедете?'));
  const gate = page.locator('[data-babel-helper-startup-gate]').getByRole('dialog');
  await expect.poll(() => page.evaluate(() => window.__startupHold), { timeout: 60_000 }).toBe(true);
  await expect(page.locator('[data-babel-helper-loading-hold]')).toHaveCount(0, { timeout: 120_000 });
  expect(await gate.count() ? await gate.innerText() : '').toBe('');
  // Babel's improv layout, not the standard one.
  await expect(page.getByText('What you may hear', { exact: true })).toBeVisible();
  await expect(page.locator(TEXT)).toHaveCount(1);
  await expect.poll(() => helperIssues(page)).toEqual([]);
  await expect(page.locator('[id^="babel-helper-native-failure-"]')).toHaveCount(0);
});

test('contract C-IMPROV-1: on an improv task a converted number is written as {written} {СКАЗ: spoken}', async ({ page, babel }) => {
  await babel.reset('baseline', improvTask(await babel.state(), 'Я приеду к вам через 30 минут или пять часов.'));
  const editor = page.locator(TEXT);
  await expect(editor).toHaveCount(1);
  await selectText(editor, 18, 20);
  await page.keyboard.press('Alt+KeyA');
  await expect.poll(() => readText(editor)).toBe('Я приеду к вам через {30} {СКАЗ: тридцать} минут или пять часов.');
  // A digit typed over the spoken words starts the written number; the next digit continues it.
  const start = 'Я приеду к вам через {30} {СКАЗ: тридцать} минут или '.length;
  await selectText(editor, start, start + 'пять'.length);
  await page.keyboard.press('5');
  await page.keyboard.press('0');
  await expect.poll(() => readText(editor)).toBe('Я приеду к вам через {30} {СКАЗ: тридцать} минут или {50} {СКАЗ: пять} часов.');
  await expect(page.locator('[id^="babel-helper-native-failure-"]')).toHaveCount(0);
});
