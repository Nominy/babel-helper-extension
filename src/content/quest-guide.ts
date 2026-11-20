import { errorMessage } from '../core/error-message';
import {
  REPLACEMENT_RULES_STORAGE_KEY, compileReplacementRules, parseReplacementRules, replaceTextWithRules, type ReplacementRule
} from '../core/replacement-rules';
import type { ExtensionSettings, FeatureSettingKey } from '../core/settings';
import type { SkillEventBus } from '../core/skill-events';
import { SHORTCUT_ACTIONS, leftToText, type ShortcutSettings } from '../core/shortcuts';
import { getEditorControlFromTarget, readNativeSessionState } from '../site/editor-control';
import { FEATURE_TEXT_RU, createHelperSettingsPort } from '../community/helper-settings';
import { practiceWord, type QuestRow } from '../community/quest-checks';
import { runQuest, type QuestLiveSource, type QuestRunner, type QuestRunnerState } from '../community/quest-runner';
import {
  QUESTS_STORAGE_KEY, completeQuest, createQuestProgressStore, exitQuest, findQuest, missingQuestSettings, nextQuest,
  parseQuestProgress, questLevel, questText, setQuestStep, startQuest,
  type Quest, type QuestFix, type QuestLive, type QuestProbe, type QuestProgress, type QuestProgressStore, type QuestTrack
} from '../community/skills';
import { createQuestGuideView, type QuestGuideActions, type QuestGuideView } from '../ui/quest-guide';

export interface QuestGuide {
  /** Helper's session features are attached to an editable task (or no longer are). */
  setSessionActive(active: boolean): void;
  /** The startup check dialog is showing (or closed). */
  setGateOpen(open: boolean): void;
  /** Settings changed: features or shortcuts. */
  refresh(): void;
  dispose(): void;
}

/** The user's replacement rules, for the find-and-replace skill's practice rule. */
export interface PracticeRules {
  /** Adds an enabled whole-word rule `word → WORD`; returns its id. */
  add(word: string): Promise<string>;
  /** Removes practice rules this guide added (all of them when `id` is omitted). */
  remove(id?: string): Promise<void>;
}

export interface QuestGuideDeps {
  events: Pick<SkillEventBus, 'subscribe'>;
  store: QuestProgressStore;
  live: QuestLiveSource;
  rules: PracticeRules;
  getSettings(): Pick<ExtensionSettings, 'features' | 'shortcuts'>;
  enableFeatures(keys: readonly FeatureSettingKey[]): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Moves focus out of the text field the user is typing in. */
  leaveText(): void;
  /** Calls onChange with every stored progress change; returns its release. */
  watchProgress(onChange: (progress: QuestProgress) => void): () => void;
  createView(actions: QuestGuideActions): QuestGuideView;
}

interface Finished {
  quest: Quest;
  learned: boolean;
  gained: number;
  xp: number;
  levelUp: boolean;
  /** The quest changed the task, and the user undid it. */
  undone: boolean;
  /** The undo also reverted something else. */
  overUndo: boolean;
  error: string;
}

const SAVE_FAILED = 'Не удалось сохранить прогресс навыков.';
const PRACTICE_RULE_PREFIX = 'babel-helper-quest-practice-';

/**
 * Runs the active skill quest on a task page: shows the guide while Helper's session is active
 * and the startup check is closed. Steps read live task state and the facts features report
 * (src/community/quest-runner.ts). Progress is shared with the Community Center through
 * chrome.storage.local.
 */
export function createQuestGuideController(deps: QuestGuideDeps): QuestGuide {
  let progress: QuestProgress | null = null;
  let sessionActive = false;
  let gateOpen = false;
  let disposed = false;
  let runner: QuestRunner | null = null;
  let runnerState: QuestRunnerState | null = null;
  let finished: Finished | null = null;
  let actionError = '';
  /** Our own writes in flight: their storage echoes are stale by the time they arrive. */
  let ownWrites = 0;

  // Mounted on first show: most pages never have an active quest.
  let view: QuestGuideView | null = null;
  const actions: QuestGuideActions = {
    skip: () => runner?.skip(),
    exit: () => change(exitQuest),
    enable() {
      const quest = findQuest(progress?.activeQuestId);
      if (!quest) return;
      actionError = '';
      void deps.enableFeatures(missingQuestSettings(quest, deps.getSettings().features)).then(result => {
        // Success arrives as a settings change (refresh); only a refusal is shown here.
        if (!result.ok && !disposed) {
          actionError = result.error;
          render();
        }
      });
    },
    fix(kind: QuestFix) {
      actionError = '';
      if (kind === 'leave-text') {
        deps.leaveText();
        return;
      }
      void addPracticeRule();
    },
    startNext() {
      const next = finished && progress ? nextQuest(finished.quest.id, deps.getSettings().features, progress.completed) : null;
      finished = null;
      if (next) change(current => startQuest(current, next.id));
      else render();
    },
    close() {
      finished = null;
      render();
    }
  };
  const show = (model: Parameters<QuestGuideView['show']>[0]) => (view ??= deps.createView(actions)).show(model);

  async function addPracticeRule(): Promise<void> {
    const active = runner;
    try {
      const reading = await deps.live.read(new Set<QuestProbe>(['rows']));
      const word = reading?.rows ? practiceWord(reading.rows) : null;
      if (!word) throw new Error('В тексте задачи не нашлось подходящего слова. Добавьте правило сами: «Add rule» в меню Helper.');
      const id = await deps.rules.add(word);
      if (disposed || runner !== active) {
        await deps.rules.remove(id);
        return;
      }
      active?.remember({ practiceRuleId: id, practiceWord: word });
    } catch (error) {
      if (disposed) return;
      actionError = errorMessage(error);
      render();
    }
  }

  const releaseWatch = deps.watchProgress(stored => {
    if (ownWrites === 0) apply(stored);
  });

  function save(update: (current: QuestProgress) => QuestProgress, onSaved?: (saved: QuestProgress) => void): void {
    ownWrites += 1;
    void deps.store.update(update).then(saved => {
      ownWrites -= 1;
      if (disposed) return;
      onSaved?.(saved);
      if (ownWrites === 0) apply(saved);
    }, (error: unknown) => {
      ownWrites -= 1;
      console.error('[Babel Helper] Could not save skill progress:', errorMessage(error));
      if (disposed) return;
      if (finished) finished = { ...finished, error: SAVE_FAILED };
      render();
    });
  }

  /** Applies a change locally right away and stores it. */
  function change(update: (current: QuestProgress) => QuestProgress): void {
    if (!progress) return;
    apply(update(progress));
    save(update);
  }

  function apply(next: QuestProgress): void {
    progress = next;
    // A quest started here or in the Community Center replaces the finished card.
    if (finished && next.activeQuestId) finished = null;
    // A practice rule outlives its quest only until the next progress change.
    if (next.activeQuestId !== 'find-replace') void deps.rules.remove().catch(logRuleError);
    render();
  }

  function stopRunner(): void {
    runner?.dispose();
    runner = null;
    runnerState = null;
  }

  function onComplete(quest: Quest, learned: boolean, memo: Record<string, unknown>): void {
    runner = null;
    runnerState = null;
    if (!progress) return;
    const undone = quest.steps.some(step => step.role === 'restore') && Boolean(memo.change);
    const overUndo = memo.overUndo === true;
    if (!learned) {
      finished = { quest, learned, gained: 0, xp: progress.xp, levelUp: false, undone, overUndo, error: '' };
      change(exitQuest);
      return;
    }
    const local = completeQuest(progress, quest.id);
    finished = {
      quest, learned, gained: local.gained, xp: local.progress.xp, undone, overUndo, error: '',
      levelUp: questLevel(local.progress.xp).level > questLevel(progress.xp).level
    };
    progress = local.progress;
    render();
    // Another tab may have finished the same quest meanwhile; XP is counted once.
    save(current => completeQuest(current, quest.id).progress, saved => {
      if (finished?.quest === quest) finished = { ...finished, xp: saved.xp };
    });
  }

  function render(): void {
    if (disposed) return;
    if (!progress || !sessionActive || gateOpen) {
      stopRunner();
      view?.hide();
      return;
    }
    const settings = deps.getSettings();
    if (finished) {
      stopRunner();
      const next = nextQuest(finished.quest.id, settings.features, progress.completed);
      show({ kind: 'complete', questId: finished.quest.id, title: finished.quest.title, learned: finished.learned,
        gained: finished.gained, xp: finished.xp, level: questLevel(finished.xp).level, levelUp: finished.levelUp,
        next: next?.title ?? null, undone: finished.undone, overUndo: finished.overUndo, error: finished.error });
      return;
    }
    const quest = findQuest(progress.activeQuestId);
    if (!quest) {
      stopRunner();
      view?.hide();
      return;
    }
    const missing = missingQuestSettings(quest, settings.features);
    if (missing.length) {
      stopRunner();
      show({ kind: 'feature-off', questId: quest.id, title: quest.title, features: missing.map(key => FEATURE_TEXT_RU[key].label), error: actionError });
      return;
    }
    if (!runner || runner.questId !== quest.id || runner.stepIndex !== progress.stepIndex) {
      stopRunner();
      runner = runQuest({
        quest, stepIndex: progress.stepIndex, memo: progress.memo, events: deps.events, live: deps.live,
        onState: state => {
          runnerState = state;
          render();
        },
        onProgress: (index, memo) => change(current => setQuestStep(current, quest.id, index, memo)),
        onComplete: ({ learned, memo }) => onComplete(quest, learned, memo)
      });
    }
    const step = quest.steps[runner.stepIndex];
    const state = runnerState?.stepIndex === runner.stepIndex ? runnerState : null;
    const text = (value: string | undefined) => value ? questText(value, settings.shortcuts) : '';
    const blocker = text(state?.view?.blocker);
    const note = text(state?.note) || actionError;
    show({
      kind: 'step', questId: quest.id, stepId: step.id, role: step.role, title: quest.title, safety: quest.safety,
      stepIndex: runner.stepIndex, stepCount: quest.steps.length, status: state?.status ?? 'checking',
      instruction: text(state?.view?.instruction), hint: text(state?.view?.hint), blocker,
      // A note that repeats the blocker would show the same sentence twice.
      fix: state?.view?.fix ?? null, remaining: state?.view?.remaining ?? '', note: note === blocker ? '' : note
    });
  }

  void deps.store.load().then(loaded => {
    if (!disposed && ownWrites === 0) apply(loaded);
  }, (error: unknown) => {
    console.error('[Babel Helper] Could not read skill progress:', errorMessage(error));
  });

  return {
    setSessionActive(active) {
      if (sessionActive === active) return;
      sessionActive = active;
      render();
    },
    setGateOpen(open) {
      if (gateOpen === open) return;
      gateOpen = open;
      render();
    },
    refresh: render,
    dispose() {
      if (disposed) return;
      disposed = true;
      stopRunner();
      releaseWatch();
      view?.dispose();
    }
  };
}

function logRuleError(error: unknown): void {
  console.error('[Babel Helper] Could not update the practice replacement rule:', errorMessage(error));
}

type StorageChange = { newValue?: unknown };
type StorageEvents = {
  addListener(listener: (changes: Record<string, StorageChange>, area: string) => void): void;
  removeListener(listener: (changes: Record<string, StorageChange>, area: string) => void): void;
};
type LocalStorageArea = {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
};
type ChromeStorage = { storage?: { local?: LocalStorageArea; onChanged?: StorageEvents } };

/** The session-bound Helper surface the live source reads. */
interface GuideHelper {
  config?: { shortcuts?: ShortcutSettings };
  state?: { cutPreview?: { timeRange?: { startSeconds?: unknown; endSeconds?: unknown } | null } | null };
  getPlaybackState?(): Promise<{ ok?: boolean; paused?: unknown; currentTime?: unknown; playbackRate?: unknown } | null>;
  refreshEditorSnapshot?(reason: string): Promise<unknown>;
  subscribePlayback?(listener: (sample: unknown) => void): () => void;
}

const COMMIT_EVENT = 'babel-helper:native-editor-commit';
const THROTTLE_MS = 120;

function isTextField(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable || element instanceof HTMLTextAreaElement) return true;
  return element instanceof HTMLInputElement &&
    /^(?:text|search|email|url|tel|password|number|)$/.test(element.type);
}

const finite = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;

function previewSeconds(range: { startSeconds?: unknown; endSeconds?: unknown } | null | undefined): number | null {
  const start = finite(range?.startSeconds), end = finite(range?.endSeconds);
  return start !== null && end !== null ? end - start : null;
}

function readRows(snapshot: unknown): { rows: QuestRow[]; tracks: QuestTrack[]; taskId: string } | null {
  if (!snapshot || typeof snapshot !== 'object' || !('rows' in snapshot) || !Array.isArray(snapshot.rows)) return null;
  const rows: QuestRow[] = [];
  for (const row of snapshot.rows as unknown[]) {
    if (!row || typeof row !== 'object' || !('annotationId' in row) || typeof row.annotationId !== 'string') continue;
    const record = row as Record<string, unknown>;
    rows.push({
      id: row.annotationId, speakerKey: String(record.speakerKey ?? ''), speakerLabel: String(record.speakerLabel ?? ''),
      start: finite(record.startSeconds), end: finite(record.endSeconds), text: typeof record.text === 'string' ? record.text : ''
    });
  }
  const tracks: QuestTrack[] = [];
  if ('tracks' in snapshot && Array.isArray(snapshot.tracks)) {
    for (const track of snapshot.tracks as unknown[]) {
      if (!track || typeof track !== 'object' || !('id' in track) || typeof track.id !== 'string') continue;
      const record = track as Record<string, unknown>;
      tracks.push({ id: track.id, label: typeof record.label === 'string' ? record.label : '',
        collapsed: typeof record.collapsed === 'boolean' ? record.collapsed : null });
    }
  }
  const taskId = 'reviewActionId' in snapshot && typeof snapshot.reviewActionId === 'string' ? snapshot.reviewActionId : '';
  return { rows, tracks, taskId };
}

/** Live readings from the page, the native editor bridges and the user's saved rules. */
export function createQuestLiveSource(helper: GuideHelper, storage: ChromeStorage['storage']): QuestLiveSource {
  async function readRules(rows: readonly QuestRow[] | null): Promise<QuestLive['rules']> {
    try {
      const stored = await storage?.local?.get(REPLACEMENT_RULES_STORAGE_KEY);
      const value = stored?.[REPLACEMENT_RULES_STORAGE_KEY] ?? [];
      const compiled = compileReplacementRules(value);
      const changedRows = (rows ?? []).filter(row => replaceTextWithRules(row.text, compiled).text !== row.text).length;
      return { readable: true, enabled: compiled.length, changedRows };
    } catch {
      return { readable: false, enabled: 0, changedRows: 0 };
    }
  }

  return {
    async read(needs) {
      const active = document.activeElement;
      const control = getEditorControlFromTarget(active);
      const state = control?.state ?? null;
      const live: QuestLive = {
        taskId: readNativeSessionState()?.reviewActionId ?? '',
        focus: {
          rowId: state?.ok && typeof state.annotationId === 'string' ? state.annotationId : null,
          inText: Boolean(control) || isTextField(active),
          text: state?.text ?? '', start: state?.start ?? 0, end: state?.end ?? 0
        },
        page: {
          preview: Boolean(helper.state?.cutPreview),
          previewSeconds: previewSeconds(helper.state?.cutPreview?.timeRange),
          hotkeysDialog: Boolean(document.querySelector('[data-babel-helper-hotkeys]')),
          minimap: Boolean(document.querySelector('[data-babel-helper-minimap]'))
        },
        playback: null, rows: null, tracks: null, rules: null,
        leftToText: SHORTCUT_ACTIONS.filter(action => leftToText(helper.config?.shortcuts, action.id)).map(action => action.id)
      };
      const [playback, snapshot] = await Promise.all([
        needs.has('playback') ? helper.getPlaybackState?.().catch(() => null) ?? null : null,
        needs.has('rows') ? helper.refreshEditorSnapshot?.('skill-quest').catch(() => null) ?? null : null
      ]);
      if (playback?.ok) {
        live.playback = {
          paused: typeof playback.paused === 'boolean' ? playback.paused : null,
          time: finite(playback.currentTime), rate: finite(playback.playbackRate)
        };
      }
      if (needs.has('rows')) {
        const read = readRows(snapshot);
        // Rows from another task must never be compared with this quest's facts.
        if (!read || (live.taskId && read.taskId !== live.taskId)) return null;
        live.rows = read.rows;
        live.tracks = read.tracks;
      }
      if (needs.has('rules')) live.rules = await readRules(live.rows);
      return live;
    },
    watch(needs, onChange) {
      let timer: number | null = null;
      const fire = () => {
        if (timer !== null) return;
        timer = window.setTimeout(() => {
          timer = null;
          onChange();
        }, THROTTLE_MS);
      };
      const documentEvents = ['focusin', 'focusout', 'selectionchange', 'pointerup', 'keyup'];
      for (const type of documentEvents) document.addEventListener(type, fire, true);
      window.addEventListener(COMMIT_EVENT, fire);
      // Dialogs (Babel's Hotkeys) mount as portals on <body>.
      const observer = new MutationObserver(fire);
      if (document.body) observer.observe(document.body, { childList: true });
      let releasePlayback: (() => void) | null = null;
      if (needs.has('playback')) {
        try {
          releasePlayback = helper.subscribePlayback?.(fire) ?? null;
        } catch {
          releasePlayback = null;
        }
      }
      const onStorage = (changes: Record<string, StorageChange>, area: string) => {
        if (area === 'local' && REPLACEMENT_RULES_STORAGE_KEY in changes) fire();
      };
      if (needs.has('rules')) storage?.onChanged?.addListener(onStorage);
      return () => {
        window.clearTimeout(timer ?? undefined);
        for (const type of documentEvents) document.removeEventListener(type, fire, true);
        window.removeEventListener(COMMIT_EVENT, fire);
        observer.disconnect();
        releasePlayback?.();
        storage?.onChanged?.removeListener(onStorage);
      };
    }
  };
}

function createPracticeRules(storage: ChromeStorage['storage']): PracticeRules {
  function area(): LocalStorageArea {
    const local = storage?.local;
    if (!local) throw new Error('Хранилище расширения недоступно.');
    return local;
  }
  async function readRules(): Promise<ReplacementRule[]> {
    const stored = await area().get(REPLACEMENT_RULES_STORAGE_KEY);
    return parseReplacementRules(stored[REPLACEMENT_RULES_STORAGE_KEY] ?? []);
  }
  return {
    async add(word) {
      const rules = await readRules();
      const id = `${PRACTICE_RULE_PREFIX}${Date.now().toString(36)}`;
      const rule: ReplacementRule = { id, find: word, replace: word.toUpperCase(), regex: false, caseSensitive: true, wholeWord: true, enabled: true };
      await area().set({ [REPLACEMENT_RULES_STORAGE_KEY]: [...rules, rule] });
      return id;
    },
    async remove(id) {
      const rules = await readRules();
      const kept = rules.filter(rule => id ? rule.id !== id : !rule.id.startsWith(PRACTICE_RULE_PREFIX));
      if (kept.length !== rules.length) await area().set({ [REPLACEMENT_RULES_STORAGE_KEY]: kept });
    }
  };
}

/** Production wiring for the kernel: chrome.storage, Helper's settings store and the page's document. */
export function createQuestGuide(options: {
  helper: GuideHelper;
  events: SkillEventBus;
  getSettings(): Pick<ExtensionSettings, 'features' | 'shortcuts'>;
  helperVersion: string;
}): QuestGuide {
  const settingsPort = createHelperSettingsPort(options.helperVersion);
  const storage = (globalThis as ChromeStorage & { chrome?: ChromeStorage }).chrome?.storage;
  return createQuestGuideController({
    events: options.events,
    store: createQuestProgressStore(),
    live: createQuestLiveSource(options.helper, storage),
    rules: createPracticeRules(storage),
    getSettings: options.getSettings,
    async enableFeatures(keys) {
      for (const key of keys) {
        const result = await settingsPort.update(`features.${key}`, true);
        if (!result.ok) return result;
      }
      return { ok: true };
    },
    leaveText() {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body) active.blur();
    },
    watchProgress(onChange) {
      const events = storage?.onChanged;
      if (!events) return () => {};
      const listener = (changes: Record<string, StorageChange>, area: string) => {
        if (area === 'local' && QUESTS_STORAGE_KEY in changes) onChange(parseQuestProgress(changes[QUESTS_STORAGE_KEY].newValue));
      };
      events.addListener(listener);
      return () => events.removeListener(listener);
    },
    createView: actions => createQuestGuideView(document, actions)
  });
}
