import { applyComponent, themeRoot } from '@nominy/babel-extension-frontend';
import type { QuestFix, QuestSafety, QuestStep } from '../community/skills';

export const QUEST_GUIDE_ATTRIBUTE = 'data-babel-helper-quest-guide';

export type QuestGuideModel =
  | {
    kind: 'step'; questId: string; stepId: string; role: QuestStep['role']; title: string; safety: QuestSafety;
    stepIndex: number; stepCount: number; status: 'ready' | 'blocked' | 'checking';
    instruction: string; hint: string; blocker: string; fix: QuestFix | null; remaining: string; note: string;
  }
  | { kind: 'feature-off'; questId: string; title: string; features: string[]; error: string }
  | {
    kind: 'complete'; questId: string; title: string; learned: boolean; gained: number; xp: number; level: number; levelUp: boolean;
    next: string | null; undone: boolean; overUndo: boolean; error: string;
  };

export interface QuestGuideActions {
  skip(): void;
  exit(): void;
  /** Turns on the features the quest needs. */
  enable(): void;
  /** Does what a blocker asks for. */
  fix(kind: QuestFix): void;
  startNext(): void;
  close(): void;
}

export interface QuestGuideView {
  show(model: QuestGuideModel): void;
  hide(): void;
  dispose(): void;
}

const FIX_LABELS: Record<QuestFix, string> = {
  'leave-text': 'Выйти из текста',
  'practice-rule': 'Добавить учебное правило'
};

const MARGIN = 16;
const STYLES = `
  :host { all: initial; }
  .guide { position: fixed; left: ${MARGIN}px; bottom: ${MARGIN}px; z-index: 2147483645; width: min(320px, calc(100vw - ${MARGIN * 2}px));
    display: grid; gap: 8px; padding: 12px 14px; box-shadow: var(--bui-shadow); user-select: none; }
  .guide[hidden] { display: none; }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: grab; touch-action: none; }
  .head:active { cursor: grabbing; }
  .eyebrow { margin: 0; font-size: 11px; letter-spacing: 0.04em; text-transform: uppercase; }
  .quest-title { margin: 0; }
  .instruction { margin: 0; font-weight: 600; }
  .hint { margin: 0; }
  .dots { display: flex; gap: 6px; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--bui-line-strong); }
  .dot[data-state="done"] { background: var(--bui-success); }
  .dot[data-state="current"] { background: var(--bui-accent); box-shadow: 0 0 0 3px var(--bui-accent-soft); }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
  .celebrate { position: relative; display: grid; justify-items: center; gap: 4px; padding: 6px 0; text-align: center; }
  .gain { font-size: 22px; font-weight: 700; color: var(--bui-success); animation: pop 600ms cubic-bezier(.2,1.6,.4,1) both; }
  .spark { position: absolute; top: 50%; left: 50%; width: 6px; height: 6px; border-radius: 50%; opacity: 0;
    animation: burst 900ms ease-out both; }
  @keyframes pop { from { transform: scale(0.4); opacity: 0; } to { transform: scale(1); opacity: 1; } }
  @keyframes burst { 0% { opacity: 1; transform: translate(-50%, -50%) rotate(var(--angle)) translateX(0); }
    100% { opacity: 0; transform: translate(-50%, -50%) rotate(var(--angle)) translateX(70px); } }
  @media (prefers-reduced-motion: reduce) { .gain, .spark { animation: none; } .spark { display: none; } }
`;
const SPARK_COLORS = ['var(--bui-accent)', 'var(--bui-success)', 'var(--bui-warning)'];

/**
 * The in-task quest guide: a small draggable corner card in its own shadow root. It never takes
 * focus (its buttons keep the editor's focus and caret) and listens to no keys.
 */
export function createQuestGuideView(doc: Document, actions: QuestGuideActions): QuestGuideView {
  const host = doc.createElement('div');
  host.setAttribute(QUEST_GUIDE_ATTRIBUTE, '');
  const shadow = host.attachShadow({ mode: 'open' });
  const style = doc.createElement('style');
  style.textContent = STYLES;
  const guide = doc.createElement('section');
  applyComponent(guide, 'card');
  guide.className += ' guide';
  guide.setAttribute('role', 'status');
  guide.setAttribute('aria-live', 'polite');
  guide.setAttribute('aria-label', 'Навык');
  guide.hidden = true;
  shadow.append(style, guide);
  let mounted = false;
  let position: { left: number; top: number } | null = null;

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, component?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = doc.createElement(tag);
    if (component) applyComponent(node, component);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text: string, onClick: () => void, action: string, variant?: string): HTMLButtonElement {
    const node = element('button', 'button', text);
    node.type = 'button';
    // Out of the editor's Tab order; a click never moves focus (see mousedown below).
    node.tabIndex = -1;
    node.setAttribute('data-size', 'sm');
    node.setAttribute('data-action', action);
    if (variant) node.setAttribute('data-variant', variant);
    node.addEventListener('click', onClick);
    return node;
  }
  function paragraph(component: string | undefined, className: string, text: string): HTMLElement {
    const node = element('p', component, text);
    node.className += ` ${className}`;
    return node;
  }

  // Clicks and drags here are the guide's: the editor keeps focus and Babel sees no pointer input.
  guide.addEventListener('mousedown', event => event.preventDefault());
  for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick']) host.addEventListener(type, event => event.stopPropagation());

  function place(): void {
    if (!position) return;
    const view = doc.defaultView;
    const width = guide.offsetWidth, height = guide.offsetHeight;
    const maxLeft = Math.max(MARGIN, (view?.innerWidth ?? width) - width - MARGIN);
    const maxTop = Math.max(MARGIN, (view?.innerHeight ?? height) - height - MARGIN);
    guide.style.left = `${Math.min(Math.max(MARGIN, position.left), maxLeft)}px`;
    guide.style.top = `${Math.min(Math.max(MARGIN, position.top), maxTop)}px`;
    guide.style.bottom = 'auto';
  }

  function header(eyebrow: string, title: string): HTMLElement {
    const head = element('div');
    head.className = 'head';
    const text = element('div');
    const label = element('p', 'meta', eyebrow);
    label.className += ' eyebrow';
    const name = element('h2', 'title', title);
    name.className += ' quest-title';
    text.append(label, name);
    head.append(text);
    head.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      const rect = guide.getBoundingClientRect();
      const offsetX = event.clientX - rect.left, offsetY = event.clientY - rect.top;
      head.setPointerCapture(event.pointerId);
      const move = (moveEvent: PointerEvent) => {
        position = { left: moveEvent.clientX - offsetX, top: moveEvent.clientY - offsetY };
        place();
      };
      const end = () => {
        head.removeEventListener('pointermove', move);
        head.removeEventListener('pointerup', end);
        head.removeEventListener('pointercancel', end);
      };
      head.addEventListener('pointermove', move);
      head.addEventListener('pointerup', end);
      head.addEventListener('pointercancel', end);
    });
    return head;
  }

  function stepView(model: Extract<QuestGuideModel, { kind: 'step' }>): Node[] {
    const dots = element('div');
    dots.className = 'dots';
    dots.setAttribute('aria-label', `Шаг ${model.stepIndex + 1} из ${model.stepCount}`);
    for (let index = 0; index < model.stepCount; index += 1) {
      const dot = element('span');
      dot.className = 'dot';
      dot.setAttribute('data-state', index < model.stepIndex ? 'done' : index === model.stepIndex ? 'current' : 'todo');
      dots.append(dot);
    }
    const nodes: Node[] = [header(`Навык · шаг ${model.stepIndex + 1} из ${model.stepCount}`, model.title), dots];
    if (model.blocker) {
      const blocker = paragraph('notice', 'blocker', model.blocker);
      blocker.setAttribute('data-tone', 'warning');
      nodes.push(blocker);
      if (model.fix) {
        const fixRow = element('div');
        fixRow.className = 'actions';
        const fix = model.fix;
        fixRow.append(button(FIX_LABELS[fix], () => actions.fix(fix), fix, 'primary'));
        nodes.push(fixRow);
      }
    }
    if (model.instruction) nodes.push(paragraph(undefined, 'instruction', model.instruction));
    else nodes.push(paragraph('meta', 'instruction', 'Смотрю на задачу…'));
    if (model.remaining) nodes.push(paragraph('meta', 'remaining', model.remaining));
    if (model.hint) nodes.push(paragraph('hint', 'hint', model.hint));
    if (model.note) {
      const note = paragraph('notice', 'note', model.note);
      note.setAttribute('data-tone', 'info');
      nodes.push(note);
    }
    if (model.role === 'practice' && model.safety === 'undoable') {
      nodes.push(paragraph('meta', 'meta-line', 'Это изменит задачу. Следующим шагом вы его отмените.'));
    }
    if (model.role === 'restore') {
      nodes.push(paragraph('meta', 'meta-line', 'Если пропустить этот шаг, проверьте задачу сами: изменение может остаться.'));
    }
    const actionsRow = element('div');
    actionsRow.className = 'actions';
    actionsRow.append(button('Пропустить шаг', actions.skip, 'skip'), button('Выйти', actions.exit, 'exit', 'ghost'));
    nodes.push(actionsRow);
    return nodes;
  }

  function featureOffView(model: Extract<QuestGuideModel, { kind: 'feature-off' }>): Node[] {
    const actionsRow = element('div');
    actionsRow.className = 'actions';
    actionsRow.append(button('Включить', actions.enable, 'enable', 'primary'), button('Выйти', actions.exit, 'exit', 'ghost'));
    return [header('Навык', model.title),
      paragraph('notice', 'blocker', `Включите функцию в настройках: ${model.features.join(', ')}.`),
      ...(model.error ? [paragraph('hint', 'note', model.error)] : []), actionsRow];
  }

  function completeView(model: Extract<QuestGuideModel, { kind: 'complete' }>): Node[] {
    const nodes: Node[] = [header(model.learned ? 'Навык освоен' : 'Задание пройдено', model.title)];
    if (model.learned) {
      const celebrate = element('div');
      celebrate.className = 'celebrate';
      for (let index = 0; index < 12; index += 1) {
        const spark = element('span');
        spark.className = 'spark';
        spark.style.setProperty('--angle', `${index * 30}deg`);
        spark.style.background = SPARK_COLORS[index % SPARK_COLORS.length];
        celebrate.append(spark);
      }
      const gain = element('span', undefined, model.gained > 0 ? `+${model.gained} XP` : 'Повторено');
      gain.className = 'gain';
      celebrate.append(gain,
        element('p', 'meta', model.levelUp ? `Новый уровень: ${model.level}!` : `Уровень ${model.level} · ${model.xp} XP`));
      nodes.push(celebrate);
    } else {
      nodes.push(paragraph('hint', 'hint', 'Вы пропустили шаг с действием, поэтому навык не засчитан. Попробуйте ещё раз.'));
    }
    if (model.undone) nodes.push(paragraph('hint', 'hint', 'Задача снова как была. Больше не нажимайте «Undo» — дальше отменится ваша работа.'));
    if (model.overUndo) {
      const warning = paragraph('notice', 'note', 'Похоже, отменилось и что-то ваше. Верните это кнопкой «Redo» (↷) рядом с «Undo».');
      warning.setAttribute('data-tone', 'warning');
      nodes.push(warning);
    }
    if (model.error) nodes.push(paragraph('notice', 'note', model.error));
    const actionsRow = element('div');
    actionsRow.className = 'actions';
    if (model.next) actionsRow.append(button(`Дальше: ${model.next}`, actions.startNext, 'next', 'primary'));
    actionsRow.append(button('Закрыть', actions.close, 'close', model.next ? 'ghost' : undefined));
    nodes.push(actionsRow);
    return nodes;
  }

  let shown = '';
  return {
    show(model) {
      if (!mounted) {
        (doc.body ?? doc.documentElement).append(host);
        themeRoot(guide);
        mounted = true;
      }
      // State readings repeat while audio plays; rebuilding the same card would restart its
      // animations and repeat screen-reader announcements.
      const key = JSON.stringify(model);
      if (key !== shown || guide.hidden) {
        shown = key;
        guide.replaceChildren(...(model.kind === 'step' ? stepView(model)
          : model.kind === 'feature-off' ? featureOffView(model) : completeView(model)));
        guide.dataset.kind = model.kind;
        guide.dataset.quest = model.questId;
        if (model.kind === 'step') {
          guide.dataset.step = model.stepId;
          guide.dataset.status = model.status;
        } else {
          delete guide.dataset.step;
          delete guide.dataset.status;
        }
      }
      guide.hidden = false;
      place();
    },
    hide() {
      guide.hidden = true;
    },
    dispose() {
      host.remove();
      mounted = false;
      shown = '';
    }
  };
}
