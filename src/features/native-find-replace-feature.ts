import type { FeatureContext, FeatureModule } from '../core/types';
import { NATIVE_FIND_REPLACE_ATTRIBUTE, setNativeCompatibilityAttribute } from '../core/native-compatibility';
import { REPLACEMENT_MESSAGE_TYPE, parseReplacementRules } from '../core/replacement-rules';
import type { NativeFindReplaceClient } from '../services/native-find-replace-client';
import { BABEL_ROW_EDITOR_SELECTOR } from '../core/babel-editor-contract';
import { errorMessage } from '../core/error-message';
import type { SkillEventBus } from '../core/skill-events';

interface ReplacementHelper extends NativeFindReplaceClient {
  state: { nativeSessionAdmission?: object | null };
  runtime: { isSessionInteractive(): boolean };
  skillEvents?: SkillEventBus;
}
type MessageListener = (message: unknown, sender: { id?: string; url?: string }, respond: (response: unknown) => void) => boolean | undefined;
declare const chrome: {
  runtime: {
    id: string;
    getURL(path: string): string;
    onMessage: { addListener(listener: MessageListener): void; removeListener(listener: MessageListener): void };
  };
};

/** Only the extension popup may request native replacements; no page UI or DOM observer. */
export function createNativeFindReplaceFeature(): FeatureModule {
  let helper: ReplacementHelper;
  let active = false;
  let busy = false;

  async function execute(message: unknown): Promise<unknown> {
    if (!active || !helper.runtime.isSessionInteractive() || !helper.state.nativeSessionAdmission) {
      throw new Error('Open an editable task first.');
    }
    if (!message || typeof message !== 'object' || !('operation' in message)) throw new Error('Invalid replacement command.');
    if (message.operation === 'status') return helper.getNativeReplacementStatus();
    if (message.operation !== 'run' && message.operation !== 'recover') throw new Error('Unknown replacement command.');
    if (!('sessionId' in message) || typeof message.sessionId !== 'string' || !message.sessionId) {
      throw new Error('Reopen Replace for this task.');
    }
    const sessionId = message.sessionId;
    const rules = message.operation === 'run'
      ? parseReplacementRules('rules' in message ? message.rules : undefined) : null;
    const admission = helper.state.nativeSessionAdmission;
    const editor = document.activeElement?.closest<HTMLElement>(BABEL_ROW_EDITOR_SELECTOR);
    // The Chrome popup need not blur the focused DOM element. Use Babel's own
    // blur handler, then let its queued React commit finish before the request.
    editor?.blur();
    await Promise.resolve();
    if (!active || admission !== helper.state.nativeSessionAdmission || !helper.runtime.isSessionInteractive()) {
      throw new Error('The task changed. Try again.');
    }
    if (!rules) {
      const recovered = await helper.recoverNativeReplacementRules({ sessionId });
      if (recovered.changedRows > 0) helper.skillEvents?.emit('find-replace:recovered', { changedRows: recovered.changedRows });
      return recovered;
    }
    const { rowsBefore, ...result } = await helper.runNativeReplacementRules({ sessionId, rules });
    const skillEvents = helper.skillEvents;
    if (skillEvents?.listening) {
      // Zero replacements is a successful no-op, not a practised replacement.
      if (result.changedRows === 0) {
        skillEvents.emit('skill:noop', { action: 'find-replace', reason: 'no-match' });
      } else if (rowsBefore?.length === result.changedRows) {
        skillEvents.emit('find-replace:applied', { count: result.count, change: { before: rowsBefore, created: [] } });
      }
    }
    return result;
  }

  const onMessage: MessageListener = (message, sender, respond) => {
    if (!message || typeof message !== 'object' || !('type' in message) || message.type !== REPLACEMENT_MESSAGE_TYPE) return;
    if (sender.id !== chrome.runtime.id || sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('popup.html')) {
      respond({ ok: false, error: 'Use Replace in the Helper popup.' });
      return false;
    }
    if (busy) { respond({ ok: false, error: 'Replace is already running.' }); return false; }
    busy = true;
    void execute(message).then(respond, (error: unknown) => {
      respond({ ok: false, error: errorMessage(error) });
    }).finally(() => { busy = false; });
    return true;
  };

  function activate(ctx: FeatureContext): void {
    helper = ctx.helper;
    if (!active) { chrome.runtime.onMessage.addListener(onMessage); active = true; }
    setNativeCompatibilityAttribute(NATIVE_FIND_REPLACE_ATTRIBUTE, true);
  }
  function stop(): void {
    if (active) chrome.runtime.onMessage.removeListener(onMessage);
    active = false;
    setNativeCompatibilityAttribute(NATIVE_FIND_REPLACE_ATTRIBUTE, false);
  }
  return { id: 'native-find-replace', activate, onLoaded: activate, deactivate: stop, stop };
}
