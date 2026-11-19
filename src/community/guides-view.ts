import { applyComponent } from '@nominy/babel-extension-frontend';
import { errorMessage } from '../core/error-message';
import type { ShortcutSettings } from '../core/shortcuts';
import { GOLD_MODEL_TEXT, type GoldStatusResult } from './channels';
import { findQuest, shortcutLabel } from './skills';

export const GUIDE_ID_ATTRIBUTE = 'data-guide-id';
export type GuideId = 'gold-models' | 'helper-basics';

export interface GuidesPanelOptions {
  /** The user's Helper shortcut bindings; guide keys show them, not the defaults. */
  loadShortcuts(): Promise<ShortcutSettings>;
  /** Opens a skill quest card in «Навыки». */
  showSkill(questId: string): void;
  /** Opens the «Расширения» section (Gold isn't installed). */
  showExtensions(): void;
  openHelperOptions(): Promise<{ ok: true } | { ok: false; error: string }>;
}

/** Gold as the hub knows it: not installed, still checking, or its `communityStatus` answer. */
export type GoldGuideState = null | 'loading' | GoldStatusResult;

export interface GoldGuideActions {
  openOptions(): Promise<{ ok: true } | { ok: false; error: string }>;
}

export interface GuidesPanel {
  element: HTMLElement;
  /** Gold's live state for the setup guide's «Сейчас» block; `actions` is null when Gold isn't installed. */
  setGold(state: GoldGuideState, actions: GoldGuideActions | null): void;
  /** Opens a guide and brings it into view. */
  reveal(id: GuideId): void;
  /** Reads the shortcut bindings again. */
  load(): Promise<void>;
}

/**
 * Text with `{shortcut.id}` (the user's binding) and `{=Alt + щелчок}` (a literal key) shown as keys.
 * A line may link a skill quest that practises it.
 */
interface GuideLine { text: string; quest?: string }
interface GuideSection {
  title: string;
  /** Numbered steps or a plain list. */
  ordered?: boolean;
  lines: readonly (string | GuideLine)[];
  /** Explained under its own heading, collapsed: troubleshooting entries. */
  entries?: readonly { title: string; lines: readonly string[] }[];
}

const OPEN_GOLD_OPTIONS = '«Открыть настройки Gold»';

/** Facts here mirror Gold's options page (options.html, options.ts) and its model release; button names are quoted as Gold shows them. */
function goldSections(size: string): GuideSection[] {
  return [
    {
      title: 'Шаг за шагом: черновики на этом компьютере',
      ordered: true,
      lines: [
        `Откройте настройки Gold кнопкой ${OPEN_GOLD_OPTIONS} выше. Или: значок пазла справа от адресной строки Chrome → ⋮ рядом с Gold Drafting → «Параметры». Настройки Gold на английском, поэтому названия кнопок ниже даны так же, как на странице.`,
        'В поле «Where to draft» выберите «This PC». Ниже появится блок «Models».',
        `Нажмите «Download models». Скачивается ${size}, один раз. Не закрывайте вкладку настроек, пока идёт загрузка: она идёт в этой вкладке. «Stop download» останавливает загрузку, а «Download models» продолжает её с того же места.`,
        'Когда появится «Download complete. Run a test before use.», нажмите «Test with sample». Gold распознает 15-секундный пример на вашей видеокарте. Проверка пройдена, если появилось «Test passed» и распознанный текст. Пока проверка не пройдена, Gold не делает черновики на этом компьютере. Можно проверить и на своей записи до 15 секунд: «Or choose a clip» → «Test clip».',
        '«Text model» оставьте «Model default» — тогда текст пишет модель, которую выбрали для этой версии моделей.',
        'Нажмите «Save» внизу страницы. Появится «Saved. Reload Babel tabs to apply.» — обновите открытые вкладки Babel.',
        'Проверьте: в разделе «Состояние» у Gold Drafting написано «Модели распознавания речи: готовы». В задаче наведите указатель на кнопку 🪄 («Gold Draft») рядом с кнопкой воспроизведения: там видно, готовы ли таймкоды («Timestamps ready»).'
      ]
    },
    {
      title: 'Этот компьютер или удалённый GPU',
      lines: [
        '«This PC» в поле «Where to draft» (этот компьютер): черновики и таймкоды создаются на вашей видеокарте, аудио для них не покидает компьютер. Нужна видеокарта с WebGPU и поддержкой shader-f16 и загруженные и проверенные модели. Исключение — «Polish drafts with AI»: тогда черновик отправляется в OpenRouter, а с «Include audio» — и аудио задачи.',
        '«Remote GPU» в поле «Where to draft» (удалённый GPU): модели скачивать не нужно, но для черновиков и таймкодов аудио задачи отправляется на сервер. Поле «Server address» оставьте как есть — это бесплатный общий сервер. «Access key» нужен только для частного сервера. Для другого сервера после «Save» Chrome спросит доступ к нему — разрешите.',
        'Шумоподавление настраивается отдельно — поле «Denoise (ZipEnhancer)» (в Центре сообщества: «Настройки» → Gold → «Где работает шумоподавление»). «This PC»: звук очищается на вашей видеокарте и никуда не отправляется; если видеокарта не справится, Gold сообщит об ошибке. «Remote GPU (uploads audio)»: исходное аудио задачи (Original) отправляется на сервер шумоподавления, даже если черновики создаются на этом компьютере. Шумоподавление запускает Helper — кнопкой на панели задачи или само, если в его настройках включено «Автоматическое шумоподавление» или проверка перед задачей ждёт шумоподавление.',
        'Общий сервер работает на видеокартах волонтёров — пользователей Gold, которые делятся своим GPU. Таймкоды слов там считает модель CTC, а текст черновика пишет только языковая модель (LLM, LFM3): черновиков от CTC нет. Если сейчас нет свободной видеокарты с LLM, таймкоды всё равно приходят, а для черновика Gold так и напишет — попробуйте позже или переключитесь на «This PC».',
        'Сервер должен работать с той же версией моделей, что и ваш Gold, — иначе Gold не отправит ему аудио. Что с сервером сейчас, видно в разделе «Состояние», строка «Удалённый GPU». Если там написано про другую версию моделей, до обновления сервера выберите «This PC».',
        'Поделиться своим GPU: «Lend my GPU to other users» в блоке «Models» (только для «This PC»). Видеокарта обрабатывает аудио других пользователей и тратит интернет. По умолчанию выключено. Задания на таймкоды и черновики приходят, только если загружены модели текущей версии и пройден «Test with sample»: проверка запускает и LLM.'
      ]
    },
    {
      title: 'Когда выходят новые модели',
      ordered: true,
      lines: [
        'Новые модели приходят с обновлением Gold: каждая версия Gold работает со своей версией моделей. Chrome обновляет расширения сам. Чтобы обновить сразу: откройте chrome://extensions, включите «Режим разработчика» и нажмите «Обновить».',
        'После обновления в разделе «Состояние» будет «Модели распознавания речи: устарели». Черновики на этом компьютере не работают, пока не загружены новые модели.',
        `Откройте настройки Gold → «Download models» → «Test with sample» → «Save». Скачивается ${size}. Совпадающие файлы не скачиваются заново, а старые модели удаляются, когда новые установлены.`
      ]
    },
    {
      title: 'Если что-то не работает',
      lines: [],
      entries: [
        {
          title: '«This GPU can’t run local models» или нет WebGPU / shader-f16',
          lines: [
            'Gold нужна видеокарта с WebGPU и функцией shader-f16.',
            'Откройте chrome://settings/system и включите «Использовать графическое ускорение», затем перезапустите Chrome.',
            'Откройте chrome://gpu: в строке «WebGPU» должно быть «Hardware accelerated».',
            'Обновите драйвер видеокарты. На ноутбуке: Параметры Windows → Система → Дисплей → Графика → Chrome → «Высокая производительность».',
            'Не помогло — выберите «Remote GPU».'
          ]
        },
        {
          title: '«This GPU doesn’t have enough memory» — мало видеопамяти',
          lines: [
            'Закройте игры, видео и другие программы и вкладки, которые нагружают видеокарту. Перезапустите Chrome и снова нажмите «Test with sample».',
            'Не помогло — выберите «Remote GPU».'
          ]
        },
        {
          title: '«Invalid e2e decode record»',
          lines: [
            'Это ошибка старой версии Gold. Обновите Gold Drafting: chrome://extensions → «Режим разработчика» → «Обновить», затем обновите вкладку задачи и снова нажмите 🪄.',
            'Модели загружать заново не нужно, если в разделе «Состояние» не написано «устарели».'
          ]
        },
        {
          title: '«Models aren’t ready. Download and test them in Gold Drafting settings.»',
          lines: ['Модели не загружены или не проверены. Выполните шаги 3, 4 и 6 из «Шаг за шагом» выше.']
        },
        {
          title: '«Download failed» — загрузка прервалась',
          lines: ['Проверьте интернет и снова нажмите «Download models»: уже скачанное сохранится.']
        },
        {
          title: '«The test didn’t fully run on your GPU» или «didn’t run the LLM text model»',
          lines: [`Скачайте модели заново: «Remove models» → «Download models» → «Test with sample». Скачивается ${size}.`]
        },
        {
          title: 'Нет таймкодов в задаче',
          lines: [
            'Наведите указатель на 🪄 в задаче и посмотрите статус таймкодов. Если там ошибка, нажмите «Regenerate timestamps».',
            'Загляните в раздел «Состояние»: там видно, готовы ли модели и работают ли серверы.'
          ]
        }
      ]
    }
  ];
}

/** Helper's everyday workflow; keys are the user's bindings, quests practise them on a real task. */
const HELPER_SECTIONS: readonly GuideSection[] = [
  {
    title: 'Главное правило',
    lines: [
      'Клавиши без Alt и Ctrl ({preview.commit}, {preview.loop}, {row.delete}, {playback.faster}…) работают, только когда курсор не в тексте: в тексте они просто печатают. Выйти из текста — {focus.toggle}.',
      'Ctrl+Z в тексте сначала отменяет набранные в этом сегменте буквы. Разрез, объединение, перенос текста и другие изменения задачи отменяет кнопка «Undo» (↶) на панели под волной.',
      'Клавиша не работает? Проверьте, что функция включена в разделе «Настройки».'
    ]
  },
  {
    title: 'Перед задачей',
    lines: [
      'Когда задача открывается, заставка Babel остаётся на экране, пока всё не будет готово: задача и звук, проверки Helper, таймкоды Gold и шумоподавление. Под анимацией видно, что загружается сейчас, и совет. «Continue now» — начать сразу.',
      'Если появилось окно «Something isn’t working», нажмите «Update Helper» (если есть) и обновите страницу. «Copy diagnostics» копирует версии и результаты проверок для сообщения об ошибке, без текста и звука задачи.',
      'Не ждать таймкоды или шумоподавление: «Настройки» → «Проверка перед задачей».'
    ]
  },
  {
    title: 'Слушать и печатать',
    lines: [
      { text: '{focus.toggle} — пауза, и курсор встаёт в текст туда, где остановился звук. Ещё раз — звук продолжается.', quest: 'esc-pause' },
      { text: '{playback.rewind} — назад на секунду; шаг меняется в «Настройки» → «Функции».', quest: 'rewind' },
      { text: '{playback.slower} — медленнее, {playback.faster} — быстрее.', quest: 'playback-speed' },
      { text: '{=Alt + щелчок} по слову — звук с этого слова (нужны таймкоды Gold).', quest: 'word-seek' },
      '{ghost.lane} — серый курсор переходит на дорожку следующего спикера.'
    ]
  },
  {
    title: 'Перемещение по задаче',
    lines: [
      { text: '{row.next} и {row.previous} — следующий и предыдущий сегмент.', quest: 'segment-nav' },
      { text: 'Мини-карта — узкая полоса со всей записью над волной: щелчок переносит в это место.', quest: 'minimap' },
      { text: '{speaker.1}, {speaker.2} … {speaker.9} — только спикер 1, 2 … 9, {speaker.reset} — снова все спикеры.', quest: 'speakers' }
    ]
  },
  {
    title: 'Сегменты и границы',
    lines: [
      { text: '{=Alt + перетаскивание} по волне — выделение. {preview.loop} — слушать его по кругу, {preview.cancel} — убрать.', quest: 'cut-preview' },
      { text: 'С выделением: {preview.commitLeft} — разрезать сегмент по выделению и разделить текст между частями, {preview.commit} — разрезать, а текст оставить в обеих частях.', quest: 'cut-commit' },
      { text: '{row.mergeNext} и {row.mergePrevious} — объединить с соседним сегментом того же спикера.', quest: 'merge' },
      { text: '{text.next} и {text.previous} — перенести текст от курсора в соседний сегмент.', quest: 'text-move' },
      { text: '{timeline.trimCurrent} — подвинуть края сегмента к речи, {timeline.trimAll} — во всех сегментах.', quest: 'trim' },
      { text: 'Лупа: тяните край сегмента — волна под ним увеличивается.', quest: 'magnifier' },
      '{timeline.insert} — новый сегмент у курсора. {timeline.autoSegment} — разбить видимую часть записи по паузам и разделить текст (использует таймкоды Gold).',
      '{row.delete} — удалить сегмент.'
    ]
  },
  {
    title: 'Текст и проверки',
    lines: [
      { text: '{lint.current} — исправить замечания Helper в сегменте, {lint.all} — во всех.', quest: 'lint-fix' },
      '{warnings.acceptAll} — принять все предупреждения.',
      { text: 'Выделите число и нажмите {number.convert} — получится «цифры {СКАЗ: слова}».', quest: 'skaz' },
      { text: 'Замена по правилам: значок Babel Helper на панели Chrome → «Add rule», затем «Run all». «Undo last run» отменяет последний запуск.', quest: 'find-replace' },
      '{timeline.transcribe} — распознать текущий сегмент заново (через Gold).'
    ]
  },
  {
    title: 'Все клавиши',
    lines: [
      { text: 'Кнопка «Hotkeys» в редакторе Babel показывает все сочетания, клавиши Helper — в конце списка.', quest: 'hotkeys-help' },
      'Изменить клавиши: полные настройки Helper → «Shortcuts».'
    ]
  }
];

const SHORTCUT_PLACEHOLDER = /\{(=[^}]+|[a-z]+\.[A-Za-z0-9]+)\}/g;

const GIB = 1024 ** 3;
/** Gold's options page counts binary gigabytes ("2.6 GB"); people expect decimal ones. Both are given. */
function sizeText(bytes: number | null): string {
  if (!bytes) return 'несколько гигабайт';
  const decimal = (bytes / 1e9).toLocaleString('ru-RU', { maximumFractionDigits: 1 });
  return `≈${decimal} ГБ (на странице настроек Gold — «${(bytes / GIB).toFixed(1)} GB»)`;
}

/**
 * The Community Center's «Руководства»: Gold model setup, which most people find confusing, and
 * Helper's everyday workflow with the user's own keys and links to the skill quests.
 */
export function createGuidesPanel(doc: Document, options: GuidesPanelOptions): GuidesPanel {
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

  let shortcuts: ShortcutSettings | undefined;
  let gold: GoldGuideState = null;
  let goldActions: GoldGuideActions | null = null;
  let generation = 0;

  const root = element('div', 'stack');
  root.setAttribute('data-guides', '');
  const goldGuide = guide('gold-models', 'Gold Drafting: настройка моделей',
    'Gold Drafting делает таймкоды слов — по ним Helper ставит серый курсор, переходит к слову по Alt+щелчку и делит текст — и черновик текста по кнопке 🪄 «Gold Draft» в задаче. Работают они на вашем компьютере или на удалённом GPU.');
  const goldNow = element('div', 'card');
  goldNow.setAttribute('data-gold-now', '');
  const goldBody = element('div', 'stack');
  goldGuide.body.append(goldNow, goldBody);
  const helperGuide = guide('helper-basics', 'Babel Helper: как работать',
    'Helper добавляет в редактор Babel горячие клавиши и инструменты. Ниже ваши текущие клавиши. «Потренироваться» открывает навык — короткое упражнение на настоящей задаче.');
  const helperBody = element('div', 'stack');
  helperGuide.body.append(helperBody);
  const helperActions = element('div', 'row');
  const helperStatus = element('p', 'status');
  helperStatus.setAttribute('role', 'status');
  helperActions.append(button('Открыть настройки Helper', () => {
    helperStatus.textContent = '';
    void options.openHelperOptions().then(result => { if (!result.ok) helperStatus.textContent = result.error; },
      (error: unknown) => { helperStatus.textContent = errorMessage(error); });
  }));
  helperGuide.body.append(helperActions, helperStatus);
  root.append(goldGuide.node, helperGuide.node);

  function guide(id: GuideId, title: string, intro: string): { node: HTMLDetailsElement; body: HTMLElement; heading: HTMLElement } {
    const node = element('details', 'details');
    node.className += ' card';
    node.setAttribute(GUIDE_ID_ATTRIBUTE, id);
    const summary = element('summary', 'summary');
    const heading = element('h4', 'title', title);
    summary.append(heading);
    const body = element('div', 'stack');
    body.append(element('p', undefined, intro));
    node.append(summary, body);
    return { node, body, heading: summary };
  }

  /** Renders `{shortcut.id}` and `{=literal}` placeholders as keys. */
  function richText(tag: 'p' | 'li', text: string): HTMLElement {
    const node = element(tag);
    let last = 0;
    for (const match of text.matchAll(SHORTCUT_PLACEHOLDER)) {
      const index = match.index ?? 0;
      if (index > last) node.append(doc.createTextNode(text.slice(last, index)));
      const key = match[1].startsWith('=') ? match[1].slice(1) : shortcutLabel(shortcuts, match[1]);
      node.append(element('kbd', undefined, key));
      last = index + match[0].length;
    }
    if (last < text.length) node.append(doc.createTextNode(text.slice(last)));
    return node;
  }

  function section(value: GuideSection, open: boolean): HTMLElement {
    const node = element('details', 'details');
    node.open = open;
    node.append(element('summary', 'summary', value.title));
    if (value.lines.length) {
      const list = element(value.ordered ? 'ol' : 'ul');
      list.className = 'steps';
      for (const line of value.lines) {
        const { text, quest } = typeof line === 'string' ? { text: line, quest: undefined } : line;
        const item = richText('li', text);
        const linked = quest ? findQuest(quest) : null;
        if (linked) {
          const practice = button(`Потренироваться: «${linked.title}»`, () => options.showSkill(linked.id), 'ghost');
          practice.setAttribute('data-quest', linked.id);
          item.append(doc.createTextNode(' '), practice);
        }
        list.append(item);
      }
      node.append(list);
    }
    for (const entry of value.entries ?? []) {
      const card = element('div', 'card');
      card.append(element('strong', undefined, entry.title));
      const list = element('ul');
      list.className = 'steps';
      for (const line of entry.lines) list.append(richText('li', line));
      card.append(list);
      node.append(card);
    }
    return node;
  }

  function renderGoldNow(): void {
    goldNow.replaceChildren(element('h4', 'label', 'Сейчас'));
    const status = element('p', 'status');
    status.setAttribute('role', 'status');
    if (gold === null) {
      goldNow.append(element('p', undefined, 'Gold Drafting не установлен.'),
        button('Установить: раздел «Расширения»', () => options.showExtensions(), 'primary'));
      return;
    }
    if (gold === 'loading') {
      goldNow.append(element('p', 'hint', 'Проверяю Gold…'));
      return;
    }
    if (!gold.ok) {
      goldNow.append(element('p', 'notice', gold.error));
    } else {
      const { provider, models } = gold.status.gold;
      const remote = provider === 'remote';
      const line = (label: string, value: string) => {
        const node = element('p');
        node.append(element('strong', undefined, `${label}: `), doc.createTextNode(value));
        return node;
      };
      goldNow.setAttribute('data-model-status', models.status);
      goldNow.append(line('Черновики создаются', remote ? 'на удалённом GPU' : 'на этом компьютере'),
        line('Модели', `${GOLD_MODEL_TEXT[models.status]}${models.status === 'ready' && !models.tested ? ', ещё не проверены' : ''}`),
        line('Нужная версия моделей', `${models.release}, ${sizeText(models.downloadBytes)}`));
      if (models.status === 'outdated' && models.installedRelease) goldNow.append(line('Установлена', models.installedRelease));
      const next = remote ? 'Модели не нужны. Работает ли удалённый GPU, видно в разделе «Состояние».'
        : models.status === 'ready' && models.tested ? 'Всё готово.'
          : models.status === 'ready' ? 'Следующий шаг: «Test with sample» (шаг 4).'
            : models.status === 'downloading' ? 'Дождитесь конца загрузки, затем «Test with sample» (шаг 4).'
              : 'Следующий шаг: «Download models» (шаг 3).';
      goldNow.append(element('p', models.status === 'ready' && models.tested || remote ? 'hint' : 'notice', next));
    }
    const actions = goldActions;
    if (actions) {
      goldNow.append(button('Открыть настройки Gold', () => {
        status.textContent = '';
        void actions.openOptions().then(result => { if (!result.ok) status.textContent = result.error; },
          (error: unknown) => { status.textContent = errorMessage(error); });
      }, 'primary'), status);
    }
  }

  /** Titles of the open sections, so a re-render keeps what the user opened. */
  function openTitles(container: HTMLElement): Set<string> {
    return new Set(Array.from(container.querySelectorAll('details')).filter(node => node.open)
      .map(node => node.querySelector('summary')?.textContent ?? ''));
  }

  function render(): void {
    const remote = gold !== null && gold !== 'loading' && gold.ok && gold.status.gold.provider === 'remote';
    const bytes = gold !== null && gold !== 'loading' && gold.ok ? gold.status.gold.models.downloadBytes : null;
    const openGold = openTitles(goldBody);
    goldBody.replaceChildren(...goldSections(sizeText(bytes)).map((value, index) =>
      section(value, openGold.size ? openGold.has(value.title) : index === (remote ? 1 : 0))));
    renderGoldNow();
    const openHelper = openTitles(helperBody);
    helperBody.replaceChildren(...HELPER_SECTIONS.map((value, index) =>
      section(value, openHelper.size ? openHelper.has(value.title) : index === 0)));
  }

  render();

  return {
    element: root,
    setGold(state, actions) {
      gold = state;
      goldActions = actions;
      render();
    },
    reveal(id) {
      const target = id === 'gold-models' ? goldGuide : helperGuide;
      target.node.open = true;
      target.node.scrollIntoView?.({ block: 'start' });
      target.heading.focus();
    },
    async load() {
      const current = ++generation;
      // Defaults stay shown when the bindings can't be read.
      const loaded = await options.loadShortcuts().catch(() => undefined);
      if (current !== generation) return;
      shortcuts = loaded;
      render();
    }
  };
}
