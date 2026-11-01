import { readBabelTranscriptBindings } from '@nominy/babel-babel-runtime';

/** Babel's quick-region text box (opened when a region is drawn on the waveform). */
export const QUICK_REGION_TEXTAREA_SELECTOR = 'textarea[placeholder^="Enter text for this region"]';

export interface QuickRegionTagContext {
  type: string;
  open: string;
  close: string;
}

export const STYLE_TAG_CONTEXT: QuickRegionTagContext = { type: 'style', open: '<', close: '>' };

export interface QuickRegionVocabulary {
  bracketTags: string[];
  styleTags: string[];
  curlyTags: string[];
  openMap: Map<string, QuickRegionTagContext>;
  stopSet: Set<string>;
}

/** Tag names and bracket pairs from Babel's current transcript; null when unavailable or read-only. */
export function readQuickRegionVocabulary(documentRef: Document = document): QuickRegionVocabulary | null {
  const bindings = readBabelTranscriptBindings(documentRef);
  if (!bindings || bindings.readOnly) return null;
  const { vocabulary, tagOptions } = (bindings.transcript ?? {}) as {
    vocabulary?: { bracketTypes: Array<{ open: string; close: string }> };
    tagOptions?: { bracket: Array<{ name: string }>; style: Array<{ name: string }>; curly: Array<{ name: string }> };
  };
  if (!vocabulary || !tagOptions) return null;
  const names = (options: Array<{ name: string }> = []) =>
    [...new Set(options.map((option) => option.name))].sort((a, b) => a.localeCompare(b));
  const contexts: QuickRegionTagContext[] = [
    ...vocabulary.bracketTypes.map(({ open, close }) => ({ type: 'bracket', open, close })),
    STYLE_TAG_CONTEXT,
    { type: 'curly', open: '{', close: '}' }
  ];
  return {
    bracketTags: names(tagOptions.bracket),
    styleTags: names(tagOptions.style),
    curlyTags: names(tagOptions.curly).map((name) => `${name.replace(/:\s*$/, '')}: `),
    openMap: new Map(contexts.map((context) => [context.open, context])),
    stopSet: new Set(contexts.map((context) => context.close))
  };
}
