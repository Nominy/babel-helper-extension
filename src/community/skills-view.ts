import { applyComponent } from '@nominy/babel-extension-frontend';
import { errorMessage } from '../core/error-message';
import type { CommunityFeedDemo } from './feed';
import type { SettingsChannel, SettingsSchema } from './settings-schema';
import {
  QUESTS, exitQuest, missingQuestSettings, questLevel, startQuest,
  type Quest, type QuestProgress, type QuestProgressStore
} from './skills';

export const SKILL_ID_ATTRIBUTE = 'data-skill-id';

export interface SkillsPanelOptions {
  store: QuestProgressStore;
  /** Helper's settings: feature switches are read from and turned on through it. */
  settings: Pick<SettingsChannel, 'load' | 'update'>;
  /** Whether a Babel task is open in some tab. */
  isTaskTabOpen(): Promise<boolean>;
}

export interface SkillsPanel {
  element: HTMLElement;
  /** Feed demos; a Helper demo for a skill's feature shows as «Как это работает» under it. */
  setDemos(demos: readonly CommunityFeedDemo[]): void;
  /** Reads progress and Helper's feature switches again. */
  load(): Promise<void>;
  /** Brings a skill's card into view and focuses its button, now or once the skills have rendered. */
  reveal(questId: string): void;
}

/** Helper demos the skills section shows under a skill; the rest stay in the hub's own list. */
export function isSkillDemo(demo: CommunityFeedDemo): boolean {
  return demo.extension === 'helper' && QUESTS.some(quest => quest.feature === demo.feature);
}

const SAFETY_TEXT = {
  safe: 'Безопасно: задача не меняется.',
  undoable: 'Меняет задачу — в конце вы отмените изменение.'
};

function formatDay(value: string): string {
  return new Date(value).toLocaleDateString('ru-RU', { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * The Community Center's «Навыки»: level and XP, and one card per skill quest. «Начать» makes the
 * quest active; the guide appears on a task page (src/content/quest-guide.ts).
 */
export function createSkillsPanel(doc: Document, options: SkillsPanelOptions): SkillsPanel {
  function element<K extends keyof HTMLElementTagNameMap>(tag: K, component?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = doc.createElement(tag);
    if (component) applyComponent(node, component);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text: string, onClick: () => void, variant?: string): HTMLButtonElement {
    const node = element('button', 'button', text);
    node.type = 'button';
    node.setAttribute('data-size', 'sm');
    if (variant) node.setAttribute('data-variant', variant);
    node.addEventListener('click', onClick);
    return node;
  }

  const root = element('div', 'stack');
  root.setAttribute('data-skills', '');
  const summary = element('div');
  const status = element('p', 'status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const list = element('div');
  list.className = 'cards';
  const footer = element('div');
  root.append(summary, status, list, footer);

  let progress: QuestProgress | null = null;
  let features: Record<string, boolean> = {};
  let demos: readonly CommunityFeedDemo[] = [];
  let generation = 0;
  let confirmingReset = false;
  let pendingReveal: string | null = null;

  function applyReveal(): void {
    const target = pendingReveal && list.querySelector<HTMLElement>(`[${SKILL_ID_ATTRIBUTE}="${pendingReveal}"]`);
    if (!target) return;
    pendingReveal = null;
    target.scrollIntoView?.({ block: 'center' });
    target.querySelector<HTMLElement>('button')?.focus();
  }

  function setStatus(text: string, tone: 'danger' | 'success' | '' = ''): void {
    status.textContent = text;
    if (tone) status.setAttribute('data-tone', tone);
    else status.removeAttribute('data-tone');
  }

  function video(youtubeId: string, title: string): HTMLIFrameElement {
    const frame = element('iframe');
    frame.className = 'video';
    frame.src = `https://www.youtube-nocookie.com/embed/${youtubeId}?rel=0`;
    frame.title = title;
    frame.allow = 'encrypted-media; picture-in-picture; fullscreen';
    frame.allowFullscreen = true;
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    return frame;
  }

  function howItWorks(featureDemos: readonly CommunityFeedDemo[]): HTMLElement {
    const details = element('details', 'details');
    details.append(element('summary', 'summary', 'Как это работает'));
    for (const demo of featureDemos) {
      details.append(element('p', 'label', demo.title));
      const steps = element('ol');
      steps.className = 'steps';
      for (const step of demo.steps) steps.append(element('li', undefined, step));
      details.append(steps);
      if (demo.youtubeId) {
        const youtubeId = demo.youtubeId;
        const watch = button('Смотреть видео', () => watch.replaceWith(video(youtubeId, demo.title)));
        details.append(watch);
      }
    }
    return details;
  }

  /** One change at a time against the stored record; the answer is what is shown next. */
  async function change(update: (current: QuestProgress) => QuestProgress): Promise<boolean> {
    const current = ++generation;
    try {
      const saved = await options.store.update(update);
      if (current !== generation) return false;
      progress = saved;
      render();
      return true;
    } catch (error) {
      if (current === generation) setStatus(errorMessage(error), 'danger');
      return false;
    }
  }

  async function start(quest: Quest): Promise<void> {
    setStatus('');
    if (!await change(current => startQuest(current, quest.id))) return;
    // Either way the next move is the same: get to a task page; only the wording differs.
    const open = await options.isTaskTabOpen().catch(() => false);
    if (progress?.activeQuestId !== quest.id) return;
    setStatus(open ? 'Перейдите на вкладку с задачей — подсказка уже там.' : 'Откройте любую задачу — подсказка появится там.', 'success');
  }

  async function enable(quest: Quest): Promise<void> {
    setStatus('Сохранение…');
    for (const key of missingQuestSettings(quest, features)) {
      const result = await options.settings.update(`features.${key}`, true).catch((error: unknown) => ({ ok: false as const, error: errorMessage(error) }));
      if (!result.ok) {
        setStatus(result.error, 'danger');
        return;
      }
      features = readFeatures(result.schema);
    }
    setStatus('Функция включена.', 'success');
    render();
  }

  function card(quest: Quest, showDemos: boolean): HTMLElement {
    const learnedAt = progress?.completed[quest.id];
    const active = progress?.activeQuestId === quest.id;
    const missing = missingQuestSettings(quest, features);
    const node = element('div', 'card');
    node.setAttribute(SKILL_ID_ATTRIBUTE, quest.id);
    const head = element('div', 'row');
    head.setAttribute('data-align', 'between');
    const badge = learnedAt ? element('span', 'badge', `✓ Освоено · ${formatDay(learnedAt)}`)
      : element('span', 'badge', `+${quest.xp} XP`);
    if (learnedAt) badge.setAttribute('data-tone', 'success');
    head.append(element('h4', 'title', quest.title), badge);
    node.append(head, element('p', undefined, quest.why), element('p', 'meta', SAFETY_TEXT[quest.safety]));
    if (quest.requirement) node.append(element('p', 'meta', `Нужно: ${quest.requirement}`));
    const actions = element('div', 'row');
    if (missing.length) {
      node.setAttribute('data-state', 'off');
      node.append(element('p', 'notice', 'Включите функцию в настройках.'));
      const enableButton = element('button', 'link', 'Включить');
      enableButton.type = 'button';
      enableButton.addEventListener('click', () => void enable(quest));
      actions.append(enableButton);
    } else if (active) {
      node.setAttribute('data-state', 'active');
      node.append(element('p', 'hint', `Идёт сейчас: шаг ${(progress?.stepIndex ?? 0) + 1} из ${quest.steps.length}. Подсказка — на странице задачи.`));
      actions.append(button('Выйти', () => {
        setStatus('');
        void change(exitQuest);
      }));
    } else {
      node.setAttribute('data-state', learnedAt ? 'learned' : 'available');
      actions.append(button(learnedAt ? 'Повторить' : 'Начать', () => void start(quest), learnedAt ? undefined : 'primary'));
    }
    node.append(actions);
    if (showDemos) {
      const featureDemos = demos.filter(demo => demo.extension === 'helper' && demo.feature === quest.feature);
      if (featureDemos.length) node.append(howItWorks(featureDemos));
    }
    return node;
  }

  function render(): void {
    if (!progress) return;
    const { level, into, span } = questLevel(progress.xp);
    const learned = QUESTS.filter(quest => progress?.completed[quest.id]).length;
    const track = element('div', 'progress');
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-label', `Уровень ${level}`);
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', String(span));
    track.setAttribute('aria-valuenow', String(into));
    const fill = element('div', 'progress-fill');
    fill.style.width = `${Math.round(into / span * 100)}%`;
    track.append(fill);
    const head = element('div', 'row');
    head.setAttribute('data-align', 'between');
    head.append(element('h4', 'title', `Уровень ${level}`), element('span', 'meta', `${progress.xp} XP · до следующего уровня ${span - into} XP`));
    const levelCard = element('div', 'card');
    levelCard.append(head, track, element('p', 'meta', `Освоено навыков: ${learned} из ${QUESTS.length}`));
    summary.replaceChildren(levelCard);

    const seenFeatures = new Set<string>();
    list.replaceChildren(...QUESTS.map(quest => {
      const first = !seenFeatures.has(quest.feature);
      seenFeatures.add(quest.feature);
      return card(quest, first);
    }));
    applyReveal();

    footer.replaceChildren();
    if (!learned && !progress.xp && !progress.activeQuestId) return;
    if (!confirmingReset) {
      footer.append(button('Сбросить прогресс', () => {
        confirmingReset = true;
        render();
      }, 'ghost'));
      return;
    }
    const row = element('div', 'row');
    row.append(button('Сбросить', () => {
      confirmingReset = false;
      const current = ++generation;
      void options.store.reset().then(saved => {
        if (current !== generation) return;
        progress = saved;
        setStatus('Прогресс сброшен.', 'success');
        render();
      }, (error: unknown) => {
        if (current === generation) setStatus(errorMessage(error), 'danger');
      });
    }, 'danger'), button('Отмена', () => {
      confirmingReset = false;
      render();
    }));
    footer.append(element('p', 'hint', 'Все освоенные навыки и XP будут удалены.'), row);
  }

  async function load(): Promise<void> {
    const current = ++generation;
    list.replaceChildren(element('p', 'hint', 'Загрузка…'));
    const [stored, schema] = await Promise.all([
      options.store.load().then(value => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error: errorMessage(error) })),
      options.settings.load().catch((error: unknown) => ({ ok: false as const, error: errorMessage(error) }))
    ]);
    if (current !== generation) return;
    if (!stored.ok || !schema.ok) {
      const retry = button('Повторить', () => void load());
      list.replaceChildren(element('p', 'notice', stored.ok ? (schema.ok ? '' : schema.error) : stored.error), retry);
      return;
    }
    progress = stored.value;
    features = readFeatures(schema.schema);
    render();
  }

  return {
    element: root,
    setDemos(next) {
      demos = next;
      render();
    },
    load,
    reveal(questId) {
      pendingReveal = questId;
      applyReveal();
    }
  };
}

/** Helper's `features.<key>` switches from its settings schema. */
function readFeatures(schema: SettingsSchema): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  for (const group of schema.groups) {
    for (const field of group.fields) {
      if (field.type === 'boolean' && field.key.startsWith('features.')) result[field.key.slice('features.'.length)] = field.value === true;
    }
  }
  return result;
}
