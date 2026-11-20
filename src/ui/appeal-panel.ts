import { applyComponent, themeRoot } from '@nominy/babel-extension-frontend';
import type { AppealChange, AppealKind } from '../core/appeal';
import type { GuidePoint } from '../core/guide-points';

export const APPEAL_PANEL_ATTRIBUTE = 'data-babel-helper-appeal-panel';

export type AppealPanelItem = {
  change: AppealChange;
  /** Where the change is: `ID 12 · Speaker 1`. */
  label: string;
  selected: boolean;
  point: string;
  note: string;
  /** A suggestion for this item is on its way. */
  busy: boolean;
};

export type AppealPanelState = {
  items: AppealPanelItem[];
  points: GuidePoint[];
  /** Why the guide's points are missing; empty when they loaded. */
  guideError: string;
  /** Babel's word error rate (0.0341), or null when Babel shows none. */
  wordErrorRate: number | null;
  minWordErrorRate: number;
  taskId: string;
  email: string;
  suggestions: boolean;
  /** One line under the buttons: what just happened or what is missing. */
  status: string;
};

export interface AppealPanelActions {
  toggle(key: string, selected: boolean): void;
  setPoint(key: string, point: string): void;
  setNote(key: string, note: string): void;
  /** Ask for the wording again. */
  reword(key: string): void;
  setEmail(email: string): void;
  setSuggestions(enabled: boolean): void;
  locate(key: string): void;
  openForm(): void;
  copyComment(): void;
  close(): void;
}

export interface AppealPanelView {
  show(state: AppealPanelState): void;
  hide(): void;
  /** Brings an item into view in the list. */
  reveal(key: string): void;
  dispose(): void;
}

const KIND_LABELS: Record<AppealKind, string> = { text: 'Текст', segmentation: 'Сегментация', timestamp: 'Таймстампы' };
const STYLES = `
  :host { all: initial; }
  .panel { position: fixed; top: 72px; right: 16px; bottom: 16px; z-index: 2147483644; width: min(440px, calc(100vw - 32px));
    display: flex; flex-direction: column; gap: 8px; padding: 12px; box-shadow: var(--bui-shadow); box-sizing: border-box; }
  .panel[hidden] { display: none; }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .head h2 { margin: 0; }
  .filters { display: flex; flex-wrap: wrap; gap: 4px 12px; }
  .filters label, .footer label { display: flex; align-items: center; gap: 6px; font-size: 12px; }
  .list { flex: 1; min-height: 0; overflow: auto; display: grid; align-content: start; gap: 6px; padding-right: 2px; }
  .item { display: grid; gap: 4px; padding: 6px 8px; border: 1px solid var(--bui-line); border-radius: 8px; }
  .item[data-selected="true"] { border-color: var(--bui-accent-border); background: var(--bui-accent-soft); }
  .item[data-flash="true"] { outline: 2px solid var(--bui-accent); }
  .item-head { display: flex; align-items: center; gap: 8px; }
  .item-head .where { flex: 1; font-weight: 600; font-size: 12px; cursor: pointer; }
  .versions { display: grid; gap: 2px; font-size: 12px; line-height: 1.4; overflow-wrap: anywhere; }
  .versions b { font-weight: 600; }
  .versions del { text-decoration: none; background: #fde2e2; }
  .versions ins { text-decoration: none; background: #dcf5dc; }
  .fields { display: grid; gap: 4px; }
  .fields input { width: 100%; box-sizing: border-box; }
  .note { display: flex; gap: 4px; }
  .preview { margin: 0; font-size: 11px; max-height: 4.2em; overflow: hidden; }
  .footer { display: grid; gap: 6px; }
  .footer .email { display: grid; gap: 2px; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .empty, .status, .wer { margin: 0; font-size: 12px; }
  .wer[data-ok="false"] { color: var(--bui-danger, #b42318); }
`;

/** Words of `before` and `after` with the differing ones marked (longest common subsequence). */
function wordDiff(doc: Document, before: string, after: string): [HTMLElement, HTMLElement] {
  const left = before ? before.split(' ') : [], right = after ? after.split(' ') : [];
  const lines: [HTMLElement, HTMLElement] = [doc.createElement('span'), doc.createElement('span')];
  // Long texts are shown whole: the table would be large and the marks unreadable.
  const table = left.length * right.length <= 40_000
    ? Array.from({ length: left.length + 1 }, () => new Uint16Array(right.length + 1)) : null;
  if (!table) {
    lines[0].textContent = before;
    lines[1].textContent = after;
    return lines;
  }
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      table[i][j] = left[i] === right[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const put = (line: HTMLElement, word: string, tag?: 'del' | 'ins') => {
    if (line.childNodes.length) line.append(' ');
    if (!tag) return void line.append(word);
    const mark = doc.createElement(tag);
    mark.textContent = word;
    line.append(mark);
  };
  let i = 0, j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) { put(lines[0], left[i++]); put(lines[1], right[j++]); }
    else if (j >= right.length || (i < left.length && table[i + 1][j] >= table[i][j + 1])) put(lines[0], left[i++], 'del');
    else put(lines[1], right[j++], 'ins');
  }
  return lines;
}

/** The appeal panel: the reviewer's changes as a list, the picked ones with a guide point and a wording. */
export function createAppealPanelView(doc: Document, actions: AppealPanelActions): AppealPanelView {
  const host = doc.createElement('div');
  host.setAttribute(APPEAL_PANEL_ATTRIBUTE, '');
  const shadow = host.attachShadow({ mode: 'open' });
  const style = doc.createElement('style');
  style.textContent = STYLES;
  const panel = doc.createElement('section');
  applyComponent(panel, 'card');
  panel.className += ' panel';
  panel.setAttribute('aria-label', 'Разбор проверки');
  panel.hidden = true;
  shadow.append(style, panel);
  const shown: Record<AppealKind, boolean> = { text: true, segmentation: true, timestamp: false };
  let state: AppealPanelState | null = null;
  let list: HTMLElement | null = null;

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, component?: string, text?: string, className?: string): HTMLElementTagNameMap[K] {
    const node = doc.createElement(tag);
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
  function checkbox(checked: boolean, onChange: (checked: boolean) => void): HTMLInputElement {
    const node = element('input', 'checkbox');
    node.type = 'checkbox';
    node.checked = checked;
    node.addEventListener('change', () => onChange(node.checked));
    return node;
  }
  const pointLabel = (point: GuidePoint) => `${point.id} ${point.title}`;

  function renderItem(item: AppealPanelItem, current: AppealPanelState): HTMLElement {
    const { change } = item;
    const card = element('article', undefined, undefined, 'item');
    card.dataset.key = change.key;
    card.dataset.selected = String(item.selected);
    const head = element('div', undefined, undefined, 'item-head');
    const where = element('span', undefined, item.label, 'where');
    where.title = 'Показать в задании';
    where.addEventListener('click', () => actions.locate(change.key));
    head.append(checkbox(item.selected, selected => actions.toggle(change.key, selected)), where,
      element('span', 'badge', KIND_LABELS[change.kind]));
    card.append(head);

    const versions = element('div', undefined, undefined, 'versions');
    if (change.detail) versions.append(element('span', undefined, change.detail));
    if (change.kind !== 'timestamp' || !change.detail) {
      const [before, after] = wordDiff(doc, change.before, change.after);
      for (const [name, line] of [['Было: ', before], ['Стало: ', after]] as const) {
        const row = element('span');
        row.append(element('b', undefined, name), line.childNodes.length ? line : '—');
        versions.append(row);
      }
    } else if (change.after) {
      versions.append(element('span', undefined, change.after));
    }
    card.append(versions);
    if (!item.selected) return card;

    const fields = element('div', undefined, undefined, 'fields');
    const chosen = current.points.find(point => point.id === item.point);
    const preview = element('p', 'hint', chosen?.text.slice(0, 400) ?? '', 'preview');
    if (current.points.length) {
      const point = element('input', 'input');
      point.setAttribute('data-size', 'sm');
      point.placeholder = item.busy ? 'Подбираю пункт…' : 'Пункт гайда: номер или слово из названия';
      point.setAttribute('list', 'appeal-points');
      point.value = chosen ? pointLabel(chosen) : '';
      point.addEventListener('change', () => {
        const id = /^\s*(\d+(?:\.\d+)*)/.exec(point.value)?.[1] ?? '';
        actions.setPoint(change.key, current.points.some(entry => entry.id === id) ? id : '');
      });
      fields.append(point);
    }
    const noteRow = element('div', undefined, undefined, 'note');
    const note = element('input', 'input');
    note.setAttribute('data-size', 'sm');
    note.placeholder = item.busy ? 'Подбираю формулировку…' : 'Что проверяющий сделал не по гайду';
    note.value = item.note;
    note.maxLength = 300;
    note.addEventListener('change', () => actions.setNote(change.key, note.value));
    noteRow.append(note);
    if (current.suggestions) {
      const again = button('↻', () => actions.reword(change.key));
      again.title = 'Сформулировать заново';
      again.disabled = item.busy;
      noteRow.append(again);
    }
    fields.append(noteRow, preview);
    card.append(fields);
    return card;
  }

  function render(): void {
    const current = state;
    if (!current) return;
    const scroll = list?.scrollTop ?? 0;
    const head = element('header', undefined, undefined, 'head');
    head.append(element('h2', 'title', 'Разбор проверки'), button('Закрыть', actions.close, 'ghost'));

    const filters = element('div', undefined, undefined, 'filters');
    for (const kind of Object.keys(KIND_LABELS) as AppealKind[]) {
      const count = current.items.filter(item => item.change.kind === kind).length;
      const label = element('label');
      label.append(checkbox(shown[kind], checked => { shown[kind] = checked; render(); }), `${KIND_LABELS[kind]} (${count})`);
      filters.append(label);
    }

    list = element('div', undefined, undefined, 'list');
    const visible = current.items.filter(item => shown[item.change.kind] || item.selected);
    if (!visible.length) {
      list.append(element('p', 'hint', current.items.length ? 'Правки этого вида скрыты фильтром.' : 'Проверяющий ничего не изменил.', 'empty'));
    }
    for (const item of visible) list.append(renderItem(item, current));

    const points = element('datalist');
    points.id = 'appeal-points';
    for (const point of current.points) {
      const option = element('option');
      option.value = pointLabel(point);
      points.append(option);
    }

    const footer = element('footer', undefined, undefined, 'footer');
    const rate = current.wordErrorRate;
    const enough = rate === null || rate >= current.minWordErrorRate;
    const wer = element('p', undefined, rate === null ? 'Babel не показывает WER этого задания.'
      : `WER ${(rate * 100).toFixed(2)} %${enough ? '' : ` — форма принимает задания с WER от ${current.minWordErrorRate * 100} %`}`, 'wer');
    wer.dataset.ok = String(enough);
    const email = element('label', undefined, undefined, 'email');
    const address = element('input', 'input');
    address.type = 'email';
    address.setAttribute('data-size', 'sm');
    address.value = current.email;
    address.placeholder = 'Почта, с которой вы входите в Babel';
    address.addEventListener('change', () => actions.setEmail(address.value.trim()));
    email.append('E-mail L1', address);
    const suggestions = element('label');
    suggestions.append(checkbox(current.suggestions, actions.setSuggestions),
      'Подбирать пункт и формулировку. Отмеченные правки отправляются на reviewgen.ovh.');
    const buttons = element('div', undefined, undefined, 'actions');
    const open = button('Открыть заполненную форму', actions.openForm, 'primary');
    open.disabled = !enough;
    buttons.append(open, button('Скопировать текст', actions.copyComment));
    footer.append(wer, email, suggestions, buttons);
    if (current.guideError) footer.append(element('p', 'hint', `Пункты гайда недоступны: ${current.guideError}`, 'status'));
    if (current.status) footer.append(element('p', 'hint', current.status, 'status'));

    panel.replaceChildren(head, filters, list, points, footer);
    list.scrollTop = scroll;
  }

  return {
    show(next) {
      // A field being typed in keeps its text: only its own change event reaches the state.
      const active = shadow.activeElement;
      const key = active?.closest<HTMLElement>('.item')?.dataset.key;
      const field = active instanceof HTMLInputElement
        ? Array.from(active.closest('.fields')?.querySelectorAll('input') ?? []).indexOf(active) : -1;
      state = next;
      if (!host.isConnected) (doc.body ?? doc.documentElement).append(host);
      themeRoot(panel, 'white');
      render();
      panel.hidden = false;
      if (key && field >= 0) {
        const again = Array.from(panel.querySelectorAll<HTMLElement>('.item')).find(item => item.dataset.key === key)
          ?.querySelectorAll<HTMLInputElement>('.fields input')[field];
        if (again && active instanceof HTMLInputElement) {
          again.value = active.value;
          again.focus();
        }
      }
    },
    hide() {
      panel.hidden = true;
    },
    reveal(key) {
      const kind = state?.items.find(item => item.change.key === key)?.change.kind;
      if (kind && !shown[kind]) { shown[kind] = true; render(); }
      const card = Array.from(panel.querySelectorAll<HTMLElement>('.item')).find(item => item.dataset.key === key);
      if (!card) return;
      card.scrollIntoView({ block: 'nearest' });
      card.dataset.flash = 'true';
      setTimeout(() => { delete card.dataset.flash; }, 1200);
    },
    dispose() {
      host.remove();
      state = null;
    }
  };
}
