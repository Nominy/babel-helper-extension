/**
 * Where each word of Babel's Diff View text sits in the turn's own text.
 *
 * In Diff View a turn shows its words compared with another version: words of both sides in one
 * line, the other side's marked by status. Babel's editor (module 88307, `it`) maps an Alt-press
 * on such a word to a position in the turn's text this way, and Helper uses the same rule so a
 * word means the same position in both. Ported from that code, not redesigned:
 *  - the text is compared in NFKC form, grapheme by grapheme, and positions are mapped back to
 *    the raw text;
 *  - a word of the other side is not in this text: it sits where the previous word ended;
 *  - any other word is searched from where the previous one ended, by its value or its
 *    reference value, and only as a whole word (not glued to letters or digits on either side,
 *    except in scripts written without spaces);
 *  - a tag whose value starts with `*` is searched from where the search for the previous found word began.
 */
export interface DiffWord {
  value: string;
  status: string;
  kind?: string;
  referenceValue?: string | null;
}

const WORD_CHARACTER = /[\p{L}\p{M}\p{N}]/u;
/** Scripts written without spaces (Thai, Myanmar, Khmer, kana, CJK…): a word there never needs a boundary. */
const NO_SPACE_SCRIPTS: readonly (readonly [number, number])[] = [
  [3584, 3839], [4096, 4255], [6016, 6143], [12352, 12543], [13312, 40959], [63744, 64255], [65382, 65439], [131072, 262143]
];

const noSpaceScript = (character: string) => {
  const code = character.codePointAt(0) ?? -1;
  return NO_SPACE_SCRIPTS.some(([from, to]) => code >= from && code <= to);
};
const wordCharacter = (character: string) => {
  const code = character.codePointAt(0);
  return code !== undefined && WORD_CHARACTER.test(String.fromCodePoint(code));
};
/** Two neighbouring characters belong to one word. */
const joined = (left: string, right: string) =>
  Boolean(left && right) && !noSpaceScript(left) && !noSpaceScript(right) && wordCharacter(left) && wordCharacter(right);

function findWhole(text: string, word: string, from: number): number {
  let at = text.indexOf(word, from);
  while (at !== -1 && (joined(text.charAt(at - 1), text.charAt(at)) ||
      joined(text.charAt(at + word.length - 1), text.charAt(at + word.length)))) {
    at = text.indexOf(word, at + 1);
  }
  return at;
}

// Chrome has had Intl.Segmenter since 87; Babel's fallback to code points never runs there.
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const splitGraphemes = (text: string): string[] => Array.from(graphemes.segment(text), part => part.segment);

/** The NFKC form of `raw`, and for each of its positions the position in `raw` it came from. */
function normalized(raw: string): { text: string; rawIndex: number[] } {
  let text = '';
  const rawIndex: number[] = [];
  let at = 0;
  for (const grapheme of splitGraphemes(raw)) {
    const form = grapheme.normalize('NFKC');
    for (let index = 0; index < form.length; index++) rawIndex.push(at);
    text += form;
    at += grapheme.length;
  }
  rawIndex.push(at);
  return { text, rawIndex };
}

/** For each word, its position in `content` (UTF-16 offset into the raw text). */
export function diffWordOffsets(words: readonly DiffWord[], otherSideStatus: string, content: string): number[] {
  const { text, rawIndex } = normalized(content);
  let end = 0;
  // Where the search for the last found word began.
  let previousFrom = 0;
  return words.map(word => {
    if (word.status === otherSideStatus) return rawIndex[end] ?? 0;
    const from = word.kind === 'tag' && word.value.startsWith('*') ? previousFrom : end;
    for (const candidate of [word.value, word.referenceValue]) {
      if (!candidate) continue;
      const at = findWhole(text, candidate, from);
      if (at === -1) continue;
      previousFrom = end;
      end = Math.max(end, at + candidate.length);
      return rawIndex[at] ?? 0;
    }
    return rawIndex[end] ?? 0;
  });
}
