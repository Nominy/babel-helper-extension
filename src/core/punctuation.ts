/**
 * The comma check: one segment's text goes through Gold Drafting's AI broker to OpenRouter on the
 * person's own key (saved in Gold Drafting's settings) and comes back with commas added or removed
 * and nothing else changed. Helper sends nothing itself and nothing leaves until the person asks;
 * what is here is Helper's own check of the answer and the caret's place in it.
 */
export const PUNCTUATION_MAX_CHARS = 4000;

// A comma between two digits (5,5) is part of a number, never punctuation; any other comma separates
// like a space, so «воды,сока» and «воды сока» are the same words.
const withoutCommas = (text: string) => text.replace(/(?<!\d),|,(?!\d)/g, ' ').replace(/\s+/g, ' ').trim();

/** Helper's own check of an answer: the two texts are the same but for punctuation commas and the spacing around them. */
export function onlyCommasDiffer(before: string, after: string): boolean {
  return withoutCommas(before) === withoutCommas(after);
}

const isComma = (char: string) => char === ',';
const isSpace = (char: string) => /\s/.test(char);

/**
 * Where a caret at `offset` of `before` stands in `after`, when the two differ only in commas:
 * after the same number of characters that are neither a comma nor whitespace. A caret that stood
 * past the whitespace (or the comma) following that character stays past it where `after` has it.
 */
export function offsetAcrossCommas(before: string, after: string, offset: number): number {
  const end = Math.max(0, Math.min(offset, before.length));
  if (end === 0) return 0;
  let counted = 0;
  let spaces = 0;
  for (let index = 0; index < end; index++) {
    const char = before[index];
    if (isSpace(char)) spaces++;
    else if (!isComma(char)) {
      counted++;
      spaces = 0;
    }
  }
  let position = 0;
  for (; position < after.length && counted > 0; position++) {
    if (!isComma(after[position]) && !isSpace(after[position])) counted--;
  }
  if (spaces > 0) {
    while (position < after.length && spaces > 0 && (isComma(after[position]) || isSpace(after[position]))) {
      if (isSpace(after[position])) spaces--;
      position++;
    }
  } else if (isComma(before[end - 1])) {
    while (position < after.length && isComma(after[position])) position++;
  }
  return position;
}
