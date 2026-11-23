import { test, expect } from '@nominy/babel-extension-e2e/test';
import { editors, ready, fillText, readText, selectText } from './helper-editing-utils.mjs';

// The comma check runs through Gold Drafting's AI broker on the key saved in Gold's settings.
test.use({ extensions: ['helper', 'gold'] });

// Canonical src/features/registry.ts setting keys -> executable browser scenario titles.
export const featureScenarios = {
  aiCommas: [
    'contract C-COMMA-1: the comma shortcut writes the corrected commas into the segment and native Undo takes them back',
    'contract C-COMMA-1: an answer that changes a letter leaves the segment as it was',
    'contract C-COMMA-1: without an OpenRouter key in Gold Drafting nothing is sent and the segment stays as it was',
  ],
};

// The review backend's comma check, at whichever address this run gives Gold for that backend.
const ENDPOINT = '**/api/broker/punctuate-text';
const KEY = 'e2e-openrouter-key';
const ORIGINAL = 'Да конечно я приду.';
const NOTICE = '[data-babel-helper-notice]';

/** The JSON of the `payload` field of a multipart form body. */
function formPayload(request) {
  const body = request.postDataBuffer()?.toString('utf8') ?? '';
  const field = /name="payload"[^\r\n]*(?:\r\n[^\r\n]+)*\r\n\r\n([\s\S]*?)\r\n--/.exec(body);
  if (!field) throw new Error(`The comma check request carries no payload field: ${body.slice(0, 300)}`);
  return JSON.parse(field[1]);
}

/** Answers Gold's comma check with `answer`; returns the payloads of the requests it received. */
async function stubCommaCheck(page, answer) {
  const payloads = [];
  await page.route(ENDPOINT, route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: {
        'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': '*',
      } });
    }
    payloads.push(formPayload(request));
    return route.fulfill({
      status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ ...answer, model: 'fixture/commas' }),
    });
  });
  return payloads;
}

async function goldSettings(page, babel, openRouterApiKey) {
  await babel.setExtensionSettings('gold', {
    mode: 'advanced', executionLocation: 'remote', l0CustomBaseUrl: babel.apiURL, audioEnhancementBaseUrl: babel.apiURL,
    localModelsEnabled: false, openRouterApiKey, aiBrokerProvider: 'auto',
  });
  await ready(page);
  await expect(page.locator('html')).toHaveAttribute('data-babel-gold-drafting-extension-id', babel.extensionIds.gold);
}

test.describe('Helper comma check', () => {
  test(featureScenarios.aiCommas[0], async ({ page, babel }) => {
    await goldSettings(page, babel, KEY);
    const payloads = await stubCommaCheck(page, { text: 'Да, конечно, я приду.', added: 2, removed: 0 });
    const editor = editors(page).first();
    await fillText(editor, ORIGINAL);
    await selectText(editor, 5);
    await page.keyboard.press('Alt+KeyZ');
    await expect.poll(() => readText(editor)).toBe('Да, конечно, я приду.');
    // The person's own key and the segment's text, nothing else.
    expect(payloads).toEqual([{ openRouterApiKey: KEY, text: ORIGINAL }]);
    await page.keyboard.press('Control+KeyZ');
    await expect.poll(() => readText(editor)).toBe(ORIGINAL);
  });

  test(featureScenarios.aiCommas[1], async ({ page, babel }) => {
    await goldSettings(page, babel, KEY);
    const payloads = await stubCommaCheck(page, { text: 'Да, конечна, я приду.', added: 2, removed: 0 });
    const editor = editors(page).first();
    await fillText(editor, ORIGINAL);
    await selectText(editor, 5);
    await page.keyboard.press('Alt+KeyZ');
    // The refusal is announced once the answer has been judged; the text must still be the person's.
    await expect(page.locator(NOTICE)).toHaveText('Couldn’t check commas. Try again.');
    expect(payloads).toEqual([{ openRouterApiKey: KEY, text: ORIGINAL }]);
    expect(await readText(editor)).toBe(ORIGINAL);
  });

  test(featureScenarios.aiCommas[2], async ({ page, babel }) => {
    await goldSettings(page, babel, '');
    const payloads = await stubCommaCheck(page, { text: 'Да, конечно, я приду.', added: 2, removed: 0 });
    const editor = editors(page).first();
    await fillText(editor, ORIGINAL);
    await selectText(editor, 5);
    await page.keyboard.press('Alt+KeyZ');
    await expect(page.locator(NOTICE)).toHaveText('Add an OpenRouter API key in Gold Drafting settings.');
    expect(payloads).toEqual([]);
    expect(await readText(editor)).toBe(ORIGINAL);
  });
});
