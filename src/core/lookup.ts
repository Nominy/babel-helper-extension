/**
 * The lookup of a selected word or name (`POST /api/helper/lookup` on the review backend): a
 * spelling correction, the proper-name form, what the project's rules say and one sentence from a
 * model, each sent as soon as its source answers. Pure apart from the `fetch` it is given.
 */
export const LOOKUP_URL = 'https://reviewgen.ovh/api/helper/lookup';
export const LOOKUP_MAX_CHARS = 80;
const LOOKUP_MAX_WORDS = 6;

export type LookupRule = { slug: string; title: string; section: string; url: string; excerpt: string };
export type LookupName = { title: string; url: string };
export type LookupSource = 'speller' | 'wikipedia' | 'rules' | 'model';

export type LookupEvent =
  | { type: 'spelling'; suggestions: string[] }
  | { type: 'names'; suggestion: string | null; titles: LookupName[] }
  | { type: 'rules'; rules: LookupRule[] }
  | { type: 'answer'; delta: string }
  | { type: 'error'; source: LookupSource; reason: string }
  | { type: 'done'; remaining: number | null };

/** What is known about one lookup so far; `null` parts have not answered yet. */
export type LookupState = {
  text: string;
  spelling: string[] | null;
  names: { suggestion: string | null; titles: LookupName[] } | null;
  rules: LookupRule[] | null;
  answer: string;
  failed: LookupSource[];
  /** The request as a whole was refused or lost; nothing more will arrive. */
  failure: 'limit' | 'unconfigured' | 'invalid' | 'network' | '';
  done: boolean;
};

export const emptyLookup = (text: string): LookupState =>
  ({ text, spelling: null, names: null, rules: null, answer: '', failed: [], failure: '', done: false });

/**
 * A selection worth looking up, or '' : one to six words with a letter in them, at most 80
 * characters, without the punctuation and tag brackets around them.
 */
export function lookupQuery(selection: string): string {
  const text = selection.replace(/\s+/g, ' ').trim().replace(/^[\s.,;:!?…"«»“”()[\]{}<>—–-]+|[\s.,;:!?…"«»“”()[\]{}<>—–-]+$/g, '');
  if (text.length < 2 || text.length > LOOKUP_MAX_CHARS || !/\p{L}/u.test(text)) return '';
  return text.split(' ').length > LOOKUP_MAX_WORDS ? '' : text;
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
const text = (value: unknown): string => typeof value === 'string' ? value : '';

/** One stream event as the backend sends it, or null for anything else. */
export function parseLookupEvent(value: unknown): LookupEvent | null {
  if (!value || typeof value !== 'object') return null;
  const event = value as Record<string, unknown>;
  switch (event.type) {
    case 'spelling': return { type: 'spelling', suggestions: strings(event.suggestions) };
    case 'names': return {
      type: 'names', suggestion: typeof event.suggestion === 'string' ? event.suggestion : null,
      titles: (Array.isArray(event.titles) ? event.titles : []).filter(entry => entry && typeof entry.title === 'string')
        .map(entry => ({ title: entry.title as string, url: text(entry.url) }))
    };
    case 'rules': return {
      type: 'rules', rules: (Array.isArray(event.rules) ? event.rules : []).filter(entry => entry && typeof entry.title === 'string')
        .map(entry => ({ slug: text(entry.slug), title: entry.title as string, section: text(entry.section), url: text(entry.url), excerpt: text(entry.excerpt) }))
    };
    case 'answer': return typeof event.delta === 'string' ? { type: 'answer', delta: event.delta } : null;
    case 'error': return ['speller', 'wikipedia', 'rules', 'model'].includes(event.source as string)
      ? { type: 'error', source: event.source as LookupSource, reason: text(event.reason) } : null;
    case 'done': return { type: 'done', remaining: typeof event.remaining === 'number' ? event.remaining : null };
    default: return null;
  }
}

export function applyLookupEvent(state: LookupState, event: LookupEvent): LookupState {
  switch (event.type) {
    case 'spelling': return { ...state, spelling: event.suggestions };
    case 'names': return { ...state, names: { suggestion: event.suggestion, titles: event.titles } };
    case 'rules': return { ...state, rules: event.rules };
    case 'answer': return { ...state, answer: state.answer + event.delta };
    case 'error': return { ...state, failed: state.failed.includes(event.source) ? state.failed : [...state.failed, event.source] };
    case 'done': return { ...state, done: true };
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Runs one lookup and reports the state after every event. The promise settles when the stream
 * ends, is aborted through `signal`, or the request is refused.
 */
export async function runLookup(
  fetchFn: Fetch, request: { install: string; text: string; context: string }, onState: (state: LookupState) => void, signal: AbortSignal
): Promise<LookupState> {
  let state = emptyLookup(request.text);
  const fail = (failure: LookupState['failure']) => {
    state = { ...state, failure, done: true };
    onState(state);
    return state;
  };
  let response: Response;
  try {
    response = await fetchFn(LOOKUP_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, credentials: 'omit', cache: 'no-store', signal,
      body: JSON.stringify({ install: request.install, text: request.text, ...(request.context ? { context: request.context.slice(0, 500) } : {}) })
    });
  } catch {
    return signal.aborted ? state : fail('network');
  }
  if (response.status === 429) return fail('limit');
  if (response.status === 503) return fail('unconfigured');
  if (response.status === 400) return fail('invalid');
  if (!response.ok || !response.body) return fail('network');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line.startsWith('data:')) continue;
        let event: LookupEvent | null = null;
        try { event = parseLookupEvent(JSON.parse(line.slice(5))); } catch { /* not an event of ours */ }
        if (!event) continue;
        state = applyLookupEvent(state, event);
        onState(state);
      }
    }
  } catch {
    return signal.aborted ? state : fail('network');
  }
  // A stream that ended without `done` was cut off.
  return state.done ? state : fail('network');
}
