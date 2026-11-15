// @ts-nocheck
import { matchesHelperShortcut } from '../core/shortcuts';
import { DEFAULT_PLAYBACK_REWIND_MS } from '../core/rewind-amount';
import type { EditorHooks } from '../core/editor-hooks';
import type { EditorInputState } from './editor-input';

export function registerPlaybackRewindInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled } = input;
  hooks.on('keydown', (event) => {
    if (!isFeatureEnabled('rowActions') || !matchesHelperShortcut(helper, 'playback.rewind', event)) {
      return;
    }
    const seconds = (helper.config?.playbackRewindMs ?? DEFAULT_PLAYBACK_REWIND_MS) / 1000;
    const seek = typeof helper.seekPlayback === 'function' ? helper.seekPlayback(-seconds) : null;
    if (seek) {
      event.preventDefault();
      event.stopPropagation();
      helper.analytics?.record('hotkey:rewind', { seconds, code: event.code });
      void Promise.resolve(seek).then((result) => {
        if (result?.ok !== true || !helper.skillEvents?.listening) return;
        const { from, to } = result;
        if (!Number.isFinite(from) || !Number.isFinite(to)) return;
        // MAIN clamps to the start: a rewind from there moved nothing.
        if (from < 0.05) helper.skillEvents.emit('skill:noop', { action: 'rewind', reason: 'at-start' });
        else helper.skillEvents.emit('playback:rewound', { from, to });
      });
    }
    return true;
  }, 70);
}
