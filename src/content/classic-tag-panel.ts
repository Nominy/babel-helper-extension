import { readBabelClassicInput } from '@nominy/babel-babel-runtime';
import type { BabelClassicInput } from '@nominy/babel-babel-runtime';
import {
  placeTagPanel, readTagPanelAnchor, tagPanelViewport,
} from './tag-panel-geometry';

type TagSuggestion = { label: string; type?: string; insertText?: string };
type TagPanelContext = { annotationId?: string; reviewActionId?: string } | null;
type TagPanelProps = {
  state: { isOpen: boolean; suggestions: TagSuggestion[]; highlightedIndex: number };
  onSelect(index: number): void;
  onDismiss(): void;
  onHighlightChange?(index: number): void;
  enableMouseHighlight?: boolean;
};

interface PanelReact {
  useRef<T>(initial: T): { current: T };
  useLayoutEffect(effect: () => void | (() => void), dependencies?: readonly unknown[]): void;
  createElement(type: string, props: Record<string, unknown>, ...children: unknown[]): unknown;
}

type PanelPointerEvent = { preventDefault(): void; stopPropagation(): void };

const LABEL_COLORS: Record<string, string> = {
  bracket: 'text-blue-600 dark:text-blue-400',
  style: 'text-purple-600 dark:text-purple-400',
  pro: 'text-cyan-700 dark:text-cyan-400',
  mis: 'text-green-600 dark:text-green-400',
};

/** Presentation only: the captured editor still owns suggestions and insertion. */
export function createClassicTagPanel(React: PanelReact, options: {
  useContext: () => TagPanelContext;
  portal: (element: unknown) => unknown;
}) {
  return function ClassicTagPanel(props: TagPanelProps) {
    const context = options.useContext();
    const annotationId = context?.annotationId;
    const reviewActionId = context?.reviewActionId;
    const open = props.state.isOpen && props.state.suggestions.length > 0;
    const menuRef = React.useRef<HTMLUListElement | null>(null);
    const latest = React.useRef({ props, annotationId, reviewActionId });
    const scheduleRef = React.useRef<(() => void) | null>(null);
    latest.current = { props, annotationId, reviewActionId };

    React.useLayoutEffect(() => {
      const mountedMenu = menuRef.current;
      if (!open || !mountedMenu) return;
      const menu = mountedMenu;
      const doc = menu.ownerDocument;
      const currentView = doc.defaultView;
      if (!currentView || !annotationId || !reviewActionId) {
        menu.style.visibility = 'hidden';
        props.onDismiss();
        return;
      }
      const view = currentView;
      const openingDismiss = props.onDismiss;
      let disposed = false;
      let dismissed = false;
      let frame: number | null = null;
      let owner: BabelClassicInput | null = null;
      let input: HTMLElement | null = null;
      let unobserveInput = () => {};
      const dismiss = () => {
        if (disposed || dismissed) return;
        dismissed = true;
        menu.style.visibility = 'hidden';
        if (frame !== null && view) view.cancelAnimationFrame(frame);
        frame = null;
        (latest.current.annotationId === annotationId && latest.current.reviewActionId === reviewActionId
          ? latest.current.props.onDismiss : openingDismiss)();
      };

      const schedule = () => {
        if (!disposed && !dismissed && frame === null) frame = view.requestAnimationFrame(update);
      };
      scheduleRef.current = schedule;
      const inside = (target: EventTarget | null) => {
        const node = target as Node | null;
        // Parent layout effects can focus the editor before our first frame.
        const element = input ?? readBabelClassicInput(annotationId!, doc)?.input.element;
        return !!node && (menu.contains(node) || !!element?.contains(node));
      };
      const outsidePointer = (event: PointerEvent) => {
        if (!inside(event.target)) dismiss();
      };
      const outsideFocus = (event: FocusEvent) => {
        if (!inside(event.target)) dismiss();
      };
      const lostFocus = (event: FocusEvent) => {
        if (inside(event.target) && !inside(event.relatedTarget)) dismiss();
      };
      const resize = new view.ResizeObserver(schedule);
      resize.observe(menu);

      function observeInput(element: HTMLElement) {
        unobserveInput();
        input = element;
        const ancestors: HTMLElement[] = [];
        for (let node: HTMLElement | null = element; node; node = node.parentElement) ancestors.push(node);
        const scrollport = element.closest<HTMLElement>('[data-transcript-scroll]');
        resize.observe(element);
        if (scrollport && scrollport !== element) resize.observe(scrollport);
        const mutation = new view.MutationObserver(schedule);
        for (const node of ancestors) {
          // Only the owner's ancestor chain: never observe transcript subtrees.
          mutation.observe(node, {
            attributes: true,
            attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-hidden', 'dir', 'open',
              'data-babel-split-position'],
            childList: true,
          });
          node.addEventListener('scroll', schedule, { passive: true });
        }
        const inputEvents = ['input', 'select', 'keyup', 'pointerup', 'compositionend'];
        for (const event of inputEvents) element.addEventListener(event, schedule);
        unobserveInput = () => {
          mutation.disconnect();
          resize.unobserve(element);
          if (scrollport && scrollport !== element) resize.unobserve(scrollport);
          for (const node of ancestors) node.removeEventListener('scroll', schedule);
          for (const event of inputEvents) element.removeEventListener(event, schedule);
        };
      }

      function update() {
        frame = null;
        if (disposed || dismissed) return;
        if (latest.current.annotationId !== annotationId || latest.current.reviewActionId !== reviewActionId ||
            !menu.isConnected) { dismiss(); return; }
        const current = readBabelClassicInput(annotationId!, doc);
        if (!current || current.input.reviewActionId !== reviewActionId ||
            !current.row.isConnected || (owner && current.input !== owner)) {
          dismiss(); return;
        }
        owner = current.input;
        const element = current.input.element;
        if (!element?.isConnected) { dismiss(); return; }
        if (input !== element) observeInput(element);
        const anchor = readTagPanelAnchor(current.input, doc);
        if (!anchor) { dismiss(); return; }
        const viewport = tagPanelViewport(doc);
        const viewportWidth = Math.max(0, viewport.right - viewport.left - 16);
        menu.style.visibility = 'hidden';
        menu.style.maxWidth = `${viewportWidth}px`;
        menu.style.minWidth = `${Math.min(180, viewportWidth)}px`;
        menu.style.maxHeight = `${Math.max(0, Math.min(140, viewport.bottom - viewport.top - 16))}px`;
        let bounds = menu.getBoundingClientRect();
        let placement = placeTagPanel(anchor, bounds, viewport);
        menu.style.maxWidth = `${placement.maxWidth}px`;
        menu.style.maxHeight = `${placement.maxHeight}px`;
        // Wrapping or a short available side can change the measured popup size.
        bounds = menu.getBoundingClientRect();
        placement = placeTagPanel(anchor, bounds, viewport);
        menu.style.left = `${placement.left}px`;
        menu.style.top = `${placement.top}px`;
        menu.style.maxWidth = `${placement.maxWidth}px`;
        menu.style.maxHeight = `${placement.maxHeight}px`;
        menu.style.visibility = 'visible';

        const selected = menu.children[latest.current.props.state.highlightedIndex] as HTMLElement | undefined;
        if (selected && !selected.hidden) {
          const itemBounds = selected.getBoundingClientRect();
          const menuBounds = menu.getBoundingClientRect();
          const top = menuBounds.top + menu.clientTop;
          const bottom = top + menu.clientHeight;
          if (itemBounds.top < top) menu.scrollTop -= top - itemBounds.top;
          else if (itemBounds.bottom > bottom) menu.scrollTop += itemBounds.bottom - bottom;
        }
      }

      doc.addEventListener('pointerdown', outsidePointer, true);
      doc.addEventListener('focusin', outsideFocus, true);
      doc.addEventListener('focusout', lostFocus, true);
      doc.addEventListener('selectionchange', schedule);
      view.addEventListener('resize', schedule, { passive: true });
      view.addEventListener('scroll', schedule, { passive: true });
      view.addEventListener('blur', dismiss);
      view.visualViewport?.addEventListener('resize', schedule, { passive: true });
      view.visualViewport?.addEventListener('scroll', schedule, { passive: true });
      // The parent registers/refreshes its input lease in layout effects. Resolve
      // it in the coalesced pre-paint frame, not this child's layout effect.
      schedule();
      return () => {
        if (latest.current.props.state.isOpen) dismiss();
        disposed = true;
        if (frame !== null) view.cancelAnimationFrame(frame);
        if (scheduleRef.current === schedule) scheduleRef.current = null;
        unobserveInput();
        resize.disconnect();
        doc.removeEventListener('pointerdown', outsidePointer, true);
        doc.removeEventListener('focusin', outsideFocus, true);
        doc.removeEventListener('focusout', lostFocus, true);
        doc.removeEventListener('selectionchange', schedule);
        view.removeEventListener('resize', schedule);
        view.removeEventListener('scroll', schedule);
        view.removeEventListener('blur', dismiss);
        view.visualViewport?.removeEventListener('resize', schedule);
        view.visualViewport?.removeEventListener('scroll', schedule);
      };
    }, [open, annotationId, reviewActionId]);

    React.useLayoutEffect(() => { scheduleRef.current?.(); });

    if (!open) return null;
    const stop = (event: PanelPointerEvent) => event.stopPropagation();
    return options.portal(React.createElement('ul', {
      ref: menuRef,
      role: 'listbox',
      'data-babel-classic-tag-panel': '',
      className: 'fixed z-[9999] max-h-[140px] min-w-[180px] overflow-y-auto rounded-md border border-border bg-popover py-1 text-popover-foreground shadow-lg',
      style: { visibility: 'hidden', boxSizing: 'border-box', width: 'max-content', left: 0, top: 0 },
      onPointerDown: stop,
      onPointerUp: stop,
      onMouseDown: (event: PanelPointerEvent) => { event.preventDefault(); event.stopPropagation(); },
      onMouseUp: stop,
      onClick: stop,
      onDoubleClick: stop,
    }, props.state.suggestions.map((suggestion, index) => suggestion.type === 'group'
      ? React.createElement('li', {
        key: `group-${index}`,
        hidden: suggestion.label === 'Tags',
        role: 'presentation',
        className: 'select-none bg-muted px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground',
      }, suggestion.label)
      : React.createElement('li', {
        key: `option-${index}`,
        role: 'option',
        'aria-selected': index === props.state.highlightedIndex,
        className: `cursor-pointer select-none px-3 py-1.5 text-xs ${index === props.state.highlightedIndex
          ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'}`,
        onMouseDown: (event: PanelPointerEvent) => {
          event.preventDefault();
          event.stopPropagation();
          props.onSelect(index);
        },
        onMouseEnter: () => {
          if (props.enableMouseHighlight !== false) props.onHighlightChange?.(index);
        },
      }, React.createElement('span', {
        className: `font-mono font-semibold${suggestion.type && LABEL_COLORS[suggestion.type]
          ? ` ${LABEL_COLORS[suggestion.type]}` : ''}`,
      }, suggestion.label)))));
  };
}
