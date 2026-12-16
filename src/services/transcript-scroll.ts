const animations = new WeakMap<HTMLElement, { cancel(): void }>();
const DURATION_MS = 100;
const BAND_MARGIN = 4;
const START_EVENT = 'babel-helper:transcript-scroll-start';
/** Dispatched after every programmatic write, so neither execution world mistakes the other's scroll for the user's. */
const WRITE_EVENT = 'babel-helper:transcript-scroll-write';

/** The oversized row whose in-row position playback last computed, per scrollport. */
const progressRows = new WeakMap<HTMLElement, HTMLElement>();

type Extent = Pick<DOMRect, 'top' | 'height'>;

export function cancelTranscriptScroll(container: HTMLElement | null) {
  if (container) animations.get(container)?.cancel();
}

export function isTranscriptScrollAnimating(container: HTMLElement) {
  return animations.has(container);
}

/** The band below the sticky header, in client pixels. Transforms and CSS zoom scale client
 * rects but not scrollTop, so `scale` converts a client-pixel distance into scroll pixels. */
function transcriptBand(container: HTMLElement) {
  const bounds = container.getBoundingClientRect();
  const scale = bounds.height > 0 && container.offsetHeight > 0 ? bounds.height / container.offsetHeight : 1;
  const header = container.querySelector('thead')?.getBoundingClientRect().height ?? 0;
  const inner = bounds.top + container.clientTop * scale;
  return { top: inner + header + BAND_MARGIN * scale, bottom: inner + (container.clientHeight - BAND_MARGIN) * scale, scale };
}

function clampScrollTop(container: HTMLElement, top: number) {
  return Math.max(0, Math.min(container.scrollHeight - container.clientHeight, top));
}

function keepPlaybackPosition(container: HTMLElement, row: HTMLElement, caret: Extent | undefined, top: number, bottom: number) {
  const tracked = progressRows.get(container) === row;
  if (!tracked || caret) progressRows.delete(container);
  return tracked && caret && caret.top >= top && caret.top + caret.height <= bottom;
}

/** Focus and Escape must reveal an offscreen caret without moving an already visible playback target. */
export function revealTranscriptCaret(container: HTMLElement, row: HTMLElement, caret: Extent) {
  if (row.hasAttribute('data-babel-classic-row')) {
    const target = getClassicTranscriptScrollTop(container, row, caret);
    if (target !== null) scrollTranscriptTo(container, target);
    return;
  }
  const { top, bottom, scale } = transcriptBand(container);
  if (keepPlaybackPosition(container, row, caret, top, bottom)) return;
  writeTranscriptScrollTop(container, container.scrollTop + (caret.top + caret.height / 2 - (top + bottom) / 2) / scale);
}

/** Classic focus, Tab and playback share the same header-aware row center.
 * Oversized rows retain their visible portion unless an explicit caret needs revealing.
 * A caret already in view inside the row playback positioned keeps that position: pausing
 * with Escape lands on the spoken line, and must not move the transcript away from it. */
export function getClassicTranscriptScrollTop(
  container: HTMLElement,
  row: HTMLElement,
  caret?: Extent
): number | null {
  const { top, bottom, scale } = transcriptBand(container);
  if (keepPlaybackPosition(container, row, caret, top, bottom)) return null;
  const rowRect = row.getBoundingClientRect();
  const rect = caret && rowRect.height > bottom - top ? caret : rowRect;
  const rectBottom = rect.top + rect.height;
  let delta = rect.top + rect.height / 2 - (top + bottom) / 2;
  if (container.scrollTop + delta / scale < 0 || rect.height > bottom - top) {
    if (rect.top <= top && rectBottom >= bottom || rect.top >= top && rectBottom <= bottom) return null;
    delta = rect.top < top || rect.height > bottom - top ? rect.top - top : rectBottom - bottom;
  }
  return clampScrollTop(container, container.scrollTop + delta / scale);
}

/** Playback inside a row taller than the band keeps the spoken line centered while the row
 * still covers the band: its first line starts at the top, its last ends at the bottom.
 * Null when the row fits, which whole-row follow owns; `spoken` is measured only otherwise. */
export function getTranscriptProgressScrollTop(
  container: HTMLElement,
  row: HTMLElement,
  spoken: () => Extent | null
): number | null {
  const { top, bottom, scale } = transcriptBand(container);
  const rect = row.getBoundingClientRect();
  if (rect.height <= bottom - top) {
    progressRows.delete(container);
    return null;
  }
  const line = spoken();
  if (!line) return null;
  progressRows.set(container, row);
  const delta = Math.max(rect.top - top,
    Math.min(rect.top + rect.height - bottom, line.top + line.height / 2 - (top + bottom) / 2));
  return clampScrollTop(container, container.scrollTop + delta / scale);
}

function writeFrame(container: HTMLElement, top: number) {
  container.scrollTop = top;
  container.dispatchEvent(new Event(WRITE_EVENT));
}

export function writeTranscriptScrollTop(container: HTMLElement, top: number) {
  container.dispatchEvent(new Event(START_EVENT));
  writeFrame(container, clampScrollTop(container, top));
}

/** Reports the user scrolling a transcript scrollport. Writes from either world are not the
 * user's, nor is scroll the browser makes for a reflow (text size, pane size, zoom): anchoring
 * and clamping arrive with a changed scroll or client height. */
export function watchTranscriptScrollIntent(container: HTMLElement, onManual: () => void) {
  // Blur can move the viewport before play, then deliver its queued scroll after we subscribe.
  let expected: number | null = container.scrollTop;
  let scrollHeight = container.scrollHeight, clientHeight = container.clientHeight;
  const reflowed = () => {
    const changed = container.scrollHeight !== scrollHeight || container.clientHeight !== clientHeight;
    scrollHeight = container.scrollHeight;
    clientHeight = container.clientHeight;
    return changed;
  };
  const onWrite = () => { expected = container.scrollTop; reflowed(); };
  const onScroll = () => {
    const layout = reflowed();
    const own = expected !== null && Math.abs(container.scrollTop - expected) < 1;
    expected = null;
    if (!own && !layout) onIntent();
  };
  const onIntent = () => {
    cancelTranscriptScroll(container);
    progressRows.delete(container);
    onManual();
  };
  const listeners: Array<[string, () => void]> = [[WRITE_EVENT, onWrite], ['scroll', onScroll], ['wheel', onIntent], ['touchmove', onIntent]];
  for (const [type, listener] of listeners) container.addEventListener(type, listener, { passive: true });
  return () => { for (const [type, listener] of listeners) container.removeEventListener(type, listener); };
}

/** One deadline per movement; replacement and user input retire the old owner. */
export function scrollTranscriptTo(container: HTMLElement, requestedTop: number) {
  cancelTranscriptScroll(container);
  // MAIN-world follow and isolated-world Escape share one DOM scrollport.
  container.dispatchEvent(new Event(START_EVENT));
  const view = container.ownerDocument.defaultView;
  const target = clampScrollTop(container, requestedTop);
  const start = container.scrollTop;
  if (!view || Math.abs(target - start) < 1) return;
  if (view.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    writeFrame(container, target);
    return;
  }
  const started = view.performance.now();
  let frame = 0;
  const cancel = () => {
    view.cancelAnimationFrame(frame);
    container.removeEventListener('wheel', cancel, true);
    container.removeEventListener('touchstart', cancel, true);
    container.removeEventListener('pointerdown', cancel, true);
    container.removeEventListener('keydown', cancel, true);
    container.removeEventListener(START_EVENT, cancel, true);
    if (animations.get(container) === animation) animations.delete(container);
  };
  const animation = { cancel };
  animations.set(container, animation);
  container.addEventListener('wheel', cancel, { passive: true, capture: true });
  container.addEventListener('touchstart', cancel, { passive: true, capture: true });
  container.addEventListener('pointerdown', cancel, true);
  container.addEventListener('keydown', cancel, true);
  container.addEventListener(START_EVENT, cancel, true);
  const tick = (now: number) => {
    if (animations.get(container) !== animation) return;
    if (!container.isConnected) { cancel(); return; }
    const progress = Math.min(1, Math.max(0, (now - started) / DURATION_MS));
    const eased = 1 - (1 - progress) ** 3;
    writeFrame(container, progress === 1 ? target : start + (target - start) * eased);
    if (progress === 1) cancel();
    else frame = view.requestAnimationFrame(tick);
  };
  frame = view.requestAnimationFrame(tick);
  return cancel;
}
