import { createConfig } from './config';
import { CLASSIC_LAYOUTS_AVAILABLE } from './editor-mode';
import { createState } from './state-store';
import { createLogger } from './logger';
import {
  DEFAULT_EXTENSION_SETTINGS,
  SETTINGS_STORAGE_KEY,
  type ExtensionSettings,
  type FeatureSettingKey,
  type WebsiteAppearanceSettings,
  loadExtensionSettings,
  normalizeExtensionSettings,
  normalizeWebsiteAppearanceSettings,
  saveExtensionSettings
} from './settings';
import { isEditable, isVisible, dispatchClick, sleep } from '@nominy/babel-babel-runtime';
import { normalizeText, setEditableValue, waitFor } from '../hooks/dom';
import { registerLifecycle } from './lifecycle';
import type { FeatureContext } from './types';
import { createBuiltinServiceRegistry } from './service-registry';
import { createScope } from '../mod-platform/scope';
import { createAnalyticsStore } from './analytics-store';
import { createPerfRuntime } from './perf';
import { registerExtendedDiffViewService } from '../features/extended-diff-view-feature';
import { createFaultReportService, type FaultReportService } from '../features/fault-report-feature';
import { createLookupService, type LookupService, type LookupTarget } from '../features/lookup-feature';
import { registerRecoveredEditorSnapshotService } from '../services/recovered-editor-snapshot-service';
import type * as SessionRuntimeModule from '../content/lazy-session';
import { createModController } from '../content/mod-controller';
import { createWebsiteAppearanceController } from '../content/website-appearance';
import {
  createWebsiteAppearancePanel,
  type WebsiteAppearanceCommitResult
} from '../content/website-appearance-panel';
import { registerL0ReplaceListener } from '../content/l0-replace-listener';
import { registerL0TimingListener } from '../content/l0-timing-listener';
import { createStartupGate, type StartupGate } from '../content/startup-gate';
import { createCommunityCenterLauncher, type CommunityCenterLauncher } from '../content/community-center-launcher';
import { registerReviewAnalytics } from '../content/review-analytics';
import { registerCustomLinterSettingsForwarding } from '../features/custom-linter/feature';
import { createSkillEventBus } from './skill-events';
import { createQuestGuide, type QuestGuide } from '../content/quest-guide';

type LoadedSessionRuntimeModule = typeof SessionRuntimeModule;

type PendingAppearancePreview = {
  settings: WebsiteAppearanceSettings;
  revision: number;
  key: string | null;
};

const SETTINGS_NOT_LOADED_MESSAGE = 'Settings are still loading.';
const SAVE_FAILED_MESSAGE = 'Could not save settings.';

type ChromeStorageChange = {
  newValue?: unknown;
};

type ChromeRuntimeHost = {
  runtime: {
    getURL: (path: string) => string;
    getManifest?: () => { version?: string };
  };
  storage?: {
    onChanged?: {
      addListener: (
        listener: (changes: Record<string, ChromeStorageChange>, areaName: string) => void
      ) => void;
      removeListener: (
        listener: (changes: Record<string, ChromeStorageChange>, areaName: string) => void
      ) => void;
    };
  };
};

/**
 * The identity of the appearance that is currently painted, used only when a commit or a
 * storage echo has to decide whether it is looking at that same appearance. Serializing is
 * far more expensive than a preview itself, and a drag produces one preview per frame and
 * a commit once, so the string is earned on first use rather than on every preview.
 */
function pendingPreviewKey(pending: PendingAppearancePreview): string {
  if (pending.key === null) {
    pending.key = JSON.stringify(pending.settings);
  }
  return pending.key;
}

function getChromeApi(): ChromeRuntimeHost | null {
  // Chrome exposes the extension API as a global that is absent from DOM typings.
  const chromeApi = (globalThis as typeof globalThis & { chrome?: Partial<ChromeRuntimeHost> }).chrome;
  return typeof chromeApi?.runtime?.getURL === 'function' ? chromeApi as ChromeRuntimeHost : null;
}

export function createHelperKernel() {
  const state = createState();
  let settings = normalizeExtensionSettings(DEFAULT_EXTENSION_SETTINGS);
  const config = createConfig(settings.features, settings.shortcuts, settings.playbackRewindMs);
  const analytics = createAnalyticsStore();
  const skillEvents = createSkillEventBus();
  const perf = createPerfRuntime();
  let sessionRuntimeModule: LoadedSessionRuntimeModule | null = null;
  let sessionRuntimeLoadPromise: Promise<LoadedSessionRuntimeModule> | null = null;
  const modController = createModController({ initialSettings: settings });
  const kernelScope = createScope(`builtin:kernel:${modController.generation}`);
  const websiteAppearanceController = createWebsiteAppearanceController();
  let appearanceDisposed = false;
  let appearanceCommitGeneration = 0;
  let appearanceCommitQueue: Promise<unknown> = Promise.resolve();
  let appearancePreviewRevision = 0;
  let pendingAppearancePreview: PendingAppearancePreview | null = null;
  let storedSettingsLoaded = false;
  let startPromise: Promise<void> | null = null;
  let kernelViewServicesReady = false;
  let startupGate: StartupGate | null = null;
  let communityCenter: CommunityCenterLauncher | null = null;
  let questGuide: QuestGuide | null = null;
  /** The lifecycle admission whose session features the latest committed activation attached. */
  let activatedAdmission: { reviewActionId?: string } | null = null;

  const helper: any = {
    config,
    settings,
    state,
    analytics,
    skillEvents,
    perf,
    isFeatureEnabled(featureKey: FeatureSettingKey) {
      return Boolean(helper.settings?.features?.[featureKey]);
    },
    runtime: {
      scheduleRouteRefresh() {
        return false;
      },
      refreshRouteSession() {
        return false;
      },
      isSessionInteractive() {
        return false;
      },
      onLoaded(reason?: string) {
        return helper.runtime.activateFeature('session', reason || 'on-loaded');
      },
      activateFeature(_id: string, reason?: string) {
        return activateSessionRuntime(reason || 'activate');
      },
      deactivateFeature(_id: string, reason?: string) {
        return deactivateSessionRuntime(reason || 'deactivate');
      },
      ensureSessionRuntime(reason?: string) {
        return ensureSessionRuntime(reason || 'session-ready');
      }
    },
    isEditable,
    isVisible,
    normalizeText,
    setEditableValue,
    dispatchClick,
    sleep,
    waitFor
  };

  function previewWebsiteAppearance(nextAppearance: WebsiteAppearanceSettings) {
    if (appearanceDisposed || !storedSettingsLoaded) {
      return;
    }
    const normalizedAppearance = normalizeWebsiteAppearanceSettings(nextAppearance);
    pendingAppearancePreview = {
      settings: normalizedAppearance,
      revision: (appearancePreviewRevision += 1),
      key: null
    };
    settings = {
      ...settings,
      websiteAppearance: normalizedAppearance
    };
    helper.settings = settings;
    websiteAppearanceController.apply(normalizedAppearance);
  }

  function commitWebsiteAppearance(
    nextAppearance: WebsiteAppearanceSettings
  ): Promise<WebsiteAppearanceCommitResult> {
    if (appearanceDisposed) {
      return Promise.resolve({ saved: false });
    }
    const normalizedAppearance = normalizeWebsiteAppearanceSettings(nextAppearance);
    const appearanceKey = JSON.stringify(normalizedAppearance);
    const previewRevision =
      pendingAppearancePreview !== null &&
      pendingPreviewKey(pendingAppearancePreview) === appearanceKey
        ? pendingAppearancePreview.revision
        : appearancePreviewRevision;
    const generation = appearanceCommitGeneration;
    const isSuperseded = () =>
      appearanceDisposed ||
      generation !== appearanceCommitGeneration ||
      (pendingAppearancePreview !== null &&
        (pendingPreviewKey(pendingAppearancePreview) !== appearanceKey ||
          pendingAppearancePreview.revision !== previewRevision));
    const runCommit = async (): Promise<WebsiteAppearanceCommitResult> => {
      if (isSuperseded()) {
        return { saved: false };
      }
      if (!storedSettingsLoaded) {
        return { saved: false, error: SETTINGS_NOT_LOADED_MESSAGE };
      }
      // Only websiteAppearance may travel with this write: the rest of the record belongs
      // to whoever wrote it last, including the options page in another tab.
      const stored = await loadExtensionSettings();
      if (!stored.loaded) {
        // A blind write would push defaults over whatever the record really holds.
        return { saved: false, error: stored.error ?? SAVE_FAILED_MESSAGE };
      }
      if (isSuperseded()) {
        return { saved: false };
      }
      const completeSettings = normalizeExtensionSettings({
        ...stored.settings,
        websiteAppearance: normalizedAppearance
      });
      try {
        await saveExtensionSettings(completeSettings);
      } catch (error: unknown) {
        // The preview stays pending so the page keeps the user's values and a retry wins.
        return {
          saved: false,
          error: error instanceof Error ? error.message : SAVE_FAILED_MESSAGE
        };
      }
      if (
        pendingAppearancePreview !== null &&
        pendingPreviewKey(pendingAppearancePreview) === appearanceKey &&
        pendingAppearancePreview.revision === previewRevision
      ) {
        pendingAppearancePreview = null;
      }
      return { saved: true };
    };
    const commit = appearanceCommitQueue.then(runCommit);
    appearanceCommitQueue = commit;
    return commit;
  }

  const websiteAppearancePanel = createWebsiteAppearancePanel({
    getSettings: () => settings.websiteAppearance,
    getShortcuts: () => settings.shortcuts,
    onPreview: previewWebsiteAppearance,
    onCommit: commitWebsiteAppearance
  });
  kernelScope.defer(() => {
    appearanceDisposed = true;
    appearanceCommitGeneration += 1;
    pendingAppearancePreview = null;
    websiteAppearancePanel.dispose();
    websiteAppearanceController.dispose();
  });

  let faultReport: FaultReportService | null = null;
  let lookup: LookupService | null = null;
  function reconcileKernelViewServices() {
    if (!kernelViewServicesReady || kernelScope.disposed) {
      return;
    }
    if (helper.isFeatureEnabled('extendedDiffView')) {
      registerExtendedDiffViewService(helper);
    } else {
      helper.unbindExtendedDiffView?.();
    }
    if (CLASSIC_LAYOUTS_AVAILABLE && helper.isFeatureEnabled('faultReport')) {
      faultReport ??= createFaultReportService();
      void faultReport.enable();
    } else {
      faultReport?.disable();
    }
    if (helper.isFeatureEnabled('wordLookup')) {
      const service = lookup ??= createLookupService({ getShortcuts: () => helper.config?.shortcuts });
      // The session's shortcut hands a selection to the panel through the helper.
      helper.lookupSelection = (target: LookupTarget) => service.request(target);
      void service.enable();
    } else {
      delete helper.lookupSelection;
      lookup?.disable();
    }
  }

  function applySettings(nextSettings: ExtensionSettings, reason: string) {
    settings = normalizeExtensionSettings(nextSettings);
    helper.settings = settings;
    websiteAppearanceController.apply(settings.websiteAppearance);
    // Every applySettings call comes from stored or external settings, never from a
    // panel preview, so an open editor must adopt what the storage layer just handed us.
    websiteAppearancePanel.sync(settings.websiteAppearance);

    Object.assign(helper.config, createConfig(settings.features, settings.shortcuts, settings.playbackRewindMs));
    reconcileKernelViewServices();
    startupGate?.refresh();
    communityCenter?.refresh();
    questGuide?.refresh();
    modController.updateSettings(helper.settings, reason);
    reconcileFeatureAccess(reason);
  }

  /** Both callers hand over normalized settings: the loaded record or a normalized storage change. */
  function reconcileStoredSettings(normalized: ExtensionSettings, reason: string) {
    const pendingPreview = pendingAppearancePreview;
    if (!pendingPreview) {
      applySettings(normalized, reason);
      return;
    }

    if (
      JSON.stringify(normalized.websiteAppearance) === pendingPreviewKey(pendingPreview)
    ) {
      pendingAppearancePreview = null;
      applySettings(normalized, reason);
      return;
    }

    applySettings(
      {
        ...normalized,
        websiteAppearance: settings.websiteAppearance
      },
      reason
    );
  }

  const services = createBuiltinServiceRegistry();

  const logger = createLogger('kernel');
  const featureContext: FeatureContext = {
    helper,
    services,
    scope: kernelScope,
    state,
    config,
    runtime: helper.runtime,
    onDispose: (disposer) => {
      kernelScope.defer(disposer);
    },
    logger
  };

  function reconcileFeatureAccess(reason: string) {
    if (sessionRuntimeModule) {
      void sessionRuntimeModule.reconcileSessionFeatureAccess(featureContext, reason)
        .catch(error => logger.warn('[babel-helper] feature access reconciliation failed', error));
    }
  }

  function bindSettingsForwarding() {
    const storageChanges = getChromeApi()?.storage?.onChanged;
    if (!storageChanges) {
      return;
    }

    const onSettingsChanged = (
      changes: Record<string, ChromeStorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(SETTINGS_STORAGE_KEY in changes)) {
        return;
      }
      // The change event carries the stored record, newer than any read still in flight,
      // so a failed initial read is over.
      storedSettingsLoaded = true;
      reconcileStoredSettings(
        normalizeExtensionSettings(changes[SETTINGS_STORAGE_KEY]?.newValue),
        'storage-change'
      );
    };

    try {
      storageChanges.addListener(onSettingsChanged);
    } catch {
      try {
        storageChanges.removeListener(onSettingsChanged);
      } catch {
        // The extension context may already be invalidated; the listener is then gone with it.
      }
      return;
    }
    kernelScope.defer(() => storageChanges.removeListener(onSettingsChanged));
  }

  async function loadSessionRuntimeModule() {
    if (sessionRuntimeModule) {
      return sessionRuntimeModule;
    }
    if (!sessionRuntimeLoadPromise) {
      perf.mark('session-runtime-import');
      sessionRuntimeLoadPromise = (async () => {
        let url = './lazy-session.js';
        try {
          url = getChromeApi()?.runtime.getURL('dist/content/lazy-session.js') ?? url;
        } catch {
          // An invalidated extension context falls back to the bundle-relative module.
        }
        // Dynamic extension URLs cannot be statically resolved; lazy-session owns this module shape.
        return import(url) as unknown as Promise<LoadedSessionRuntimeModule>;
      })();
    }
    try {
      sessionRuntimeModule = await sessionRuntimeLoadPromise;
    } catch (error: unknown) {
      sessionRuntimeLoadPromise = null;
      throw error;
    }
    perf.measure('session-runtime-import', 'session-runtime-import');
    return sessionRuntimeModule;
  }

  async function ensureSessionRuntime(reason: string) {
    const module = await loadSessionRuntimeModule();
    if (typeof module.ensureSessionRuntime !== 'function') {
      return true;
    }
    return module.ensureSessionRuntime(featureContext, reason);
  }

  function activateSessionRuntime(reason: string) {
    // The lifecycle admits a reopened task before the closed entry's teardown finishes;
    // Helper is attached to an admission only once this activation commits for it.
    const admission = helper.state.nativeSessionAdmission;
    return modController.activateSession(reason, async (isCurrent) => {
      perf.setPhase('session-ready', { reason });
      const module = await loadSessionRuntimeModule();
      if (!isCurrent()) return false;
      if (typeof module.activateSessionFeatures === 'function') {
        const activated = await module.activateSessionFeatures(featureContext, reason);
        if (!activated) {
          return false;
        }
      }
      activatedAdmission = admission;
      questGuide?.setSessionActive(true);
      perf.setPhase('active', { reason });
      return true;
    });
  }

  function deactivateSessionRuntime(reason: string) {
    return modController.deactivateSession(reason, async () => {
      questGuide?.setSessionActive(false);
      if (
        sessionRuntimeModule &&
        typeof sessionRuntimeModule.deactivateSessionFeatures === 'function'
      ) {
        await sessionRuntimeModule.deactivateSessionFeatures(featureContext, reason);
      }
      perf.setPhase('route-ready', { reason });
      return true;
    });
  }

  function startKernel() {
    if (startPromise) {
      return startPromise;
    }

    modController.start('kernel-start');
    startPromise = (async () => {
      try {
        kernelScope.defer(registerCustomLinterSettingsForwarding({ helper }));
        const guide = createQuestGuide({
          helper,
          events: skillEvents,
          getSettings: () => settings,
          helperVersion: getChromeApi()?.runtime.getManifest?.().version ?? ''
        });
        questGuide = guide;
        kernelScope.defer(() => {
          if (questGuide === guide) questGuide = null;
          guide.dispose();
        });
        // Created before the settings read so its key guard precedes page listeners.
        const gate = createStartupGate({
          getSettings: () => settings,
          timingState: helper.state,
          readHelperSessionReviewActionId: () => modController.phase === 'active' &&
            activatedAdmission === helper.state.nativeSessionAdmission ? activatedAdmission?.reviewActionId ?? '' : '',
          preparePlayback: async () => {
            if (typeof helper.getPlaybackState !== 'function') {
              throw new Error('Helper\'s playback service is not attached to this task.');
            }
            return helper.getPlaybackState();
          },
          onOpenChange: open => questGuide?.setGateOpen(open)
        });
        startupGate = gate;
        kernelScope.defer(() => {
          if (startupGate === gate) startupGate = null;
          gate.dispose();
        });
        // Bound before the read: a change written while it is in flight is not missed.
        bindSettingsForwarding();
        const loadedSettings = await loadExtensionSettings();
        // A stop during the read already disposed this kernel and its storage listener; apply nothing.
        if (kernelScope.disposed) return;
        // Only a storage change can have marked the settings loaded yet; its record is newer.
        if (!storedSettingsLoaded) {
          storedSettingsLoaded = loadedSettings.loaded;
          reconcileStoredSettings(loadedSettings.settings, 'settings-loaded');
        }
        // Covers the task before session admission; lifecycle admits underneath it.
        gate.start();

        perf.setPhase('route-ready', { reason: 'kernel-start' });
        registerLifecycle(helper);
        kernelScope.defer(() => helper.runtime.disposeLifecycle?.());
        const launcher = createCommunityCenterLauncher({ isCardEnabled: () => helper.isFeatureEnabled('communityCenter') });
        communityCenter = launcher;
        kernelScope.defer(() => {
          if (communityCenter === launcher) communityCenter = null;
          launcher.dispose();
        });
        launcher.refresh();
        kernelScope.defer(registerReviewAnalytics());
        const disposeL0ReplaceListener = registerL0ReplaceListener(helper);
        kernelScope.defer(disposeL0ReplaceListener);
        const disposeL0TimingListener = registerL0TimingListener(helper.state, helper);
        kernelScope.defer(disposeL0TimingListener);
        registerRecoveredEditorSnapshotService(helper);
        kernelViewServicesReady = true;
        kernelScope.defer(() => {
          kernelViewServicesReady = false;
          helper.unbindExtendedDiffView?.();
          faultReport?.disable();
          delete helper.lookupSelection;
          lookup?.disable();
        });
        reconcileKernelViewServices();
        modController.ready('kernel-ready');
      } catch (error: unknown) {
        await stopKernel('kernel-start-error');
        throw error;
      }
    })();
    return startPromise;
  }

  function stopKernel(reason = 'kernel-stop') {
    return modController.stop(reason, async () => {
      if (sessionRuntimeModule && typeof sessionRuntimeModule.stopSessionRuntime === 'function') {
        await sessionRuntimeModule.stopSessionRuntime(featureContext, reason);
      }
      await kernelScope.dispose(reason);
    });
  }

  return {
    helper,
    controller: modController,
    generation: modController.generation,
    start: startKernel,
    onLoaded(reason?: string) {
      return activateSessionRuntime(reason || 'kernel-on-loaded');
    },
    stop: stopKernel
  };
}
