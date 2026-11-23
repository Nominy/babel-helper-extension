// @ts-nocheck
import type { EditorHooks } from '../core/editor-hooks';
import { offsetAcrossCommas, onlyCommasDiffer, PUNCTUATION_MAX_CHARS } from '../core/punctuation';
import { onShortcut } from '../core/shortcut-hooks';
import { requestGoldDraftingAiBroker } from '../services/gold-drafting-ai-broker';
import { getEditorControlFromTarget, readNativeSessionState } from '../site/editor-control';
import { showHelperNotice } from '../ui/helper-notice';
import type { EditorInputState } from './editor-input';

const FAILED = 'Couldn’t check commas. Try again.';
const NO_GOLD = 'The comma check needs Gold Drafting. Install it, or reload the page.';
/** No Gold Drafting to talk to: Chrome's own wording of these is not for the person. */
const NO_GOLD_REASONS = ['gold-drafting-broker-connect-failed', 'gold-drafting-broker-disconnected', 'chrome-runtime-unavailable'];
const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

/**
 * The comma shortcut: the text of the segment the caret is in goes to the comma check (Gold
 * Drafting's AI broker, on the person's own OpenRouter key), and an answer that differs from it
 * only in commas is written back through Babel's editor, so Babel's Undo takes it back. One request
 * at a time; the answer is written only into the segment and the task it was asked for, unchanged
 * since.
 */
export function registerCommaFixInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  let pending = false;

  async function check(editor, text: string, start: number, end: number, reviewActionId: string): Promise<void> {
    const answer = await requestGoldDraftingAiBroker({ operation: 'punctuateText', text });
    if (readNativeSessionState()?.reviewActionId !== reviewActionId || !editor.isConnected || editor.value !== text) {
      return void showHelperNotice('The segment changed. Press the shortcut again.');
    }
    if (!answer || (!answer.ok && NO_GOLD_REASONS.includes(answer.reason))) return void showHelperNotice(NO_GOLD);
    // Gold words its other refusals for the person (no OpenRouter key, say).
    if (!answer.ok) return void showHelperNotice(typeof answer.message === 'string' && answer.message ? answer.message : FAILED);
    if (typeof answer.text !== 'string' || !isCount(answer.added) || !isCount(answer.removed)) return void showHelperNotice(FAILED);
    if (!onlyCommasDiffer(text, answer.text)) return void showHelperNotice(FAILED);
    if (answer.text === text) return void showHelperNotice('Commas are already right.');
    const element = editor.element;
    const written = editor.replaceValue(answer.text, {
      start: offsetAcrossCommas(text, answer.text, start),
      end: offsetAcrossCommas(text, answer.text, end),
      focus: Boolean(element) && element === document.activeElement
    });
    if (!written) return void showHelperNotice('Babel didn’t accept the change. Fix the commas by hand.');
    showHelperNotice(`Commas: ${answer.added} added, ${answer.removed} removed.`);
    helper.analytics?.record('hotkey:commas-fix', { added: answer.added, removed: answer.removed });
  }

  onShortcut(helper, hooks, input, 'commas.fix', (event) => {
    const editor = getEditorControlFromTarget(event.target) ?? getEditorControlFromTarget(document.activeElement);
    // One read of the editor: its text and selection as they are at the key press.
    const state = editor?.state;
    if (!editor || !state || state.readOnly !== false || !state.text.trim()) return false;
    // The answer belongs to this task: without its identity nothing is asked.
    const reviewActionId = readNativeSessionState()?.reviewActionId;
    if (!reviewActionId) return false;
    if (state.text.length > PUNCTUATION_MAX_CHARS) {
      showHelperNotice('This segment is too long for the comma check.');
      return true;
    }
    if (pending) return true;
    pending = true;
    showHelperNotice('Checking commas…');
    void check(editor, state.text, Math.min(state.start, state.end), Math.max(state.start, state.end), reviewActionId)
      // Helper's own failure: the person is told, and the error still reaches the diagnostics.
      .catch((error) => { showHelperNotice(FAILED); throw error; })
      .finally(() => { pending = false; });
    return true;
  }, { features: ['aiCommas'], skipComposing: true });
}
