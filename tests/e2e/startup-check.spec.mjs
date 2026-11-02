import { test, expect } from '@nominy/babel-extension-e2e/test';
import { editors, ready } from './helper-editing-utils.mjs';

// Helper alone: Gold Drafting is genuinely absent, so the waited-on timestamp and
// denoising steps must explain their failure while Babel stays mounted underneath.
test.use({ extensions: ['helper'] });

export const featureScenarios = {
  startupCheck: ['startup check covers task loading, explains failures and continues at the user\'s discretion',
    'startup check reads a digit-only segment text Babel delivers as a JSON number'],
};

test(featureScenarios.startupCheck[0], async ({ page, babel }, testInfo) => {
  test.setTimeout(180_000);
  await babel.setExtensionSettings('helper', {
    startupCheck: { enabled: true, waitForTimestamps: true, waitForDenoising: true, selfTest: true },
  });
  await babel.reset('baseline');
  const host = page.locator('[data-babel-helper-startup-gate]');
  const gate = host.getByRole('dialog');
  await expect(gate).toBeVisible();
  // With Gold genuinely absent, the timestamp and denoising steps fail as soon as the page has
  // loaded, which usually precedes the gate's first render: "Continue now" (still waiting) is
  // transient or skipped, so only require that the user can continue from the first render.
  await expect(gate.getByRole('button', { name: /^Continue (now|anyway)$/ })).toBeVisible();
  // The native editor keeps loading under the modal instead of being withheld.
  await expect(editors(page)).toHaveCount(4);

  const proceed = gate.getByRole('button', { name: 'Continue anyway', exact: true });
  await expect(proceed).toBeVisible({ timeout: 120_000 });
  await expect(gate).toContainText('Gold Drafting');
  await expect(gate).toContainText(/update|up to date/i);
  await page.screenshot({ path: `${testInfo.project.outputDir}/startup-check-failure.png` });

  // The modal top layer keeps Babel inert until the user decides.
  const editor = editors(page).first();
  await expect(editor.click({ timeout: 1_000 })).rejects.toThrow();

  await proceed.click();
  await expect(gate).toBeHidden();
  await ready(page);

  // Each entry to the editor is checked again (8ab1c66): reloading holds the task once more,
  // and continuing releases it.
  await page.reload();
  await expect(proceed).toBeVisible({ timeout: 120_000 });
  await proceed.click();
  await expect(gate).toBeHidden();
  await ready(page);
});

// Babel delivers a digit-only segment text as a JSON number (content 11). Reset, Replace text and
// the custom linter read it as "11" and their startup checks pass.
test(featureScenarios.startupCheck[1], async ({ page, babel }) => {
  test.setTimeout(180_000);
  await babel.setExtensionSettings('helper', {
    startupCheck: { enabled: true, waitForTimestamps: false, waitForDenoising: false, selfTest: true },
  });
  const { action } = await babel.state();
  const annotations = action.annotations.map((row, index) => index === 1 ? { ...row, content: 11 } : row);
  await babel.reset('baseline', { action: { annotations } });
  expect((await babel.state()).action.annotations[1].content).toBe(11);
  const gate = page.locator('[data-babel-helper-startup-gate]').getByRole('dialog');
  await expect(gate).toBeVisible();
  // Either every check passes (the gate closes and is removed) or it stops on the remaining failures.
  const proceed = gate.getByRole('button', { name: 'Continue anyway', exact: true });
  await expect.poll(async () => await gate.isHidden() || await proceed.isVisible(), { timeout: 120_000 }).toBe(true);
  const shown = await gate.count() ? await gate.textContent() : '';
  for (const failure of [/can’t reset this task/, /can’t run replacement rules/, /can’t read Babel’s segment text/,
    /native-find-replace-text-unavailable/, /baseline-current-source-invalid/]) {
    expect(shown).not.toMatch(failure);
  }
  for (const title of ['Find and replace', 'Reset to earlier version', 'Linter']) {
    await expect(gate.getByLabel(`${title}: not working`, { exact: true })).toHaveCount(0);
  }
  if (await proceed.isVisible()) await proceed.click();
  await expect(gate).toBeHidden();
  await ready(page);
});
