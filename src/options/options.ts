import { ensureUiStyles } from '@nominy/babel-extension-frontend';
import {
  AVAILABLE_FEATURE_KEYS,
  CUSTOM_LINTER_DEFAULTS_VERSION,
  CUSTOM_LINTER_RULE_SETTINGS,
  DEFAULT_EXTENSION_SETTINGS,
  FEATURE_META,
  decodeGhostCursorSettingsShare,
  encodeGhostCursorSettingsShare,
  type ExtensionSettings,
  type FeatureSettingKey,
  type GhostCursorSettings,
  type StartupCheckSettings,
  loadExtensionSettings,
  saveExtensionSettings
} from '../core/settings';
import { CLASSIC_LAYOUTS_AVAILABLE, CLASSIC_LAYOUTS_UNAVAILABLE, availableEditorMode, confirmEditorModeRegistration, normalizeEditorMode, type EditorMode } from '../core/editor-mode';
import { formatHighlightedWordsForTextarea, normalizeHighlightedWords } from '../core/highlighted-words';
import {
  SHORTCUT_ACTIONS,
  SHORTCUT_CONTEXT_LABELS,
  formatShortcut,
  normalizeShortcutSettings,
  shortcutBindingFromEvent,
  shortcutClash,
  typesCharacter,
  type ShortcutAction,
  type ShortcutClash,
  type ShortcutBinding,
  type ShortcutSettings
} from '../core/shortcuts';
import { MAX_PLAYBACK_REWIND_MS, MIN_PLAYBACK_REWIND_MS } from '../core/rewind-amount';

type RuleInputMap = Record<string, HTMLInputElement>;
type GhostCursorInputMap = {
  gradientEnabled: HTMLInputElement;
  color: HTMLInputElement;
  gradientColor: HTMLInputElement;
  thickness: HTMLInputElement;
  thicknessValue: HTMLOutputElement;
  motion: HTMLSelectElement;
};
type StartupCheckInputMap = Record<keyof StartupCheckSettings, HTMLInputElement>;

const STARTUP_CHECK_ROLES: Record<keyof StartupCheckSettings, string> = {
  enabled: 'startup-check-enabled',
  waitForTimestamps: 'startup-check-wait-timestamps',
  waitForDenoising: 'startup-check-wait-denoising'
};

/** Feature cards that open a settings subpage: [data-role, button label]. */
const FEATURE_SUBPAGE_BUTTONS: Partial<Record<FeatureSettingKey, readonly [string, string]>> = {
  customLinter: ['manage-custom-linter-rules', 'Rules'],
  proportionalCursorRestore: ['customize-ghost-cursor', 'Customize'],
  audioEnhancement: ['manage-zipenhancer', 'Denoise settings']
};

function requireElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector(selector);
  if (!(element instanceof HTMLElement)) {
    throw new Error('Missing required element: ' + selector);
  }

  return element as T;
}

function getStartupCheckInputs(): StartupCheckInputMap {
  const inputs = {} as StartupCheckInputMap;
  for (const key of Object.keys(STARTUP_CHECK_ROLES) as (keyof StartupCheckSettings)[]) {
    inputs[key] = requireElement<HTMLInputElement>(`[data-role="${STARTUP_CHECK_ROLES[key]}"]`);
  }
  return inputs;
}

function readStartupCheckInputs(inputs: StartupCheckInputMap): StartupCheckSettings {
  return {
    enabled: inputs.enabled.checked,
    waitForTimestamps: inputs.waitForTimestamps.checked,
    waitForDenoising: inputs.waitForDenoising.checked
  };
}

function getGhostCursorInputs(): GhostCursorInputMap {
  return {
    gradientEnabled: requireElement<HTMLInputElement>('[data-role="ghost-cursor-gradient-enabled"]'),
    color: requireElement<HTMLInputElement>('[data-role="ghost-cursor-color"]'),
    gradientColor: requireElement<HTMLInputElement>('[data-role="ghost-cursor-gradient-color"]'),
    thickness: requireElement<HTMLInputElement>('[data-role="ghost-cursor-thickness"]'),
    thicknessValue: requireElement<HTMLOutputElement>('[data-role="ghost-cursor-thickness-value"]'),
    motion: requireElement<HTMLSelectElement>('[data-role="ghost-cursor-motion"]')
  };
}

function createShortcutEditor(onChange: () => void) {
  const list = requireElement<HTMLElement>('[data-role="shortcut-list"]');
  const status = requireElement<HTMLElement>('[data-role="shortcut-status"]');
  const resetAll = requireElement<HTMLButtonElement>('[data-role="reset-shortcuts"]');
  const actions = CLASSIC_LAYOUTS_AVAILABLE ? SHORTCUT_ACTIONS : SHORTCUT_ACTIONS.filter(action => action.id !== 'tiling.rotate');
  let settings: ShortcutSettings = {};
  let recording: { id: string; add: boolean; button: HTMLButtonElement; label: string; accessibleLabel: string } | null = null;
  let rightShiftPressed = false;
  const rows = new Map<string, { where: HTMLElement; value: HTMLElement; warning: HTMLElement; status: HTMLElement }>();
  let recordedCode: string | null = null;

  function effectiveBindings(action: ShortcutAction): ShortcutBinding[] {
    return settings[action.id] === undefined ? action.defaults : settings[action.id] ?? [];
  }

  /** Two shortcuts on one key are a problem only where one key press can mean both. */
  function refresh() {
    for (const action of actions) {
      const row = rows.get(action.id)!;
      row.value.textContent = formatShortcut(settings, action.id);
      // The text owns the keys that type a character, so where a shortcut acts depends on its key.
      row.where.textContent = `${SHORTCUT_CONTEXT_LABELS[action.context]}.${
        action.context !== 'text' && action.context !== 'lookup' && effectiveBindings(action).some(typesCharacter)
          ? ' Not while the caret is in text: there this key types a character.' : ''}`;
      const met = (kind: ShortcutClash) =>
        actions.filter(other => shortcutClash(settings, action.id, other.id) === kind).map(other => other.label);
      const conflicts = met('conflict'), takes = met('overrides'), yields = met('overridden');
      const notes = [
        conflicts.length ? `Conflicts with ${conflicts.join(', ')}.` : '',
        takes.length ? `While a timeline selection is open, this takes the key from ${takes.join(', ')}.` : '',
        yields.length ? `While a timeline selection is open, the key goes to ${yields.join(', ')}.` : ''
      ].filter(Boolean);
      row.warning.textContent = notes.join(' ');
      row.warning.hidden = notes.length === 0;
      row.warning.style.color = conflicts.length ? 'var(--bui-warning)' : '';
    }
  }

  function stopRecording() {
    if (recording) {
      recording.button.setAttribute('aria-pressed', 'false');
      recording.button.textContent = recording.label;
      recording.button.setAttribute('aria-label', recording.accessibleLabel);
      rows.get(recording.id)!.status.textContent = 'Cancelled.';
      recording = null;
    }
    rightShiftPressed = false;
  }

  for (const action of actions) {
    const card = document.createElement('fieldset');
    card.className = 'bui-card bui-stack';
    const title = document.createElement('legend');
    title.className = 'bui-label';
    title.textContent = action.label;
    const where = document.createElement('p');
    where.className = 'bui-hint';
    where.id = `shortcut-where-${action.id}`;
    // Filled in by refresh(): it depends on the key the shortcut is bound to.
    const value = document.createElement('kbd');
    value.className = 'bui-kbd';
    value.id = `shortcut-${action.id}`;
    const warning = document.createElement('p');
    warning.className = 'bui-hint';
    warning.id = `shortcut-conflict-${action.id}`;
    warning.setAttribute('aria-live', 'polite');
    const rowStatus = document.createElement('p');
    rowStatus.className = 'bui-status';
    rowStatus.id = `shortcut-status-${action.id}`;
    rowStatus.setAttribute('role', 'status');
    rowStatus.setAttribute('aria-live', 'polite');
    const controls = document.createElement('div');
    controls.className = 'bui-row';
    for (const [operation, label] of [
      ['record', 'Record'], ['add', 'Add'], ['clear', 'Clear'], ['reset', 'Reset']
    ]) {
      const button = document.createElement('button');
      const accessibleLabel = `${label}: ${action.label}`;
      button.type = 'button';
      button.className = 'bui-button';
      button.textContent = label;
      button.setAttribute('aria-label', accessibleLabel);
      button.setAttribute('aria-describedby', `${where.id} ${value.id} ${warning.id} ${rowStatus.id} shortcuts-help`);
      if (operation === 'record' || operation === 'add') button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => {
        const cancelsOwnRecording = recording?.button === button;
        stopRecording();
        if (cancelsOwnRecording) return;
        if (operation === 'record' || operation === 'add') {
          recording = { id: action.id, add: operation === 'add', button, label, accessibleLabel };
          button.setAttribute('aria-pressed', 'true');
          button.textContent = 'Cancel';
          button.setAttribute('aria-label', `Cancel recording: ${action.label}`);
          rowStatus.textContent = 'Press the keys…';
          button.focus();
          return;
        }
        settings = { ...settings };
        if (operation === 'clear') settings[action.id] = null;
        else delete settings[action.id];
        refresh();
        rowStatus.textContent = `${action.label}: ${formatShortcut(settings, action.id)}.`;
        onChange();
      });
      controls.appendChild(button);
    }
    card.append(title, where, value, controls, rowStatus, warning);
    rows.set(action.id, { where, value, warning, status: rowStatus });
    list.appendChild(card);
  }

  document.addEventListener('keydown', event => {
    if (!recording) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.code === 'ShiftRight') rightShiftPressed = true;
    else if (!event.shiftKey) rightShiftPressed = false;
    if (event.repeat) return;
    const binding = shortcutBindingFromEvent(event);
    if (!binding) return;
    if (binding.shiftKey && rightShiftPressed) binding.rightShift = true;
    const { id, add, button } = recording;
    recordedCode = event.code;
    const action = actions.find(item => item.id === id)!;
    const next = add ? [...effectiveBindings(action), binding] : [binding];
    settings = normalizeShortcutSettings({ ...settings, [id]: next });
    stopRecording();
    refresh();
    rows.get(id)!.status.textContent = `${action.label}: ${formatShortcut(settings, id)}.`;
    button.focus();
    onChange();
  }, true);
  document.addEventListener('keyup', event => {
    if (event.code === 'ShiftRight' || !event.shiftKey) rightShiftPressed = false;
    if (event.code === recordedCode) {
      recordedCode = null;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    if (recording && /^(?:Control|Alt|Shift|Meta)(?:Left|Right)$/.test(event.code)) {
      stopRecording();
    }
  }, true);
  window.addEventListener('blur', () => {
    if (recording) stopRecording();
  });
  resetAll.addEventListener('click', () => {
    stopRecording();
    settings = {};
    refresh();
    status.textContent = 'Shortcuts reset.';
    onChange();
  });
  refresh();
  return {
    stopRecording,
    getSettings: () => settings,
    setSettings(next: ShortcutSettings) {
      stopRecording();
      settings = normalizeShortcutSettings(next);
      refresh();
    }
  };
}

/** Number field for the rewind step, shown inside the Segment shortcuts card. */
function createPlaybackRewindField(): { field: HTMLElement; input: HTMLInputElement } {
  const field = document.createElement('div');
  field.className = 'feature-actions bui-stack';
  const caption = document.createElement('span');
  caption.className = 'bui-label';
  caption.id = 'playback-rewind-ms-label';
  caption.textContent = 'Rewind step (ms)';
  const input = document.createElement('input');
  input.type = 'number';
  input.className = 'bui-input';
  input.min = String(MIN_PLAYBACK_REWIND_MS);
  input.max = String(MAX_PLAYBACK_REWIND_MS);
  input.step = '1';
  input.setAttribute('aria-labelledby', caption.id);
  input.setAttribute('aria-describedby', 'playback-rewind-ms-help');
  const hint = document.createElement('span');
  hint.className = 'bui-hint';
  hint.id = 'playback-rewind-ms-help';
  hint.textContent = `How far Rewind playback jumps back. 1000 ms = 1 second; ${MIN_PLAYBACK_REWIND_MS} to ${MAX_PLAYBACK_REWIND_MS} ms.`;
  field.append(caption, input, hint);
  // The card is a <label>: clicks on the caption or hint must not toggle the feature.
  field.addEventListener('click', (event) => {
    if (event.target !== input) event.preventDefault();
  });
  return { field, input };
}

function renderFeatureCards(list: HTMLElement, playbackRewindField: HTMLElement) {
  const inputs = new Map<FeatureSettingKey, HTMLInputElement>();
  const fragment = document.createDocumentFragment();

  for (const key of AVAILABLE_FEATURE_KEYS) {
    const card = document.createElement('label');
    card.className = 'feature-card bui-card bui-setting-toggle';

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.name = key;
    input.className = 'feature-toggle bui-checkbox';

    const details = document.createElement('div');
    details.className = 'feature-details bui-stack';

    const title = document.createElement('div');
    title.className = 'feature-title bui-label';
    title.textContent = FEATURE_META[key].label;

    const description = document.createElement('div');
    description.className = 'feature-description bui-hint';
    description.textContent = FEATURE_META[key].description;

    details.appendChild(title);
    details.appendChild(description);

    const subpageButton = FEATURE_SUBPAGE_BUTTONS[key];
    if (subpageButton) {
      const actions = document.createElement('div');
      actions.className = 'feature-actions bui-row';

      const actionButton = document.createElement('button');
      actionButton.type = 'button';
      actionButton.className = 'link-btn bui-button';
      [actionButton.dataset.role, actionButton.textContent] = subpageButton;
      actions.appendChild(actionButton);
      details.appendChild(actions);
    }
    if (key === 'rowActions') details.appendChild(playbackRewindField);

    card.appendChild(input);
    card.appendChild(details);
    fragment.appendChild(card);
    inputs.set(key, input);
  }

  list.prepend(fragment);
  return inputs;
}

function renderCustomLinterRuleCards(list: HTMLElement): RuleInputMap {
  const inputs: RuleInputMap = {};
  const fragment = document.createDocumentFragment();

  for (const rule of CUSTOM_LINTER_RULE_SETTINGS) {
    const card = document.createElement('label');
    card.className = 'rule-card bui-card bui-setting-toggle';

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.name = `custom-linter-rule-${rule.id}`;
    input.className = 'rule-toggle bui-checkbox';
    input.dataset.ruleId = rule.id;

    const details = document.createElement('span');

    const title = document.createElement('span');
    title.className = 'rule-title bui-label';
    title.textContent = rule.label;

    const description = document.createElement('span');
    description.className = 'rule-description bui-hint';
    description.textContent = rule.description;

    details.appendChild(title);
    details.appendChild(description);
    card.appendChild(input);
    card.appendChild(details);
    fragment.appendChild(card);
    inputs[rule.id] = input;
  }

  list.replaceChildren(fragment);
  return inputs;
}

function applyGhostCursorSettingsToInputs(
  settings: GhostCursorSettings,
  inputs: GhostCursorInputMap
) {
  inputs.gradientEnabled.checked = settings.gradientEnabled;
  inputs.color.value = settings.color;
  inputs.gradientColor.value = settings.gradientColor;
  inputs.thickness.value = String(settings.thickness);
  inputs.thicknessValue.value = String(settings.thickness);
  inputs.thicknessValue.textContent = `${settings.thickness} px`;
  inputs.motion.value = settings.motion;
}

function downloadJson(data: unknown, filename: string) {
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

async function loadAnalyticsData(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chromeApi = (globalThis as { chrome?: any }).chrome;
    if (!chromeApi?.storage?.local) {
      reject(new Error('Chrome storage API not available'));
      return;
    }
    chromeApi.storage.local.get('babel_helper_analytics', (items: Record<string, unknown> | undefined) => {
      const lastError = chromeApi.runtime?.lastError;
      if (lastError) reject(new Error(lastError.message || 'Could not read logs.'));
      else resolve(items?.['babel_helper_analytics'] ?? null);
    });
  });
}

async function boot() {
  const featureList = requireElement<HTMLElement>('[data-role="feature-list"]');
  const statusElement = requireElement<HTMLElement>('[data-role="status"]');
  const editorModeInput = requireElement<HTMLSelectElement>('[data-role="editor-mode"]');
  const editorModeHelp = requireElement<HTMLElement>('[data-role="editor-mode-help"]');
  if (CLASSIC_LAYOUTS_AVAILABLE) {
    editorModeInput.add(new Option('Classic table', 'classic'));
    editorModeInput.add(new Option('Tiling (arrange speakers)', 'tiling'));
    editorModeHelp.textContent = 'Tiling shows each speaker in its own pane, tinted in the speaker’s colour; drag the strip at the top of a pane to arrange them. Pick a track to give one speaker the whole view.';
    requireElement<HTMLElement>('[data-role="editor-mode-project"]').hidden = false;
    requireElement<HTMLElement>('[data-role="editor-mode-refresh"]').hidden = false;
  } else {
    editorModeInput.disabled = true;
    editorModeHelp.textContent = CLASSIC_LAYOUTS_UNAVAILABLE;
  }
  const autoGenerateInput = requireElement<HTMLInputElement>('[data-role="zipenhancer-auto-generate"]');
  const startupCheckInputs = getStartupCheckInputs();
  const zipEnhancerPage = requireElement<HTMLElement>('[data-role="zipenhancer-page"]');
  const backFromZipEnhancerButton = requireElement<HTMLButtonElement>('[data-role="back-from-zipenhancer"]');
  const resetButton = requireElement<HTMLButtonElement>('[data-role="reset"]');
  const downloadButton = requireElement<HTMLButtonElement>('[data-role="download-logs"]');
  const highlightedWordsEnabledInput = requireElement<HTMLInputElement>('[data-role="highlighted-words-enabled"]');
  const highlightedWordsInput = requireElement<HTMLTextAreaElement>('[data-role="highlighted-words"]');
  const ghostCursorInputs = getGhostCursorInputs();
  const settingsHome = requireElement<HTMLElement>('[data-role="settings-home"]');
  const customLinterRulePage = requireElement<HTMLElement>('[data-role="custom-linter-rule-page"]');
  const customLinterRuleList = requireElement<HTMLElement>('[data-role="custom-linter-rule-list"]');
  const ghostCursorPage = requireElement<HTMLElement>('[data-role="ghost-cursor-page"]');
  const shortcutsPage = requireElement<HTMLElement>('[data-role="shortcuts-page"]');
  const manageShortcutsButton = requireElement<HTMLButtonElement>('[data-role="manage-shortcuts"]');
  const backFromShortcutsButton = requireElement<HTMLButtonElement>('[data-role="back-from-shortcuts"]');
  const backFromGhostCursorButton = requireElement<HTMLButtonElement>('[data-role="back-from-ghost-cursor"]');
  const shareInput = requireElement<HTMLInputElement>('[data-role="ghost-cursor-share"]');
  const importShareInput = requireElement<HTMLInputElement>('[data-role="ghost-cursor-import-share"]');
  const copyShareButton = requireElement<HTMLButtonElement>('[data-role="ghost-cursor-copy-share"]');
  const importShareButton = requireElement<HTMLButtonElement>('[data-role="ghost-cursor-import-share-button"]');
  const backToSettingsButton = requireElement<HTMLButtonElement>('[data-role="back-to-settings"]');

  const { field: playbackRewindField, input: playbackRewindMsInput } = createPlaybackRewindField();
  const inputs = renderFeatureCards(featureList, playbackRewindField);
  const customizeGhostCursorButton = requireElement<HTMLButtonElement>('[data-role="customize-ghost-cursor"]');
  const manageZipEnhancerButton = requireElement<HTMLButtonElement>('[data-role="manage-zipenhancer"]');
  const ruleInputs = renderCustomLinterRuleCards(customLinterRuleList);
  const manageRulesButton = requireElement<HTMLButtonElement>('[data-role="manage-custom-linter-rules"]');

  const setStatus = (message: string) => {
    statusElement.textContent = message;
  };
  const refreshGhostCursorShare = (settings: GhostCursorSettings) => {
    shareInput.value = encodeGhostCursorSettingsShare(settings);
  };
  const applySettingsToForm = (settings: ExtensionSettings) => {
    editorModeInput.value = availableEditorMode(settings.editorMode);
    playbackRewindMsInput.value = String(settings.playbackRewindMs);
    playbackRewindMsInput.disabled = !settings.features.rowActions;
    autoGenerateInput.checked = settings.zipEnhancer.autoGenerate;
    for (const key of Object.keys(startupCheckInputs) as (keyof StartupCheckSettings)[]) {
      startupCheckInputs[key].checked = settings.startupCheck[key];
      if (key !== 'enabled') startupCheckInputs[key].disabled = !settings.startupCheck.enabled;
    }
    for (const [key, input] of inputs) input.checked = settings.features[key];
    const disabledRuleIds = new Set(settings.disabledCustomLinterRuleIds);
    for (const rule of CUSTOM_LINTER_RULE_SETTINGS) {
      ruleInputs[rule.id].checked = !disabledRuleIds.has(rule.id);
    }
    highlightedWordsEnabledInput.checked = settings.highlightedWordsEnabled !== false;
    highlightedWordsInput.value = formatHighlightedWordsForTextarea(settings.highlightedWords);
    applyGhostCursorSettingsToInputs(settings.ghostCursor, ghostCursorInputs);
  };

  let retainedWebsiteAppearance = DEFAULT_EXTENSION_SETTINGS.websiteAppearance;
  let initialShortcuts = DEFAULT_EXTENSION_SETTINGS.shortcuts;
  // Until the form shows the stored settings, saving it would replace them with these defaults.
  let formLoaded = false;

  try {
    const { loaded, settings } = await loadExtensionSettings();
    retainedWebsiteAppearance = settings.websiteAppearance;
    initialShortcuts = settings.shortcuts;
    applySettingsToForm(settings);
    refreshGhostCursorShare(settings.ghostCursor);
    if (!loaded) throw new Error('Couldn\'t load settings. Reopen this page.');
    formLoaded = true;
    await confirmEditorModeRegistration(availableEditorMode(settings.editorMode));
    setStatus('Ready.');
  } catch (error) {
    setStatus(error instanceof Error ? error.message : 'Couldn\'t load settings. Reopen this page.');
  }

  let saveQueue = Promise.resolve();
  // Editor mode, automation and startup checks persist only when explicitly
  // overridden; otherwise the latest stored values win over this form.
  const save = (
    websiteAppearanceOverride?: ExtensionSettings['websiteAppearance'],
    editorModeOverride?: EditorMode,
    zipEnhancerOverride?: ExtensionSettings['zipEnhancer'],
    startupCheckOverride?: StartupCheckSettings
  ) => {
    if (!formLoaded) {
      setStatus('Couldn\'t load settings. Reopen this page.');
      return saveQueue;
    }
    const features = Object.fromEntries([...inputs].map(([key, input]) => [key, input.checked]));
    const formSettings = {
      highlightedWordsEnabled: highlightedWordsEnabledInput.checked,
      highlightedWords: normalizeHighlightedWords(highlightedWordsInput.value),
      disabledCustomLinterRuleIds: CUSTOM_LINTER_RULE_SETTINGS
        .filter((rule) => !ruleInputs[rule.id].checked)
        .map((rule) => rule.id),
      customLinterDefaultsVersion: CUSTOM_LINTER_DEFAULTS_VERSION,
      ghostCursor: {
        gradientEnabled: ghostCursorInputs.gradientEnabled.checked,
        color: ghostCursorInputs.color.value,
        gradientColor: ghostCursorInputs.gradientColor.value,
        thickness: Number.parseInt(ghostCursorInputs.thickness.value, 10),
        motion: ghostCursorInputs.motion.value as GhostCursorSettings['motion']
      },
      shortcuts: shortcutEditor.getSettings(),
      playbackRewindMs: playbackRewindMsInput.valueAsNumber
    };
    const run = async () => {
      setStatus('Saving…');
      try {
        const latest = await loadExtensionSettings();
        if (!latest.loaded) {
          throw new Error(latest.error ?? 'Couldn\'t load settings. Reopen this page.');
        }
        retainedWebsiteAppearance = websiteAppearanceOverride ?? latest.settings.websiteAppearance;
        const persisted = await saveExtensionSettings({
          ...formSettings,
          features: { ...latest.settings.features, ...features },
          editorMode: editorModeOverride ?? latest.settings.editorMode,
          zipEnhancer: zipEnhancerOverride ?? latest.settings.zipEnhancer,
          startupCheck: startupCheckOverride ?? latest.settings.startupCheck,
          websiteAppearance: retainedWebsiteAppearance
        });
        retainedWebsiteAppearance = persisted.websiteAppearance;
        // A newer queued save holds edits made since this snapshot; only the last result reaches the form.
        if (saveQueue === queued) {
          applySettingsToForm(persisted);
          refreshGhostCursorShare(persisted.ghostCursor);
        }
        if (editorModeOverride !== undefined) {
          await confirmEditorModeRegistration(persisted.editorMode);
          setStatus('Saved. Layout applies after you reload the page.');
        } else {
          setStatus('Saved.');
        }
      } catch (error) {
        setStatus(error instanceof Error ? error.message : 'Couldn\'t save. Try again.');
      }
    };

    const queued = saveQueue = saveQueue.then(run, run);
    return queued;
  };
  const shortcutEditor = createShortcutEditor(() => { void save(); });
  shortcutEditor.setSettings(initialShortcuts);

  if (CLASSIC_LAYOUTS_AVAILABLE) editorModeInput.addEventListener('change', () => {
    void save(undefined, normalizeEditorMode(editorModeInput.value));
  });
  autoGenerateInput.addEventListener('change', () => {
    void save(undefined, undefined, { autoGenerate: autoGenerateInput.checked });
  });
  for (const input of Object.values(startupCheckInputs)) {
    input.addEventListener('change', () => {
      void save(undefined, undefined, undefined, readStartupCheckInputs(startupCheckInputs));
    });
  }

  for (const input of [
    ...inputs.values(),
    ...CUSTOM_LINTER_RULE_SETTINGS.map((rule) => ruleInputs[rule.id]),
    highlightedWordsInput,
    highlightedWordsEnabledInput,
    playbackRewindMsInput,
    ghostCursorInputs.gradientEnabled,
    ghostCursorInputs.color,
    ghostCursorInputs.gradientColor,
    ghostCursorInputs.motion,
    ghostCursorInputs.thickness
  ]) {
    input.addEventListener('change', () => {
      void save();
    });
  }
  const rowActionsInput = inputs.get('rowActions')!;
  rowActionsInput.addEventListener('change', () => {
    playbackRewindMsInput.disabled = !rowActionsInput.checked;
  });
  ghostCursorInputs.thickness.addEventListener('input', () => {
    ghostCursorInputs.thicknessValue.textContent = `${ghostCursorInputs.thickness.value} px`;
  });

  resetButton.addEventListener('click', () => {
    retainedWebsiteAppearance = DEFAULT_EXTENSION_SETTINGS.websiteAppearance;
    shortcutEditor.setSettings(DEFAULT_EXTENSION_SETTINGS.shortcuts);
    applySettingsToForm(DEFAULT_EXTENSION_SETTINGS);
    // Every field now holds an explicitly chosen default, so the form may replace the stored settings.
    formLoaded = true;
    void save(DEFAULT_EXTENSION_SETTINGS.websiteAppearance, DEFAULT_EXTENSION_SETTINGS.editorMode,
      DEFAULT_EXTENSION_SETTINGS.zipEnhancer, DEFAULT_EXTENSION_SETTINGS.startupCheck);
  });

  // Subpage openers inside feature-card labels must not toggle the card's checkbox.
  const subpages: readonly {
    opener: HTMLButtonElement;
    page: HTMLElement;
    back: HTMLButtonElement;
    insideLabel: boolean;
    focusOnOpen?: HTMLElement;
    refocusOpener: boolean;
    onBack?: () => void;
  }[] = [
    { opener: manageShortcutsButton, page: shortcutsPage, back: backFromShortcutsButton, insideLabel: false,
      focusOnOpen: backFromShortcutsButton, refocusOpener: true, onBack: () => shortcutEditor.stopRecording() },
    { opener: manageRulesButton, page: customLinterRulePage, back: backToSettingsButton, insideLabel: true,
      refocusOpener: false },
    { opener: customizeGhostCursorButton, page: ghostCursorPage, back: backFromGhostCursorButton, insideLabel: true,
      refocusOpener: false },
    { opener: manageZipEnhancerButton, page: zipEnhancerPage, back: backFromZipEnhancerButton, insideLabel: true,
      focusOnOpen: autoGenerateInput, refocusOpener: true }
  ];
  for (const { opener, page, back, insideLabel, focusOnOpen, refocusOpener, onBack } of subpages) {
    opener.addEventListener('click', (event) => {
      if (insideLabel) {
        event.preventDefault();
        event.stopPropagation();
      }
      settingsHome.hidden = true;
      page.hidden = false;
      focusOnOpen?.focus();
    });
    back.addEventListener('click', () => {
      onBack?.();
      page.hidden = true;
      settingsHome.hidden = false;
      if (refocusOpener) opener.focus();
    });
  }

  copyShareButton.addEventListener('click', async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareInput.value);
      } else {
        shareInput.focus();
        shareInput.select();
        if (!document.execCommand('copy')) throw new Error('Copy unavailable');
      }
      setStatus('Copied.');
    } catch {
      setStatus('Couldn\'t copy. Select the code and copy it.');
    }
  });
  importShareButton.addEventListener('click', () => {
    const decoded = decodeGhostCursorSettingsShare(importShareInput.value.trim());
    if (!decoded) {
      setStatus('That code isn\'t valid.');
      return;
    }
    applyGhostCursorSettingsToInputs(decoded, ghostCursorInputs);
    setStatus('Imported.');
    void save();
  });

  downloadButton.addEventListener('click', () => {
    setStatus('Preparing…');
    void loadAnalyticsData().then((data) => {
      if (!data) {
        setStatus('No logs yet.');
        return;
      }
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      downloadJson(data, `babel-analytics-${timestamp}.json`);
      setStatus('Download started.');
    }).catch(() => {
      setStatus('Couldn\'t read logs.');
    });
  });
}

void boot();

ensureUiStyles();
