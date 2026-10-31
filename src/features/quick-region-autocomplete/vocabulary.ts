import { readBabelTranscriptBindings } from '@nominy/babel-babel-runtime';

/** Babel's quick-region text box (opened when a region is drawn on the waveform). */
export const QUICK_REGION_TEXTAREA_SELECTOR = 'textarea[placeholder^="Enter text for this region"]';

export interface QuickRegionVocabulary {
  bracketTags: string[];
  styleTags: string[];
  curlyTags: string[];
  openMap: Map<string, { type: string; open: string; close: string }>;
  stopSet: Set<string>;
}

/** Tag names and bracket pairs from Babel's current transcript; null when unavailable or read-only. */
export function readQuickRegionVocabulary(documentRef: Document = document): QuickRegionVocabulary | null {
  const bindings = readBabelTranscriptBindings(documentRef);
  if (!bindings || bindings.readOnly) return null;
  const config = bindings.transcript as {
    vocabulary?: { bracketTypes: Array<{ open: string; close: string }> };
    tagOptions?: { bracket: Array<{ name: string }>; style: Array<{ name: string }>; curly: Array<{ name: string }> };
  };
  if (!config?.vocabulary || !config?.tagOptions) return null;
  const { vocabulary, tagOptions } = config;
  const names = (options: Array<{ name: string }> = []) =>
    [...new Set(options.map((option) => option.name))].sort((a, b) => a.localeCompare(b));
  const bracketTags = names(tagOptions.bracket);
  const styleTags = names(tagOptions.style);
  const curlyTags = names(tagOptions.curly).map((name) => `${name.replace(/:\s*$/, '')}: `);
  const openMap = new Map<string, { type: string; open: string; close: string }>();
  const stopSet = new Set<string>();
  for (const { open, close } of vocabulary.bracketTypes) {
    openMap.set(open, { type: 'bracket', open, close });
    stopSet.add(close);
  }
  openMap.set('<', { type: 'style', open: '<', close: '>' });
  openMap.set('{', { type: 'curly', open: '{', close: '}' });
  stopSet.add('>');
  stopSet.add('}');
  return { bracketTags, styleTags, curlyTags, openMap, stopSet };
}
