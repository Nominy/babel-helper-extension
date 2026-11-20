import {
  APPEAL_MIN_WER, appealFormUrl, buildAppealChanges, formatAppealComment, type AppealChange, type AppealRow
} from '../core/appeal';
import { requestAppealSuggestions, type AppealSuggestItem } from '../core/appeal-suggest';
import { findGuideDocument, readGuideDocument, type GuideDocument } from '../core/guide-library';
import { errorMessage } from '../core/error-message';
import { createAppealPanelView, type AppealPanelItem, type AppealPanelView } from '../ui/appeal-panel';

/** Babel's comparison as the diff bridge reports it once it is ready. */
export type AppealDiff = {
  reviewActionId: string;
  payload: unknown;
  rows: AppealRow[];
  tracks: { id: string; label: string }[];
  /** Comparison speaker → the recording of its lane (`babelComparisonTracks`). */
  speakerTracks: ReadonlyMap<string, string>;
  projectId: string;
  wordErrorRate: number | null;
};

/** The part of `chrome.storage.local` the helper uses. */
export type AppealStorage = { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };

function extensionStorage(): AppealStorage {
  const area = (globalThis as { chrome?: { storage?: { local?: AppealStorage } } }).chrome?.storage?.local;
  if (!area) throw new Error('Extension storage is unavailable');
  return area;
}

type Choice = { point: string; note: string; pointTouched: boolean; noteTouched: boolean; busy: boolean };
type Stored = { email?: unknown; install?: unknown; suggestions?: unknown; guides?: unknown; drafts?: unknown };

const STORAGE_KEY = 'babel-helper:appeal';
const STYLE_ID = 'babel-helper-appeal-marks';
/** Past this length the link may be refused by Google; the comment then travels by clipboard. */
const MAX_FORM_URL = 6000;
const SUGGEST_DELAY_MS = 500;
const FAILURES: Record<string, string> = {
  limit: 'Лимит подсказок на сегодня исчерпан. Пункт и формулировку можно вписать вручную.',
  unconfigured: 'Подсказки сейчас выключены на сервере. Пункт и формулировку можно вписать вручную.',
  upstream: 'Не получилось подобрать формулировку. Попробуйте ↻ или впишите вручную.',
  invalid: 'Сервер не принял запрос подсказки. Впишите пункт и формулировку вручную.',
  network: 'Нет связи с reviewgen.ovh. Впишите пункт и формулировку вручную.'
};

export interface AppealController {
  /** Babel's comparison of the task on the page, or null when there is none to dispute. */
  setDiff(next: AppealDiff | null): void;
  available(): boolean;
  open(): Promise<void>;
  dispose(): void;
}

/**
 * The appeal helper of a feedback page: the reviewer's changes from Babel's comparison, the ones
 * the transcriber disputes with a guide point and a wording each, and the review form opened
 * filled in. Nothing is sent to Google by Helper; the person sends the form.
 */
export function createAppealController(
  options: { document?: Document; fetch?: typeof fetch; storage?: AppealStorage } = {}
): AppealController {
  const doc = options.document ?? document;
  const fetchFn = options.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const storage = options.storage ?? extensionStorage();
  let diff: AppealDiff | null = null;
  let signature = '';
  let changes: AppealChange[] = [];
  let choices = new Map<string, Choice>();
  let guide: GuideDocument | null = null;
  let guideError = '';
  let stored: Stored = {};
  let status = '';
  let open = false;
  let view: AppealPanelView | null = null;
  let suggestTimer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  const email = () => typeof stored.email === 'string' ? stored.email : '';
  const suggestions = () => stored.suggestions !== false;

  async function save(patch: Stored): Promise<void> {
    stored = { ...stored, ...patch };
    await storage.set({ [STORAGE_KEY]: stored });
  }
  function saveDraft(): void {
    if (!diff) return;
    const drafts = { ...(stored.drafts && typeof stored.drafts === 'object' ? stored.drafts as Record<string, unknown> : {}) };
    const draft = [...choices].map(([key, choice]) => ({ key, point: choice.point, note: choice.note }));
    if (draft.length) drafts[diff.reviewActionId] = draft;
    else delete drafts[diff.reviewActionId];
    // The newest twenty tasks keep their picks.
    void save({ drafts: Object.fromEntries(Object.entries(drafts).slice(-20)) });
  }

  /** The signed-in worker's address from Babel's own page data (the worker record beside `phoneNumber`). */
  function pageEmail(): string {
    for (const script of Array.from(doc.querySelectorAll('script:not([src])'))) {
      const match = /phoneNumber\\?":\\?"[^"\\]*\\?",\\?"email\\?":\\?"([^"\\\s]+@[^"\\\s]+)/.exec(script.textContent ?? '');
      if (match) return match[1];
    }
    return '';
  }

  function trackLabel(change: AppealChange): string {
    const trackId = diff?.speakerTracks.get(change.speaker);
    return diff?.tracks.find(track => track.id === trackId)?.label ?? '';
  }
  function label(change: AppealChange): string {
    const seconds = Math.max(0, Math.floor(change.startSeconds ?? 0));
    const where = change.ids.length ? `ID ${change.ids.join(', ')}`
      : `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    return [where, trackLabel(change)].filter(Boolean).join(' · ');
  }

  /** Picked rows are marked by a rule per annotation id, so a re-rendered row keeps its mark. */
  function mark(): void {
    const ids = new Set(changes.filter(change => choices.has(change.key)).flatMap(change => change.rowIds));
    let style = doc.getElementById(STYLE_ID);
    if (!open || !ids.size) return void style?.remove();
    if (!style) {
      style = doc.createElement('style');
      style.id = STYLE_ID;
      doc.documentElement.append(style);
    }
    style.textContent = `${[...ids].map(id => `[data-annotation-id="${CSS.escape(id)}"]`).join(',\n')} { box-shadow: inset 4px 0 0 #d97706 !important; }`;
  }

  function render(): void {
    mark();
    if (!open || !diff) return void view?.hide();
    view ??= createAppealPanelView(doc, actions);
    const items: AppealPanelItem[] = changes.map(change => {
      const choice = choices.get(change.key);
      return { change, label: label(change), selected: Boolean(choice), point: choice?.point ?? '', note: choice?.note ?? '', busy: choice?.busy ?? false };
    });
    view.show({
      items, points: guide?.points ?? [], guideError, wordErrorRate: diff.wordErrorRate, minWordErrorRate: APPEAL_MIN_WER,
      taskId: diff.reviewActionId, email: email(), suggestions: suggestions(), status
    });
  }

  async function loadGuide(projectId: string): Promise<void> {
    const run = generation;
    guideError = '';
    try {
      if (!projectId) throw new Error('Babel names no project for this task');
      const ref = await findGuideDocument(fetchFn, projectId);
      if (!ref) throw new Error('в Библиотеке проекта нет гайда');
      const cached = (stored.guides && typeof stored.guides === 'object' ? stored.guides as Record<string, GuideDocument> : {})[projectId];
      const document = cached?.documentId === ref.documentId && cached.version === ref.version && Array.isArray(cached.points)
        ? cached : await readGuideDocument(fetchFn, projectId, ref);
      if (run !== generation) return;
      guide = document;
      if (document !== cached) void save({ guides: { ...(stored.guides as object | undefined), [projectId]: document } });
    } catch (error) {
      if (run !== generation) return;
      guide = null;
      guideError = errorMessage(error);
    }
    render();
  }

  async function suggest(keys: string[]): Promise<void> {
    const run = generation;
    const wanted = keys.filter(key => choices.has(key));
    if (!wanted.length || !diff) return;
    let install = typeof stored.install === 'string' ? stored.install : '';
    if (!install) {
      install = crypto.randomUUID().replace(/-/g, '');
      await save({ install });
    }
    const points = guide?.points ?? [];
    for (let start = 0; start < wanted.length; start += 20) {
      const batch = wanted.slice(start, start + 20);
      const items: AppealSuggestItem[] = batch.flatMap(key => {
        const change = changes.find(entry => entry.key === key), choice = choices.get(key);
        if (!change || !choice) return [];
        const chosen = choice.pointTouched ? points.find(point => point.id === choice.point) : undefined;
        return [{ key, kind: change.kind, before: change.before, after: change.after, detail: change.detail,
          ...(chosen ? { point: chosen.id, excerpt: chosen.text } : {}) }];
      });
      const outcome = await requestAppealSuggestions(fetchFn, { install, points: points.map(({ id, title }) => ({ id, title })), items });
      if (run !== generation) return;
      for (const key of batch) {
        const choice = choices.get(key);
        if (choice) choice.busy = false;
      }
      if (!outcome.ok) {
        status = FAILURES[outcome.reason];
        break;
      }
      status = '';
      for (const answer of outcome.items) {
        const choice = choices.get(answer.key);
        if (!choice) continue;
        if (!choice.pointTouched && answer.point) choice.point = answer.point;
        if (!choice.noteTouched) choice.note = answer.note;
      }
    }
    // A failed request leaves the later batches unasked.
    for (const key of wanted) {
      const choice = choices.get(key);
      if (choice && !pending.has(key)) choice.busy = false;
    }
    saveDraft();
    render();
  }
  /** Picks made in quick succession go in one request. */
  const pending = new Set<string>();
  function queue(key: string): void {
    const choice = choices.get(key);
    if (!choice || !suggestions()) return;
    choice.busy = true;
    pending.add(key);
    clearTimeout(suggestTimer);
    suggestTimer = setTimeout(() => {
      const keys = [...pending];
      pending.clear();
      void suggest(keys);
    }, SUGGEST_DELAY_MS);
  }

  function entries() {
    return changes.filter(change => choices.has(change.key)).map(change => {
      const choice = choices.get(change.key)!;
      return { ids: change.ids, startSeconds: change.startSeconds, point: choice.point || null, note: choice.note };
    });
  }
  /** What stops the form from being filled, in the person's words; empty when nothing does. */
  function missing(): string {
    if (!choices.size) return 'Отметьте хотя бы одну правку.';
    if ([...choices.values()].some(choice => choice.busy)) return 'Подождите, формулировки ещё подбираются.';
    if ([...choices.values()].some(choice => !choice.note.trim())) return 'У отмеченной правки нет формулировки.';
    return '';
  }

  const actions = {
    toggle(key: string, selected: boolean) {
      if (selected) {
        choices.set(key, { point: '', note: '', pointTouched: false, noteTouched: false, busy: false });
        queue(key);
      } else {
        choices.delete(key);
      }
      status = '';
      saveDraft();
      render();
    },
    setPoint(key: string, point: string) {
      const choice = choices.get(key);
      if (!choice) return;
      choice.point = point;
      choice.pointTouched = Boolean(point);
      // A point chosen by hand gets a wording for that point, unless the wording is the person's own.
      if (point && !choice.noteTouched) queue(key);
      saveDraft();
      render();
    },
    setNote(key: string, note: string) {
      const choice = choices.get(key);
      if (!choice) return;
      choice.note = note;
      choice.noteTouched = Boolean(note.trim());
      saveDraft();
      render();
    },
    reword(key: string) {
      const choice = choices.get(key);
      if (!choice) return;
      choice.noteTouched = false;
      queue(key);
      render();
    },
    setEmail(value: string) {
      void save({ email: value });
    },
    setSuggestions(enabled: boolean) {
      void save({ suggestions: enabled }).then(render);
    },
    locate(key: string) {
      const id = changes.find(change => change.key === key)?.rowIds[0];
      const row = id ? doc.querySelector(`[data-annotation-id="${CSS.escape(id)}"]`) : null;
      if (row) row.scrollIntoView({ block: 'center' });
      else { status = 'На странице нет строки для этой правки: сегмент есть только в другой версии.'; render(); }
    },
    openForm() {
      status = missing() || (email() ? '' : 'Впишите почту, с которой вы входите в Babel.');
      if (status || !diff) return render();
      const comment = formatAppealComment(entries());
      let url = appealFormUrl({ taskId: diff.reviewActionId, comment, email: email() });
      if (url.length > MAX_FORM_URL) {
        url = appealFormUrl({ taskId: diff.reviewActionId, comment: '', email: email() });
        void navigator.clipboard.writeText(comment);
        status = 'Комментарий длинный и в ссылку не поместился: он скопирован, вставьте его в поле «Комментарии к заданию».';
      } else {
        status = 'Форма открыта в новой вкладке. Проверьте её и нажмите «Отправить».';
      }
      // Google keeps a signed-in person's unsent answers; with an older draft it asks which to use.
      status += ' Если Google спросит про черновик, выберите «Продолжить».';
      window.open(url, '_blank', 'noopener');
      render();
    },
    copyComment() {
      status = missing();
      if (!status) {
        void navigator.clipboard.writeText(formatAppealComment(entries()));
        status = 'Текст комментария скопирован.';
      }
      render();
    },
    close() {
      open = false;
      render();
    }
  };

  /** Alt+click on a row picks or drops its change and shows it in the list. */
  function onClick(event: MouseEvent): void {
    if (!open || !event.altKey || !(event.target instanceof Element)) return;
    const id = event.target.closest('[data-annotation-id]')?.getAttribute('data-annotation-id');
    const change = id ? changes.find(entry => entry.rowIds.includes(id)) : undefined;
    if (!change) return;
    event.preventDefault();
    event.stopPropagation();
    actions.toggle(change.key, !choices.has(change.key));
    view?.reveal(change.key);
  }
  doc.addEventListener('click', onClick, true);

  return {
    /** Babel's comparison of the task on the page, or null when there is none to dispute. */
    setDiff(next: AppealDiff | null): void {
      const nextSignature = next ? `${next.reviewActionId}\n${JSON.stringify(next.payload)}\n${next.rows.map(row => row.id).join(',')}` : '';
      if (nextSignature === signature) return;
      const sameTask = Boolean(next && diff && next.reviewActionId === diff.reviewActionId);
      signature = nextSignature;
      diff = next;
      generation++;
      changes = next ? buildAppealChanges(next.payload, next.rows, next.reviewActionId) : [];
      const known = new Set(changes.map(change => change.key));
      choices = sameTask ? new Map([...choices].filter(([key]) => known.has(key))) : new Map();
      if (!next) open = false;
      if (!sameTask) { guide = null; status = ''; }
      render();
    },
    available: () => Boolean(diff),
    async open(): Promise<void> {
      if (!diff) return;
      const run = ++generation;
      stored = ((await storage.get(STORAGE_KEY))[STORAGE_KEY] as Stored | undefined) ?? {};
      if (run !== generation || !diff) return;
      if (!email()) stored.email = pageEmail();
      const drafts = stored.drafts && typeof stored.drafts === 'object' ? stored.drafts as Record<string, unknown> : {};
      const draft = drafts[diff.reviewActionId];
      if (!choices.size && Array.isArray(draft)) {
        const known = new Set(changes.map(change => change.key));
        for (const entry of draft) {
          if (typeof entry?.key !== 'string' || !known.has(entry.key)) continue;
          const point = typeof entry.point === 'string' ? entry.point : '', note = typeof entry.note === 'string' ? entry.note : '';
          // A restored pick is the person's: no suggestion replaces it.
          choices.set(entry.key, { point, note, pointTouched: Boolean(point), noteTouched: Boolean(note), busy: false });
        }
      }
      open = true;
      render();
      if (!guide) void loadGuide(diff.projectId);
    },
    dispose(): void {
      doc.removeEventListener('click', onClick, true);
      clearTimeout(suggestTimer);
      generation++;
      open = false;
      doc.getElementById(STYLE_ID)?.remove();
      view?.dispose();
      view = null;
    }
  };
}
