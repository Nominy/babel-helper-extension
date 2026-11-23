// @ts-nocheck
import { themeRoot, applyComponent } from '@nominy/babel-extension-frontend';

import { createMagnifierBridgeClient } from '../services/bridge-client-service';
import { WAVEFORM_SCALE_SELECTOR, getWaveformScaleLane } from '../site/waveform-resolvers';
import { captureL0TaskGuard } from '../services/l0-timing-identity';
import {
  loadWorkflowDefaults,
  updateWorkflowDefaults,
  normalizeWaveformScaleValue
} from '../core/workflow-defaults';

export function registerWaveformScaleService(helper: any) {
  if (!helper || helper.__waveformScaleRegistered) {
    return;
  }

  helper.__waveformScaleRegistered = true;

  const EXTENDED_MAX = 1000;
  const EDITOR_ATTR = 'data-babel-helper-waveform-scale-editor';
  const SAVE_DEBOUNCE_MS = 220;

  const callBridge = createMagnifierBridgeClient('waveform-scale-');
  let rowObserver = null;
  let persistTimer = 0;
  let applyingSavedScales = false;
  let controlsBound = false;
  let activeEditor = null;
  let scalesRestored = false;
  let bindingPending = false;
  let bindingRevision = 0;

  const isEnabled = () =>
    typeof helper.isFeatureEnabled !== 'function' || helper.isFeatureEnabled('waveformScaleUnlock');
  const canPersist = () => controlsBound && scalesRestored && !applyingSavedScales;

  function clearPersistTimer() {
    if (persistTimer) {
      window.clearTimeout(persistTimer);
      persistTimer = 0;
    }
  }

  function getWaveformScaleRows() {
    const snapshot = helper.getEditorSnapshot();
    const sliders = Array.from(document.querySelectorAll<HTMLElement>(WAVEFORM_SCALE_SELECTOR));
    return sliders
      .map((slider, index) => {
        const { lane, heading } = getWaveformScaleLane(slider);
        const label = heading ? helper.normalizeText(heading) : '';
        // Babel names no lane where it hides timestamps: a task's only lane is its only track.
        const tracks = heading || sliders.length !== 1
          ? (snapshot?.tracks || []).filter(track => track.label === label)
          : snapshot?.tracks || [];
        return {
          key: label || 'lane-' + index,
          trackId: tracks.length === 1 ? tracks[0].id : '',
          reviewActionId: snapshot?.reviewActionId || '',
          label: label || 'Lane ' + (index + 1),
          slider,
          lane
        };
      })
      .filter((row) => row.slider instanceof HTMLElement && row.lane instanceof HTMLElement);
  }

  function formatInputValue(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      return '';
    }

    const rounded = Math.abs(numeric - Math.round(numeric)) < 0.001 ? Math.round(numeric) : Math.round(numeric * 1000) / 1000;
    return String(rounded);
  }

  async function persistCurrentScales() {
    if (!canPersist()) {
      return;
    }

    // Only the visible lanes: every other lane keeps whatever is stored now, possibly by another tab.
    const nextScales = {};
    for (const row of getWaveformScaleRows()) {
      nextScales[row.key] = normalizeWaveformScaleValue(row.slider.getAttribute('aria-valuenow'));
    }

    await updateWorkflowDefaults((currentDefaults) => ({
      ...currentDefaults,
      waveformScales: {
        ...(currentDefaults.waveformScales || {}),
        ...nextScales
      }
    }));
  }

  function queuePersistCurrentScales() {
    clearPersistTimer();
    persistTimer = window.setTimeout(() => {
      persistTimer = 0;
      // An unreadable record is left as stored; the next scale change saves again.
      void persistCurrentScales().catch(() => { });
    }, SAVE_DEBOUNCE_MS);
  }

  async function setScaleForRow(row, value) {
    const isCurrentTask = captureL0TaskGuard();
    if (!isEnabled() || !row.slider.isConnected || !row.trackId || !row.reviewActionId) return false;
    const normalized = normalizeWaveformScaleValue(value);
    if (!Number.isFinite(normalized)) {
      return false;
    }

    const result = await callBridge('waveform-scale-set', {
      trackId: row.trackId,
      reviewActionId: row.reviewActionId,
      value: normalized,
      max: EXTENDED_MAX
    });

    if (!result?.ok || !isCurrentTask() || !isEnabled() || !row.slider.isConnected) {
      return false;
    }

    if (!applyingSavedScales) scalesRestored = true;
    queuePersistCurrentScales();
    return true;
  }

  function closeScaleEditor() {
    // Detach first: removing the focused input may blur it, and that blur must not commit.
    const editor = activeEditor;
    activeEditor = null;
    editor?.root.remove();
  }

  async function commitScaleEditor() {
    if (!activeEditor) {
      return false;
    }

    const applied = await setScaleForRow(activeEditor.row, activeEditor.input.value);
    closeScaleEditor();
    return applied;
  }

  function openScaleEditor(row) {
    closeScaleEditor();

    const wrapper = row.slider.parentElement;
    if (!(wrapper instanceof HTMLElement)) {
      return;
    }

    const root = document.createElement('div');
    applyComponent(root, 'row');
    themeRoot(root, 'white');
    root.setAttribute(EDITOR_ATTR, row.key);
    Object.assign(root.style, {
      position: 'absolute',
      left: '50%',
      top: '-10px',
      transform: 'translate(-50%, -100%)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: '72px',
      height: '28px',
      zIndex: '6'
    });

    const input = document.createElement('input');
    applyComponent(input, 'input');
    Object.assign(input, {
      type: 'number',
      min: '0.3',
      max: String(EXTENDED_MAX),
      step: '0.1',
      inputMode: 'decimal',
      value: formatInputValue(row.slider.getAttribute('aria-valuenow'))
    });
    input.setAttribute('aria-label', row.label + ' waveform scale');
    Object.assign(input.style, {
      width: '100%',
      height: '100%',
      outline: 'none',
      padding: '0 18px 0 10px',
      textAlign: 'center',
      appearance: 'textfield',
      MozAppearance: 'textfield'
    });

    const suffix = document.createElement('span');
    applyComponent(suffix, 'meta');
    suffix.textContent = 'x';
    Object.assign(suffix.style, {
      position: 'absolute',
      right: '9px',
      top: '50%',
      transform: 'translateY(-50%)',
      pointerEvents: 'none'
    });

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void commitScaleEditor();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeScaleEditor();
      }
    });
    input.addEventListener('blur', () => {
      void commitScaleEditor();
    });

    root.append(input, suffix);
    wrapper.appendChild(root);
    activeEditor = { row, root, input };

    input.focus({ preventScroll: true });
    input.select();
  }

  async function applySavedScales(revision) {
    const isCurrentTask = captureL0TaskGuard();
    const isCurrentBinding = () => revision === bindingRevision && isCurrentTask() && isEnabled();
    applyingSavedScales = true;
    clearPersistTimer();
    try {
      // Read at every binding: another tab may have saved scales since this one last did.
      const defaults = await loadWorkflowDefaults();
      // getEditorSnapshot starts its first refresh asynchronously. Await the
      // committed recording IDs before issuing any saved-scale mutation.
      const snapshot = await helper.refreshEditorSnapshot('waveform-scale-restore');
      if (!isCurrentBinding() || !snapshot) return false;
      const rows = getWaveformScaleRows();
      if (!rows.length) return false;
      const savedScales = defaults.waveformScales || {};
      for (const row of rows) {
        if (!isCurrentBinding()) return false;
        const saved = normalizeWaveformScaleValue(savedScales[row.key]);
        if (!Number.isFinite(saved)) continue;
        if (!await setScaleForRow(row, saved)) return false;
      }
      if (!isCurrentBinding()) return false;
      scalesRestored = true;
      return true;
    } finally {
      if (revision === bindingRevision) applyingSavedScales = false;
    }
  }

  function handleDocumentInput(event) {
    if (event.target instanceof HTMLElement && event.target.matches(WAVEFORM_SCALE_SELECTOR)) {
      queuePersistCurrentScales();
    }
  }

  function handleDocumentDoubleClick(event) {
    const slider = event.target instanceof HTMLElement ? event.target.closest(WAVEFORM_SCALE_SELECTOR) : null;
    const row = slider && getWaveformScaleRows().find((entry) => entry.slider === slider);
    if (!row) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    openScaleEditor(row);
  }

  function bindUiObservers() {
    if (controlsBound) {
      return;
    }

    controlsBound = true;
    document.addEventListener('input', handleDocumentInput, true);
    document.addEventListener('change', handleDocumentInput, true);
    document.addEventListener('dblclick', handleDocumentDoubleClick, true);

    if (typeof MutationObserver !== 'function') {
      return;
    }

    rowObserver = new MutationObserver(queuePersistCurrentScales);

    const firstLane = getWaveformScaleRows()[0]?.lane;
    const observerRoot = firstLane?.closest('main') || firstLane?.parentElement || document.querySelector('main');
    if (!(observerRoot instanceof HTMLElement)) {
      return;
    }

    rowObserver.observe(observerRoot, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-valuenow']
    });
    helper.perf?.count?.('observer.start', { name: 'waveform-scale', root: observerRoot.tagName });
  }

  function unbindUiObservers() {
    clearPersistTimer();
    rowObserver?.disconnect();
    rowObserver = null;

    if (controlsBound) {
      document.removeEventListener('input', handleDocumentInput, true);
      document.removeEventListener('change', handleDocumentInput, true);
      document.removeEventListener('dblclick', handleDocumentDoubleClick, true);
    }

    controlsBound = false;
    closeScaleEditor();
  }

  helper.bindWaveformScaleUnlock = function bindWaveformScaleUnlock() {
    const isCurrentTask = captureL0TaskGuard();
    if (!isEnabled()) {
      helper.unbindWaveformScaleUnlock();
      return false;
    }
    if (controlsBound || bindingPending) return true;
    const revision = ++bindingRevision;
    bindingPending = true;

    void callBridge('waveform-scale-unlock-enable', {
      max: EXTENDED_MAX
    }).then(async result => {
      if (revision !== bindingRevision || !isCurrentTask() || !isEnabled() || !result?.ok) return;
      bindUiObservers();
      await applySavedScales(revision);
    }).finally(() => {
      if (revision === bindingRevision) bindingPending = false;
    });
    return true;
  };

  helper.unbindWaveformScaleUnlock = function unbindWaveformScaleUnlock() {
    bindingRevision += 1;
    bindingPending = false;
    scalesRestored = false;
    applyingSavedScales = false;
    unbindUiObservers();
    void callBridge('waveform-scale-unlock-disable', {});
  };
}
