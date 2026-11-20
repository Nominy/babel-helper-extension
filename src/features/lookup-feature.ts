import { BABEL_TRANSCRIPT_ROW_SELECTOR } from '../core/babel-editor-contract';
import { lookupQuery, runLookup, type LookupState } from '../core/lookup';
import { NATIVE_ROUTE_EVENT, NATIVE_SESSION_EVENT } from '../core/native-session';
import { findTranscriptCard } from '../site/transcript-card';
import { createLookupPanelView, LOOKUP_PANEL_ATTRIBUTE, type LookupPanelView } from '../ui/lookup-panel';

const STORAGE_KEY = 'babel-helper:lookup';
const PAGE_EVENTS = [NATIVE_SESSION_EVENT, NATIVE_ROUTE_EVENT, 'popstate', 'pageshow'];
/** A selection being dragged or extended is looked up once it rests. */
const SETTLE_MS = 220;
const CACHE_SIZE = 60;

/** The part of `chrome.storage.local` the feature uses. */
export type LookupStorage = { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
export interface LookupService {
  enable(): Promise<void>;
  disable(): void;
}

function extensionStorage(): LookupStorage {
  const area = (globalThis as { chrome?: { storage?: { local?: LookupStorage } } }).chrome?.storage?.local;
  if (!area) throw new Error('Extension storage is unavailable');
  return area;
}

/** The sentence of `value` around `[start, end)`: what tells a model which sense of the word is meant. */
function sentenceAround(value: string, start: number, end: number): string {
  const before = value.slice(0, start).search(/[^.!?…]*$/);
  const after = value.slice(end).search(/[.!?…]/);
  return value.slice(Math.max(before, start - 250), after < 0 ? end + 250 : Math.min(end + after + 1, end + 250)).replace(/\s+/g, ' ').trim();
}

/** What is selected in a transcript row: in a Classic or Tiling text box, or in Babel's own editor. */
function readSelection(doc: Document): { text: string; context: string } | null {
  const active = doc.activeElement;
  if (active instanceof HTMLTextAreaElement && active.closest(BABEL_TRANSCRIPT_ROW_SELECTOR)) {
    const { selectionStart: start, selectionEnd: end, value } = active;
    return start === end ? null : { text: value.slice(start, end), context: sentenceAround(value, start, end) };
  }
  const selection = doc.getSelection();
  if (!selection || selection.isCollapsed) return null;
  const anchor = selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode?.parentElement;
  const row = anchor?.closest(BABEL_TRANSCRIPT_ROW_SELECTOR);
  return row ? { text: selection.toString(), context: (row.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 500) } : null;
}

/**
 * The lookup panel: while it is open, a word or name selected in the transcript is looked up at
 * once (spelling, proper names, the project's rules, one sentence). Nothing is sent while the
 * panel is closed.
 */
export function createLookupService(options: { storage?: LookupStorage; fetch?: typeof fetch } = {}): LookupService {
  const fetchFn = options.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init));
  let active = false;
  let storage: LookupStorage;
  let view: LookupPanelView | null = null;
  let open = false;
  let install = '';
  let state: LookupState | null = null;
  let request: AbortController | null = null;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  const cache = new Map<string, LookupState>();
  let card: HTMLElement | null = null;
  let observer: MutationObserver | null = null;
  let checking = false;

  function render(): void {
    if (!active) return;
    card = findTranscriptCard(document);
    view ??= createLookupPanelView(document, actions);
    view.render({ card, open, state });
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
  const save = () => storage.set({ [STORAGE_KEY]: { open, install } });

  async function lookup(text: string, context: string): Promise<void> {
    request?.abort();
    request = null;
    const cached = cache.get(text);
    if (cached) {
      state = cached;
      return render();
    }
    if (!install) {
      install = crypto.randomUUID().replace(/-/g, '');
      void save();
    }
    const controller = request = new AbortController();
    const final = await runLookup(fetchFn, { install, text, context }, next => {
      if (request !== controller) return;
      state = next;
      render();
    }, controller.signal);
    if (request !== controller) return;
    request = null;
    // A complete answer is kept for the task; a refused or broken one is asked again.
    if (final.done && !final.failure && !final.failed.length) {
      cache.set(text, final);
      if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
    }
  }

  function onSelection(): void {
    if (!open || !card) return;
    clearTimeout(settle);
    settle = setTimeout(() => {
      const selected = readSelection(document);
      const text = selected ? lookupQuery(selected.text) : '';
      if (!text || text === state?.text) return;
      void lookup(text, selected!.context);
    }, SETTLE_MS);
  }

  const actions = {
    toggle(next: boolean) {
      open = next;
      if (!open) request?.abort();
      void save();
      render();
      if (open) onSelection();
    },
    lookup(typed: string) {
      const text = lookupQuery(typed);
      if (text) void lookup(text, '');
    },
    copy(text: string) {
      void navigator.clipboard.writeText(text);
    }
  };

  async function enable(): Promise<void> {
    if (active) return;
    active = true;
    const run = ++generation;
    storage = options.storage ?? extensionStorage();
    document.addEventListener('selectionchange', onSelection);
    for (const event of PAGE_EVENTS) window.addEventListener(event, render);
    observer = new MutationObserver(onMutation);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    const stored = (await storage.get(STORAGE_KEY))[STORAGE_KEY] as { open?: unknown; install?: unknown } | undefined;
    if (run !== generation) return;
    open = stored?.open === true;
    install = typeof stored?.install === 'string' ? stored.install : '';
    render();
  }
  function disable(): void {
    if (!active) return;
    active = false;
    generation++;
    clearTimeout(settle);
    request?.abort();
    request = null;
    document.removeEventListener('selectionchange', onSelection);
    for (const event of PAGE_EVENTS) window.removeEventListener(event, render);
    observer?.disconnect();
    observer = null;
    card = null;
    view?.dispose();
    view = null;
  }

  return { enable, disable };
}
