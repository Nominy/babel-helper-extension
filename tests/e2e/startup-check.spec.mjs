import { test, expect } from '@nominy/babel-extension-e2e/test';
import { editors, ready } from './helper-editing-utils.mjs';
import { readStorage } from './quest-utils.mjs';

// Helper alone: Gold Drafting is genuinely absent, so the waited-on timestamp and
// denoising steps must explain their failure while Babel stays mounted underneath.
test.use({ extensions: ['helper'] });

export const featureScenarios = {
  startupCheck: ['startup check covers task loading, explains failures and continues at the user\'s discretion',
    'startup check reads a digit-only segment text Babel delivers as a JSON number',
    'contract C-DIAG-1: a failed startup check is reported to the diagnostics endpoint; with the setting off nothing is sent'],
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
// the custom linter read it as "11" and their startup checks pass. While the check holds the task
// Babel's own loading screen stays (efe8b9e); the dialog opens only for a failed check, so the
// finished check is read from the record Helper keeps of it.
test(featureScenarios.startupCheck[1], async ({ page, babel, context }) => {
  test.setTimeout(180_000);
  await babel.setExtensionSettings('helper', {
    startupCheck: { enabled: true, waitForTimestamps: false, waitForDenoising: false, selfTest: true },
  });
  const { action } = await babel.state();
  const annotations = action.annotations.map((row, index) => index === 1 ? { ...row, content: 11 } : row);
  const since = Date.now();
  const task = await babel.reset('baseline', { action: { annotations } });
  expect((await babel.state()).action.annotations[1].content).toBe(11);
  // The fixture's first entry of the same task kept a record too; only this entry's counts.
  const record = async () => {
    const value = await readStorage(babel, context, 'babel-helper:community-health');
    return value?.reviewActionId === task.action.reviewActionId && Date.parse(value.at) >= since ? value : null;
  };
  await expect.poll(record, { timeout: 120_000 }).not.toBeNull();
  const { checks } = await record();
  for (const title of ['Find and replace', 'Reset to earlier version', 'Linter']) {
    expect(checks.find(check => check.title === title), title).toMatchObject({ status: 'pass' });
  }
  const gate = page.locator('[data-babel-helper-startup-gate]').getByRole('dialog');
  const proceed = gate.getByRole('button', { name: 'Continue anyway', exact: true });
  if (await proceed.isVisible()) {
    const shown = await gate.textContent();
    for (const failure of [/can’t reset this task/, /can’t run replacement rules/, /can’t read Babel’s segment text/,
      /native-find-replace-text-unavailable/, /baseline-current-source-invalid/]) {
      expect(shown).not.toMatch(failure);
    }
    await proceed.click();
  }
  await expect(gate).toBeHidden();
  await ready(page);
});

// Helper's background posts the anonymous report to reviewgen.ovh, which the runner routes to the
// scenario server. Each entry fails a different set (timestamps / both / denoising), so the 24 h
// dedupe never hides a send, and the background sends in order: once the third entry's report
// arrives, a report from the second (setting off) entry would already have arrived.
test(featureScenarios.startupCheck[2], async ({ page, babel }) => {
  test.setTimeout(300_000);
  const reports = async () => (await babel.state()).calls
    .filter(call => call.path === '/api/helper/diagnostics' && call.method === 'POST').map(call => call.body);
  const failedIds = report => report.checks.map(({ id }) => id);
  const gate = page.locator('[data-babel-helper-startup-gate]').getByRole('dialog');
  const proceed = gate.getByRole('button', { name: 'Continue anyway', exact: true });
  const enter = async (settings, reload) => {
    await babel.setExtensionSettings('helper', settings);
    if (reload) await page.reload(); else await babel.reset('baseline');
    await expect(proceed).toBeVisible({ timeout: 120_000 });
    await proceed.click();
    await expect(gate).toBeHidden();
  };
  const check = { enabled: true, selfTest: true };

  await enter({ startupCheck: { ...check, waitForTimestamps: true, waitForDenoising: false }, features: { sendDiagnostics: true } }, false);
  await expect.poll(async () => (await reports()).filter(report => failedIds(report).includes('timestamps')).length,
    { timeout: 30_000 }).toBe(1);
  const [sent] = (await reports()).filter(report => failedIds(report).includes('timestamps'));
  expect(Object.keys(sent).sort()).toEqual(['browserMajor', 'checks', 'goldVersion', 'helperVersion', 'schema']);
  expect(sent).toMatchObject({ schema: 'babel-helper-diagnostics-v1', helperVersion: expect.stringMatching(/^\d+\.\d+\.\d+$/), goldVersion: null,
    browserMajor: expect.any(Number) });
  expect(sent.checks).toContainEqual({ id: 'timestamps', status: 'failed', reason: 'gold-missing' });
  for (const item of sent.checks) expect(Object.keys(item).sort()).toEqual(['id', 'reason', 'status']);
  const { action } = await babel.state();
  expect(JSON.stringify(sent)).not.toContain(action.actionId);
  expect(JSON.stringify(sent)).not.toMatch(/https?:|\s/);

  await enter({ startupCheck: { ...check, waitForTimestamps: true, waitForDenoising: true }, features: { sendDiagnostics: false } }, true);
  await enter({ startupCheck: { ...check, waitForTimestamps: false, waitForDenoising: true }, features: { sendDiagnostics: true } }, true);
  await expect.poll(async () => (await reports()).filter(report => failedIds(report).includes('denoising')).length,
    { timeout: 30_000 }).toBe(1);
  expect((await reports()).filter(report => failedIds(report).includes('denoising'))[0].checks)
    .not.toContainEqual(expect.objectContaining({ id: 'timestamps' }));
});
