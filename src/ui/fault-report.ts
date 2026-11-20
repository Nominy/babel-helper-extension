import { applyComponent, themeRoot } from '@nominy/babel-extension-frontend';
import { FAULT_REASONS, faultPlace, type FaultMark, type FaultRequest } from '../core/fault-report';

export const FAULT_VIEW_ATTRIBUTE = 'data-babel-helper-fault-report-view';

export type FaultTag =
  /** The task on the page is marked. */
  | { kind: 'current'; mark: FaultMark }
  /** A marked task the worker has left: the form waits for it to be done. */
  | { kind: 'pending'; mark: FaultMark; more: number; formOpened: boolean };

export interface FaultViewActions {
  /** The worker gave the cause of the fault for `request`. */
  mark(request: FaultRequest, reason: string, level: number): void;
  edit(mark: FaultMark): void;
  remove(reviewActionId: string): void;
  openForm(mark: FaultMark): void;
  done(reviewActionId: string): void;
}

export interface FaultView {
  /** Asks for the cause; `existing` is the task's current mark, when it has one. */
  ask(request: FaultRequest, existing: FaultMark | null): void;
  /** The small card that says a task is marked, or nothing. */
  show(tag: FaultTag | null): void;
  dispose(): void;
}

const STYLES = `
  :host { all: initial; }
  .tag { position: fixed; left: 16px; bottom: 16px; z-index: 2147483643; width: min(340px, calc(100vw - 32px));
    display: grid; gap: 6px; padding: 10px 12px; box-shadow: var(--bui-shadow); box-sizing: border-box; }
  .ask { position: fixed; left: 50%; top: 22vh; transform: translateX(-50%); z-index: 2147483646; width: min(420px, calc(100vw - 32px));
    display: grid; gap: 10px; padding: 14px 16px; box-shadow: var(--bui-shadow); box-sizing: border-box; }
  [hidden] { display: none !important; }
  h2, p { margin: 0; }
  .text { font-size: 13px; overflow-wrap: anywhere; }
  .row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .row.end { justify-content: flex-end; }
  .row label { display: flex; align-items: center; gap: 4px; font-size: 13px; }
  input[type="text"] { width: 100%; box-sizing: border-box; }
`;

/** The faulty-task cards, in their own shadow root: the question for the cause and the tag of a marked task. */
export function createFaultView(doc: Document, actions: FaultViewActions): FaultView {
  const host = doc.createElement('div');
  host.setAttribute(FAULT_VIEW_ATTRIBUTE, '');
  const shadow = host.attachShadow({ mode: 'open' });
  const style = doc.createElement('style');
  style.textContent = STYLES;
  const tag = doc.createElement('section'), ask = doc.createElement('section');
  for (const [card, name] of [[tag, 'tag'], [ask, 'ask']] as const) {
    applyComponent(card, 'card');
    card.className += ` ${name}`;
    card.hidden = true;
  }
  tag.setAttribute('role', 'status');
  ask.setAttribute('role', 'dialog');
  ask.setAttribute('aria-label', 'Брак в задании');
  // Babel's document-level hotkeys must not act on what is typed here.
  for (const type of ['keydown', 'keyup', 'keypress']) ask.addEventListener(type, event => event.stopPropagation());
  shadow.append(style, tag, ask);

  function mount(): void {
    if (!host.isConnected) (doc.body ?? doc.documentElement).append(host);
    themeRoot(tag, 'white');
    themeRoot(ask, 'white');
  }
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
  const described = (mark: FaultMark) => {
    const place = faultPlace(mark);
    return place ? `${mark.reason} (${place})` : mark.reason;
  };

  return {
    ask(request, existing) {
      mount();
      const reason = element('input', 'input');
      reason.type = 'text';
      reason.maxLength = 200;
      reason.placeholder = 'Что произошло, коротко';
      reason.value = existing?.reason ?? '';
      const problem = element('p', 'hint', '', 'text');
      const presets = element('div', undefined, undefined, 'row');
      for (const preset of FAULT_REASONS) presets.append(button(preset, () => { reason.value = preset; problem.textContent = ''; reason.focus(); }));
      reason.addEventListener('input', () => { problem.textContent = ''; });
      const levels = element('div', undefined, undefined, 'row');
      levels.append(element('span', undefined, 'Ваш уровень проверки:', 'text'));
      const chosen = existing?.level ?? request.level;
      const radios = [1, 2].map(level => {
        const label = element('label'), radio = element('input', 'radio');
        radio.type = 'radio';
        radio.name = 'level';
        radio.checked = chosen === level;
        label.append(radio, `L${level}`);
        levels.append(label);
        return radio;
      });
      const close = () => { ask.hidden = true; ask.replaceChildren(); };
      const confirm = () => {
        const level = radios.findIndex(radio => radio.checked) + 1;
        const text = reason.value.replace(/\s+/g, ' ').trim();
        problem.textContent = !text ? 'Напишите причину.' : !level ? 'Выберите уровень.' : '';
        if (problem.textContent) return;
        close();
        actions.mark(request, text, level);
      };
      reason.addEventListener('keydown', event => {
        if (event.key === 'Enter') confirm();
        if (event.key === 'Escape') close();
      });
      const buttons = element('div', undefined, undefined, 'row end');
      if (existing) buttons.append(button('Снять отметку', () => { close(); actions.remove(request.reviewActionId); }, 'ghost'));
      buttons.append(button('Отмена', close, 'ghost'), button(existing ? 'Сохранить' : 'Отметить', confirm, 'primary'));
      ask.replaceChildren(
        element('h2', 'title', 'Брак в задании'),
        element('p', undefined, faultPlace(request) || 'Задание целиком', 'text'),
        presets, reason, levels,
        element('p', 'hint', 'Задание всё равно делается до конца. Форму о браке Helper предложит, когда вы уйдёте с задания.', 'text'),
        problem, buttons
      );
      ask.hidden = false;
      reason.focus();
    },
    show(shown) {
      if (!shown) {
        tag.hidden = true;
        return;
      }
      mount();
      const { mark } = shown;
      const buttons = element('div', undefined, undefined, 'row end');
      const lines: HTMLElement[] = [];
      if (shown.kind === 'current') {
        lines.push(element('p', undefined, `Брак: ${described(mark)}`, 'text'));
        buttons.append(button('Снять', () => actions.remove(mark.reviewActionId), 'ghost'), button('Изменить', () => actions.edit(mark)));
      } else {
        lines.push(element('p', undefined, `Отмечен брак в задании ${mark.reviewActionId.slice(0, 8)}: ${described(mark)}`, 'text'));
        if (shown.more) lines.push(element('p', 'hint', `Ещё отмеченных заданий: ${shown.more}`, 'text'));
        if (shown.formOpened) {
          lines.push(element('p', 'hint', 'В форме поставьте галочку с почтой и нажмите «Отправить». Если Google спросит про черновик, выберите «Продолжить».', 'text'));
          buttons.append(button('Открыть ещё раз', () => actions.openForm(mark), 'ghost'), button('Готово', () => actions.done(mark.reviewActionId), 'primary'));
        } else {
          lines.push(element('p', 'hint', 'Форма подтверждает, что задание проверено до конца. Открывайте её, когда сдали задание.', 'text'));
          buttons.append(button('Снять отметку', () => actions.remove(mark.reviewActionId), 'ghost'), button('Открыть форму', () => actions.openForm(mark), 'primary'));
        }
      }
      tag.replaceChildren(...lines, buttons);
      tag.hidden = false;
    },
    dispose() {
      host.remove();
    }
  };
}
