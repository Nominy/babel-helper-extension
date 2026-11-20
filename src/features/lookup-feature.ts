import {
  emptyLookup, lookupQuery, lookupSuggestions, runLookup, sentenceAround, type LookupState, type LookupSuggestion
} from '../core/lookup';
import { NATIVE_ROUTE_EVENT, NATIVE_SESSION_EVENT } from '../core/native-session';
import type { ShortcutSettings } from '../core/shortcuts';
import { findTranscriptCard } from '../site/transcript-card';
import { createLookupPanelView, LOOKUP_PANEL_ATTRIBUTE, type LookupPanelView } from '../ui/lookup-panel';

const STORAGE_KEY = 'babel-helper:lookup';
const PAGE_EVENTS = [NATIVE_SESSION_EVENT, NATIVE_ROUTE_EVENT, 'popstate', 'pageshow'];
const CACHE_SIZE = 60;

/** The part of `chrome.storage.local` the feature uses. */
export type LookupStorage = { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };

/** The part of a row's editor the lookup needs: read what is there now, replace it, give focus back. */
export type LookupEditor = {
  readonly isConnected: boolean;
  readonly value: string;
  replaceValue(text: string, options: { start: number; end: number; focus: boolean }): boolean;
  setSelectionRange(start: number, end: number): boolean;
  focus(): boolean;
};
/** The selection the shortcut was pressed on: `[start, end)` of `value` in `editor`. */
export type LookupTarget = { editor: LookupEditor; value: string; start: number; end: number };

export interface LookupService {
  enable(): Promise<void>;
  disable(): void;
  /** Looks up the selection and offers to replace it. False when it is not a word or short name. */
  request(target: LookupTarget): boolean;
}

function extensionStorage(): LookupStorage {
  const area = (globalThis as { chrome?: { storage?: { local?: LookupStorage } } }).chrome?.storage?.local;
  if (!area) throw new Error('Extension storage is unavailable');
  return area;
}

/**
 * The lookup panel. A shortcut pressed on a selection in the transcript opens the panel and looks
 * the selection up; Enter puts the chosen suggestion in its place and closes the panel. The strip
 * opens the panel by hand for a typed word. Nothing is sent until one of the two happens.
 */
export function createLookupService(options: {
  storage?: LookupStorage;
  fetch?: typeof fetch;
  /** The user's key bindings, for the panel's own actions. */
  getShortcuts(): ShortcutSettings | undefined;
}): LookupService {
  const fetchFn = options.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init));
  let active = false;
  let storage: LookupStorage;
  let view: LookupPanelView | null = null;
  let open = false;
  let install = '';
  let state: LookupState | null = null;
  let target: LookupTarget | null = null;
  let highlight = 0;
  /** Enter was pressed on the model's suggestion before it arrived: it is applied when it does. */
  let armed = false;
  let status = '';
  let request: AbortController | null = null;
  let generation = 0;
  const cache = new Map<string, LookupState>();
  let card: HTMLElement | null = null;
  let observer: MutationObserver | null = null;
  let checking = false;

  const suggestions = (): LookupSuggestion[] => state ? lookupSuggestions(state) : [];
  function render(): void {
    if (!active) return;
    card = findTranscriptCard(document);
    view ??= createLookupPanelView(document, actions, options.getShortcuts);
    view.render({ card, open, state, suggestions: suggestions(), highlight, armed, replaces: Boolean(target), status });
  }
  /** Babel builds the card after the page event and rebuilds it for the next task: the panel follows it. */
  function onMutation(): void {
    if (checking) return;
    checking = true;
    queueMicrotask(() => {
      checking = false;
      const current = findTranscriptCard(document);
      // A new card, or the same card after React put its own children back without the panel.
      if (active && (current !== card || (current && !current.firstElementChild?.hasAttribute(LOOKUP_PANEL_ATTRIBUTE)))) render();
    });
  }

  function close(restore: boolean): void {
    request?.abort();
    request = null;
    open = false;
    armed = false;
    status = '';
    const last = target;
    target = null;
    render();
    // The caret goes back where the person left it.
    if (restore && last?.editor.isConnected && last.editor.focus()) last.editor.setSelectionRange(last.start, last.end);
  }

  function apply(text: string): void {
    if (!target) {
      void navigator.clipboard.writeText(text);
      status = 'Скопировано.';
      return render();
    }
    const { editor, value, start, end } = target;
    if (!editor.isConnected || editor.value !== value) {
      status = 'Текст сегмента изменился. Выделите слово заново.';
      armed = false;
      return render();
    }
    if (text !== value.slice(start, end)) {
      const cursor = start + text.length;
      if (!editor.replaceValue(`${value.slice(0, start)}${text}${value.slice(end)}`, { start: cursor, end: cursor, focus: true })) {
        status = 'Babel не принял замену. Впишите слово вручную.';
        armed = false;
        return render();
      }
      target = null;
    }
    close(true);
  }

  /** New facts about the lookup on screen: an armed Enter fires, a lost first choice hands over to the next. */
  function settle(): void {
    const list = suggestions();
    if (armed && state?.replacement) {
      armed = false;
      return apply(state.replacement);
    }
    if (armed && list[0]?.source !== 'model') armed = false;
    if (highlight >= list.length) highlight = Math.max(0, list.length - 1);
    render();
  }

  async function lookup(text: string, context: string): Promise<void> {
    request?.abort();
    request = null;
    highlight = 0;
    armed = false;
    status = '';
    const cached = cache.get(`${text}\n${context}`);
    if (cached) {
      state = cached;
      return render();
    }
    if (!install) {
      install = crypto.randomUUID().replace(/-/g, '');
      void storage.set({ [STORAGE_KEY]: { install } });
    }
    // The first choice has its place before anything arrives, so an early Enter waits for it.
    state = emptyLookup(text);
    render();
    const controller = request = new AbortController();
    const final = await runLookup(fetchFn, { install, text, context }, next => {
      if (request !== controller) return;
      state = next;
      settle();
    }, controller.signal);
    if (request !== controller) return;
    request = null;
    // A complete answer is kept for the page; a refused or broken one is asked again.
    if (final.done && !final.failure && !final.failed.length) {
      cache.set(`${text}\n${context}`, final);
      if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
    }
  }

  const actions = {
    toggle(next: boolean) {
      if (!next) return close(true);
      open = true;
      target = null;
      render();
      view?.focusField();
    },
    lookup(typed: string) {
      const text = lookupQuery(typed);
      if (!text) return;
      // A typed word is not tied to a place in the transcript: its suggestions are copied.
      target = null;
      void lookup(text, '');
    },
    apply,
    move(step: number) {
      const count = suggestions().length;
      if (!count) return;
      highlight = (highlight + step + count) % count;
      armed = false;
      render();
    },
    confirm() {
      const chosen = suggestions()[highlight];
      if (!chosen) return;
      if (chosen.text !== null) return apply(chosen.text);
      armed = true;
      render();
    },
    cancel() {
      close(true);
    }
  };

  async function enable(): Promise<void> {
    if (active) return;
    active = true;
    const run = ++generation;
    storage = options.storage ?? extensionStorage();
    for (const event of PAGE_EVENTS) window.addEventListener(event, render);
    observer = new MutationObserver(onMutation);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    const stored = (await storage.get(STORAGE_KEY))[STORAGE_KEY] as { install?: unknown } | undefined;
    if (run !== generation) return;
    install = typeof stored?.install === 'string' ? stored.install : '';
    render();
  }
  function disable(): void {
    if (!active) return;
    active = false;
    generation++;
    request?.abort();
    request = null;
    for (const event of PAGE_EVENTS) window.removeEventListener(event, render);
    observer?.disconnect();
    observer = null;
    card = null;
    open = false;
    target = null;
    view?.dispose();
    view = null;
  }

  return {
    enable,
    disable,
    request(next) {
      const text = lookupQuery(next.value.slice(next.start, next.end));
      if (!active || !text || !findTranscriptCard(document)) return false;
      // The selection is replaced as a whole, so it is looked up as selected, edges included.
      target = next;
      open = true;
      state = null;
      render();
      view?.focusPanel();
      void lookup(text, sentenceAround(next.value, next.start, next.end));
      return true;
    }
  };
}
