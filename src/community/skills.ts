import type { FeatureSettingKey } from '../core/settings';
import { formatShortcut, type ShortcutSettings } from '../core/shortcuts';
import type { SkillChange, SkillEventData, SkillEventName, SkillNoopAction } from '../core/skill-events';
import {
  changeIds, otherRowsSignature, parseSkillChange, pendingRestore, sameSpeakerNeighbour, touchedRowsSignature, type QuestRow
} from './quest-checks';

/**
 * Skill quests: short practice runs on a real task with Helper's real features.
 *
 * Every step reads live state (focus, selection, playback, rows, page) and tells the user what to
 * do *now*, including what has to happen first. Steps complete on the events features emit after
 * an action succeeded, carrying facts about what changed (src/core/skill-events.ts). Undo steps
 * complete when the task is back as it was, however the user undid it. Quests never cover
 * destructive or irreversible actions.
 */
export type QuestSafety = 'safe' | 'undoable';

/** Live readings a step needs besides focus and page, which are always read. */
export type QuestProbe = 'playback' | 'rows' | 'rules';

export interface QuestFocus {
  /** Annotation id of the focused task row editor. */
  rowId: string | null;
  /** Any text field has focus: plain keys type there instead of running shortcuts. */
  inText: boolean;
  /** Text and selection of the focused row editor (empty without one). */
  text: string;
  start: number;
  end: number;
}

export interface QuestPlayback {
  paused: boolean | null;
  time: number | null;
  rate: number | null;
}

export interface QuestTrack {
  id: string;
  label: string;
  collapsed: boolean | null;
}

export interface QuestPage {
  /** A cut preview (Alt + drag selection) exists. */
  preview: boolean;
  /** Its length in seconds, once Helper has measured it. */
  previewSeconds: number | null;
  /** Babel's Hotkeys dialog is open with Helper's rows in it. */
  hotkeysDialog: boolean;
  minimap: boolean;
}

export interface QuestRules {
  /** Saved rules could be read. */
  readable: boolean;
  enabled: number;
  /** Rows the enabled rules would change in this task now. */
  changedRows: number;
}

export interface QuestLive {
  /** The task's review action id; empty when unknown. */
  taskId: string;
  focus: QuestFocus;
  page: QuestPage;
  playback: QuestPlayback | null;
  rows: readonly QuestRow[] | null;
  tracks: readonly QuestTrack[] | null;
  rules: QuestRules | null;
  /** Shortcut ids that never act while the caret is in text: every key they are bound to types a character there. */
  leftToText: readonly string[];
}

/** Facts a quest keeps between steps; JSON, stored with the progress so a reload resumes. */
export type QuestMemo = Readonly<Record<string, unknown>>;

/** A one-click fix the guide offers with a blocker. */
export type QuestFix = 'leave-text' | 'practice-rule';

export interface StepView {
  /** What to do now. `{shortcut.id}` is replaced with the user's binding. */
  instruction: string;
  hint?: string;
  /** What has to happen first; the step can't progress until it does. */
  blocker?: string;
  fix?: QuestFix;
  /** Undo progress. */
  remaining?: string;
}

export type QuestSignal =
  | { type: 'event'; name: SkillEventName; data: SkillEventData }
  /** Focus, selection, playback, the task or the page changed, or the step just started. */
  | { type: 'state' };

export interface StepVerdict {
  done: boolean;
  /** Merged into the quest's memo. */
  memo?: Record<string, unknown>;
  /** Not yet: read the task again shortly, without waiting for another signal. */
  retry?: boolean;
}

export interface QuestStep {
  id: string;
  /** practice: the skill itself; restore: undo the practice change; tidy: put things back. */
  role: 'practice' | 'restore' | 'tidy';
  needs: readonly QuestProbe[];
  /** Features' "nothing happened" reports this step explains (see NOOP_NOTES). */
  noop?: readonly SkillNoopAction[];
  view(live: QuestLive, memo: QuestMemo): StepView;
  check(signal: QuestSignal, live: QuestLive, memo: QuestMemo): StepVerdict;
}

export interface Quest {
  id: string;
  /** Registry feature id; feed demos with the same `feature` explain the skill. */
  feature: string;
  /** Helper settings that must all be on. */
  settings: readonly FeatureSettingKey[];
  title: string;
  why: string;
  /** What the task needs for this skill, shown on the skill card. */
  requirement?: string;
  xp: number;
  safety: QuestSafety;
  steps: readonly QuestStep[];
}

/** Why a feature did nothing, by action and reason. */
export const NOOP_NOTES: Readonly<Record<SkillNoopAction, Readonly<Record<string, string>>>> = {
  esc: {
    stale: 'Задача обновилась во время нажатия. Нажмите ещё раз.'
  },
  speed: {
    limit: 'Это предельная скорость. Нажмите другую клавишу.',
    'in-text': 'Курсор в тексте, и эта клавиша напечатала символ. Нажмите другое сочетание или выйдите из текста.'
  },
  rewind: { 'at-start': 'Вы в самом начале записи. Сначала перейдите дальше.' },
  'word-seek': { 'no-timings': 'У этой задачи пока нет таймкодов слов. Подождите пару секунд или пропустите шаг.' },
  'row-nav': { edge: 'Дальше сегментов нет. Нажмите клавишу в другую сторону.' },
  merge: { 'no-neighbour': 'Рядом нет сегмента этого же спикера. Выберите другой сегмент.' },
  'text-move': { empty: 'С этой стороны от курсора нет текста. Поставьте курсор внутрь текста.' },
  cut: {
    'too-short': 'Выделение короче секунды (оно красное), такой кусок не режется. Выделите кусок подлиннее.',
    rejected: 'Разрезать не получилось: причина написана на выделении. Выделите кусок заново.'
  },
  trim: { unchanged: 'Края этого сегмента уже у речи. Выберите другой сегмент.' },
  lint: { 'nothing-to-fix': 'В этом сегменте нечего исправлять. Выберите сегмент с подчёркиванием.' },
  'find-replace': { 'no-match': 'Правила ничего не нашли в задаче. Добавьте учебное правило в подсказке.' }
};

const isEvent = (signal: QuestSignal, name: SkillEventName): signal is Extract<QuestSignal, { type: 'event' }> =>
  signal.type === 'event' && signal.name === name;

const LEAVE_TEXT = 'Сейчас курсор в тексте, и клавиша напечатает символ. Сначала выйдите из текста.';
const SPEED_IN_TEXT = 'Курсор в тексте: здесь сработает только сочетание, которое не печатает символ.';
/**
 * What the caret in text means for a speed step that accepts `ids`: a blocker when none of their
 * keys works there, a hint when one does, nothing when the caret is elsewhere.
 */
function speedInText(live: QuestLive, ids: readonly string[]): Pick<StepView, 'blocker' | 'fix' | 'hint'> {
  if (!live.focus.inText) return {};
  return ids.every(id => live.leftToText.includes(id)) ? { blocker: LEAVE_TEXT, fix: 'leave-text' } : { hint: SPEED_IN_TEXT };
}
const PLACE_CARET = 'Сначала щёлкните в текст любого сегмента.';
const UNDO_BUTTON = '«Undo» (↶) на панели под волной';

/** How long a reported change may take to show in the task before the guide moves on anyway. */
const CHANGE_SETTLE_MS = 1500;
/** Babel commits a released edge drag within a frame or two; read the task after that. */
const RELEASE_SETTLE_MS = 250;

/**
 * A practice step that changes the task: the feature's event carries the change; the step ends
 * once the task shows all of it, so the undo step starts from what the user sees (Babel commits
 * some rows a moment after the feature reports).
 */
function changeCheck(name: SkillEventName): QuestStep['check'] {
  return (signal, live, memo) => {
    if (isEvent(signal, name)) {
      const change = parseSkillChange(signal.data.change);
      if (!change) return { done: false };
      return settle(change, live, Date.now(), { change, taskId: live.taskId, changeAt: Date.now() });
    }
    const change = parseSkillChange(memo.change);
    if (!change || typeof memo.changeAt !== 'number') return { done: false };
    return settle(change, live, memo.changeAt);
  };
}

function settle(change: SkillChange, live: QuestLive, at: number, memo?: Record<string, unknown>): StepVerdict {
  const shown = live.rows ? pendingRestore(change, live.rows) : 0;
  if (shown >= change.before.length + change.created.length || Date.now() - at > CHANGE_SETTLE_MS) return { done: true, memo };
  return { done: false, memo, retry: true };
}

/**
 * The practice change was recorded but can't be read back (its memo was too large to store, or
 * is damaged), so the undo can't be verified. Distinct from no change at all (a skipped practice
 * step, an edge released in place), which leaves nothing to undo.
 */
function undoEvidenceLost(memo: QuestMemo): boolean {
  return memo[MEMO_LOST_KEY] === true || (memo.change !== undefined && !parseSkillChange(memo.change));
}

/** How the user undoes a change: same-row text undo, task history, or the replace popup. */
type UndoRoute = 'text' | 'task' | 'replace';

/** `extra`: what to expect for this change, e.g. that it takes several presses. */
function undoStep(route: UndoRoute, extra = ''): QuestStep {
  return {
    id: 'undo', role: 'restore', needs: ['rows'],
    view(live, memo) {
      if (undoEvidenceLost(memo)) {
        return { instruction: `Отмените изменение сами: Ctrl+Z или кнопка ${UNDO_BUTTON}.`,
          blocker: 'Helper не смог сохранить, что именно изменилось, поэтому не проверит отмену. Когда задача станет как была, нажмите «Пропустить шаг».' };
      }
      if (typeof memo.taskId === 'string' && memo.taskId && live.taskId && memo.taskId !== live.taskId) {
        return { instruction: 'Отмените изменение в задаче, где вы тренировались.',
          blocker: 'Это другая задача. Вернитесь в ту, где вы тренировались: изменение осталось там.' };
      }
      const remaining = memo.progressed === true ? 'Часть уже вернулась. Нажмите ещё раз — пока всё не станет как было.' : undefined;
      const warning = memo.overUndo === true
        ? ' Отменилось и что-то другое. Если это была ваша работа, верните её: «Redo» (↷) рядом с «Undo».' : '';
      const more = extra ? ` ${extra}` : '';
      if (route === 'text') {
        return { instruction: 'Отмените изменение: Ctrl+Z, курсор — в этом же сегменте.', remaining,
          hint: `Нажимайте, пока текст не станет прежним. Можно и кнопкой ${UNDO_BUTTON}.${more}${warning}` };
      }
      if (route === 'replace') {
        return { instruction: 'Отмените замену: значок Helper на панели браузера → «Undo last run».', remaining,
          hint: `Или кнопка ${UNDO_BUTTON}.${more}${warning}` };
      }
      return live.focus.inText
        ? { instruction: `Нажмите кнопку ${UNDO_BUTTON} или Ctrl+Z.`, remaining,
          hint: `Если Ctrl+Z в тексте отменяет ваши буквы, а не это изменение, нажмите кнопку.${more}${warning}` }
        : { instruction: `Нажмите Ctrl+Z или кнопку ${UNDO_BUTTON}.`, remaining,
          hint: `Подсказка отметит, когда всё вернётся.${more}${warning}` };
    },
    check(_signal, live, memo) {
      // Without the recorded rows the task can't be compared: never call it restored.
      if (undoEvidenceLost(memo)) return { done: false };
      const change = parseSkillChange(memo.change);
      if (!change) return { done: true };
      if (!live.rows || (typeof memo.taskId === 'string' && memo.taskId && memo.taskId !== live.taskId)) return { done: false };
      const pending = pendingRestore(change, live.rows);
      const ids = changeIds(change);
      const others = otherRowsSignature(live.rows, ids);
      const touched = touchedRowsSignature(live.rows, ids);
      if (typeof memo.others !== 'string') return pending === 0 ? { done: true } : { done: false, memo: { others, touched } };
      const overUndo = memo.overUndo === true || others !== memo.others;
      if (pending === 0) return { done: true, memo: { overUndo } };
      const progressed = memo.progressed === true || touched !== memo.touched;
      const patch: Record<string, unknown> = {};
      if (overUndo !== (memo.overUndo === true)) patch.overUndo = overUndo;
      if (progressed !== (memo.progressed === true)) patch.progressed = progressed;
      return { done: false, memo: Object.keys(patch).length ? patch : undefined };
    }
  };
}

type Goal = 'next' | 'previous';
const opposite = (goal: unknown): Goal => goal === 'next' ? 'previous' : 'next';

/** Row id the user is working in: the focused row editor. */
function focusedRow(live: QuestLive): QuestRow | null {
  return live.focus.rowId ? live.rows?.find(row => row.id === live.focus.rowId) ?? null : null;
}

const SPEED_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2];
const formatRate = (rate: number) => `${String(rate).replace('.', ',')}×`;

export const QUESTS: readonly Quest[] = [
  {
    id: 'esc-pause', feature: 'focus-toggle', settings: ['focusToggle'], xp: 20, safety: 'safe',
    title: 'Esc: звук и текст',
    why: 'Одна клавиша запускает звук, не отрывая рук от клавиатуры, и возвращает курсор в текст туда, где звук остановился.',
    steps: [
      {
        id: 'esc-first', role: 'practice', needs: ['playback'], noop: ['esc'],
        view(live) {
          const paused = live.playback?.paused === true;
          const playing = live.playback?.paused === false;
          if (playing) {
            return live.focus.rowId
              ? { instruction: 'Звук идёт. Нажмите {focus.toggle} — пауза, курсор останется в тексте.' }
              : { instruction: 'Звук идёт. Нажмите {focus.toggle} — пауза, и курсор встанет в текст там, где остановился звук.' };
          }
          const hint = paused ? 'Пока звук идёт, серый курсор в тексте показывает, где вы.' : undefined;
          return live.focus.rowId
            ? { instruction: 'Нажмите {focus.toggle} — звук пойдёт с этого места, а курсор выйдет из текста.', hint }
            : { instruction: 'Щёлкните в текст сегмента и нажмите {focus.toggle} — звук пойдёт с этого места.',
              hint: 'Esc без курсора в тексте тоже запустит звук — с текущего места записи.' };
        },
        check(signal) {
          if (isEvent(signal, 'focus:resumed')) return { done: true, memo: { first: 'resumed' } };
          if (isEvent(signal, 'focus:paused')) return { done: true, memo: { first: 'paused' } };
          return { done: false };
        }
      },
      {
        id: 'esc-second', role: 'practice', needs: ['playback'], noop: ['esc'],
        view(live, memo) {
          // Only a confirmed reading changes the wording: the clock can lag the key press.
          const paused = live.playback?.paused === true;
          const playing = live.playback?.paused === false;
          if (memo.first === 'resumed') {
            return paused
              ? { instruction: 'Звук на паузе. Нажмите {focus.toggle}, чтобы он пошёл, а потом ещё раз — для паузы.' }
              : { instruction: 'Теперь нажмите {focus.toggle} ещё раз — пауза, и курсор вернётся в текст туда, где остановился звук.' };
          }
          return playing
            ? { instruction: 'Звук идёт. Нажмите {focus.toggle} для паузы, а потом ещё раз — звук пойдёт.' }
            : { instruction: 'Теперь нажмите {focus.toggle} ещё раз — звук пойдёт дальше, а курсор выйдет из текста.' };
        },
        check(signal, _live, memo) {
          const target = memo.first === 'resumed' ? 'focus:paused' : 'focus:resumed';
          return { done: isEvent(signal, target) };
        }
      }
    ]
  },
  {
    id: 'playback-speed', feature: 'playback-speed-hotkeys', settings: ['rowActions', 'playbackSpeedHotkeys'], xp: 15, safety: 'safe',
    title: 'Скорость с клавиатуры',
    why: 'Замедляйте быструю речь и ускоряйте паузы, не трогая мышь.',
    steps: [
      {
        id: 'speed-change', role: 'practice', needs: ['playback'], noop: ['speed'],
        view(live) {
          if (live.focus.inText) {
            return { instruction: 'Измените скорость клавишей {playback.slower} или {playback.faster}.',
              ...speedInText(live, ['playback.slower', 'playback.faster']) };
          }
          const rate = live.playback?.rate ?? null;
          if (rate !== null && rate <= SPEED_STEPS[0]) {
            return { instruction: 'Нажмите {playback.faster} — звук станет быстрее.', hint: 'Медленнее уже некуда.' };
          }
          return { instruction: 'Нажмите {playback.slower} — звук станет медленнее.',
            hint: 'Скорость видна на панели под волной. Звук может стоять на паузе.' };
        },
        check(signal, live, memo) {
          if (isEvent(signal, 'playback:speed-changed')) {
            return { done: true, memo: { direction: signal.data.direction, rate0: memo.rate0 ?? null } };
          }
          // The speed before practice, to offer it back at the end.
          if (memo.rate0 === undefined && typeof live.playback?.rate === 'number') return { done: false, memo: { rate0: live.playback.rate } };
          return { done: false };
        }
      },
      {
        id: 'speed-back', role: 'practice', needs: ['playback'], noop: ['speed'],
        view(live, memo) {
          const id = memo.direction === -1 ? 'playback.faster' : 'playback.slower';
          const word = memo.direction === -1 ? 'быстрее' : 'медленнее';
          return { instruction: `${live.focus.inText ? 'Нажмите' : 'Теперь нажмите'} {${id}} — звук станет ${word}.`, ...speedInText(live, [id]) };
        },
        check(signal, _live, memo) {
          const back = memo.direction === -1 ? 1 : -1;
          return { done: isEvent(signal, 'playback:speed-changed') && signal.data.direction === back };
        }
      },
      {
        id: 'speed-restore', role: 'tidy', needs: ['playback'], noop: ['speed'],
        view(live, memo) {
          const rate0 = typeof memo.rate0 === 'number' ? memo.rate0 : 1;
          const rate = live.playback?.rate ?? rate0;
          const id = rate < rate0 ? 'playback.faster' : 'playback.slower';
          return { instruction: `Верните прежнюю скорость ${formatRate(rate0)}: {${id}}.`, ...speedInText(live, [id]) };
        },
        check(_signal, live, memo) {
          if (typeof memo.rate0 !== 'number' || !SPEED_STEPS.includes(memo.rate0)) return { done: true };
          return { done: typeof live.playback?.rate === 'number' && Math.abs(live.playback.rate - memo.rate0) < 0.001 };
        }
      }
    ]
  },
  {
    id: 'rewind', feature: 'row-actions', settings: ['rowActions'], xp: 10, safety: 'safe',
    title: 'Перемотка назад',
    why: 'Переслушайте слово, не отрываясь от текста.',
    steps: [{
      id: 'rewind', role: 'practice', needs: ['playback'], noop: ['rewind'],
      view(live) {
        const time = live.playback?.time ?? null;
        if (time !== null && time < 1) {
          return { instruction: 'Нажмите {playback.rewind} — звук вернётся немного назад.',
            blocker: 'Вы в самом начале записи. Сначала включите звук на пару секунд или щёлкните дальше по волне.' };
        }
        return { instruction: 'Нажмите {playback.rewind} — звук вернётся немного назад.',
          hint: 'Работает и в тексте, и во время воспроизведения.' };
      },
      check(signal) {
        if (!isEvent(signal, 'playback:rewound')) return { done: false };
        const { from, to } = signal.data;
        return { done: typeof from === 'number' && typeof to === 'number' && to < from - 0.05 };
      }
    }]
  },
  {
    id: 'word-seek', feature: 'row-actions', settings: ['rowActions'], xp: 15, safety: 'safe',
    title: 'Звук с нужного слова',
    why: 'Перейдите в записи точно к нужному слову одним щелчком.',
    requirement: 'таймкоды слов — они появляются, когда задача загрузится.',
    steps: [{
      id: 'word-seek', role: 'practice', needs: [], noop: ['word-seek'],
      view: () => ({ instruction: 'Зажмите Alt и щёлкните по любому слову в тексте.',
        hint: 'Запись перейдёт к этому слову. Если звук стоял, он останется на паузе — запустите его, чтобы услышать.' }),
      check: signal => ({ done: isEvent(signal, 'playback:word-seek') })
    }]
  },
  {
    id: 'segment-nav', feature: 'row-actions', settings: ['rowActions'], xp: 15, safety: 'safe',
    title: 'Переход между сегментами',
    why: 'Переходите к соседнему сегменту, не убирая рук с клавиатуры.',
    steps: [
      {
        id: 'nav-first', role: 'practice', needs: ['rows'], noop: ['row-nav'],
        view(live) {
          const row = focusedRow(live);
          if (!row) return { instruction: 'Щёлкните в текст сегмента, затем нажмите {row.next} — курсор перейдёт в следующий сегмент.', hint: 'Shift — правый.' };
          if (live.rows && !live.rows.some(other => (other.start ?? 0) > (row.start ?? 0))) {
            return { instruction: 'Нажмите {row.previous} — курсор перейдёт в предыдущий сегмент.', hint: 'Это последний сегмент. Shift — правый.' };
          }
          return { instruction: 'Нажмите {row.next} — курсор перейдёт в начало следующего сегмента.', hint: 'Shift — правый.' };
        },
        check(signal) {
          if (!isEvent(signal, 'row:navigated')) return { done: false };
          return { done: true, memo: { direction: signal.data.direction } };
        }
      },
      {
        id: 'nav-back', role: 'practice', needs: [], noop: ['row-nav'],
        view: (_live, memo) => opposite(memo.direction) === 'previous'
          ? { instruction: 'Теперь нажмите {row.previous} — курсор вернётся в предыдущий сегмент.' }
          : { instruction: 'Теперь нажмите {row.next} — курсор перейдёт в следующий сегмент.' },
        check: (signal, _live, memo) => ({ done: isEvent(signal, 'row:navigated') && signal.data.direction === opposite(memo.direction) })
      }
    ]
  },
  {
    id: 'speakers', feature: 'speaker-workflow-hotkeys', settings: ['rowActions', 'speakerWorkflowHotkeys'], xp: 15, safety: 'safe',
    title: 'Переключение спикеров',
    why: 'Слушайте и смотрите одного спикера, когда говорят несколько.',
    requirement: 'задача с двумя или более спикерами.',
    steps: [
      {
        id: 'speaker-one', role: 'practice', needs: ['rows'],
        view(live) {
          const speakers = live.tracks && speakerNumbers(live.tracks);
          const [first = 1, second = 2] = speakers ?? [];
          const instruction = `Нажмите {speaker.${first}} — останется только спикер ${first}.`;
          if (speakers && speakers.length < 2) {
            return { instruction,
              blocker: 'В этой задаче меньше двух спикеров. Откройте задачу, где говорят двое или больше, или пропустите навык.' };
          }
          return { instruction, hint: `{speaker.${second}} — только спикер ${second}.` };
        },
        check: signal => ({ done: isEvent(signal, 'speaker:switched') })
      },
      {
        id: 'speaker-reset', role: 'practice', needs: [],
        view: () => ({ instruction: 'Нажмите {speaker.reset} — снова все спикеры.' }),
        check: signal => ({ done: isEvent(signal, 'speaker:reset') })
      }
    ]
  },
  {
    id: 'hotkeys-help', feature: 'hotkeys-help', settings: ['hotkeysHelp'], xp: 10, safety: 'safe',
    title: 'Все сочетания клавиш',
    why: 'Список клавиш Helper всегда под рукой — прямо в окне Babel.',
    steps: [
      {
        id: 'hotkeys-open', role: 'practice', needs: [],
        view: () => ({ instruction: 'Нажмите кнопку «Hotkeys» в редакторе Babel.', hint: 'Откроется список сочетаний клавиш.' }),
        check: (signal, live) => ({ done: isEvent(signal, 'hotkeys-help:shown') || live.page.hotkeysDialog })
      },
      {
        id: 'hotkeys-close', role: 'tidy', needs: [],
        view: () => ({ instruction: 'Пролистайте список вниз: клавиши Helper — в конце. Потом закройте окно.' }),
        check: (_signal, live) => ({ done: !live.page.hotkeysDialog })
      }
    ]
  },
  {
    id: 'minimap', feature: 'minimap', settings: ['minimap'], xp: 10, safety: 'safe',
    title: 'Мини-карта',
    why: 'Быстро переходите в любое место длинной записи.',
    steps: [{
      id: 'minimap', role: 'practice', needs: [],
      view: live => live.page.minimap
        ? { instruction: 'Щёлкните по мини-карте — узкой полосе со всей записью над волной.', hint: 'Запись и волна перейдут к этому месту.' }
        : { instruction: 'Щёлкните по мини-карте — узкой полосе со всей записью над волной.',
          blocker: 'Мини-карты пока нет: она появится, когда загрузится волна.' },
      check: signal => ({ done: isEvent(signal, 'minimap:navigated') })
    }]
  },
  {
    id: 'cut-preview', feature: 'timeline-selection', settings: ['timelineSelection'], xp: 20, safety: 'safe',
    title: 'Выделение на волне',
    why: 'Выделите кусок звука и послушайте его по кругу.',
    steps: [
      previewStep('Зажмите Alt и протяните мышью по волне.'),
      {
        id: 'preview-loop', role: 'practice', needs: [],
        view(live) {
          if (!live.page.preview) return { instruction: 'Нажмите {preview.loop} — выделение зазвучит по кругу.', blocker: 'Выделения нет. Снова протяните по волне с зажатым Alt.' };
          if (live.focus.inText) return { instruction: 'Нажмите {preview.loop} — выделение зазвучит по кругу.', blocker: LEAVE_TEXT, fix: 'leave-text' };
          return { instruction: 'Нажмите {preview.loop} — выделение зазвучит по кругу.', hint: 'Ещё раз {preview.loop} — круг остановится.' };
        },
        check: signal => ({ done: isEvent(signal, 'timeline:loop-started') })
      },
      {
        id: 'preview-clear', role: 'tidy', needs: [],
        view: live => live.focus.inText
          ? { instruction: 'Нажмите {preview.cancel} — выделение исчезнет.', blocker: LEAVE_TEXT, fix: 'leave-text' }
          : { instruction: 'Нажмите {preview.cancel} — выделение исчезнет.', hint: 'Звук продолжит играть; пауза — как обычно.' },
        check: (signal, live) => ({ done: isEvent(signal, 'timeline:preview-cleared') || !live.page.preview })
      }
    ]
  },
  {
    id: 'magnifier', feature: 'magnifier', settings: ['magnifier'], xp: 15, safety: 'safe',
    title: 'Лупа для границ',
    why: 'Ставьте границу сегмента точно: лупа увеличивает волну, пока вы тянете край.',
    steps: [
      {
        id: 'lens', role: 'practice', needs: [],
        view: (_live, memo) => typeof memo.releasedAt === 'number'
          ? { instruction: 'Проверяю, осталась ли граница на месте…' }
          : memo.change
            ? { instruction: 'Отпустите кнопку мыши.', hint: 'Если граница сдвинулась, следующим шагом вы её вернёте.' }
            : { instruction: 'Наведите мышь на край сегмента на волне, нажмите и держите — появится лупа.',
              hint: 'Отпустите, когда лупа появится. Не двигайте мышь — тогда граница останется на месте.' },
        check(signal, live, memo) {
          if (isEvent(signal, 'magnifier:shown')) {
            const { annotationId, start, end } = signal.data;
            if (typeof annotationId !== 'string' || typeof start !== 'number' || typeof end !== 'number') return { done: false };
            return { done: false, memo: { change: { before: [{ id: annotationId, start, end }], created: [] }, taskId: live.taskId } };
          }
          // Babel stores a moved edge on release: finish on a reading taken after that commit,
          // so the undo step compares the stored bounds.
          if (isEvent(signal, 'magnifier:released')) {
            return memo.change ? { done: false, memo: { releasedAt: Date.now() }, retry: true } : { done: false };
          }
          if (typeof memo.releasedAt !== 'number') return { done: false };
          return Date.now() - memo.releasedAt >= RELEASE_SETTLE_MS ? { done: true } : { done: false, retry: true };
        }
      },
      undoStep('task')
    ]
  },
  {
    id: 'text-move', feature: 'text-move', settings: ['textMove'], xp: 20, safety: 'undoable',
    title: 'Перенос текста',
    why: 'Слова попали не в тот сегмент? Перенесите их к соседу одной клавишей.',
    steps: [
      {
        id: 'move', role: 'practice', needs: ['rows'], noop: ['text-move'],
        view(live) {
          const row = focusedRow(live);
          if (!row) return { instruction: 'Поставьте курсор перед словом в тексте сегмента.', blocker: PLACE_CARET };
          const next = sameSpeakerNeighbour(live.rows ?? [], row.id, 'next');
          const previous = sameSpeakerNeighbour(live.rows ?? [], row.id, 'previous');
          if (!next && !previous) {
            return { instruction: 'Выберите другой сегмент.', blocker: 'У этого спикера нет соседнего сегмента — переносить некуда.' };
          }
          if (next && live.focus.end < live.focus.text.trimEnd().length) {
            return { instruction: 'Нажмите {text.next} — текст после курсора уйдёт в следующий сегмент этого спикера.',
              hint: 'Курсор ставьте перед словом, с которого начинается перенос.' };
          }
          if (previous && live.focus.start > 0) {
            return { instruction: 'Нажмите {text.previous} — текст до курсора уйдёт в предыдущий сегмент этого спикера.',
              hint: 'Или поставьте курсор перед словом и нажмите {text.next}.' };
          }
          return { instruction: 'Поставьте курсор перед словом внутри текста — не в самом конце.',
            hint: '{text.next} переносит текст после курсора, {text.previous} — до курсора.' };
        },
        check: changeCheck('text:moved')
      },
      undoStep('task', 'Для двух сегментов может понадобиться два нажатия.')
    ]
  },
  {
    id: 'skaz', feature: 'selected-number-to-skaz', settings: ['selectedNumberToSkaz'], xp: 20, safety: 'undoable',
    title: 'Числа через СКАЗ',
    why: 'Число цифрами и его произношение словами — без ручного набора тега.',
    steps: [
      {
        id: 'convert', role: 'practice', needs: ['rows'],
        view(live) {
          if (!live.focus.rowId) return { instruction: 'Найдите в тексте число, записанное словами, например «двадцать пять».', blocker: PLACE_CARET };
          if (live.focus.end <= live.focus.start) {
            return { instruction: 'Выделите в тексте число, записанное словами, например «двадцать пять».',
              hint: 'Можно выделить любое слово — это тренировка, потом вы её отмените.' };
          }
          return { instruction: 'Теперь наберите это число цифрами, например 25.',
            hint: 'Получится «25 {СКАЗ: двадцать пять}». Если выделены цифры, нажмите {number.convert} — они станут словами.' };
        },
        check: changeCheck('skaz:converted')
      },
      undoStep('text')
    ]
  },
  {
    id: 'merge', feature: 'row-actions', settings: ['rowActions'], xp: 20, safety: 'undoable',
    title: 'Объединение сегментов',
    why: 'Склейте два сегмента одного спикера одним сочетанием.',
    steps: [
      {
        id: 'merge', role: 'practice', needs: ['rows'], noop: ['merge'],
        view(live) {
          const row = focusedRow(live);
          if (!row) return { instruction: 'Щёлкните в текст сегмента, затем нажмите {row.mergeNext}.', blocker: PLACE_CARET };
          if (sameSpeakerNeighbour(live.rows ?? [], row.id, 'next')) {
            return { instruction: 'Нажмите {row.mergeNext} — сегмент склеится со следующим сегментом этого спикера.' };
          }
          if (sameSpeakerNeighbour(live.rows ?? [], row.id, 'previous')) {
            return { instruction: 'Нажмите {row.mergePrevious} — сегмент склеится с предыдущим сегментом этого спикера.' };
          }
          return { instruction: 'Выберите другой сегмент.', blocker: 'У этого спикера нет соседнего сегмента.' };
        },
        check: changeCheck('row:merged')
      },
      undoStep('task')
    ]
  },
  {
    id: 'cut-commit', feature: 'timeline-selection', settings: ['timelineSelection'], xp: 25, safety: 'undoable',
    title: 'Разрез по выделению',
    why: 'Разрежьте сегмент точно по выделению на волне.',
    steps: [
      previewStep('Зажмите Alt и выделите на волне кусок внутри одного сегмента — длиннее секунды.'),
      {
        id: 'commit', role: 'practice', needs: ['rows'], noop: ['cut'],
        view(live) {
          const instruction = 'Нажмите {preview.commit} — сегмент разрежется по выделению.';
          if (!live.page.preview) return { instruction, blocker: 'Выделения нет. Снова выделите кусок волны с зажатым Alt.' };
          if (live.page.previewSeconds !== null && live.page.previewSeconds < 1) {
            return { instruction, blocker: 'Выделение короче секунды (оно красное), такой кусок не режется. Выделите кусок подлиннее.' };
          }
          if (live.focus.inText) return { instruction, blocker: LEAVE_TEXT, fix: 'leave-text' };
          return { instruction, hint: 'Выделенный кусок станет паузой между двумя сегментами.' };
        },
        check: changeCheck('timeline:cut-committed')
      },
      undoStep('task', 'Разрез отменяется за несколько нажатий.')
    ]
  },
  {
    id: 'trim', feature: 'timeline-selection', settings: ['timelineSelection'], xp: 20, safety: 'undoable',
    title: 'Обрезка тишины',
    why: 'Подгоните края сегмента к речи одним сочетанием.',
    steps: [
      {
        id: 'trim', role: 'practice', needs: ['rows'], noop: ['trim'],
        view: live => live.focus.rowId
          ? { instruction: 'Нажмите {timeline.trimCurrent} — края сегмента подвинутся к началу и концу речи.',
            hint: 'Лучше всего видно на сегменте с тишиной по краям.' }
          : { instruction: 'Щёлкните в текст сегмента с тишиной по краям и нажмите {timeline.trimCurrent}.', blocker: PLACE_CARET },
        check: changeCheck('timeline:trimmed')
      },
      undoStep('task', 'Каждая подвинутая граница отменяется отдельно.')
    ]
  },
  {
    id: 'lint-fix', feature: 'custom-linter', settings: ['customLinter'], xp: 20, safety: 'undoable',
    title: 'Исправление замечаний',
    why: 'Helper сам исправит то, что нашли его проверки.',
    steps: [
      {
        id: 'fix', role: 'practice', needs: ['rows'], noop: ['lint'],
        view: live => live.focus.rowId
          ? { instruction: 'Нажмите {lint.current} — Helper исправит замечание в этом сегменте.', hint: 'Нужен сегмент с подчёркнутым замечанием Helper.' }
          : { instruction: 'Щёлкните в текст сегмента с подчёркнутым замечанием и нажмите {lint.current}.', blocker: PLACE_CARET },
        check: changeCheck('lint:fixed')
      },
      undoStep('text')
    ]
  },
  {
    id: 'find-replace', feature: 'native-find-replace', settings: ['nativeFindReplace'], xp: 25, safety: 'undoable',
    title: 'Замена по правилам',
    why: 'Исправьте частую ошибку во всей задаче сразу.',
    steps: [
      {
        id: 'run', role: 'practice', needs: ['rules'], noop: ['find-replace'],
        view(live, memo) {
          const instruction = 'Нажмите значок Babel Helper на панели браузера, затем «Run all».';
          const hint = 'Не видно значка? Он в меню расширений (значок пазла).';
          if (live.rules && !live.rules.readable) return { instruction, blocker: 'Не удалось прочитать правила замены. Обновите страницу.' };
          if (live.rules && live.rules.changedRows === 0) {
            return { instruction, fix: 'practice-rule',
              blocker: 'Ни одно включённое правило ничего не изменит в этой задаче. Добавьте учебное правило — потом подсказка его удалит.' };
          }
          return { instruction, hint: typeof memo.practiceWord === 'string'
            ? `Учебное правило заменит «${memo.practiceWord}» на «${memo.practiceWord.toUpperCase()}». ${hint}` : hint };
        },
        check: changeCheck('find-replace:applied')
      },
      undoStep('replace')
    ]
  }
];

/** Numbers of the task's `Speaker N` lanes, ascending. */
function speakerNumbers(tracks: readonly QuestTrack[]): number[] {
  return tracks.flatMap(track => /^Speaker (\d+)$/.exec(track.label)?.[1] ?? []).map(Number).sort((left, right) => left - right);
}

function previewStep(instruction: string): QuestStep {
  return {
    id: 'preview', role: 'practice', needs: [],
    view: () => ({ instruction, hint: 'Это только выделение: сегменты не меняются.' }),
    check: (signal, live) => ({ done: isEvent(signal, 'timeline:preview-created') || live.page.preview })
  };
}

export function findQuest(id: string | null | undefined): Quest | null {
  return QUESTS.find(quest => quest.id === id) ?? null;
}

/** Feature settings a quest needs that are off. */
export function missingQuestSettings(quest: Quest, features: Partial<Record<string, boolean>>): FeatureSettingKey[] {
  return quest.settings.filter(key => features[key] !== true);
}

/** Quests whose features are all on, in catalog order. */
export function availableQuests(features: Partial<Record<string, boolean>>): Quest[] {
  return QUESTS.filter(quest => missingQuestSettings(quest, features).length === 0);
}

const KEY_NAMES: Record<string, string> = {
  ArrowRight: '→', ArrowLeft: '←', ArrowUp: '↑', ArrowDown: '↓', Escape: 'Esc', 'Right Shift': 'правый Shift'
};

/** The user's binding for a shortcut, as shown in the guide. */
export function shortcutLabel(shortcuts: ShortcutSettings | undefined, id: string): string {
  const text = formatShortcut(shortcuts, id);
  if (text === 'Disabled') return '(не назначено)';
  return text.replace(/Right Shift|Arrow(?:Right|Left|Up|Down)|Escape/g, name => KEY_NAMES[name]);
}

/** Replaces `{shortcut.id}` placeholders with the user's bindings. */
export function questText(text: string, shortcuts: ShortcutSettings | undefined): string {
  return text.replace(/\{([a-z]+\.[A-Za-z0-9]+)\}/g, (_match, id: string) => shortcutLabel(shortcuts, id));
}

/** Next quest to offer after `afterId`: the first available one not learned yet, in catalog order. */
export function nextQuest(
  afterId: string | null, features: Partial<Record<string, boolean>>, completed: Readonly<Record<string, string>>
): Quest | null {
  const open = availableQuests(features).filter(quest => quest.id !== afterId && !completed[quest.id]);
  const index = QUESTS.findIndex(quest => quest.id === afterId);
  return open.find(quest => QUESTS.indexOf(quest) > index) ?? open[0] ?? null;
}

// ---------------------------------------------------------------------------
// Progress (chrome.storage.local `babel-helper:quests`)
// ---------------------------------------------------------------------------

export const QUESTS_STORAGE_KEY = 'babel-helper:quests';
export const XP_PER_LEVEL = 100;
/** Memo is a handful of facts; anything larger is not ours. */
const MAX_MEMO_JSON = 64 * 1024;
/** Set in place of a stored memo that was dropped (too large or unreadable): its facts are gone. */
const MEMO_LOST_KEY = 'memoLost';

export interface QuestProgress {
  activeQuestId: string | null;
  stepIndex: number;
  /** Learned quests: id → ISO date of the first completion. */
  completed: Record<string, string>;
  xp: number;
  /** The active quest's facts between steps (see QuestMemo). */
  memo: QuestMemo;
}

export const EMPTY_QUEST_PROGRESS: Readonly<QuestProgress> = Object.freeze({ activeQuestId: null, stepIndex: 0, completed: {}, xp: 0, memo: {} });

/** The stored memo, or a `memoLost` marker when one was there but can't be kept: steps must not read it as "nothing happened". */
function parseMemo(value: unknown): QuestMemo {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { [MEMO_LOST_KEY]: true };
  try {
    const json = JSON.stringify(value);
    return json.length <= MAX_MEMO_JSON ? JSON.parse(json) as QuestMemo : { [MEMO_LOST_KEY]: true };
  } catch {
    return { [MEMO_LOST_KEY]: true };
  }
}

/**
 * A stored record, checked field by field against the catalog: unknown quests and invalid
 * dates are dropped, an out-of-range step restarts the quest, and anything else unreadable
 * becomes empty progress. Steps validate their own memo facts when they read them.
 */
export function parseQuestProgress(value: unknown): QuestProgress {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...EMPTY_QUEST_PROGRESS, completed: {}, memo: {} };
  const record = value as Record<string, unknown>;
  const active = typeof record.activeQuestId === 'string' ? findQuest(record.activeQuestId) : null;
  const step = record.stepIndex;
  const valid = active && typeof step === 'number' && Number.isSafeInteger(step) && step >= 0 && step < active.steps.length;
  const completed: Record<string, string> = {};
  if (record.completed && typeof record.completed === 'object' && !Array.isArray(record.completed)) {
    for (const [id, date] of Object.entries(record.completed as Record<string, unknown>)) {
      if (findQuest(id) && typeof date === 'string' && Number.isFinite(Date.parse(date))) completed[id] = date;
    }
  }
  const xp = typeof record.xp === 'number' && Number.isSafeInteger(record.xp) && record.xp >= 0 ? record.xp : 0;
  return { activeQuestId: active?.id ?? null, stepIndex: valid ? step : 0, completed, xp, memo: valid ? parseMemo(record.memo) : {} };
}

export function questLevel(xp: number): { level: number; into: number; span: number } {
  return { level: Math.floor(xp / XP_PER_LEVEL) + 1, into: xp % XP_PER_LEVEL, span: XP_PER_LEVEL };
}

export function startQuest(progress: QuestProgress, questId: string): QuestProgress {
  return findQuest(questId) ? { ...progress, activeQuestId: questId, stepIndex: 0, memo: {} } : progress;
}

export function exitQuest(progress: QuestProgress): QuestProgress {
  return { ...progress, activeQuestId: null, stepIndex: 0, memo: {} };
}

/** Moves the active quest to `stepIndex` with its memo; ignored when another quest became active meanwhile. */
export function setQuestStep(progress: QuestProgress, questId: string, stepIndex: number, memo: QuestMemo): QuestProgress {
  return progress.activeQuestId === questId ? { ...progress, stepIndex, memo } : progress;
}

/** Marks the quest learned; XP is earned on the first completion only. */
export function completeQuest(progress: QuestProgress, questId: string, at: Date = new Date()): { progress: QuestProgress; gained: number } {
  const quest = findQuest(questId);
  if (!quest) return { progress, gained: 0 };
  const first = !progress.completed[questId];
  const gained = first ? quest.xp : 0;
  const ending = progress.activeQuestId === questId;
  return {
    progress: {
      activeQuestId: ending ? null : progress.activeQuestId,
      stepIndex: ending ? 0 : progress.stepIndex,
      completed: first ? { ...progress.completed, [questId]: at.toISOString() } : progress.completed,
      xp: progress.xp + gained,
      memo: ending ? {} : progress.memo
    },
    gained
  };
}

type StorageArea = {
  get(key: string, callback: (items: Record<string, unknown> | undefined) => void): void;
  set(items: Record<string, unknown>, callback: () => void): void;
};
type ChromeLike = { storage?: { local?: StorageArea }; runtime?: { lastError?: { message?: string } } };

export interface QuestProgressStore {
  load(): Promise<QuestProgress>;
  /** Rereads the stored record, applies `change`, saves and returns the result; changes run one at a time. */
  update(change: (progress: QuestProgress) => QuestProgress): Promise<QuestProgress>;
  /** Clears learned skills, XP and the active quest. */
  reset(): Promise<QuestProgress>;
}

export function createQuestProgressStore(
  chrome: ChromeLike | undefined = (globalThis as { chrome?: ChromeLike }).chrome
): QuestProgressStore {
  let queue: Promise<unknown> = Promise.resolve();
  function storage(): StorageArea {
    const area = chrome?.storage?.local;
    if (!area) throw new Error('Хранилище расширения недоступно.');
    return area;
  }
  function read(): Promise<QuestProgress> {
    const { promise, resolve, reject } = Promise.withResolvers<QuestProgress>();
    storage().get(QUESTS_STORAGE_KEY, items => {
      const error = chrome?.runtime?.lastError;
      if (error) reject(new Error(error.message || 'Не удалось прочитать прогресс навыков.'));
      else resolve(parseQuestProgress(items?.[QUESTS_STORAGE_KEY]));
    });
    return promise;
  }
  function write(progress: QuestProgress): Promise<QuestProgress> {
    const { promise, resolve, reject } = Promise.withResolvers<QuestProgress>();
    storage().set({ [QUESTS_STORAGE_KEY]: progress }, () => {
      const error = chrome?.runtime?.lastError;
      if (error) reject(new Error(error.message || 'Не удалось сохранить прогресс навыков.'));
      else resolve(progress);
    });
    return promise;
  }
  function serialize<T>(run: () => Promise<T>): Promise<T> {
    const result = queue.then(run, run);
    queue = result.catch(() => undefined);
    return result;
  }
  return {
    load: () => serialize(read),
    update: change => serialize(async () => write(parseQuestProgress(change(await read())))),
    reset: () => serialize(() => write({ ...EMPTY_QUEST_PROGRESS, completed: {}, memo: {} }))
  };
}
