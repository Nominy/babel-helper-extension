/**
 * Babel's transcript card: a row of the transcript column (toolbar and rows) and Babel's own side
 * panel ("Before you submit", or its collapsed strip) on the right. The column is the parent of
 * the wrapper of `[data-transcript-scroll]`; the card is the column's parent and lays its
 * children out in a row. Helper's lookup panel is put in that row as its first child.
 */
export function findTranscriptCard(documentRef: Document = document): HTMLElement | null {
  const column = documentRef.querySelector('[data-transcript-scroll]')?.parentElement?.parentElement;
  const card = column?.parentElement;
  if (!column || !card) return null;
  const view = documentRef.defaultView;
  const style = view?.getComputedStyle(card);
  return style?.display === 'flex' && style.flexDirection === 'row' ? card : null;
}
