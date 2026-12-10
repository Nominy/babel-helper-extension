import { errorMessage } from '../core/error-message';
import { CLASSIC_LAYOUTS_AVAILABLE, confirmEditorModeRegistration } from '../core/editor-mode';
import {
  AVAILABLE_FEATURE_KEYS, FEATURE_KEYS, loadExtensionSettings, normalizeExtensionSettings, saveExtensionSettings,
  type ExtensionSettings, type LoadSettingsResult
} from '../core/settings';
import type { ShortcutSettings } from '../core/shortcuts';
import { MAX_PLAYBACK_REWIND_MS, MIN_PLAYBACK_REWIND_MS } from '../core/rewind-amount';
import type { SettingsChannel, SettingsField, SettingsResult, SettingsSchema, SettingsValue } from './settings-schema';

/** Helper's settings in the hub; opening Helper's options page goes through its background. */
export type HelperSettingsPort = Pick<SettingsChannel, 'load' | 'update'> & {
  /** The user's shortcut bindings, for the guides. */
  shortcuts(): Promise<ShortcutSettings>;
};

const EDITOR_MODE_OPTIONS = [
  { value: 'native', label: 'Babel (по умолчанию)' },
  { value: 'classic', label: 'Классическая таблица' },
  { value: 'tiling', label: 'Плитки (расстановка дикторов)' }
];

/** The hub speaks Russian; Options and the startup check keep the registry's English text. */
export const FEATURE_TEXT_RU: Record<(typeof FEATURE_KEYS)[number], { label: string; help: string }> = {
  audioEnhancement: { label: 'Шумоподавление', help: 'Очищает звук задачи с помощью ZipEnhancer через Gold Drafting. При удалённой обработке исходное аудио (Original) загружается на сервер.' },
  baselineReset: { label: 'Сброс к L1/L0', help: 'Возвращает все сегменты к версии L1 или L0. Сначала спрашивает; отмена (Undo) работает.' },
  hotkeysHelp: { label: 'Справка по горячим клавишам', help: 'Добавляет сочетания Helper в список горячих клавиш Babel.' },
  rowActions: { label: 'Клавиши для сегментов', help: 'Удаление, переход между сегментами, объединение и принятие предупреждений.' },
  nativeMergeAcrossGaps: { label: 'Объединение через паузы', help: 'Объединяет соседние сегменты даже через паузы длиннее 2 секунд.' },
  nativeFindReplace: { label: 'Замена текста', help: 'Запускает ваши сохранённые правила «найти и заменить» кнопкой на панели.' },
  hideInlineIssues: { label: 'Скрыть панель замечаний', help: 'Скрывает панель замечаний под активным сегментом. Подсветка остаётся.' },
  hidePlayControls: { label: 'Скрыть кнопки воспроизведения', help: 'Убирает с панели кнопки «назад», «пуск» и «вперёд» — на небольшом экране панель помещается в одну строку. Горячие клавиши работают.' },
  playbackSpeedHotkeys: { label: 'Клавиши скорости', help: 'Ускоряйте и замедляйте воспроизведение с клавиатуры.' },
  speakerWorkflowHotkeys: { label: 'Клавиши спикеров', help: 'Переключайте спикеров с клавиатуры.' },
  selectedNumberToSkaz: { label: 'Число в СКАЗ', help: 'Выделите число и введите цифру или нажмите сочетание — получится `цифры {СКАЗ: слова}`.' },
  textMove: { label: 'Перенос текста', help: 'Переносит текст между соседними сегментами.' },
  quickRegionAutocomplete: { label: 'Подсказки тегов везде', help: 'Подсказки тегов Babel и в быстром редакторе, и в строках.' },
  nativeTagDropdownKeyboard: { label: 'Клавиатура в меню тегов', help: 'Стрелки вверх/вниз и Enter в меню тегов без потери выделения.' },
  disableNativeArrowSeek: { label: 'Без перемотки стрелками', help: 'Стрелки влево и вправо только двигают курсор.' },
  disableNativeSegmentClickSeek: { label: 'Без запуска по клику', help: 'Клик по сегменту не запускает воспроизведение заново.' },
  disableNativeTimelineDoubleClick: { label: 'Без двойного клика по шкале', help: 'Двойной клик по шкале времени не переносит к началу сегмента.' },
  focusToggle: { label: 'Переключение фокуса', help: 'Одна клавиша ставит на паузу и выходит из редактора, потом возвращает обратно.' },
  timelineSelection: { label: 'Выделение на шкале', help: 'Alt + перетаскивание показывает будущий разрез, плюс клавиши для шкалы времени.' },
  audioTrimOutwardPass: { label: 'Обрезка наружу', help: 'Если сегмент нельзя сузить, обрезка может его расширить.' },
  timelineZoomDefaults: { label: 'Запоминать масштаб', help: 'Использует ваш последний масштаб шкалы в каждой задаче.' },
  waveformScaleUnlock: { label: 'Крупнее волна', help: 'Разрешает масштаб волны больше 20×.' },
  magnifier: { label: 'Лупа', help: 'Увеличивает волну, пока вы тянете края сегмента.' },
  minimap: { label: 'Мини-карта', help: 'Маленькая карта всей шкалы времени.' },
  customLinter: { label: 'Дополнительные проверки', help: 'Дополнительные предупреждения рядом с проверками Babel.' },
  proportionalCursorRestore: { label: 'Умный возврат курсора', help: 'После переключения фокуса ставит курсор рядом с местом воспроизведения.' },
  playedRowHighlight: { label: 'Метка последнего сегмента спикера', help: 'У каждого спикера подсвечен сегмент, который звучал последним (в Tiling — более насыщенным цветом спикера), пока он не активен: так видно, где было воспроизведение.' },
  wavesurferTooltipEllipsis: { label: 'Короткие подписи на шкале', help: 'Длинные подписи на шкале обрезаются многоточием.' },
  extendedDiffView: { label: 'Подробный разбор', help: 'Больше деталей в разборе: текст, пунктуация, теги, сегменты и время.' },
  appealHelper: { label: 'Разбор проверки', help: 'В разборе отметьте правки, с которыми не согласны: Helper подберёт пункт гайда и формулировку и откроет заполненную форму «Разбор проверки L2». Отмеченные правки отправляются на reviewgen.ovh; форму отправляете вы.' },
  faultReport: { label: 'Брак в задании', help: 'В классической таблице и плитках в меню строки есть пункт «Брак в задании»: отметьте причину и работайте дальше. Когда уйдёте с задания, Helper предложит заполненную форму о браке; отправляете её вы.' },
  wordLookup: { label: 'Справка по слову', help: 'Выделите слово или имя в сегменте и нажмите сочетание клавиш: слева в задании откроется «Справка» с тем, как это записать по правилам проекта. Enter заменяет выделенное и закрывает панель, Tab выбирает другой вариант. Выделенное и его предложение отправляются на reviewgen.ovh и оттуда в Яндекс.Спеллер, Википедию и языковую модель; пока вы не спросили, ничего не отправляется.' },
  aiCommas: { label: 'Запятые (ИИ)', help: 'Поставьте курсор в сегмент и нажмите сочетание клавиш: текст сегмента уходит через Gold Drafting в OpenRouter с вашим ключом и возвращается с исправленными запятыми, остальное не меняется. Нужен Gold Drafting с ключом OpenRouter.' },
  feedbackDraftRestore: { label: 'Сохранять черновик оценки', help: 'Ваши оценки и комментарии L2 сохраняются после перезагрузки страницы.' },
  communityCenter: { label: 'Карточка «Центр сообщества»', help: 'Показывать карточку «Центр сообщества Babel Helper» на странице Projects.' },
  readyChime: { label: 'Звук готовности задачи', help: 'Короткий тихий сигнал, когда задача загрузилась за экраном загрузки Helper.' },
  sendDiagnostics: { label: 'Отправлять анонимные отчёты об ошибках', help: 'Если проверка перед задачей не прошла, отправляет название проверки и код ошибки с версиями Helper, Gold и Chrome — не чаще раза в сутки. Если ошибка случилась в самом Helper, отправляет её тип и место в коде Helper, без текста ошибки. Без ID задач, ссылок, текста и аудио.' }
};

/** Helper's user-facing settings in the shared schema shape; keys are paths into `settings`. */
export function buildHelperSettingsSchema(settings: ExtensionSettings, version: string): SettingsSchema {
  const startupOff = !settings.startupCheck.enabled;
  return {
    extension: 'helper',
    version,
    groups: [
      {
        id: 'layout',
        title: 'Внешний вид',
        fields: CLASSIC_LAYOUTS_AVAILABLE ? [{
          key: 'editorMode', type: 'select', label: 'Вид редактора', value: settings.editorMode, options: EDITOR_MODE_OPTIONS,
          help: 'Применится после обновления страницы задачи. Сначала сохраните работу.'
        }] : [{
          key: 'editorMode', type: 'status', label: 'Вид редактора', value: 'Babel (по умолчанию)',
          help: 'Классическая таблица и плитки недоступны в этой сборке.'
        }]
      },
      {
        id: 'startup-check',
        title: 'Проверка перед задачей',
        fields: [
          { key: 'startupCheck.enabled', type: 'boolean', label: 'Проверять перед каждой задачей', value: settings.startupCheck.enabled,
            help: 'Каждая новая задача ждёт, пока всё будет готово. Продолжить можно в любой момент.' },
          { key: 'startupCheck.waitForTimestamps', type: 'boolean', label: 'Ждать таймкоды',
            value: settings.startupCheck.waitForTimestamps, ...(startupOff ? { disabled: true } : {}) },
          { key: 'startupCheck.waitForDenoising', type: 'boolean', label: 'Ждать шумоподавление',
            value: settings.startupCheck.waitForDenoising, ...(startupOff ? { disabled: true } : {}) }
        ]
      },
      {
        id: 'features',
        title: 'Функции',
        fields: AVAILABLE_FEATURE_KEYS.flatMap((key): SettingsField[] => {
          const toggle: SettingsField = {
            key: `features.${key}`, type: 'boolean', label: FEATURE_TEXT_RU[key].label, help: FEATURE_TEXT_RU[key].help,
            value: settings.features[key]
          };
          return key !== 'rowActions' ? [toggle] : [toggle, {
            key: 'playbackRewindMs', type: 'number', label: 'Шаг перемотки назад', value: settings.playbackRewindMs,
            min: MIN_PLAYBACK_REWIND_MS, max: MAX_PLAYBACK_REWIND_MS, step: 1, unit: 'мс',
            help: `Насколько отматывает сочетание «Перемотка назад». 1000 мс = 1 секунда; от ${MIN_PLAYBACK_REWIND_MS} до ${MAX_PLAYBACK_REWIND_MS} мс.`
          }];
        })
      },
      {
        id: 'more',
        title: 'Другое',
        fields: [
          { key: 'highlightedWordsEnabled', type: 'boolean', label: 'Предупреждать о выделенных словах', value: settings.highlightedWordsEnabled },
          { key: 'zipEnhancer.autoGenerate', type: 'boolean', label: 'Автоматическое шумоподавление', value: settings.zipEnhancer.autoGenerate,
            help: 'Шумоподавление каждой новой задачи через Gold Drafting. При удалённой обработке исходное аудио (Original) загружается на сервер.' }
        ]
      }
    ]
  };
}

function findField(schema: SettingsSchema, key: string): SettingsField | null {
  for (const group of schema.groups) {
    const field = group.fields.find(item => item.key === key);
    if (field) return field;
  }
  return null;
}

function readPath(source: unknown, path: string[]): unknown {
  let value = source;
  for (const part of path) value = value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined;
  return value;
}

/**
 * Applies one schema field to `settings` through Helper's normalizer. Only keys the schema
 * shows, with their field type, are accepted; a value the normalizer would change is refused.
 */
export function applyHelperSettingsUpdate(
  settings: ExtensionSettings,
  key: string,
  value: SettingsValue
): { ok: true; settings: ExtensionSettings } | { ok: false; error: string } {
  const field = findField(buildHelperSettingsSchema(settings, ''), key);
  if (!field || field.type === 'status') return { ok: false, error: 'В Helper нет такой настройки.' };
  if (field.disabled) return { ok: false, error: 'Сначала включите «Проверять перед каждой задачей».' };
  const valid = field.type === 'boolean' ? typeof value === 'boolean'
    : field.type === 'select' ? field.options.some(option => option.value === value)
    : field.type === 'number' ? typeof value === 'number' : false;
  if (!valid) return { ok: false, error: 'Это значение недопустимо для этой настройки.' };
  const path = key.split('.');
  const next = structuredClone(settings) as unknown as Record<string, unknown>;
  let target = next;
  for (const part of path.slice(0, -1)) target = target[part] as Record<string, unknown>;
  target[path[path.length - 1]] = value;
  const normalized = normalizeExtensionSettings(next);
  if (readPath(normalized, path) !== value) return { ok: false, error: 'Это значение недопустимо для этой настройки.' };
  return { ok: true, settings: normalized };
}

type HelperSettingsStore = {
  load(): Promise<LoadSettingsResult>;
  save(settings: ExtensionSettings): Promise<ExtensionSettings>;
  confirmEditorMode(mode: ExtensionSettings['editorMode']): Promise<void>;
};

const DEFAULT_STORE: HelperSettingsStore = {
  load: loadExtensionSettings,
  save: saveExtensionSettings,
  confirmEditorMode: confirmEditorModeRegistration
};

/**
 * Helper's side of the hub's Settings section. Each change rereads the stored record, so a
 * change made elsewhere (options page, another tab) is never overwritten by a stale copy.
 */
export function createHelperSettingsPort(version: string, store: HelperSettingsStore = DEFAULT_STORE): HelperSettingsPort {
  let queue: Promise<unknown> = Promise.resolve();
  async function read(): Promise<ExtensionSettings> {
    const stored = await store.load();
    if (!stored.loaded) throw new Error(stored.error ?? 'Не удалось загрузить настройки Helper.');
    return stored.settings;
  }
  return {
    shortcuts: async () => (await read()).shortcuts,
    async load(): Promise<SettingsResult> {
      try {
        return { ok: true, schema: buildHelperSettingsSchema(await read(), version) };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    },
    update(key: string, value: SettingsValue): Promise<SettingsResult> {
      const run = async (): Promise<SettingsResult> => {
        try {
          const applied = applyHelperSettingsUpdate(await read(), key, value);
          if (!applied.ok) return applied;
          const saved = await store.save(applied.settings);
          if (key === 'editorMode') await store.confirmEditorMode(saved.editorMode);
          return { ok: true, schema: buildHelperSettingsSchema(saved, version) };
        } catch (error) {
          return { ok: false, error: errorMessage(error) };
        }
      };
      const result = queue.then(run, run);
      queue = result;
      return result;
    }
  };
}
