import { applyComponent, themeRoot } from '@nominy/babel-extension-frontend';
import type { LookupSource, LookupState } from '../core/lookup';

export const LOOKUP_PANEL_ATTRIBUTE = 'data-babel-helper-lookup-panel';

export type LookupPanelModel = {
  /** The page has a transcript to select in. */
  available: boolean;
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
const STYLES = `
  :host { all: initial; }
  .tab { position: fixed; left: 0; top: 42vh; z-index: 2147483642; writing-mode: vertical-rl; padding: 10px 4px;
    border-radius: 0 8px 8px 0; cursor: pointer; }
  .panel { position: fixed; left: 12px; top: 72px; z-index: 2147483642; width: min(340px, calc(100vw - 24px));
    max-height: calc(100vh - 88px); overflow: auto; display: grid; gap: 8px; padding: 12px; box-shadow: var(--bui-shadow); box-sizing: border-box; }
  [hidden] { display: none !important; }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  h2, h3, p { margin: 0; }
  h3 { font-size: 11px; letter-spacing: 0.04em; text-transform: uppercase; opacity: 0.7; }
  input { width: 100%; box-sizing: border-box; }
  .section { display: grid; gap: 4px; }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .chips button { font-size: 14px; }
  .text { font-size: 13px; line-height: 1.45; overflow-wrap: anywhere; }
  .rule { display: grid; gap: 2px; }
  a { color: var(--bui-accent-ink, #1d4ed8); }
  .muted { font-size: 12px; opacity: 0.7; }
`;

/** The lookup panel on the left edge: a tab while closed, the answers of one lookup while open. */
export function createLookupPanelView(doc: Document, actions: LookupPanelActions): LookupPanelView {
  const host = doc.createElement('div');
  host.setAttribute(LOOKUP_PANEL_ATTRIBUTE, '');
  const shadow = host.attachShadow({ mode: 'open' });
  const style = doc.createElement('style');
  style.textContent = STYLES;
  const tab = doc.createElement('button');
  tab.type = 'button';
  applyComponent(tab, 'button');
  tab.className += ' tab';
  tab.textContent = 'Справка';
  tab.title = 'Справка по выделенному слову';
  tab.addEventListener('click', () => actions.toggle(true));
  const panel = doc.createElement('section');
  applyComponent(panel, 'card');
  panel.className += ' panel';
  panel.setAttribute('aria-label', 'Справка по слову');
  // What is typed here is not a Babel hotkey.
  for (const type of ['keydown', 'keyup', 'keypress']) panel.addEventListener(type, event => event.stopPropagation());
  // A click on the panel keeps the editor's selection and caret; the text field is the exception.
  panel.addEventListener('mousedown', event => {
    if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
  });
  tab.addEventListener('mousedown', event => event.preventDefault());

  const head = doc.createElement('header');
  head.className = 'head';
  const title = doc.createElement('h2');
  applyComponent(title, 'title');
  title.textContent = 'Справка';
  const close = button('Закрыть', () => actions.toggle(false), 'ghost');
  head.append(title, close);
  const query = doc.createElement('input');
  applyComponent(query, 'input');
  query.type = 'text';
  query.maxLength = 80;
  query.placeholder = 'Выделите слово в тексте или впишите его';
  query.addEventListener('keydown', event => {
    if (event.key === 'Enter') actions.lookup(query.value);
  });
  const body = doc.createElement('div');
  body.className = 'section';
  const note = element('p', 'hint', 'Выделенное отправляется на reviewgen.ovh и оттуда в Яндекс.Спеллер, Википедию и модели.', 'muted');
  panel.append(head, query, body, note);
  shadow.append(style, tab, panel);
  let shown = '';

  function element<K extends keyof HTMLElementTagNameMap>(tagName: K, component?: string, text?: string, className?: string): HTMLElementTagNameMap[K] {
    const node = doc.createElement(tagName);
    if (component) applyComponent(node, component);
    if (className) node.className += `${node.className ? ' ' : ''}${className}`;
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
  function link(text: string, url: string): HTMLElement {
    if (!/^https:\/\//.test(url)) return element('span', undefined, text);
    const node = element('a', undefined, text);
    node.href = url;
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    return node;
  }
  function section(name: string, ...content: (HTMLElement | string)[]): HTMLElement {
    const node = element('div', undefined, undefined, 'section');
    node.append(element('h3', undefined, name), ...content);
    return node;
  }
  /** A word to write: a click copies it. */
  function chips(words: string[]): HTMLElement {
    const row = element('div', undefined, undefined, 'chips');
    for (const word of words) {
      const chip = button(word, () => actions.copy(word));
      chip.title = 'Скопировать';
      row.append(chip);
    }
    return row;
  }
  const waiting = () => element('p', undefined, '…', 'muted');

  function renderState(state: LookupState): HTMLElement[] {
    if (state.failure) return [element('p', undefined, FAILURES[state.failure], 'text')];
    const parts: HTMLElement[] = [];
    const failed = (source: LookupSource) => state.failed.includes(source);
    if (state.answer) parts.push(section('Коротко', element('p', undefined, state.answer, 'text')));
    else if (!state.done && !failed('model')) parts.push(section('Коротко', waiting()));

    if (state.spelling?.length) parts.push(section('Написание', chips(state.spelling)));
    else if (state.spelling) parts.push(section('Написание', element('p', undefined, 'Спеллер ошибок не нашёл.', 'muted')));
    else if (!state.done && !failed('speller')) parts.push(section('Написание', waiting()));

    if (state.names && (state.names.suggestion || state.names.titles.length)) {
      const names = section('Имена и названия');
      if (state.names.suggestion) names.append(chips([state.names.suggestion]));
      for (const entry of state.names.titles) {
        const line = element('p', undefined, undefined, 'text');
        line.append(link(entry.title, entry.url));
        names.append(line);
      }
      parts.push(names);
    }

    if (state.rules?.length) {
      const rules = section('Правила проекта');
      for (const rule of state.rules) {
        const entry = element('div', undefined, undefined, 'rule');
        const name = element('p', undefined, undefined, 'text');
        name.append(link(rule.title, rule.url));
        entry.append(name, element('p', undefined, rule.excerpt, 'muted'));
        rules.append(entry);
      }
      parts.push(rules);
    } else if (state.rules) {
      parts.push(section('Правила проекта', element('p', undefined, 'В правилах про это слово ничего нет.', 'muted')));
    }

    const unavailable = state.failed.map(source => SOURCE_NAMES[source]);
    if (unavailable.length) parts.push(element('p', undefined, `Не ответили: ${unavailable.join(', ')}.`, 'muted'));
    const best = state.spelling?.[0] ?? state.text;
    const more = element('p', undefined, undefined, 'muted');
    more.append(link('Грамота.ру ↗', `https://gramota.ru/poisk?query=${encodeURIComponent(best)}&mode=all`));
    parts.push(more);
    return parts;
  }

  return {
    render(model) {
      if (!model.available) {
        host.remove();
        return;
      }
      if (!host.isConnected) (doc.body ?? doc.documentElement).append(host);
      themeRoot(tab, 'white');
      themeRoot(panel, 'white');
      tab.hidden = model.open;
      panel.hidden = !model.open;
      if (!model.open) return;
      const text = model.state?.text ?? '';
      // The field follows the selection, except while it is being typed in.
      if (text !== shown && shadow.activeElement !== query) query.value = text;
      shown = text;
      body.replaceChildren(...(model.state ? renderState(model.state) : [element('p', undefined, 'Выделите слово или имя в тексте задания.', 'muted')]));
    },
    dispose() {
      host.remove();
    }
  };
}
