import type { LookupSource, LookupState } from '../core/lookup';

export const LOOKUP_PANEL_ATTRIBUTE = 'data-babel-helper-lookup-panel';

export type LookupPanelModel = {
  /** Babel's transcript card, whose row the panel joins on the left; null on a page without one. */
  card: HTMLElement | null;
  open: boolean;
  /** The lookup shown, or null before the first selection. */
  state: LookupState | null;
};

export interface LookupPanelActions {
  toggle(open: boolean): void;
  /** Look up what the person typed. */
  lookup(text: string): void;
  copy(text: string): void;
}

export interface LookupPanelView {
  render(model: LookupPanelModel): void;
  dispose(): void;
}

const SOURCE_NAMES: Record<LookupSource, string> = { speller: 'Яндекс.Спеллер', wikipedia: 'Википедия', rules: 'правила проекта', model: 'ответ модели' };
const FAILURES: Record<Exclude<LookupState['failure'], ''>, string> = {
  limit: 'Лимит справок на сегодня исчерпан.',
  unconfigured: 'Справка сейчас выключена на сервере.',
  invalid: 'Сервер не принял запрос: выделите одно слово или короткое имя.',
  network: 'Нет связи с reviewgen.ovh.'
};
// The look of Babel's own side panel on the right of the card ("Before you submit"): the same
// widths, border, tint and type sizes, mirrored to the left edge.
const STYLES = `
  :host { display: flex; flex: none; align-self: stretch; min-height: 0; color: #171717; font-size: 14px; line-height: 1.45; }
  [hidden] { display: none !important; }
  button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
  .strip { width: 36px; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 12px 0;
    border-right: 1px solid #e5e5e5; background: rgba(250, 250, 250, 0.6); color: #737373; font-size: 12px; }
  .strip:hover { background: #f5f5f5; }
  .strip span { writing-mode: vertical-rl; }
  .panel { width: 256px; display: flex; flex-direction: column; min-height: 0; border-right: 1px solid #e5e5e5; background: rgba(250, 250, 250, 0.6); }
  .bar { display: flex; justify-content: flex-start; padding: 8px 8px 0; }
  .icon { width: 24px; height: 24px; border-radius: 4px; color: #737373; display: grid; place-items: center; }
  .icon:hover { background: #f5f5f5; }
  .scroll { flex: 1; min-height: 0; overflow-y: auto; }
  .block { display: flex; flex-direction: column; gap: 8px; padding: 16px; }
  .block + .block { border-top: 1px solid #e5e5e5; }
  h2 { margin: 0; font-size: 14px; font-weight: 600; }
  h3 { margin: 0; font-size: 12px; font-weight: 600; color: #525252; }
  p { margin: 0; overflow-wrap: anywhere; }
  input { width: 100%; box-sizing: border-box; font: inherit; padding: 6px 8px; border: 1px solid #d4d4d4; border-radius: 6px; background: #fff; color: inherit; }
  input:focus { outline: 2px solid #a3a3a3; outline-offset: -1px; }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .chip { padding: 2px 8px; border: 1px solid #d4d4d4; border-radius: 6px; background: #fff; }
  .chip:hover { background: #f5f5f5; }
  .small { font-size: 12px; color: #737373; }
  a { color: #404040; }
`;
const svg = (path: string) =>
  `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const SEARCH_ICON = svg('<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>');
const COLLAPSE_ICON = svg('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/>');

/**
 * The lookup panel, inline in Babel's transcript card as its left column: a narrow strip while
 * collapsed, the answers of one lookup while open. It mirrors Babel's own panel on the right.
 */
export function createLookupPanelView(doc: Document, actions: LookupPanelActions): LookupPanelView {
  const host = doc.createElement('div');
  host.setAttribute(LOOKUP_PANEL_ATTRIBUTE, '');
  const shadow = host.attachShadow({ mode: 'open' });
  const style = doc.createElement('style');
  style.textContent = STYLES;

  const strip = doc.createElement('button');
  strip.type = 'button';
  strip.className = 'strip';
  strip.setAttribute('aria-label', 'Открыть справку по слову');
  strip.innerHTML = SEARCH_ICON;
  strip.append(element('span', 'Справка'));
  strip.addEventListener('click', () => actions.toggle(true));

  const panel = doc.createElement('div');
  panel.className = 'panel';
  const bar = element('div', undefined, 'bar');
  const collapse = element('button', undefined, 'icon');
  collapse.type = 'button';
  collapse.setAttribute('aria-label', 'Свернуть справку');
  collapse.innerHTML = COLLAPSE_ICON;
  collapse.addEventListener('click', () => actions.toggle(false));
  bar.append(collapse);
  const scroll = element('div', undefined, 'scroll');
  const head = element('aside', undefined, 'block');
  const query = doc.createElement('input');
  query.type = 'text';
  query.maxLength = 80;
  query.placeholder = 'Выделите слово в тексте';
  query.setAttribute('aria-label', 'Слово для справки');
  query.addEventListener('keydown', event => {
    if (event.key === 'Enter') actions.lookup(query.value);
  });
  head.append(element('h2', 'Справка'), query);
  const body = element('div');
  const note = element('section', undefined, 'block');
  note.append(element('p', 'Выделенное отправляется на reviewgen.ovh и оттуда в Яндекс.Спеллер, Википедию и модели.', 'small'));
  scroll.append(head, body, note);
  panel.append(bar, scroll);
  shadow.append(style, strip, panel);
  // What is typed here is not a Babel hotkey.
  for (const type of ['keydown', 'keyup', 'keypress']) host.addEventListener(type, event => event.stopPropagation());
  // A click on the panel keeps the editor's selection and caret; the text field is the exception.
  host.addEventListener('mousedown', event => {
    if (!(event.composedPath()[0] instanceof HTMLInputElement)) event.preventDefault();
  });
  let shown = '';

  function element<K extends keyof HTMLElementTagNameMap>(tagName: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
    const node = doc.createElement(tagName);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function link(text: string, url: string): HTMLElement {
    if (!/^https:\/\//.test(url)) return element('span', text);
    const node = element('a', text);
    node.href = url;
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    return node;
  }
  function block(name: string, ...content: HTMLElement[]): HTMLElement {
    const node = element('section', undefined, 'block');
    node.append(element('h3', name), ...content);
    return node;
  }
  /** A word to write: a click copies it. */
  function chips(words: string[]): HTMLElement {
    const row = element('div', undefined, 'chips');
    for (const word of words) {
      const chip = element('button', word, 'chip');
      chip.type = 'button';
      chip.title = 'Скопировать';
      chip.addEventListener('click', () => actions.copy(word));
      row.append(chip);
    }
    return row;
  }
  const waiting = () => element('p', '…', 'small');

  function renderState(state: LookupState): HTMLElement[] {
    if (state.failure) {
      const failure = element('section', undefined, 'block');
      failure.append(element('p', FAILURES[state.failure]));
      return [failure];
    }
    const parts: HTMLElement[] = [];
    const failed = (source: LookupSource) => state.failed.includes(source);
    if (state.answer) parts.push(block('Коротко', element('p', state.answer)));
    else if (!state.done && !failed('model')) parts.push(block('Коротко', waiting()));

    if (state.spelling?.length) parts.push(block('Написание', chips(state.spelling)));
    else if (state.spelling) parts.push(block('Написание', element('p', 'Спеллер ошибок не нашёл.', 'small')));
    else if (!state.done && !failed('speller')) parts.push(block('Написание', waiting()));

    if (state.names && (state.names.suggestion || state.names.titles.length)) {
      const names = block('Имена и названия');
      if (state.names.suggestion) names.append(chips([state.names.suggestion]));
      for (const entry of state.names.titles) {
        const line = element('p');
        line.append(link(entry.title, entry.url));
        names.append(line);
      }
      parts.push(names);
    }

    if (state.rules?.length) {
      const rules = block('Правила проекта');
      for (const rule of state.rules) {
        const name = element('p');
        name.append(link(rule.title, rule.url));
        rules.append(name, element('p', rule.excerpt, 'small'));
      }
      parts.push(rules);
    } else if (state.rules) {
      parts.push(block('Правила проекта', element('p', 'В правилах про это слово ничего нет.', 'small')));
    }

    const more = element('section', undefined, 'block');
    const unavailable = state.failed.map(source => SOURCE_NAMES[source]);
    if (unavailable.length) more.append(element('p', `Не ответили: ${unavailable.join(', ')}.`, 'small'));
    const gramota = element('p', undefined, 'small');
    gramota.append(link('Грамота.ру ↗', `https://gramota.ru/poisk?query=${encodeURIComponent(state.spelling?.[0] ?? state.text)}&mode=all`));
    more.append(gramota);
    parts.push(more);
    return parts;
  }

  return {
    render(model) {
      if (!model.card) {
        host.remove();
        return;
      }
      // The left column of the card's row; React keeps its own children after it.
      if (host.parentElement !== model.card || model.card.firstElementChild !== host) model.card.prepend(host);
      strip.hidden = model.open;
      panel.hidden = !model.open;
      if (!model.open) return;
      const text = model.state?.text ?? '';
      // The field follows the selection, except while it is being typed in.
      if (text !== shown && shadow.activeElement !== query) query.value = text;
      shown = text;
      body.replaceChildren(...(model.state ? renderState(model.state) : []));
    },
    dispose() {
      host.remove();
    }
  };
}
