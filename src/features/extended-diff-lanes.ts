/**
 * Where the extended diff view draws its waveform overlays: the layer inside each WaveSurfer
 * shadow root and the lane's time scale read from Babel's timeline notches. Pure DOM, shared
 * with the startup compatibility check.
 */

type ScalePoint = { seconds: number; leftPx: number };

function parseSecondsLabel(text: string): number | null {
  const trimmed = text.trim().toLowerCase();
  if (!trimmed) return null;
  const explicit = trimmed.match(/(-?\d+(?:\.\d+)?)\s*s\b/);
  if (explicit) {
    const value = Number(explicit[1]);
    return Number.isFinite(value) ? value : null;
  }
  const timestamp = trimmed.match(/-?\d+(?::\d+)+(?:\.\d+)?/);
  if (timestamp) {
    const parts = timestamp[0].split(':').map(Number);
    if (parts.some((part) => !Number.isFinite(part))) return null;
    return parts.reduce((total, part) => total * 60 + part, 0);
  }
  return parseNumber(trimmed);
}

function parseNumber(value: string): number | null {
  const number = Number((value.match(/-?\d+(?:\.\d+)?/) || [])[0]);
  return Number.isFinite(number) ? number : null;
}

/** The regions layer (or, without one, the wrapper) overlays are appended to. */
export function getWaveformOverlayContainer(root: ShadowRoot): HTMLElement | null {
  const region = root.querySelector('[part~="region"]');
  const regions =
    root.querySelector('[part="regions-container"]') || (region instanceof HTMLElement ? region.parentElement : null);
  if (regions instanceof HTMLElement) return regions;
  const wrapper = root.querySelector('[part="wrapper"]');
  return wrapper instanceof HTMLElement ? wrapper : null;
}

function collectPoints(root: ShadowRoot, selector: string): ScalePoint[] {
  return Array.from(root.querySelectorAll(selector))
    .flatMap((notch) => {
      if (!(notch instanceof HTMLElement)) return [];
      const seconds = parseSecondsLabel(notch.textContent || '');
      const leftPx = parseNumber(notch.style.left || '');
      return seconds == null || leftPx == null ? [] : [{ seconds, leftPx }];
    })
    .sort((left, right) => left.leftPx - right.leftPx);
}

/** Pixels per second between two notches; 0 unless both time and position advance. */
function getPxPerSecond(from: ScalePoint, to: ScalePoint): number {
  const dt = to.seconds - from.seconds;
  const dx = to.leftPx - from.leftPx;
  return dt > 0 && dx > 0 ? dx / dt : 0;
}

function getMedianPxPerSecond(points: ScalePoint[]): number {
  const ratios = points
    .slice(1)
    .map((point, index) => getPxPerSecond(points[index], point))
    .filter((ratio) => ratio > 0)
    .sort((left, right) => left - right);
  if (!ratios.length) return 0;
  const middle = Math.floor(ratios.length / 2);
  return ratios.length % 2 === 1 ? ratios[middle] : (ratios[middle - 1] + ratios[middle]) / 2;
}

/** Pixels per second from the timeline notches Babel renders in the lane; 0 when they can't be read. */
export function readTimelineNotchScale(root: ShadowRoot): number {
  const primaryScale = getMedianPxPerSecond(collectPoints(root, '[part~="timeline-notch-primary"]'));
  if (primaryScale > 0) return primaryScale;

  const points = collectPoints(root, '[part~="timeline-notch-primary"], [part~="timeline-notch-secondary"]');
  const allScale = getMedianPxPerSecond(points);
  if (allScale > 0) return allScale;

  return points.length >= 2 ? getPxPerSecond(points[0], points[points.length - 1]) : 0;
}

export function getTimelinePixelsPerSecond(root: ShadowRoot, container: HTMLElement): number {
  const notchScale = readTimelineNotchScale(root);
  if (notchScale > 0) return notchScale;

  const wrapper = root.querySelector('[part="wrapper"]');
  const width =
    wrapper instanceof HTMLElement
      ? parseNumber(wrapper.style.width || '') || wrapper.scrollWidth || wrapper.getBoundingClientRect().width
      : container.scrollWidth || container.getBoundingClientRect().width;
  return width > 0 ? width / 120 : 0;
}
