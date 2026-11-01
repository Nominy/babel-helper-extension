// @ts-nocheck
import { cancelTranscriptScroll, getClassicTranscriptScrollTop, isTranscriptScrollAnimating, scrollTranscriptTo } from '../services/transcript-scroll';

export interface ClassicScrollPolicy {
  setSurface(element: HTMLElement | null): void;
  setContainer(element: HTMLElement | null): void;
  restore(top: number): void;
  setPlaying(playing: boolean): void;
  follow(annotationId: string | null): void;
  release(): void;
}

/** The native panel chooses the filtered active row and schedules this policy.
 * Manual scrolling suspends follow for the current playback run. Editing and
 * paused caret restoration never initiate a follow scroll. */
export function createClassicScrollPolicy({ independent = false } = {}): ClassicScrollPolicy {
  let surface = null, container = null, playing = false, manual = false, expectedTop = null;
  const onScroll = () => {
    if (isTranscriptScrollAnimating(container)) return;
    if (expectedTop !== null && Math.abs(container.scrollTop - expectedTop) < 1) { expectedTop = null; return; }
    expectedTop = null;
    if (playing) manual = true;
  };
  const onIntent = () => { cancelTranscriptScroll(container); if (playing) manual = true; };
  const listeners = [['scroll', onScroll], ['wheel', onIntent], ['touchmove', onIntent]];
  function detach() {
    if (!container) return;
    cancelTranscriptScroll(container);
    for (const [type, listener] of listeners) container.removeEventListener(type, listener);
    container = null;
    expectedTop = null;
  }
  function attach(value) {
    if (container === value) return;
    detach();
    container = value;
    if (!container) return;
    for (const [type, listener] of listeners) container.addEventListener(type, listener, { passive: true });
  }
  return {
    setSurface(value) { surface = value; if (!value) detach(); },
    setContainer: attach,
    restore(top) {
      if (!container) return;
      // An explicit position retires any in-flight follow; its frames would overwrite it.
      cancelTranscriptScroll(container);
      expectedTop = Math.max(0, Math.min(container.scrollHeight - container.clientHeight, top));
      container.scrollTop = expectedTop;
    },
    setPlaying(value) {
      if (playing !== value) manual = false;
      playing = value;
      if (!playing) cancelTranscriptScroll(container);
    },
    follow(id) {
      if (!surface?.isConnected || surface.closest?.('[hidden]')) return;
      if (!container) {
        for (let node = surface.parentElement; node; node = node.parentElement) {
          if (/(auto|scroll)/.test(node.ownerDocument.defaultView.getComputedStyle(node).overflowY)) {
            attach(node);
            break;
          }
        }
      }
      if (!container || !playing || manual || !id) return;
      const active = container.ownerDocument.activeElement;
      if (active && (!independent || container.contains(active)) &&
          (active.isContentEditable || active.matches?.('textarea,input,select'))) return;
      const row = surface.querySelector(`[data-babel-classic-row="true"][data-annotation-id="${container.ownerDocument.defaultView.CSS.escape(id)}"]`);
      if (!row) return;
      const target = getClassicTranscriptScrollTop(container, row);
      if (target === null || Math.abs(target - container.scrollTop) < 1) return;
      expectedTop = target;
      scrollTranscriptTo(container, target);
    },
    release() { detach(); surface = null; }
  };
}

export function isClassicNativeFollowEffect(callback, dependencies) {
  if (dependencies?.length !== 2 || !(dependencies[0] == null || typeof dependencies[0] === 'string') ||
      !dependencies[1] || typeof dependencies[1].current !== 'boolean') return false;
  const source = Function.prototype.toString.call(callback);
  return source.includes('scrollTo') && source.includes('data-annotation-id') &&
    source.includes('isContentEditable') && source.includes('thead');
}
