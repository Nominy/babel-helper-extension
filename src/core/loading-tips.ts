import type { LoadingTip, LoadingTipCategory } from './loading-screen';
import { formatShortcut, type ShortcutSettings } from './shortcuts';

/**
 * Lines shown under Babel's loading animation, one at a time. `{action.id}` becomes the user's
 * own key binding (src/core/shortcuts.ts); a line whose action is disabled is left out.
 * History and facts come from this repository's log and README; keep them true when editing.
 */
const TIPS: Record<LoadingTipCategory, readonly string[]> = {
  tip: [
    '{focus.toggle} — пауза, и курсор встаёт в текст там, где остановился звук. Ещё раз — звук продолжается.',
    '{playback.rewind} — назад на секунду. Шаг меняется в «Настройки» → «Функции».',
    '{playback.slower} — медленнее, {playback.faster} — быстрее.',
    'Alt + щелчок по слову — звук с этого слова. Нужны таймкоды Gold.',
    '{row.next} и {row.previous} — следующий и предыдущий сегмент.',
    '{speaker.1}, {speaker.2}… — слушать и видеть только одного спикера. {speaker.reset} — снова все.',
    'Alt + перетаскивание по волне — выделение. {preview.loop} — слушать его по кругу.',
    'С выделением на волне: {preview.commitLeft} — разрезать сегмент и разделить текст между частями.',
    '{row.mergeNext} и {row.mergePrevious} — объединить с соседним сегментом того же спикера.',
    '{text.next} и {text.previous} — перенести текст от курсора в соседний сегмент.',
    '{timeline.trimCurrent} — подвинуть края сегмента к речи. {timeline.trimAll} — во всех сегментах сразу.',
    'Выделите число и нажмите {number.convert} — получится «цифры {СКАЗ: слова}».',
    '{lint.current} — исправить замечания Helper в сегменте, {lint.all} — во всех.',
    '{warnings.acceptAll} — принять все предупреждения сразу.',
    'Клавиши без Alt и Ctrl работают, только когда курсор не в тексте. Выйти из текста — {focus.toggle}.',
    'Ctrl + Z в тексте отменяет буквы. Разрез и объединение отменяет кнопка Undo (↶) под волной.',
    'Мини-карта над волной показывает всю запись. Щелчок переносит в это место.',
    'Лупа: потяните край сегмента — волна под ним увеличится.',
    'Раскладка Tiling даёт каждому спикеру свою панель. {tiling.rotate} меняет панели местами.',
    'Кнопка «Hotkeys» в редакторе показывает все сочетания. Клавиши Helper — в конце списка.',
    'Не хотите ждать таймкоды или шумоподавление? «Настройки» → «Проверка перед задачей».',
    'Все клавиши Helper можно поменять: полные настройки → «Shortcuts».'
  ],
  history: [
    'Первый коммит Helper — 27 февраля 2026 года. Лупа появилась в тот же день.',
    'Свой линтер появился в Helper 5 марта 2026 года, через шесть дней после первого коммита.',
    'Мини-карта над волной появилась 6 апреля 2026 года.',
    'Шумоподавление появилось в Helper в октябре 2026 года.',
    'В октябре 2026 года Babel заменил редактор. Helper переехал на новый в версии 1.0.287.',
    'Классическая таблица вернулась 16 октября 2026 года, в версии 1.0.293.',
    'Раскладка Tiling выросла из Split: Split появился в 1.0.302, панели для трёх и более спикеров — в 1.0.323.',
    'Проверка перед задачей появилась 30 октября 2026 года, в версии 1.0.313.',
    'Руководства и навыки появились в Центре сообщества 2 ноября 2026 года, в версии 1.0.317.',
    'В версии 1.0.310 Escape перестал ставить паузу между сегментами. В 1.0.319 это исправили, и теперь за этим следит отдельный тест.',
    'Шаг перемотки назад стал настраиваемым в версии 1.0.324.'
  ],
  fact: [
    'С 16 по 18 октября 2026 года вышло двенадцать версий Helper: с 1.0.291 по 1.0.302.',
    'Перед каждой задачей Helper проверяет около пятидесяти мест, где он подключается к Babel.',
    'У Helper больше 1400 автотестов.',
    'Классическая таблица — это интерфейс Babel от 5 сентября, сохранённый внутри Helper.',
    'Однажды Babel стал присылать текст «11» числом. Проверка перед задачей заметила это первой.',
    'В сравнении версий Babel называет спикеров speaker-1, speaker-2… а дорожки — длинными кодами.',
    'Helper ничего не сохраняет сам: правки идут через редактор Babel, поэтому Undo их отменяет.',
    'Эта заставка — заставка Babel. Helper только придерживает её, пока всё не будет готово.'
  ],
  humour: [
    'Babel грузит задачу. Helper грузит Babel. Все при деле.',
    'Самое время размять пальцы.',
    'Если спикер молчит, это не ошибка. Это пауза.',
    'Где-то сейчас один спикер перебивает другого. Скоро узнаете, кто.',
    'Helper не слушает запись за вас. Пока что.',
    'Лучший тег — тот, который не пришлось исправлять.',
    'Undo под волной помнит всё. Даже то, что хотелось забыть.',
    'Таймкоды готовятся. Спикеры уже всё сказали.'
  ]
};

const PLACEHOLDER = /\{([a-z]+\.[A-Za-z0-9]+)\}/g;

/** The bundled lines in file order, before the user's bindings are applied. */
export const LOADING_TIPS: readonly LoadingTip[] = (Object.keys(TIPS) as LoadingTipCategory[])
  .flatMap(category => TIPS[category].map(text => ({ category, text })));

/** A shuffled order of the bundled lines, drawn once per page so later publications keep it. */
export function shuffleLoadingTips(random: () => number = Math.random): number[] {
  const order = LOADING_TIPS.map((_, index) => index);
  for (let index = order.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [order[index], order[other]] = [order[other], order[index]];
  }
  return order;
}

/** The lines in `order` with the user's key bindings; lines naming a disabled action are dropped. */
export function resolveLoadingTips(order: readonly number[], shortcuts: ShortcutSettings | undefined): LoadingTip[] {
  const tips: LoadingTip[] = [];
  for (const index of order) {
    const tip = LOADING_TIPS[index];
    let disabled = false;
    const text = tip.text.replace(PLACEHOLDER, (_, id: string) => {
      const keys = formatShortcut(shortcuts, id);
      if (keys === 'Disabled') disabled = true;
      return keys;
    });
    if (!disabled) tips.push({ category: tip.category, text });
  }
  return tips;
}
