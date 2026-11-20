import {
  FAULT_REPORT_ATTRIBUTE, FAULT_REQUEST_EVENT, faultFormUrl, parseFaultRequest, type FaultMark, type FaultRequest
} from '../core/fault-report';
import { NATIVE_ROUTE_EVENT, NATIVE_SESSION_ATTRIBUTE, NATIVE_SESSION_EVENT, parseNativeSessionPublication } from '../core/native-session';
import { createFaultView, type FaultView } from '../ui/fault-report';

const STORAGE_KEY = 'babel-helper:fault-report';
const PAGE_EVENTS = [NATIVE_SESSION_EVENT, NATIVE_ROUTE_EVENT, 'popstate', 'pageshow'];

/** The part of `chrome.storage.local` the feature uses. */
export type FaultStorage = { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
type Stored = { marks: Record<string, FaultMark>; formOpened: string[] };

function extensionStorage(): FaultStorage {
  const area = (globalThis as { chrome?: { storage?: { local?: FaultStorage } } }).chrome?.storage?.local;
  if (!area) throw new Error('Extension storage is unavailable');
  return area;
}

/** The task Babel shows on this page, or '' on a page without one. */
function pageTask(): string {
  const fromUrl = new URLSearchParams(window.location.search || '').get('reviewActionId') || '';
  if (fromUrl) return fromUrl;
  const session = parseNativeSessionPublication(document.documentElement.getAttribute(NATIVE_SESSION_ATTRIBUTE), window.location.href);
  return session?.status === 'ready' ? session.reviewActionId : '';
}

function readStored(value: unknown): Stored {
  const stored = value && typeof value === 'object' ? value as Partial<Stored> : {};
  const marks: Record<string, FaultMark> = {};
  for (const [id, mark] of Object.entries(stored.marks && typeof stored.marks === 'object' ? stored.marks : {})) {
    if (mark && typeof mark === 'object' && mark.reviewActionId === id && typeof mark.reason === 'string') marks[id] = mark;
  }
  return { marks, formOpened: Array.isArray(stored.formOpened) ? stored.formOpened.filter(id => typeof id === 'string' && id in marks) : [] };
}

export interface FaultReportService {
  enable(): Promise<void>;
  disable(): void;
}

/**
 * A faulty task ("Брак в задании"): a row's menu marks the task with a cause while it is being
 * worked on; once the worker has left the task, a card offers Babel's form filled in. The mark
 * lives in extension storage, so it survives the task being submitted and the page changing.
 * It runs on every dashboard page, not only on tasks: the card appears after the task is left.
 */
export function createFaultReportService(options: { storage?: FaultStorage } = {}): FaultReportService {
  let active = false;
  let storage: FaultStorage;
  let view: FaultView | null = null;
  let stored: Stored = { marks: {}, formOpened: [] };
  let generation = 0;

  async function save(next: Stored): Promise<void> {
    stored = next;
    render();
    await storage.set({ [STORAGE_KEY]: next });
  }
  function without(reviewActionId: string): Stored {
    const marks = { ...stored.marks };
    delete marks[reviewActionId];
    return { marks, formOpened: stored.formOpened.filter(id => id !== reviewActionId) };
  }

  const actions = {
    mark(request: FaultRequest, reason: string, level: number) {
      void save({ ...stored, marks: { ...stored.marks, [request.reviewActionId]: { ...request, level, reason, markedAt: Date.now() } } });
    },
    edit(mark: FaultMark) {
      view?.ask(mark, mark);
    },
    remove(reviewActionId: string) {
      void save(without(reviewActionId));
    },
    openForm(mark: FaultMark) {
      window.open(faultFormUrl(mark), '_blank', 'noopener');
      if (!stored.formOpened.includes(mark.reviewActionId)) void save({ ...stored, formOpened: [...stored.formOpened, mark.reviewActionId] });
    },
    done(reviewActionId: string) {
      void save(without(reviewActionId));
    }
  };

  function render(): void {
    if (!active) return;
    view ??= createFaultView(document, actions);
    const task = pageTask();
    const current = task ? stored.marks[task] : undefined;
    if (current) return view.show({ kind: 'current', mark: current });
    // The task the worker marked first is offered first.
    const pending = Object.values(stored.marks).sort((left, right) => left.markedAt - right.markedAt);
    view.show(pending.length
      ? { kind: 'pending', mark: pending[0], more: pending.length - 1, formOpened: stored.formOpened.includes(pending[0].reviewActionId) }
      : null);
  }

  function onRequest(event: Event): void {
    const request = parseFaultRequest((event as CustomEvent).detail);
    if (!active || !request) return;
    view ??= createFaultView(document, actions);
    view.ask(request, stored.marks[request.reviewActionId] ?? null);
  }

  async function enable(): Promise<void> {
    if (active) return;
    active = true;
    const run = ++generation;
    storage = options.storage ?? extensionStorage();
    document.documentElement.setAttribute(FAULT_REPORT_ATTRIBUTE, 'true');
    window.addEventListener(FAULT_REQUEST_EVENT, onRequest);
    for (const event of PAGE_EVENTS) window.addEventListener(event, render);
    const loaded = readStored((await storage.get(STORAGE_KEY))[STORAGE_KEY]);
    if (run !== generation) return;
    stored = loaded;
    render();
  }
  function disable(): void {
    if (!active) return;
    active = false;
    generation++;
    document.documentElement.removeAttribute(FAULT_REPORT_ATTRIBUTE);
    window.removeEventListener(FAULT_REQUEST_EVENT, onRequest);
    for (const event of PAGE_EVENTS) window.removeEventListener(event, render);
    view?.dispose();
    view = null;
  }

  return { enable, disable };
}
