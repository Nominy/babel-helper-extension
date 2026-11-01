// @ts-nocheck
import { loadWorkflowDefaults, updateWorkflowDefaults, normalizeZoomValue } from '../core/workflow-defaults';
import type { TimelineModules } from '../services/timeline-selection-service';
import { captureL0TaskGuard } from '../services/l0-timing-identity';

export function registerZoomPersistence(helper: any, api: Pick<TimelineModules, 'site'>) {
  const ZOOM_PERSIST_DEBOUNCE_MS = 240;
  const isEnabled = () => api.site.isFeatureEnabled('timelineZoomDefaults');

  let boundSlider = null;
  let sliderObserver = null;
  let rootObserver = null;
  let persistTimer = 0;
  let applying = false;
  let cachedDefaults = null;
  let saveChain = Promise.resolve();

  function clearPersistTimer() {
    if (persistTimer) {
      window.clearTimeout(persistTimer);
      persistTimer = 0;
    }
  }

  function clearRootObserver() {
    rootObserver?.disconnect();
    rootObserver = null;
  }

  function watchForSlider() {
    const root = document.body || document.documentElement;
    if (rootObserver || typeof MutationObserver !== 'function' || !(root instanceof HTMLElement)) {
      return;
    }

    rootObserver = new MutationObserver(() => {
      if (!(api.site.getZoomSliderElement() instanceof HTMLElement)) {
        return;
      }

      clearRootObserver();
      helper.bindZoomPersistence();
      void helper.applySavedZoomDefault().catch(() => { });
    });
    rootObserver.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-valuenow', 'aria-valuemax']
    });
  }

  function readSliderValue(slider) {
    if (!(slider instanceof HTMLElement)) {
      return null;
    }

    const numeric = Number(slider.getAttribute('aria-valuenow'));
    return Number.isFinite(numeric) ? numeric : null;
  }

  const isNear = (value, target, tolerance) => value !== null && Math.abs(value - target) <= tolerance;

  async function ensureDefaults() {
    if (!cachedDefaults) {
      cachedDefaults = await loadWorkflowDefaults();
    }
    return cachedDefaults;
  }

  async function persistZoomValue(value) {
    const normalized = normalizeZoomValue(value);
    if (!isEnabled() || !Number.isFinite(normalized) || (await ensureDefaults()).lastZoomValue === normalized) {
      return;
    }

    cachedDefaults = await updateWorkflowDefaults((currentDefaults) => ({
      ...currentDefaults,
      lastZoomValue: normalized
    }));
  }

  function schedulePersistFromSlider(slider) {
    const value = readSliderValue(slider);
    if (!isEnabled() || applying || value === null) {
      return;
    }

    clearPersistTimer();
    persistTimer = window.setTimeout(() => {
      persistTimer = 0;
      saveChain = saveChain.then(() => persistZoomValue(value)).catch(() => { });
    }, ZOOM_PERSIST_DEBOUNCE_MS);
  }

  /** Moves the live slider to an already-normalized zoom value, clamped to its current range. */
  async function applyZoomValueToSlider(value) {
    const isCurrentTask = captureL0TaskGuard();
    const slider = api.site.getZoomSliderElement();
    if (!(slider instanceof HTMLElement)) {
      return false;
    }

    const sliderMin = Number(slider.getAttribute('aria-valuemin'));
    const sliderMax = Number(slider.getAttribute('aria-valuemax'));
    if (!Number.isFinite(sliderMin) || !Number.isFinite(sliderMax) || sliderMax <= sliderMin) {
      return false;
    }

    const target = Math.min(sliderMax, Math.max(sliderMin, value));
    if (isNear(readSliderValue(slider), target, 0.5)) {
      return true;
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!isCurrentTask() || !slider.isConnected) return false;
      const bridgeResult = await api.site.callSelectionBridge('zoom-set', { value: target });
      if (!isCurrentTask() || !slider.isConnected || !bridgeResult?.ok) return false;

      const settled = await helper.waitFor(() => {
        const refreshedSlider = api.site.getZoomSliderElement();
        return isNear(readSliderValue(refreshedSlider), target, 1) ? refreshedSlider : null;
      }, 240, 20);
      if (settled) {
        return true;
      }

      await helper.sleep(32);
    }

    return false;
  }

  helper.bindZoomPersistence = function bindZoomPersistence() {
    if (!isEnabled()) {
      helper.unbindZoomPersistence();
      return false;
    }

    const slider = api.site.getZoomSliderElement();
    if (!(slider instanceof HTMLElement) || typeof MutationObserver !== 'function') {
      watchForSlider();
      return false;
    }

    clearRootObserver();
    if (boundSlider === slider && sliderObserver) {
      return true;
    }

    sliderObserver?.disconnect();
    boundSlider = slider;
    sliderObserver = new MutationObserver((mutations) => {
      if (mutations.some((mutation) => mutation.type === 'attributes' && mutation.attributeName === 'aria-valuenow')) {
        schedulePersistFromSlider(slider);
      }
    });
    sliderObserver.observe(slider, { attributes: true, attributeFilter: ['aria-valuenow'] });
    return true;
  };

  helper.unbindZoomPersistence = function unbindZoomPersistence() {
    clearPersistTimer();
    clearRootObserver();
    sliderObserver?.disconnect();
    sliderObserver = null;
    boundSlider = null;
  };

  helper.applySavedZoomDefault = async function applySavedZoomDefault() {
    const isCurrentTask = captureL0TaskGuard();
    if (!isEnabled()) {
      return false;
    }

    const slider =
      api.site.getZoomSliderElement() ||
      (await helper.waitFor(() => api.site.getZoomSliderElement(), 1000, 50));
    if (!(slider instanceof HTMLElement) || !isCurrentTask()) {
      return false;
    }

    helper.bindZoomPersistence();

    const defaults = await ensureDefaults();
    if (!isCurrentTask() || !slider.isConnected) return false;
    const targetValue = normalizeZoomValue(defaults.lastZoomValue);
    if (!Number.isFinite(targetValue)) {
      return false;
    }

    if (isNear(readSliderValue(slider), targetValue, 0.5)) {
      return true;
    }

    applying = true;
    clearPersistTimer();
    try {
      // The decoded-waveform wait only defers the apply; when the bridge is
      // unavailable or the wait times out, fall back to the proven immediate
      // apply instead of leaving the saved default unapplied.
      const ready = await api.site.callSelectionBridge('zoom-ready', { timeoutMs: 30000 });
      if (
        !isCurrentTask() ||
        ready?.reason === 'missing-slider' ||
        !slider.isConnected ||
        !isEnabled()
      ) {
        return false;
      }

      return await applyZoomValueToSlider(targetValue);
    } finally {
      window.setTimeout(() => {
        applying = false;
      }, 120);
    }
  };

  return {};
}
