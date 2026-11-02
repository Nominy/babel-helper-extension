// @ts-nocheck
import { matchesHelperShortcut } from '../core/shortcuts';
import type { EditorHooks } from '../core/editor-hooks';
import type { EditorInputState } from './editor-input';
import { readBabelPlaybackBindings } from '@nominy/babel-babel-runtime';

const SPEED_SHORTCUTS = [['playback.faster', 1], ['playback.slower', -1]];

export function registerPlaybackSpeedInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled, isTypingInTextControl } = input;
  hooks.on('keydown', (event) => {
    if (
      !isFeatureEnabled('rowActions') ||
      !isFeatureEnabled('playbackSpeedHotkeys') ||
      typeof helper.adjustPlaybackSpeed !== 'function'
    ) {
      return;
    }
    const direction = SPEED_SHORTCUTS.find(([shortcut]) =>
      matchesHelperShortcut(helper, shortcut, event)
    )?.[1];
    if (!direction) return;
    if (isTypingInTextControl(event)) {
      // The key belongs to the text control; only tell a listening guide why the speed stayed.
      if (helper.skillEvents?.listening) helper.skillEvents.emit('skill:noop', { action: 'speed', reason: 'in-text' });
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void helper.adjustPlaybackSpeed(direction).then((result) => {
      helper.analytics?.record('hotkey:playback-speed', {
        key: event.key,
        code: event.code,
        direction,
        ...(result && typeof result === 'object' ? result : {})
      });
      // A speed limit answers ok without a change; only an actual change counts.
      if (result?.ok !== true || !helper.skillEvents?.listening) return;
      if (result.changed === true) {
        helper.skillEvents.emit('playback:speed-changed', { direction, speed: result.nextSpeed });
      } else {
        helper.skillEvents.emit('skill:noop', { action: 'speed', reason: 'limit' });
      }
    });
    return true;
  }, 30);
}

export function installNativeSpeedFix() {
  const speedPatches = new Map();
  function restore(wave, patch) {
    if (wave.setPlaybackRate === patch.wrapped) wave.setPlaybackRate = patch.original;
    speedPatches.delete(wave);
  }
  function patchNativeSpeed() {
    const waves = readBabelPlaybackBindings()?.waves || [];
    for (const [wave, patch] of speedPatches) {
      if (!waves.includes(wave)) restore(wave, patch);
    }
    for (const wave of waves) {
      if (speedPatches.has(wave)) continue;
      const original = wave.setPlaybackRate;
      if (typeof original !== 'function') continue;
      function wrapped(...args) {
        // All native UI, hotkey and source-restoration callers share the
        // browser's pitch-preserving media engine. A rate change is not a seek.
        args[1] = true;
        return original.apply(this, args);
      }
      wave.setPlaybackRate = wrapped;
      speedPatches.set(wave, { original, wrapped });
    }
  }
  patchNativeSpeed();

  return {
    patchNativeSpeed, dispose() {
      for (const [wave, patch] of speedPatches) restore(wave, patch);
    }
  };
}
