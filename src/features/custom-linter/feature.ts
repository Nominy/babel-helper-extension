import { matchesHelperShortcut } from '../../core/shortcuts';
import type { FeatureContext, FeatureModule } from '../../core/types';
import { normalizeHighlightedWords } from '../../core/highlighted-words';
import { BABEL_MOD_CONTROLLER_EVENT, isControllerTransition } from '../../mod-platform/protocol';
import type { EditorHooks } from '../../core/editor-hooks';
import type { EditorInputState } from '../editor-input';
import { LINTER_BRIDGE_EVENTS, LINTER_BRIDGE_LOAD_FAILURE_ATTRIBUTE, LINTER_BRIDGE_SCRIPT_ATTRIBUTE } from './bridge-status';
import { createBridgeSwitchFeature } from '../page-switch-features';

const BRIDGE_SCRIPT_PATH = 'dist/content/linter-bridge.js';
const AUTOFIX_TIMEOUT_MS = 2000;

let bridgeLoadPromise: Promise<boolean> | null = null;
let bridgeLoaded = false;

function setBridgeEnabled(enabled: boolean): void {
  window.dispatchEvent(
    new CustomEvent(LINTER_BRIDGE_EVENTS.toggle, {
      detail: {
        enabled
      }
    })
  );
}

function setBridgeConfig(ctx: Pick<FeatureContext, 'helper'>): void {
  window.dispatchEvent(
    new CustomEvent(LINTER_BRIDGE_EVENTS.config, {
      detail: {
        highlightedWordsEnabled: ctx.helper?.settings?.highlightedWordsEnabled !== false,
        highlightedWords: normalizeHighlightedWords(ctx.helper?.settings?.highlightedWords),
        disabledCustomLinterRuleIds: Array.isArray(ctx.helper?.settings?.disabledCustomLinterRuleIds)
          ? ctx.helper.settings.disabledCustomLinterRuleIds
          : [],
        feedbackDraftRestoreEnabled: ctx.helper?.settings?.features?.feedbackDraftRestore !== false
      }
    })
  );
}

export function registerCustomLinterSettingsForwarding(
  ctx: Pick<FeatureContext, 'helper'>
): () => void {
  const onControllerTransition = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    if (isControllerTransition(detail) && detail.type === 'settings:update') {
      setBridgeConfig(ctx);
    }
  };
  window.addEventListener(BABEL_MOD_CONTROLLER_EVENT, onControllerTransition);
  return () => window.removeEventListener(BABEL_MOD_CONTROLLER_EVENT, onControllerTransition);
}

/** Records why linter-bridge.js could not load, for the startup compatibility check. */
function recordBridgeLoad(failure: string | null): void {
  if (failure) document.documentElement?.setAttribute(LINTER_BRIDGE_LOAD_FAILURE_ATTRIBUTE, failure);
  else document.documentElement?.removeAttribute(LINTER_BRIDGE_LOAD_FAILURE_ATTRIBUTE);
}

function injectBridge(): Promise<boolean> {
  if (bridgeLoadPromise) {
    return bridgeLoadPromise;
  }

  const existingScript = document.querySelector(`script[${LINTER_BRIDGE_SCRIPT_ATTRIBUTE}="true"]`);
  if (bridgeLoaded && existingScript) {
    return Promise.resolve(true);
  }

  const chromeApi = (globalThis as { chrome?: any }).chrome;
  if (!chromeApi || !chromeApi.runtime || typeof chromeApi.runtime.getURL !== 'function') {
    recordBridgeLoad('The extension runtime is unavailable (chrome.runtime.getURL).');
    return Promise.resolve(false);
  }

  const root = document.documentElement || document.head || document.body;
  if (!(root instanceof HTMLElement)) {
    return Promise.resolve(false);
  }

  const { promise: attempt, resolve } = Promise.withResolvers<boolean>();
  const script = document.createElement('script');
  const failed = (reason: string) => {
    script.remove();
    bridgeLoaded = false;
    recordBridgeLoad(reason);
    resolve(false);
  };
  // Clear only after settling: a synchronous failure below must not stay cached.
  bridgeLoadPromise = attempt;
  void attempt.then(() => {
    if (bridgeLoadPromise === attempt) bridgeLoadPromise = null;
  });
  script.setAttribute(LINTER_BRIDGE_SCRIPT_ATTRIBUTE, 'true');
  try {
    script.src = chromeApi.runtime.getURL(BRIDGE_SCRIPT_PATH);
  } catch (error) {
    failed(`chrome.runtime.getURL threw: ${String(error)}`);
    return attempt;
  }
  script.async = false;
  script.onload = () => {
    bridgeLoaded = true;
    recordBridgeLoad(null);
    resolve(true);
  };
  script.onerror = () => failed('linter-bridge.js failed to load (blocked by the page or missing from the extension).');

  try {
    root.appendChild(script);
  } catch (error) {
    failed(`linter-bridge.js could not be added to the page: ${String(error)}`);
  }
  return attempt;
}

export function preloadCustomLinterBridge(): Promise<boolean> {
  return injectBridge();
}

/**
 * The bridge script and the stored settings load concurrently, so the config
 * that `settings:update` already forwarded may have been dispatched before the
 * bridge could listen. Re-send it once the bridge is up; the linter itself is
 * only switched on when its feature is enabled.
 */
export async function bootstrapCustomLinterBridge(
  ctx: Pick<FeatureContext, 'helper'>,
  options: { enableLinter: boolean }
): Promise<boolean> {
  const ready = await injectBridge();
  if (!ready) {
    return false;
  }

  setBridgeConfig(ctx);
  if (options.enableLinter) {
    setBridgeEnabled(true);
  }
  return true;
}

function requestAutoFix(scope: 'current' | 'all'): Promise<{ ok: boolean;[key: string]: unknown }> {
  return new Promise((resolve) => {
    let settled = false;

    const handleResponse = (event: Event) => {
      if (settled) {
        return;
      }

      settled = true;
      window.removeEventListener(LINTER_BRIDGE_EVENTS.autofixResponse, handleResponse, true);
      window.clearTimeout(timeoutId);
      const detail = (event as CustomEvent).detail || {};
      resolve(detail);
    };

    const timeoutId = window.setTimeout(() => {
      if (settled) {
        return;
      }

      settled = true;
      window.removeEventListener(LINTER_BRIDGE_EVENTS.autofixResponse, handleResponse, true);
      resolve({ ok: false, reason: 'timeout' });
    }, AUTOFIX_TIMEOUT_MS);

    window.addEventListener(LINTER_BRIDGE_EVENTS.autofixResponse, handleResponse, true);
    window.dispatchEvent(
      new CustomEvent(LINTER_BRIDGE_EVENTS.autofixRequest, {
        detail: { scope }
      })
    );
  });
}

export function createCustomLinterFeature(): FeatureModule {
  // A loaded bridge stays loaded for this instance; a failed load is retried by the next activation.
  let bridge: Promise<boolean> | null = null;
  const loadBridge = () => bridge ??= injectBridge().then(ready => {
    if (!ready) bridge = null;
    return ready;
  });
  const feature = createBridgeSwitchFeature('custom-linter', 'Custom linter', loadBridge, (ctx, enabled) => {
    if (enabled) setBridgeConfig(ctx);
    setBridgeEnabled(enabled);
  });
  return {
    ...feature,
    start(ctx: FeatureContext) {
      ctx.helper.requestAutoFix = requestAutoFix;
    },
    stop(ctx: FeatureContext) {
      feature.stop(ctx);
      if (ctx.helper.requestAutoFix === requestAutoFix) {
        delete ctx.helper.requestAutoFix;
      }
    }
  };
}

function isTextFacts(value: unknown): value is { id: string; text: string } {
  return typeof value === 'object' && value !== null &&
    'id' in value && typeof value.id === 'string' && 'text' in value && typeof value.text === 'string';
}

export function registerLinterInput(helper: any, hooks: EditorHooks, input: EditorInputState) {
  const { isFeatureEnabled } = input;

  hooks.on('keydown', (event) => {
    if (!isFeatureEnabled('customLinter')) return false;
    const scope = matchesHelperShortcut(helper, 'lint.all', event)
      ? 'all'
      : matchesHelperShortcut(helper, 'lint.current', event)
        ? 'current'
        : null;
    let handled = false;
    if (scope) {
      handled = true;
      const requestAutoFix =
        typeof helper.requestAutoFix === 'function'
          ? helper.requestAutoFix
          : null;
      void (requestAutoFix
        ? requestAutoFix(scope)
        : Promise.resolve({ ok: false, reason: 'linter-not-ready' })
      ).then((result: Record<string, unknown>) => {
        // Change facts are for the skill guide only, not analytics.
        const { rowsBefore, ...details } = result;
        if (helper.analytics) {
          helper.analytics.record('hotkey:lint-autofix', { scope, ...details });
        }
        const skillEvents = helper.skillEvents;
        if (result?.ok !== true || !skillEvents?.listening) return;
        // ok alone is also a no-op; only changed text counts.
        const fixed = scope === 'current'
          ? result.fixed === true
          : typeof result.fixedCount === 'number' && result.fixedCount > 0;
        if (!fixed) {
          skillEvents.emit('skill:noop', { action: 'lint', reason: 'nothing-to-fix' });
          return;
        }
        // MAIN reports each fixed row's text right before its fix; without them there are no exact facts.
        if (Array.isArray(rowsBefore) && rowsBefore.length > 0 && rowsBefore.every(isTextFacts)) {
          skillEvents.emit('lint:fixed', { scope, change: { before: rowsBefore, created: [] } });
        }
      });
    }
    if (handled) { event.preventDefault(); event.stopPropagation(); }
    return handled;
  }, 97);
}
