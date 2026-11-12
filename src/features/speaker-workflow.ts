// @ts-nocheck
import { matchesHelperShortcut } from '../core/shortcuts';
import type { RowModules } from '../services/row-service';
import type { EditorHooks } from '../core/editor-hooks';
import type { EditorInputState } from './editor-input';
import { readBabelTrackBindings, flushBabelClassicInputs, subscribeBabelEditorCommits } from '@nominy/babel-babel-runtime';
import { captureL0TaskGuard } from '../services/l0-timing-identity';
import { requestTilingRotate } from '../core/tiling-layout';
import { BRIDGE_TEARDOWN_EVENT } from '../core/window-bridge';

export function registerSpeakerWorkflow(helper: any, api: Pick<RowModules, 'playback' | 'cursor'>) {
  helper.state.speakerSwitchPending = false;
  let pendingSwitch: object | null = null;
  helper.cancelSpeakerWorkflow = () => {
    pendingSwitch = null;
    helper.state.speakerSwitchPending = false;
  };

  function normalizeSpeakerLabel(value) {
    const match = String(value ?? '').match(SPEAKER_LABEL);
    return match ? 'Speaker ' + Number(match[1]) : '';
  }

  function recordSpeakerWorkflow(stage, details) {
    const data = { stage, ...details };
    try {
      document.documentElement.dataset.babelHelperSpeakerWorkflow = JSON.stringify(data);
    } catch (_error) {
      document.documentElement.dataset.babelHelperSpeakerWorkflow = stage;
    }
    helper.analytics?.record('speaker-workflow:state', data);
  }

  /** `targetLabel === null` resets every lane and restores automatic lane locking. */
  async function runSpeakerWorkflow(targetLabel: string | null) {
    if (typeof helper.isFeatureEnabled === 'function' && !helper.isFeatureEnabled('speakerWorkflowHotkeys')) return false;
    if (typeof helper.runtime?.isSessionInteractive === 'function' && !helper.runtime.isSessionInteractive()) return false;
    if (targetLabel === '' || helper.state.speakerSwitchPending) return false;

    helper.state.speakerSwitchPending = true;
    const operation = {};
    pendingSwitch = operation;
    const isCurrentTask = captureL0TaskGuard();
    const isCurrent = () => pendingSwitch === operation && isCurrentTask();
    const [stage, details] = targetLabel === null ? ['reset', {}] : ['switch', { targetLabel }];
    api.cursor.suspendGhostCursorForSpeakerWorkflow();

    try {
      const result = await api.playback.callPlaybackBridge('speaker-workflow', { targetLabel });
      const ok = Boolean(result?.ok);
      if (ok && isCurrent()) {
        if (targetLabel === null) api.cursor.setGhostCursorLaneLockAuto();
        else api.cursor.setGhostCursorLaneLockForSpeaker(targetLabel, 'manual');
        recordSpeakerWorkflow(`${stage}-ok`, details);
        if (helper.skillEvents?.listening) {
          if (targetLabel === null) helper.skillEvents.emit('speaker:reset', {});
          else helper.skillEvents.emit('speaker:switched', { speaker: targetLabel });
        }
      } else {
        recordSpeakerWorkflow(`${stage}-failed`, { ...details, reason: result?.reason || 'bridge-unavailable' });
      }
      return ok && isCurrent();
    } finally {
      if (pendingSwitch === operation) {
        pendingSwitch = null;
        helper.state.speakerSwitchPending = false;
        if (isCurrentTask()) api.cursor.refreshGhostCursorForSpeakerWorkflow();
      }
    }
  }

  helper.switchSpeakerWorkflow = async targetSpeakerLabel => runSpeakerWorkflow(normalizeSpeakerLabel(targetSpeakerLabel));
  helper.resetSpeakerWorkflow = () => runSpeakerWorkflow(null);

  return { normalizeSpeakerLabel };
}

const SPEAKER_LABEL = /\bspeaker\s*(\d+)\b/i;
const SPEAKER_SHORTCUTS = [
  ...Array.from({ length: 9 }, (_, index) => [`speaker.${index + 1}`, `Speaker ${index + 1}`]),
  ['speaker.reset', null]
] as const;

export function registerSpeakerInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled } = input;
  hooks.on('capture', event => {
    if (event.defaultPrevented || !isFeatureEnabled('rowActions') ||
        !helper.runtime?.isSessionInteractive() ||
        !matchesHelperShortcut(helper, 'tiling.rotate', event)) return false;
    const root = document.querySelector<HTMLElement>('[data-babel-tiling]');
    if (!root) return false;
    // Own the binding even when composition blocks the layout command, so a
    // native rich-text handler cannot apply italics as an accidental fallback.
    if (!event.repeat && !event.isComposing && event.keyCode !== 229) requestTilingRotate(root);
    event.preventDefault();
    event.stopImmediatePropagation();
    return true;
  }, 20);

  hooks.on('keydown', (event) => {
    if (!isFeatureEnabled('rowActions') || !isFeatureEnabled('speakerWorkflowHotkeys')) return false;
    const match = SPEAKER_SHORTCUTS.find(([shortcut]) => matchesHelperShortcut(helper, shortcut, event));
    if (!match) return false;
    const speaker = match[1];
    if (typeof helper[speaker === null ? 'resetSpeakerWorkflow' : 'switchSpeakerWorkflow'] !== 'function') return false;
    if (speaker === null) {
      void helper.resetSpeakerWorkflow();
      helper.analytics?.record('hotkey:speaker-reset', {});
    } else {
      void helper.switchSpeakerWorkflow(speaker);
      helper.analytics?.record('hotkey:speaker-switch', { speaker });
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }, 90);
}

/** Solo `targetLabel`'s lane (collapse and mute every other lane), or restore all lanes when `targetLabel === null`. */
export async function setSpeakerWorkflow(targetLabel) {
  if (document.querySelector('[data-babel-tiling]') && !flushBabelClassicInputs()) {
    return { ok: false, reason: 'native-input-pending' };
  }
  const bindings = readBabelTrackBindings();
  if (!bindings?.setFilter || !bindings.isCurrent()) return { ok: false, reason: 'track-controls-unavailable' };
  const lanes = bindings.tracks;
  const target = targetLabel === null ? null : lanes.find(lane => lane.label === targetLabel);
  if (targetLabel === null ? !lanes.some(lane => SPEAKER_LABEL.test(lane.label)) : !target) {
    return { ok: false, reason: 'speaker-unavailable' };
  }
  const hidden = lanes.map(lane => target !== null && lane.id !== target.id);
  const filterValue = target === null ? 'all' : target.id;
  const { promise, resolve } = Promise.withResolvers();
  let unsubscribe = null;
  let timer = null;
  let settled = false;
  const finish = result => {
    if (settled) return;
    settled = true;
    unsubscribe?.();
    if (timer !== null) window.clearTimeout(timer);
    window.removeEventListener(BRIDGE_TEARDOWN_EVENT, teardown, true);
    resolve(result);
  };
  const teardown = () => finish({ ok: false, reason: 'stale-task' });
  const inspect = () => {
    const current = readBabelTrackBindings();
    if (current?.reviewActionId !== bindings.reviewActionId) finish({ ok: false, reason: 'stale-task' });
    else if (!bindings.isCurrent()) finish({ ok: false, reason: 'stale-source' });
    else if (current.filterValue === filterValue && lanes.every((expected, index) => {
      const lane = current.tracks.find(track => track.id === expected.id);
      return lane?.collapsed === hidden[index] && lane?.muted === hidden[index];
    })) finish({ ok: true });
  };
  try {
    // Acquire the committed-state boundary before any native mutation.
    unsubscribe = subscribeBabelEditorCommits(inspect);
  } catch (error) {
    finish({ ok: false, reason: 'native-commit-subscription-failed', message: String(error) });
    return promise;
  }
  window.addEventListener(BRIDGE_TEARDOWN_EVENT, teardown, true);
  timer = window.setTimeout(() => finish({ ok: false, reason: 'track-state-unsettled' }), 350);
  try {
    // Call each toggle at most once. Collapsed tracks retain mute callbacks.
    lanes.forEach((lane, index) => {
      if (lane.collapsed !== hidden[index]) lane.toggleCollapsed();
      if (lane.muted !== hidden[index]) lane.toggleMuted();
    });
    if (bindings.filterValue !== filterValue) bindings.setFilter(filterValue);
    inspect();
  } catch (error) {
    finish({ ok: false, reason: 'native-track-control-failed', message: String(error) });
  }
  return promise;
}
