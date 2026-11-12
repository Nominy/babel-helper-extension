export const TILING_LAYOUT_EVENT = 'babel-helper:tiling-layout';
const TILING_ROOT_SELECTOR = '[data-babel-tiling]';
const TILING_PANE_SELECTOR = '[data-babel-tiling-pane]';

/** Explicit navigation may reveal a hidden pane; passive playback must not. */
export function revealTilingRow(row: Element): boolean {
  const pane = row.closest<HTMLElement>(TILING_PANE_SELECTOR);
  if (!pane || !pane.hidden) return true;
  const root = pane.closest<HTMLElement>(TILING_ROOT_SELECTOR);
  const view = row.ownerDocument.defaultView;
  if (!root || !view) return false;
  root.dispatchEvent(new view.CustomEvent(TILING_LAYOUT_EVENT, {
    detail: JSON.stringify({ trackId: null, annotationId: row.getAttribute('data-annotation-id') })
  }));
  return !pane.hidden;
}

/** Moves every speaker one pane forward in tree order. Cancellation acknowledges
 * a handled command across isolated/MAIN worlds. */
export function requestTilingRotate(root: HTMLElement): boolean {
  const view = root.ownerDocument.defaultView;
  if (!root.isConnected || !view) return false;
  return !root.dispatchEvent(new view.CustomEvent(TILING_LAYOUT_EVENT, {
    cancelable: true,
    detail: JSON.stringify({ action: 'rotate' })
  }));
}
