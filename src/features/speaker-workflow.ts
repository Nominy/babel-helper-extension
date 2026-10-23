// @ts-nocheck
import { matchesShortcut } from '../core/shortcuts';
import type { RowModules } from '../services/row-service';
import type { EditorHooks } from '../core/editor-hooks';
import type { EditorInputState } from './editor-input';
import { readBabelTrackBindings, flushBabelClassicInputs, subscribeBabelEditorCommits } from '@nominy/babel-babel-runtime';
import { captureL0TaskGuard } from '../services/l0-timing-identity';
import { requestSplitPaneSwap } from '../core/split-layout';

export function registerSpeakerWorkflow(helper: any, api: Pick<RowModules, 'playback' | 'cursor'>) {
  helper.state.speakerSwitchPending = false;
  let pendingSwitch: object | null = null;
  helper.cancelSpeakerWorkflow = () => {
    pendingSwitch = null;
    helper.state.speakerSwitchPending = false;
  };


  function normalizeSpeakerLabel(value) {
    const text = typeof value === 'string' ? value : String(value ?? '');
    const match = text.match(/\bspeaker\s*([12])\b/i);
    if (!match) {
      return '';
    }

    return 'Speaker ' + match[1];
  }


  function recordSpeakerWorkflow(stage, details) {
    const data = {
      stage,
      ...(details && typeof details === 'object' ? details : {})
    };
    try {
      document.documentElement.dataset.babelHelperSpeakerWorkflow = JSON.stringify(data);
    } catch (_error) {
      document.documentElement.dataset.babelHelperSpeakerWorkflow = stage;
    }
    if (helper.analytics) {
      helper.analytics.record('speaker-workflow:state', data);
    }
  }


  helper.switchSpeakerWorkflow = async function switchSpeakerWorkflow(targetSpeakerLabel) {
    if (typeof helper.isFeatureEnabled === 'function' && !helper.isFeatureEnabled('speakerWorkflowHotkeys')) {
      return false;
    }

    if (
      helper.runtime &&
      typeof helper.runtime.isSessionInteractive === 'function' &&
      !helper.runtime.isSessionInteractive()
    ) {
      return false;
    }

    const targetLabel = normalizeSpeakerLabel(targetSpeakerLabel);
    if (!targetLabel) {
      return false;
    }

    if (helper.state.speakerSwitchPending) {
      return false;
    }

    helper.state.speakerSwitchPending = true;
    const operation = {};
    pendingSwitch = operation;
    const isCurrentTask = captureL0TaskGuard();
    api.cursor.suspendGhostCursorForSpeakerWorkflow();

    try {
      const result = await api.playback.callPlaybackBridge('speaker-workflow', { targetLabel });
      const ok = Boolean(result?.ok);
      if (ok && pendingSwitch === operation && isCurrentTask()) {
        api.cursor.setGhostCursorLaneLockForSpeaker(targetLabel, 'manual');
        recordSpeakerWorkflow('switch-ok', { targetLabel });
      } else {
        recordSpeakerWorkflow('switch-failed', { targetLabel, reason: result?.reason || 'bridge-unavailable' });
      }
      return ok && pendingSwitch === operation && isCurrentTask();
    } finally {
      if (pendingSwitch === operation) {
        pendingSwitch = null;
        helper.state.speakerSwitchPending = false;
        if (isCurrentTask()) api.cursor.refreshGhostCursorForSpeakerWorkflow();
      }
    }
  };


  helper.resetSpeakerWorkflow = async function resetSpeakerWorkflow() {
    if (typeof helper.isFeatureEnabled === 'function' && !helper.isFeatureEnabled('speakerWorkflowHotkeys')) {
      return false;
    }

    if (
      helper.runtime &&
      typeof helper.runtime.isSessionInteractive === 'function' &&
      !helper.runtime.isSessionInteractive()
    ) {
      return false;
    }

    if (helper.state.speakerSwitchPending) {
      return false;
    }

    helper.state.speakerSwitchPending = true;
    const operation = {};
    pendingSwitch = operation;
    const isCurrentTask = captureL0TaskGuard();
    api.cursor.suspendGhostCursorForSpeakerWorkflow();

    try {
      const result = await api.playback.callPlaybackBridge('speaker-workflow', { targetLabel: null });
      const ok = Boolean(result?.ok);
      if (ok && pendingSwitch === operation && isCurrentTask()) {
        api.cursor.setGhostCursorLaneLockAuto();
        recordSpeakerWorkflow('reset-ok', {});
      } else {
        recordSpeakerWorkflow('reset-failed', { reason: result?.reason || 'bridge-unavailable' });
      }
      return ok && pendingSwitch === operation && isCurrentTask();
    } finally {
      if (pendingSwitch === operation) {
        pendingSwitch = null;
        helper.state.speakerSwitchPending = false;
        if (isCurrentTask()) api.cursor.refreshGhostCursorForSpeakerWorkflow();
      }
    }
  };

  return { normalizeSpeakerLabel };
}

export function registerSpeakerInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled, isTypingInTextControl } = input;
  hooks.on('capture', event => {
    if (event.defaultPrevented || !isFeatureEnabled('rowActions') ||
        !helper.runtime?.isSessionInteractive() ||
        !matchesShortcut(helper.config?.shortcuts, 'split.swapPanes', event, helper.state?.rightShiftPressed)) return false;
    const root = document.querySelector<HTMLElement>('[data-babel-split]');
    if (!root) return false;
    // Own the binding even when composition blocks the layout command, so a
    // native rich-text handler cannot apply italics as an accidental fallback.
    if (!event.repeat && !event.isComposing && event.keyCode !== 229) requestSplitPaneSwap(root);
    event.preventDefault();
    event.stopImmediatePropagation();
    return true;
  }, 20);

  hooks.on('keydown', (event) => {
    let handled = false;
    if (isFeatureEnabled('rowActions') &&
      isFeatureEnabled('speakerWorkflowHotkeys') &&
      matchesShortcut(helper.config?.shortcuts, 'speaker.first', event, helper.state?.rightShiftPressed) &&
      typeof helper.switchSpeakerWorkflow === 'function') {
      handled = true;
      void helper.switchSpeakerWorkflow('Speaker 1');
      if (helper.analytics) {
        helper.analytics.record('hotkey:speaker-switch', { speaker: 'Speaker 1' });
      }
    }
    if (handled) { event.preventDefault(); event.stopPropagation(); }
    return handled;
  }, 90);
  hooks.on('keydown', (event) => {
    let handled = false;
    if (isFeatureEnabled('rowActions') &&
      isFeatureEnabled('speakerWorkflowHotkeys') &&
      matchesShortcut(helper.config?.shortcuts, 'speaker.second', event, helper.state?.rightShiftPressed) &&
      typeof helper.switchSpeakerWorkflow === 'function') {
      handled = true;
      void helper.switchSpeakerWorkflow('Speaker 2');
      if (helper.analytics) {
        helper.analytics.record('hotkey:speaker-switch', { speaker: 'Speaker 2' });
      }
    }
    if (handled) { event.preventDefault(); event.stopPropagation(); }
    return handled;
  }, 91);
  hooks.on('keydown', (event) => {
    let handled = false;
    if (isFeatureEnabled('rowActions') &&
      isFeatureEnabled('speakerWorkflowHotkeys') &&
      matchesShortcut(helper.config?.shortcuts, 'speaker.reset', event, helper.state?.rightShiftPressed) &&
      typeof helper.resetSpeakerWorkflow === 'function') {
      handled = true;
      void helper.resetSpeakerWorkflow();
      if (helper.analytics) {
        helper.analytics.record('hotkey:speaker-reset', {});
      }
    }
    if (handled) { event.preventDefault(); event.stopPropagation(); }
    return handled;
  }, 92);
}

export async function setSpeakerWorkflow(targetLabel) {
  if (document.querySelector('[data-babel-split]') && !flushBabelClassicInputs()) {
    return { ok: false, reason: 'native-input-pending' };
  }
  const bindings = readBabelTrackBindings();
  if (!bindings?.setFilter || !bindings.isCurrent()) return { ok: false, reason: 'track-controls-unavailable' };
  const lanes = ['Speaker 1', 'Speaker 2'].map(label => bindings.tracks.find(track => track.label === label));
  if (lanes.some(lane => !lane) || (targetLabel !== null && !lanes.some(lane => lane.label === targetLabel))) {
    return { ok: false, reason: 'speaker-unavailable' };
  }
  const desired = lanes.map(lane => ({
    id: lane.id,
    collapsed: targetLabel !== null && lane.label !== targetLabel,
    muted: targetLabel !== null && lane.label !== targetLabel
  }));
  const filterValue = targetLabel === null ? 'all' : lanes.find(lane => lane.label === targetLabel).id;
  const { promise, resolve } = Promise.withResolvers();
  let unsubscribe = null;
  let timer = null;
  let settled = false;
  const finish = result => {
    if (settled) return;
    settled = true;
    unsubscribe?.();
    if (timer !== null) window.clearTimeout(timer);
    window.removeEventListener('babel-helper-bridge-teardown', teardown, true);
    resolve(result);
  };
  const teardown = () => finish({ ok: false, reason: 'stale-task' });
  const inspect = () => {
    const current = readBabelTrackBindings();
    if (current?.reviewActionId !== bindings.reviewActionId) {
      finish({ ok: false, reason: 'stale-task' });
      return;
    }
    if (!bindings.isCurrent()) {
      finish({ ok: false, reason: 'stale-source' });
      return;
    }
    if (current.filterValue === filterValue && desired.every(expected => {
      const lane = current.tracks.find(track => track.id === expected.id);
      return lane?.collapsed === expected.collapsed && lane?.muted === expected.muted;
    })) finish({ ok: true });
  };
  try {
    // Acquire the committed-state boundary before any native mutation.
    unsubscribe = subscribeBabelEditorCommits(inspect);
  } catch (error) {
    finish({ ok: false, reason: 'native-commit-subscription-failed', message: String(error) });
    return promise;
  }
  window.addEventListener('babel-helper-bridge-teardown', teardown, true);
  timer = window.setTimeout(() => finish({ ok: false, reason: 'track-state-unsettled' }), 350);
  try {
    // Call each toggle at most once. Collapsed tracks retain mute callbacks.
    lanes.forEach((lane, index) => {
      if (lane.collapsed !== desired[index].collapsed) lane.toggleCollapsed();
      if (lane.muted !== desired[index].muted) lane.toggleMuted();
    });
    if (bindings.filterValue !== filterValue) bindings.setFilter(filterValue);
    inspect();
  } catch (error) {
    finish({ ok: false, reason: 'native-track-control-failed', message: String(error) });
  }
  return promise;
}
