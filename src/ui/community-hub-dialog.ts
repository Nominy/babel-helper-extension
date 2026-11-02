import { applyComponent, themeRoot } from '@nominy/babel-extension-frontend';
import { errorMessage } from '../core/error-message';
import type { ShortcutSettings } from '../core/shortcuts';
import { GOLD_MODEL_TEXT, type GoldChannel, type GoldStatusResult, type LineupPresence, type ReviewHelperChannel } from '../community/channels';
import type { CommunityExtensionId, CommunityFeed, CommunityFeedUpdate, LoadedCommunityFeed } from '../community/feed';
import { createGuidesPanel, type GuideId, type GuidesPanel } from '../community/guides-view';
import type { CommunityHealthRecord } from '../community/health';
import type { SettingsChannel } from '../community/settings-schema';
import { createSettingsPanel, type SettingsPanel } from '../community/settings-view';
import type { QuestProgressStore } from '../community/skills';
import { createSkillsPanel, isSkillDemo, type SkillsPanel } from '../community/skills-view';

export const COMMUNITY_HUB_ATTRIBUTE = 'data-babel-helper-community-hub';

export interface CommunityHubSources {
  helperVersion: string;
  loadFeed(): Promise<LoadedCommunityFeed>;
  /** Extensions present on this page, from their <html> attributes. */
  readLineup(): LineupPresence;
  goldChannel(): GoldChannel;
  reviewHelperChannel(extensionId: string): ReviewHelperChannel;
  helperSettings: SettingsChannel;
  /** Helper's shortcut bindings, shown in the guides. */
  helperShortcuts(): Promise<ShortcutSettings>;
  loadHealth(): Promise<CommunityHealthRecord | null>;
  skills: { store: QuestProgressStore; isTaskTabOpen(): Promise<boolean> };
}

export interface CommunityHub {
  close(): void;
  /** Resolves once the pop-up is closed and removed. */
  closed: Promise<void>;
}

type SectionId = 'home' | 'extensions' | 'health' | 'settings' | 'guides' | 'skills' | 'blog' | 'links';
const SECTIONS: Array<{ id: SectionId; label: string }> = [
  { id: 'home', label: 'Главная' },
  { id: 'extensions', label: 'Расширения' },
  { id: 'health', label: 'Состояние' },
  { id: 'settings', label: 'Настройки' },
  { id: 'guides', label: 'Руководства' },
  { id: 'skills', label: 'Навыки' },
  { id: 'blog', label: 'Блог' },
  { id: 'links', label: 'Вики и правила' }
];
const EXTENSION_ORDER: CommunityExtensionId[] = ['helper', 'gold', 'review-helper', 'review-grader'];
const DEFAULT_NAMES: Record<CommunityExtensionId, string> = {
  helper: 'Workflow Helper', gold: 'Gold Drafting', 'review-helper': 'Review Helper', 'review-grader': 'Review Grader'
};
const VOLUNTEER_TEXT = {
  disabled: 'выключена', connecting: 'подключение…', connected: 'подключена', busy: 'выполняет задание', error: 'не работает'
};
const FOCUSABLE = 'button, [href], input, select, textarea, iframe, summary, [tabindex]:not([tabindex="-1"])';
const KEY_EVENTS = ['keydown', 'keyup', 'keypress'];

const STYLES = `
  /* The shared UI styles land after this sheet; .hub outranks their dialog.bui-dialog size. */
  dialog.bui-dialog.hub { width: min(1040px, calc(100vw - 32px)); height: min(760px, calc(100dvh - 32px)); max-height: none;
    display: flex; flex-direction: column; overflow: hidden; }
  dialog.bui-dialog.hub:not([open]) { display: none; }
  .layout { flex: 1; min-height: 0; display: grid; grid-template-columns: 180px minmax(0, 1fr); }
  .nav { display: grid; align-content: start; gap: 2px; padding: 12px 8px; border-right: 1px solid var(--bui-line); background: var(--bui-soft); }
  .nav [role="tab"] { justify-content: flex-start; border-color: transparent; background: transparent; }
  .nav [role="tab"][aria-selected="true"] { background: var(--bui-surface); border-color: var(--bui-line-strong); }
  .content { overflow: auto; overscroll-behavior: contain; }
  .panel { padding: 16px 20px 24px; display: grid; gap: 14px; align-content: start; }
  .panel:focus { outline: none; }
  .panel h3 { font-size: 16px; font-weight: 650; }
  .cards { display: grid; gap: 10px; }
  .video { width: 100%; aspect-ratio: 16 / 9; border: 0; border-radius: var(--bui-radius-sm); background: #000; }
  .items, .steps { margin: 0; padding-left: 20px; display: grid; gap: 2px; }
  .ok { color: var(--bui-success); }
  .bad { color: var(--bui-danger); }
  .post p + p { margin-top: 8px; }
  kbd { font: inherit; font-size: 12px; padding: 0 5px; border: 1px solid var(--bui-line-strong); border-bottom-width: 2px;
    border-radius: 4px; background: var(--bui-surface); white-space: nowrap; }
  [data-guide-id] > summary h4 { display: inline; }
  .steps li > button { margin-left: 4px; vertical-align: baseline; }
  @media (max-width: 720px) {
    .layout { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
    .nav { grid-auto-flow: column; overflow-x: auto; border-right: 0; border-bottom: 1px solid var(--bui-line); }
  }
`;

type Loadable<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; error: string };

function formatDate(value: string, withTime = false): string {
  const date = new Date(value);
  // Date-only feed values are calendar days, not instants: show them as written.
  const options: Intl.DateTimeFormatOptions = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }
    : { year: 'numeric', month: 'short', day: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) };
  return date.toLocaleString('ru-RU', options);
}

const PLURAL = new Intl.PluralRules('ru');
/** Russian noun form for `count`: one (1, 21), few (2–4, 22–24), many (5–20, 25…). */
function plural(count: number, one: string, few: string, many: string): string {
  const category = PLURAL.select(count);
  return category === 'one' ? one : category === 'few' ? few : many;
}

function newestFirst<T extends { date: string }>(items: readonly T[]): T[] {
  return [...items].sort((left, right) => Date.parse(right.date) - Date.parse(left.date));
}

/**
 * The Community Center pop-up: a modal dialog in its own shadow root over Babel's Projects page.
 * Tab stays inside it, Esc closes it, and focus returns to the card that opened it.
 */
export function openCommunityHub(doc: Document, sources: CommunityHubSources, returnFocus: HTMLElement | null): CommunityHub {
  const view = doc.defaultView;
  const host = doc.createElement('div');
  host.setAttribute(COMMUNITY_HUB_ATTRIBUTE, '');
  const shadow = host.attachShadow({ mode: 'open' });

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, component?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = doc.createElement(tag);
    if (component) applyComponent(node, component);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text: string, onClick: () => void, variant?: string): HTMLButtonElement {
    const node = element('button', 'button', text);
    node.type = 'button';
    if (variant) node.setAttribute('data-variant', variant);
    node.addEventListener('click', onClick);
    return node;
  }
  function link(text: string, href: string, component = 'link'): HTMLAnchorElement {
    const node = element('a', component, text);
    node.href = href;
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    return node;
  }
  function card(...children: Array<Node | null>): HTMLElement {
    const node = element('div', 'card');
    for (const child of children) if (child) node.append(child);
    return node;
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

  const style = element('style');
  style.textContent = STYLES;
  const dialog = element('dialog', 'dialog');
  dialog.className += ' hub';
  dialog.setAttribute('aria-labelledby', 'community-hub-title');
  const title = element('h2', 'heading', 'Центр сообщества Babel Helper');
  title.id = 'community-hub-title';
  const closeButton = button('Закрыть', () => close());
  const header = element('header', 'header');
  header.append(title, closeButton);
  const nav = element('div');
  nav.className = 'nav';
  nav.setAttribute('role', 'tablist');
  nav.setAttribute('aria-orientation', 'vertical');
  nav.setAttribute('aria-label', 'Разделы');
  const content = element('div');
  content.className = 'content';
  const layout = element('div');
  layout.className = 'layout';
  layout.append(nav, content);
  dialog.append(header, layout);
  shadow.append(style, dialog);
  themeRoot(dialog);

  const tabs = new Map<SectionId, HTMLButtonElement>();
  const panels = new Map<SectionId, HTMLElement>();
  const rendered = new Set<SectionId>();
  let active: SectionId = 'home';
  for (const section of SECTIONS) {
    const tab = button(section.label, () => select(section.id));
    tab.id = `community-tab-${section.id}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', `community-panel-${section.id}`);
    const panel = element('section');
    panel.className = 'panel';
    panel.id = `community-panel-${section.id}`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.tabIndex = -1;
    panel.hidden = true;
    tabs.set(section.id, tab);
    panels.set(section.id, panel);
    nav.append(tab);
    content.append(panel);
  }
  // Wiki & rules exist only when the feed has links.
  tabs.get('links')!.hidden = true;

  let feed: Loadable<LoadedCommunityFeed> = { state: 'loading' };
  const lineup = sources.readLineup();
  const gold = lineup.gold ? sources.goldChannel() : null;
  const reviewHelper = lineup['review-helper'] ? sources.reviewHelperChannel(lineup['review-helper'].extensionId) : null;
  /** null: checking; true/false: Gold answered or not. */
  let goldAnswers: boolean | null = null;
  /** undefined: checking; null: no answer; string: Review Helper's background version. */
  let reviewHelperAnswer: string | null | undefined;
  let goldStatus: GoldStatusResult | 'loading' | null = gold ? 'loading' : null;
  let health: Loadable<CommunityHealthRecord | null> = { state: 'loading' };
  let settingsPanels: SettingsPanel[] | null = null;
  let skillsPanel: SkillsPanel | null = null;
  let guidesPanel: GuidesPanel | null = null;
  let open = true;
  let refreshGeneration = 0;

  const names = (): Record<CommunityExtensionId, string> => {
    const result = { ...DEFAULT_NAMES };
    if (feed.state === 'ready') for (const entry of feed.value.feed.extensions) result[entry.id] = entry.name;
    return result;
  };

  function message(text: string): HTMLElement {
    return element('p', 'hint', text);
  }

  function updateCard(update: CommunityFeedUpdate, extensionNames: Record<CommunityExtensionId, string>): HTMLElement {
    const meta = [update.extension === 'all' ? 'Все расширения' : extensionNames[update.extension],
      update.version, formatDate(update.date)].filter(Boolean).join(' · ');
    const list = element('ul');
    list.className = 'items';
    for (const item of update.items) list.append(element('li', undefined, item));
    return card(element('h4', 'title', update.title), element('p', 'meta', meta), element('p', undefined, update.summary),
      update.items.length ? list : null);
  }

  function feedOrState(panel: HTMLElement, render: (value: CommunityFeed) => void): void {
    if (feed.state === 'loading') panel.append(message('Загрузка…'));
    else if (feed.state === 'error') panel.append(element('p', 'notice', feed.error));
    else render(feed.value.feed);
  }

  const renderers: Record<SectionId, (panel: HTMLElement) => void> = {
    home(panel) {
      panel.append(element('h3', undefined, 'Что нового'));
      feedOrState(panel, value => {
        if (feed.state === 'ready' && feed.value.source === 'bundled') {
          panel.append(element('p', 'notice', 'Не удалось получить свежие новости. Показаны новости, встроенные в Helper.'));
        }
        const featured = value.videos[0];
        if (featured) {
          panel.append(card(element('h4', 'title', featured.title), element('p', 'hint', featured.description),
            video(featured.youtubeId, featured.title)));
        }
        const updates = newestFirst(value.updates).slice(0, 5);
        if (!updates.length) panel.append(message('Обновлений пока нет.'));
        const extensionNames = names();
        const list = element('div');
        list.className = 'cards';
        for (const update of updates) list.append(updateCard(update, extensionNames));
        panel.append(list);
      });
    },

    extensions(panel) {
      panel.append(element('h3', undefined, 'Расширения'),
        message('Инструменты для Babel от нашего сообщества. Установите те, что вам нужны.'));
      feedOrState(panel, value => {
        const list = element('div');
        list.className = 'cards';
        for (const entry of value.extensions) {
          const presence = lineup[entry.id];
          const badge = element('span', 'badge', presence ? `Установлено · ${presence.version}` : 'Не установлено');
          const head = element('div', 'row');
          head.setAttribute('data-align', 'between');
          head.append(element('h4', 'title', entry.name), badge);
          const roles = entry.forRoles.length === 2 ? 'Для L1 и L2' : `Для ${entry.forRoles.join('')}`;
          let note: HTMLElement | null = null;
          if (entry.id === 'helper') note = message('Вы уже пользуетесь им.');
          else if ((entry.id === 'gold' && goldAnswers === false) || (entry.id === 'review-helper' && presence && reviewHelperAnswer === null)) {
            note = message('Установлено, но не отвечает. Обновите страницу.');
          }
          const install = !presence && entry.storeUrl ? link('Установить из Chrome Web Store', entry.storeUrl, 'button') : null;
          install?.setAttribute('data-variant', 'primary');
          list.append(card(head, element('p', undefined, entry.summary), element('p', 'meta', roles), note, install));
        }
        if (!value.extensions.length) list.append(message('Расширений нет.'));
        panel.append(list);
      });
    },

    health(panel) {
      const head = element('div', 'row');
      head.setAttribute('data-align', 'between');
      head.append(element('h3', undefined, 'Состояние'), button('Проверить снова', refreshHealth));
      panel.append(head);
      const extensionNames = names();

      const servers = card(element('h4', 'title', 'Серверы'));
      panel.append(servers);
      if (!goldStatus) servers.append(message(`Установите ${extensionNames.gold}, чтобы видеть состояние серверов.`));
      else if (goldStatus === 'loading') servers.append(message('Проверка серверов…'));
      else if (!goldStatus.ok) servers.append(element('p', 'notice', goldStatus.error));
      else {
        const status = goldStatus.status;
        for (const server of status.servers) {
          const line = element('p');
          const mark = element('span', undefined, server.ok ? '✓ Работает' : '✕ Не работает');
          mark.className = server.ok ? 'ok' : 'bad';
          line.append(element('strong', undefined, `${server.label}: `), mark);
          // Gold's detail is already plain language, volunteer and job counts included.
          servers.append(line, message(server.detail));
        }
        if (!status.servers.length) servers.append(message('Нет серверов для проверки.'));
        const checked = status.servers[0]?.checkedAt;
        if (checked) servers.append(element('p', 'meta', `Проверено ${formatDate(checked, true)}`));
        const models = status.gold.models;
        const tested = models.status === 'ready' && !models.tested ? ' (ещё не проверены)' : '';
        const needsSetup = status.gold.provider !== 'remote' && !(models.status === 'ready' && models.tested);
        panel.append(card(element('h4', 'title', extensionNames.gold),
          element('p', undefined, `Модели распознавания речи: ${GOLD_MODEL_TEXT[models.status]}${tested}`),
          models.detail ? message(models.detail) : null,
          element('p', 'meta', `Сеть волонтёров: ${status.gold.volunteer.enabled ? VOLUNTEER_TEXT[status.gold.volunteer.status] : VOLUNTEER_TEXT.disabled}`),
          button(needsSetup ? 'Как настроить модели' : 'Руководство по моделям', () => showGuide('gold-models'), needsSetup ? 'primary' : undefined)));
      }

      const extensions = card(element('h4', 'title', 'Расширения на этой странице'));
      for (const id of EXTENSION_ORDER) {
        const presence = lineup[id];
        let state = presence ? `установлено ${presence.version}` : 'не установлено';
        if (id === 'gold' && presence) state += goldAnswers === null ? ' · проверка…' : goldAnswers ? ' · отвечает' : ' · не отвечает';
        if (id === 'review-helper' && presence) {
          state += reviewHelperAnswer === undefined ? ' · проверка…' : reviewHelperAnswer ? ' · отвечает' : ' · не отвечает';
        }
        const line = element('p');
        line.append(element('strong', undefined, `${extensionNames[id]}: `), doc.createTextNode(state));
        extensions.append(line);
      }
      panel.append(extensions);

      const checks = card(element('h4', 'title', `Проверки функций ${extensionNames.helper}`),
        message('Helper проверяет свои функции каждый раз, когда вы открываете задачу. Здесь результаты последней задачи.'));
      if (health.state === 'loading') checks.append(message('Загрузка…'));
      else if (health.state === 'error') checks.append(element('p', 'notice', health.error));
      else if (!health.value) checks.append(message('Результатов пока нет. Откройте задачу, чтобы запустить проверки.'));
      else {
        const record = health.value;
        const failed = record.checks.filter(check => check.status === 'fail');
        checks.append(element('p', 'meta', `Проверено ${formatDate(record.at, true)} · Helper ${record.helperVersion}`),
          element('p', undefined, failed.length
            ? `Не пройдено: ${failed.length} ${plural(failed.length, 'проверка', 'проверки', 'проверок')} из ${record.checks.length}.`
            : `Все проверки пройдены (${record.checks.length}).`));
        for (const check of failed) {
          checks.append(card(element('strong', undefined, `${check.group}: ${check.title}`), message(check.detail)));
        }
        if (record.checks.length) {
          const details = element('details', 'details');
          details.append(element('summary', 'summary', 'Показать все проверки'));
          const list = element('ul');
          list.className = 'items';
          for (const check of record.checks) {
            list.append(element('li', undefined, `${check.status === 'fail' ? '✕' : check.status === 'pass' ? '✓' : '–'} ${check.group}: ${check.title}`));
          }
          details.append(list);
          checks.append(details);
        }
      }
      panel.append(checks);
    },

    settings(panel) {
      const extensionNames = names();
      panel.append(element('h3', undefined, 'Настройки'),
        message('Здесь можно изменить основные настройки. API-ключи и другие личные настройки есть только в полных настройках каждого расширения.'));
      settingsPanels ??= [
        createSettingsPanel(doc, { title: extensionNames.helper, channel: sources.helperSettings, unavailable: '' }),
        createSettingsPanel(doc, { title: extensionNames.gold, channel: gold?.settings ?? null,
          unavailable: `${extensionNames.gold}: не установлено.` }),
        createSettingsPanel(doc, { title: extensionNames['review-helper'], channel: reviewHelper?.settings ?? null,
          unavailable: `${extensionNames['review-helper']}: не установлено.` })
      ];
      for (const settings of settingsPanels) {
        panel.append(settings.element);
        void settings.load();
        if (gold && settings === settingsPanels[1]) {
          panel.append(card(message('Где создавать черновики и как загрузить и проверить модели — пошагово в «Руководствах».'),
            button('Руководство по моделям Gold', () => showGuide('gold-models'))));
        }
      }
    },

    guides(panel) {
      panel.append(element('h3', undefined, 'Руководства'),
        message('Пошаговые инструкции: как настроить модели Gold Drafting и как работать с Babel Helper.'));
      guidesPanel ??= createGuidesPanel(doc, {
        loadShortcuts: () => sources.helperShortcuts(),
        showSkill,
        showExtensions: () => select('extensions', true),
        openHelperOptions: () => sources.helperSettings.openOptions()
      });
      guidesPanel.setGold(goldStatus, gold ? { openOptions: () => gold.settings.openOptions() } : null);
      panel.append(guidesPanel.element);
      void guidesPanel.load();
    },

    skills(panel) {
      panel.append(element('h3', undefined, 'Навыки'),
        message('Учитесь на настоящих задачах: Helper подскажет шаги и отметит, когда всё получилось.'),
        button('Руководство: как работать с Helper', () => showGuide('helper-basics')));
      skillsPanel ??= createSkillsPanel(doc, { store: sources.skills.store, settings: sources.helperSettings,
        isTaskTabOpen: sources.skills.isTaskTabOpen });
      const demos = feed.state === 'ready' ? feed.value.feed.demos : [];
      skillsPanel.setDemos(demos);
      panel.append(skillsPanel.element);
      void skillsPanel.load();
      // Instructions for the other extensions (and Helper features without a skill) stay listed below.
      const others = demos.filter(demo => !isSkillDemo(demo));
      if (!others.length) return;
      panel.append(element('h3', undefined, 'Другие инструкции'));
      const extensionNames = names();
      for (const id of EXTENSION_ORDER) {
        const group = others.filter(demo => demo.extension === id);
        if (!group.length) continue;
        panel.append(element('h4', 'label', extensionNames[id]));
        const list = element('div');
        list.className = 'cards';
        for (const demo of group) {
          const steps = element('ol');
          steps.className = 'steps';
          for (const step of demo.steps) steps.append(element('li', undefined, step));
          const item = card(element('h4', 'title', demo.title), steps);
          if (demo.youtubeId) {
            const youtubeId = demo.youtubeId;
            const watch = button('Смотреть видео', () => watch.replaceWith(video(youtubeId, demo.title)));
            item.append(watch);
          }
          list.append(item);
        }
        panel.append(list);
      }
    },

    blog(panel) {
      panel.append(element('h3', undefined, 'Блог'));
      feedOrState(panel, value => {
        const posts = newestFirst(value.posts);
        if (!posts.length) panel.append(message('Записей пока нет.'));
        for (const post of posts) {
          const body = element('details', 'details');
          body.append(element('summary', 'summary', 'Читать дальше'));
          const text = element('div');
          text.className = 'post';
          for (const paragraph of post.body) text.append(element('p', undefined, paragraph));
          body.append(text);
          panel.append(card(element('h4', 'title', post.title), element('p', 'meta', formatDate(post.date)),
            element('p', undefined, post.summary), body));
        }
      });
    },

    links(panel) {
      panel.append(element('h3', undefined, 'Вики и правила'), message('Руководства, правила и политики. Ссылки открываются в новой вкладке.'));
      feedOrState(panel, value => {
        for (const entry of value.links) {
          panel.append(card(link(entry.title, entry.url), message(entry.description)));
        }
      });
    }
  };

  function stopVideos(panel: HTMLElement): void {
    panel.querySelectorAll('iframe').forEach(frame => frame.removeAttribute('src'));
  }

  function render(id: SectionId): void {
    const panel = panels.get(id)!;
    const hadFocus = panel.contains(shadow.activeElement);
    stopVideos(panel);
    panel.replaceChildren();
    renderers[id](panel);
    rendered.add(id);
    if (hadFocus && !panel.contains(shadow.activeElement)) panel.focus();
  }

  /** Re-renders the given sections that are showing; others render when opened. */
  function invalidate(ids: SectionId[]): void {
    if (!open) return;
    for (const id of ids) {
      rendered.delete(id);
      if (id === active) render(id);
    }
  }

  function select(id: SectionId, focusTab = false): void {
    active = id;
    for (const [sectionId, tab] of tabs) {
      const selected = sectionId === id;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (!selected) {
        const panel = panels.get(sectionId)!;
        if (!panel.hidden) stopVideos(panel);
        // Embedded videos stop when their section is hidden; the section renders again when shown.
        if (panel.querySelector('iframe')) rendered.delete(sectionId);
        panel.hidden = true;
      }
    }
    panels.get(id)!.hidden = false;
    if (!rendered.has(id)) render(id);
    if (focusTab) tabs.get(id)!.focus();
  }

  /** Opens «Руководства» at a guide (from Health, Settings and Skills). */
  function showGuide(id: GuideId): void {
    select('guides', true);
    guidesPanel?.reveal(id);
  }

  /** Opens «Навыки» at a skill (from the guides' «Потренироваться»). */
  function showSkill(questId: string): void {
    select('skills', true);
    skillsPanel?.reveal(questId);
  }

  nav.addEventListener('keydown', event => {
    const visible = SECTIONS.map(section => section.id).filter(id => !tabs.get(id)!.hidden);
    const index = visible.indexOf(active);
    const next = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? visible[(index + 1) % visible.length]
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? visible[(index - 1 + visible.length) % visible.length]
        : event.key === 'Home' ? visible[0] : event.key === 'End' ? visible[visible.length - 1] : null;
    if (!next) return;
    event.preventDefault();
    select(next, true);
  });

  // Tab and Shift+Tab cycle inside the pop-up.
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE))
      .filter(node => !node.closest('[hidden]') && !node.matches(':disabled') && node.tabIndex >= 0);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const current = shadow.activeElement;
    if (event.shiftKey && (current === first || !dialog.contains(current))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (current === last || !dialog.contains(current))) {
      event.preventDefault();
      first.focus();
    }
  });
  // Keys typed here are the pop-up's; Babel's page shortcuts never see them.
  const isolate = (event: Event) => event.stopPropagation();
  for (const type of KEY_EVENTS) host.addEventListener(type, isolate);

  const { promise: closed, resolve: resolveClosed } = Promise.withResolvers<void>();
  dialog.addEventListener('close', () => {
    if (!open) return;
    open = false;
    refreshGeneration += 1;
    for (const panel of panels.values()) stopVideos(panel);
    host.remove();
    view?.removeEventListener('pagehide', close);
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    resolveClosed();
  });

  function close(): void {
    if (open && dialog.open) dialog.close();
  }

  function refreshHealth(): void {
    const generation = ++refreshGeneration;
    const current = () => open && generation === refreshGeneration;
    health = { state: 'loading' };
    if (gold) {
      goldStatus = 'loading';
      goldAnswers = null;
      void gold.ping().catch(() => false).then(answer => {
        if (!current()) return;
        goldAnswers = answer;
        invalidate(['extensions', 'health']);
      });
      void gold.status().catch((error: unknown): GoldStatusResult => ({ ok: false, error: errorMessage(error) })).then(result => {
        if (!current()) return;
        goldStatus = result;
        invalidate(['health', 'guides']);
      });
    }
    if (reviewHelper) {
      reviewHelperAnswer = undefined;
      void reviewHelper.ping().catch(() => null).then(answer => {
        if (!current()) return;
        reviewHelperAnswer = answer;
        invalidate(['extensions', 'health']);
      });
    }
    void sources.loadHealth().then(
      record => { if (current()) { health = { state: 'ready', value: record }; invalidate(['health']); } },
      (error: unknown) => { if (current()) { health = { state: 'error', error: errorMessage(error) }; invalidate(['health']); } }
    );
    invalidate(['health', 'guides']);
  }

  void sources.loadFeed().then(
    value => {
      if (!open) return;
      feed = { state: 'ready', value };
      tabs.get('links')!.hidden = value.feed.links.length === 0;
      invalidate(['home', 'extensions', 'health', 'skills', 'blog', 'links']);
    },
    (error: unknown) => {
      if (!open) return;
      feed = { state: 'error', error: errorMessage(error) };
      invalidate(['home', 'extensions', 'blog', 'links']);
    }
  );
  refreshHealth();

  (doc.body ?? doc.documentElement).append(host);
  select('home');
  dialog.showModal();
  tabs.get('home')!.focus();
  view?.addEventListener('pagehide', close, { once: true });

  return { close, closed };
}
