import type { LookupSource, LookupState, LookupSuggestion } from '../core/lookup';
import { formatShortcut, matchesShortcut, type ShortcutSettings } from '../core/shortcuts';

export const LOOKUP_PANEL_ATTRIBUTE = 'data-babel-helper-lookup-panel';

export type LookupPanelModel = {
  /** Babel's transcript card, whose row the panel joins on the left; null on a page without one. */
  card: HTMLElement | null;
  open: boolean;
  /** The lookup shown, or null before the first one. */
  state: LookupState | null;
  /** What can be put in place of the selection, best first; a null text is still on its way. */
  suggestions: LookupSuggestion[];
  /** Which suggestion Enter takes. */
  highlight: number;
  /** Enter was pressed on a suggestion that has not arrived: it is applied when it does. */
  armed: boolean;
  /** The lookup came from a selection in the transcript, which a suggestion replaces; otherwise it is copied. */
  replaces: boolean;
  status: string;
};

export interface LookupPanelActions {
  toggle(open: boolean): void;
  /** Look up what the person typed. */
  lookup(text: string): void;
  /** Put this text in place of the selection (or copy it, for a typed word). */
  apply(text: string): void;
  move(step: number): void;
  /** Take the highlighted suggestion. */
  confirm(): void;
  cancel(): void;
}

export interface LookupPanelView {
  render(model: LookupPanelModel): void;
  /** Keys go to the panel: Enter, Tab and Escape choose, take and leave. */
  focusPanel(): void;
  focusField(): void;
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
  :host { display: flex; flex: none; align-self: stretch; min-height: 0; color: #171717; font-size: 14px; line-height: 1.45; outline: none; }
  [hidden] { display: none !important; }
  button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; text-align: left; }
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
  .choices { display: flex; flex-direction: column; gap: 4px; }
  .choice { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 6px 8px;
    border: 1px solid #d4d4d4; border-radius: 6px; background: #fff; overflow-wrap: anywhere; }
  .choice:hover { background: #f5f5f5; }
  .choice[data-current="true"] { border-color: #171717; box-shadow: 0 0 0 1px #171717; }
  .choice[disabled] { cursor: default; color: #737373; }
  .choice small { flex: none; font-size: 11px; color: #737373; }
  .small { font-size: 12px; color: #737373; }
  kbd { font: inherit; font-size: 11px; padding: 0 4px; border: 1px solid #d4d4d4; border-radius: 4px; background: #fff; }
  a { color: #404040; }
`;
const svg = (path: string) =>
  `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const SEARCH_ICON = svg('<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>');
const COLLAPSE_ICON = svg('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/>');

/**
 * The lookup panel, inline in Babel's transcript card as its left column: a narrow strip while
 * collapsed, one lookup while open. It mirrors Babel's own panel on the right. While it has the
 * keys it is the `lookup` shortcut context: its four actions (use, next, previous, close) are the
 * user's own bindings, and nothing else of Helper's acts on a key pressed here.
 */
export function createLookupPanelView(
  doc: Document, actions: LookupPanelActions, getShortcuts: () => ShortcutSettings | undefined
): LookupPanelView {
  const host = doc.createElement('div');
  host.setAttribute(LOOKUP_PANEL_ATTRIBUTE, '');
  host.tabIndex = -1;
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
  query.placeholder = 'Слово или имя';
  query.setAttribute('aria-label', 'Слово для справки');
  head.append(element('h2', 'Справка'), query);
  const body = element('div');
  const note = element('section', undefined, 'block');
  note.append(element('p', 'Выделенное отправляется на reviewgen.ovh и оттуда в Яндекс.Спеллер, Википедию и модели.', 'small'));
  scroll.append(head, body, note);
  panel.append(bar, scroll);
  shadow.append(style, strip, panel);

  // The panel's keys are its own: none of them reaches Babel or the transcript's shortcuts.
  host.addEventListener('keydown', event => {
    event.stopPropagation();
    const shortcuts = getShortcuts();
    const pressed = (id: string) => matchesShortcut(shortcuts, id, event);
    // The text field types with every key but the one that closes the panel; Enter looks its word up.
    const typing = event.composedPath()[0] === query;
    if (pressed('lookup.cancel')) actions.cancel();
    else if (typing && event.key === 'Enter') actions.lookup(query.value);
    else if (typing) return;
    else if (pressed('lookup.confirm')) actions.confirm();
    else if (pressed('lookup.previous')) actions.move(-1);
    else if (pressed('lookup.next')) actions.move(1);
    else return;
    event.preventDefault();
  });
  for (const type of ['keyup', 'keypress']) host.addEventListener(type, event => event.stopPropagation());
  // A click on the panel does not move the keys away from it; the text field is the exception.
  host.addEventListener('mousedown', event => {
    if (event.composedPath()[0] !== query) event.preventDefault();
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
  function hint(...parts: (string | [key: string])[]): HTMLElement {
    const line = element('p', undefined, 'small');
    for (const part of parts) line.append(typeof part === 'string' ? part : element('kbd', part[0]));
    return line;
  }

  function renderChoices(model: LookupPanelModel, state: LookupState): HTMLElement | null {
    if (!model.suggestions.length) {
      return state.done ? block(model.replaces ? 'Заменить на' : 'Написание', element('p', 'Вариантов нет.', 'small')) : null;
    }
    const list = element('div', undefined, 'choices');
    model.suggestions.forEach((suggestion, index) => {
      const choice = element('button', undefined, 'choice');
      choice.type = 'button';
      choice.dataset.current = String(index === model.highlight);
      const pending = suggestion.text === null;
      const same = suggestion.text === state.text;
      choice.append(element('span', pending ? (model.armed && index === model.highlight ? 'подставлю, как придёт…' : '…') : suggestion.text!));
      choice.append(element('small', same ? 'уже верно' : suggestion.source === 'model' ? 'по правилам' : 'Спеллер'));
      if (pending) choice.disabled = true;
      else choice.addEventListener('click', () => actions.apply(suggestion.text!));
      list.append(choice);
    });
    // The keys as the user has them; an action without a key is left out of the line.
    const shortcuts = getShortcuts();
    const parts: (string | [key: string])[] = [];
    for (const [id, label] of [['lookup.confirm', model.replaces ? 'заменить' : 'скопировать'], ['lookup.next', 'следующий'],
      ...(model.replaces ? [['lookup.cancel', 'закрыть']] : [])]) {
      const key = formatShortcut(shortcuts, id).split(' / ')[0];
      if (key !== 'Disabled') parts.push(...(parts.length ? [' · '] : []), [key === 'Escape' ? 'Esc' : key], ` ${label}`);
    }
    const keys = hint(...parts);
    return block(model.replaces ? 'Заменить на' : 'Написание', list, keys);
  }

  function renderState(model: LookupPanelModel, state: LookupState): HTMLElement[] {
    if (state.failure) {
      const failure = element('section', undefined, 'block');
      failure.append(element('p', FAILURES[state.failure]));
      return [failure];
    }
    const parts: HTMLElement[] = [];
    const choices = renderChoices(model, state);
    if (choices) parts.push(choices);
    if (state.answer) parts.push(block('Почему', element('p', state.answer)));

    if (state.rules?.length) {
      const rules = block('Правила проекта');
      for (const rule of state.rules) {
        const name = element('p');
        name.append(link(rule.title, rule.url));
        rules.append(name, element('p', rule.excerpt, 'small'));
      }
      parts.push(rules);
    } else if (state.rules) {
      parts.push(block('Правила проекта', element('p', 'В правилах про это ничего нет.', 'small')));
    }

    if (state.names && (state.names.suggestion || state.names.titles.length)) {
      const names = block('Википедия');
      if (state.names.suggestion && !state.names.titles.length) names.append(element('p', state.names.suggestion));
      for (const entry of state.names.titles) {
        const line = element('p');
        line.append(link(entry.title, entry.url));
        names.append(line);
      }
      parts.push(names);
    }

    const more = element('section', undefined, 'block');
    const unavailable = state.failed.map(source => SOURCE_NAMES[source]);
    if (unavailable.length) more.append(element('p', `Не ответили: ${unavailable.join(', ')}.`, 'small'));
    const best = model.suggestions.find(suggestion => suggestion.text)?.text ?? state.text;
    const gramota = element('p', undefined, 'small');
    gramota.append(link('Грамота.ру ↗', `https://gramota.ru/poisk?query=${encodeURIComponent(best)}&mode=all`));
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
      // The field follows the lookup, except while it is being typed in.
      if (text !== shown && shadow.activeElement !== query) query.value = text;
      shown = text;
      const parts = model.state ? renderState(model, model.state) : [];
      if (model.status) {
        const status = element('section', undefined, 'block');
        status.append(element('p', model.status));
        parts.unshift(status);
      }
      body.replaceChildren(...parts);
      body.querySelector('[data-current="true"]')?.scrollIntoView({ block: 'nearest' });
    },
    focusPanel() {
      host.focus({ preventScroll: true });
    },
    focusField() {
      query.focus({ preventScroll: true });
    },
    dispose() {
      host.remove();
    }
  };
}
