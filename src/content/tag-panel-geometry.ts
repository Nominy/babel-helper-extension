import type { BabelClassicInput } from '@nominy/babel-babel-runtime';

export interface TagPanelRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface TagPanelAnchor extends TagPanelRect {
  selection: boolean;
}

export interface TagPanelSize {
  width: number;
  height: number;
}

export interface TagPanelPlacement {
  left: number;
  top: number;
  maxWidth: number;
  maxHeight: number;
}

function finite(rect: TagPanelRect): boolean {
  return Number.isFinite(rect.left) && Number.isFinite(rect.top) &&
    Number.isFinite(rect.right) && Number.isFinite(rect.bottom);
}

function intersect(first: TagPanelRect, second: TagPanelRect): TagPanelRect {
  return {
    left: Math.max(first.left, second.left), top: Math.max(first.top, second.top),
    right: Math.min(first.right, second.right), bottom: Math.min(first.bottom, second.bottom)
  };
}

export function tagPanelViewport(document: Document): TagPanelRect {
  const viewport = document.defaultView?.visualViewport;
  const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
  return {
    left, top,
    right: left + (viewport?.width ?? document.documentElement.clientWidth),
    bottom: top + (viewport?.height ?? document.documentElement.clientHeight)
  };
}

/** Clip each visual fragment before taking the union: hidden lines must not move the anchor. */
export function visibleTagPanelAnchor(
  rects: readonly TagPanelRect[], clip: TagPanelRect, selection: boolean
): TagPanelAnchor | null {
  if (!finite(clip) || clip.right <= clip.left || clip.bottom <= clip.top) return null;
  let anchor: TagPanelAnchor | null = null;
  for (const source of rects) {
    if (!finite(source)) continue;
    const sourceLeft = Math.min(source.left, source.right), sourceRight = Math.max(source.left, source.right);
    const caret = sourceLeft === sourceRight;
    if (caret && (sourceLeft < clip.left || sourceLeft >= clip.right)) continue;
    const left = Math.max(sourceLeft, clip.left), right = Math.min(sourceRight, clip.right);
    const top = Math.max(Math.min(source.top, source.bottom), clip.top);
    const bottom = Math.min(Math.max(source.top, source.bottom), clip.bottom);
    if (bottom <= top || (!caret && right <= left)) continue;
    if (!anchor) anchor = { left, top, right, bottom, selection };
    else {
      anchor.left = Math.min(anchor.left, left);
      anchor.top = Math.min(anchor.top, top);
      anchor.right = Math.max(anchor.right, right);
      anchor.bottom = Math.max(anchor.bottom, bottom);
    }
  }
  return anchor;
}

/** The client box excludes borders and textarea scrollbars, including RTL left scrollbars. */
function clientBox(element: HTMLElement): TagPanelRect | null {
  const box = element.getBoundingClientRect();
  if (!finite(box) || box.right <= box.left || box.bottom <= box.top ||
      element.offsetWidth <= 0 || element.offsetHeight <= 0) return null;
  const scaleX = (box.right - box.left) / element.offsetWidth;
  const scaleY = (box.bottom - box.top) / element.offsetHeight;
  const left = box.left + element.clientLeft * scaleX;
  const top = box.top + element.clientTop * scaleY;
  return { left, top, right: left + element.clientWidth * scaleX, bottom: top + element.clientHeight * scaleY };
}

export function readTagPanelAnchor(input: BabelClassicInput, document: Document): TagPanelAnchor | null {
  const element = input.element, view = document.defaultView;
  if (!element || !view || element.ownerDocument !== document || !element.isConnected ||
      !element.getClientRects().length) return null;
  for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
    const style = view.getComputedStyle(ancestor);
    if (style.display === 'none' || style.contentVisibility === 'hidden' || style.opacity === '0' ||
        (ancestor === element && (style.visibility === 'hidden' || style.visibility === 'collapse'))) return null;
  }
  const editor = clientBox(element);
  if (!editor) return null;
  let clip = intersect(editor, tagPanelViewport(document));
  const scrollport = element.closest<HTMLElement>('[data-transcript-scroll]');
  if (scrollport && scrollport !== element) {
    const scrollBox = clientBox(scrollport);
    if (!scrollBox) return null;
    clip = intersect(clip, scrollBox);
  }
  if (clip.right <= clip.left || clip.bottom <= clip.top) return null;
  const state = input.read();
  if (!Number.isFinite(state.start) || !Number.isFinite(state.end)) return null;
  const start = Math.min(state.start, state.end), end = Math.max(state.start, state.end);
  return visibleTagPanelAnchor(input.rects(start, end), clip, start !== end);
}

export function placeTagPanel(
  anchor: TagPanelAnchor, size: TagPanelSize, viewport: TagPanelRect
): TagPanelPlacement {
  const marginX = Math.min(8, Math.max(0, viewport.right - viewport.left) / 2);
  const marginY = Math.min(8, Math.max(0, viewport.bottom - viewport.top) / 2);
  const leftEdge = viewport.left + marginX, rightEdge = viewport.right - marginX;
  const topEdge = viewport.top + marginY, bottomEdge = viewport.bottom - marginY;
  const maxWidth = Math.max(0, rightEdge - leftEdge), maxHeight = Math.min(140, Math.max(0, bottomEdge - topEdge));
  const width = Math.min(Math.max(0, size.width), maxWidth);
  const height = Math.min(Math.max(0, size.height), maxHeight);
  const left = Math.max(leftEdge, Math.min((anchor.left + anchor.right - width) / 2, rightEdge - width));
  let top = anchor.bottom + 6;
  if (top + height > bottomEdge) top = anchor.top - 6 - height;
  top = Math.max(topEdge, Math.min(top, bottomEdge - height));
  return { left, top, maxWidth, maxHeight };
}
